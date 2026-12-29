import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChatArchiveConfig } from './chat-archive-config.entity';
import { ChatArchiveService } from './chat-archive.service';
import { QwProjectClient, QwArchiveMessage } from './qw-project.client';
import { AuditService } from '../audit/audit.service';
import { decryptArchiveSecret, decryptWecomChatMessage } from './chat-archive-secret.util';

/**
 * 企业微信会话存档同步服务
 * 增量机制与旧项目（QwProject）一致：以平台返回的 seq 作为游标，
 * 每批入库成功后才推进游标，拉取失败不推进，避免丢消息。
 */
@Injectable()
export class ChatArchiveSyncService {
  // 单批拉取上限，与旧项目默认值保持一致
  private static readonly PULL_LIMIT = 1000;
  // 单轮最多连续拉取批次数，防止积压时占满整个周期
  private static readonly MAX_BATCHES = 10;
  // QWProject 查询分页大小（接口上限 500）
  private static readonly QW_PAGE_SIZE = 500;
  // QWProject 单轮最多翻页数，防止积压时占满整个周期
  private static readonly QW_MAX_PAGES = 20;
  // 首次同步只拉最近 2 小时，避免一次性拉全量历史
  private static readonly QW_FIRST_SYNC_HOURS = 2;

  constructor(
    @InjectRepository(ChatArchiveConfig)
    private readonly configRepository: Repository<ChatArchiveConfig>,
    private readonly chatArchiveService: ChatArchiveService,
    private readonly auditService: AuditService,
    private readonly qwProjectClient: QwProjectClient,
  ) {}

  // 触发一次同步：按游标连续拉取，直到没有新消息
  async sync(
    organizationId: string,
    operator?: any,
  ): Promise<{ total: number; created: number; skipped: number; last_seq: number }> {
    const config = await this.configRepository.findOne({ where: { organization_id: organizationId } });
    if (!config || !config.enabled || !config.sync_url) {
      throw new BadRequestException('请先配置企业微信会话存档同步地址并启用');
    }

    let cursor = Number(config.last_seq || 0);
    let total = 0;
    let created = 0;
    let skipped = 0;

    try {
      for (let batch = 0; batch < ChatArchiveSyncService.MAX_BATCHES; batch += 1) {
        const pulled = await this.fetchMessages(
          config,
          cursor,
          ChatArchiveSyncService.PULL_LIMIT,
        );
        const messages = pulled.messages;
        if (!messages.length) {
          break;
        }

        const result = await this.chatArchiveService.importMessages(organizationId, messages);
        total += result.total;
        created += result.created;
        skipped += result.skipped;

        // 游标取平台返回的 next_seq；缺失时用本批最大 seq，且只允许前进
        const nextSeq = this.resolveNextSeq(pulled.nextSeq, messages, cursor);
        if (nextSeq <= cursor) {
          break;
        }
        cursor = nextSeq;
        config.last_seq = cursor;
        await this.configRepository.save(config);

        // 本批不足一页说明已经拉完
        if (messages.length < ChatArchiveSyncService.PULL_LIMIT) {
          break;
        }
      }

      config.last_sync_at = new Date();
      config.last_sync_status = 'success';
      config.last_sync_error = null;
      await this.configRepository.save(config);

      await this.auditService.logAction({
        user_id: operator?.id,
        user_name: this.operatorName(operator),
        action: 'sync',
        resource_type: 'scrm_chat_archive_config',
        resource_id: config.id,
        detail: JSON.stringify({ organization_id: organizationId, total, created, skipped, last_seq: cursor }),
      });
      return { total, created, skipped, last_seq: cursor };
    } catch (error) {
      const message = error?.message || '同步失败';
      config.last_sync_at = new Date();
      config.last_sync_status = 'failed';
      config.last_sync_error = message;
      await this.configRepository.save(config);

      await this.auditService.logAction({
        user_id: operator?.id,
        user_name: this.operatorName(operator),
        action: 'sync',
        resource_type: 'scrm_chat_archive_config',
        resource_id: config.id,
        detail: JSON.stringify({ organization_id: organizationId, failed: true, error: message, last_seq: cursor }),
      });
      // 原样抛出失败原因，前端直接展示
      throw new BadRequestException(message);
    }
  }

  /**
   * 从 QWProject 查询接口按时间增量同步
   * 游标为最后一条已同步消息的时间 + msgid，成功才推进，失败保留。
   * 当前只同步群聊消息（roomid 非空）；单聊消息在 QWProject 侧没有对端客户信息，跳过并计数。
   */
  async syncFromQwProject(
    organizationId: string,
    operator?: any,
  ): Promise<{
    total: number;
    created: number;
    skipped: number;
    skipped_direct: number;
    last_sync_time: Date | null;
    last_msg_id: string | null;
  }> {
    const config = await this.configRepository.findOne({
      where: { organization_id: organizationId },
    });
    if (
      !config ||
      !config.enabled ||
      !config.qw_base_url ||
      !config.qw_username ||
      !config.qw_password_encrypted
    ) {
      throw new BadRequestException('请先配置 QWProject 接口地址、账号密码并启用');
    }
    const password = decryptArchiveSecret(config.qw_password_encrypted);
    const now = new Date();
    const cursorTime = config.last_sync_time ? new Date(config.last_sync_time) : null;
    // 首次同步只看最近 2 小时，避免一次性拉全量历史；之后从游标所在日期开始查
    const start = cursorTime
      ? new Date(cursorTime)
      : new Date(
          now.getTime() - ChatArchiveSyncService.QW_FIRST_SYNC_HOURS * 60 * 60 * 1000,
        );
    const startDate = this.formatDate(start);
    const endDate = this.formatDate(now);

    let total = 0;
    let created = 0;
    let skipped = 0;
    let skippedDirect = 0;
    let newestTime: Date | null = cursorTime;
    let newestMsgId = config.last_msg_id || '';

    try {
      for (let page = 1; page <= ChatArchiveSyncService.QW_MAX_PAGES; page += 1) {
        const pulled = await this.qwProjectClient.fetchMessages({
          baseUrl: config.qw_base_url,
          username: config.qw_username,
          password,
          startDate,
          endDate,
          page,
          pageSize: ChatArchiveSyncService.QW_PAGE_SIZE,
        });
        if (!pulled.items.length) {
          break;
        }
        const mapped: any[] = [];
        let reachedCursor = false;
        for (const item of pulled.items) {
          const msgTime = item.msgTime ? new Date(item.msgTime) : null;
          // 接口按时间倒序，整页都比游标旧说明没有新消息了
          if (cursorTime && msgTime && msgTime.getTime() < cursorTime.getTime()) {
            reachedCursor = true;
            break;
          }
          // 单聊暂不同步：QWProject 消息只有发送方，没有对端客户信息
          if (!item.roomid) {
            skippedDirect += 1;
            continue;
          }
          mapped.push(this.mapQwMessage(item));
          if (msgTime && (!newestTime || msgTime.getTime() > newestTime.getTime())) {
            newestTime = msgTime;
            newestMsgId = item.msgid || '';
          }
        }
        if (mapped.length) {
          const result = await this.chatArchiveService.importMessages(organizationId, mapped);
          total += result.total;
          created += result.created;
          skipped += result.skipped;
        }
        if (reachedCursor || pulled.items.length < ChatArchiveSyncService.QW_PAGE_SIZE) {
          break;
        }
      }

      // 整轮成功后才推进游标
      config.last_sync_time = newestTime as Date;
      config.last_msg_id = newestMsgId || (null as any);
      config.last_sync_at = new Date();
      config.last_sync_status = 'success';
      config.last_sync_error = null;
      await this.configRepository.save(config);

      await this.auditService.logAction({
        user_id: operator?.id,
        user_name: this.operatorName(operator),
        action: 'sync_qw',
        resource_type: 'scrm_chat_archive_config',
        resource_id: config.id,
        detail: JSON.stringify({
          organization_id: organizationId,
          total,
          created,
          skipped,
          skipped_direct: skippedDirect,
          last_sync_time: config.last_sync_time,
          last_msg_id: config.last_msg_id,
        }),
      });

      return {
        total,
        created,
        skipped,
        skipped_direct: skippedDirect,
        last_sync_time: config.last_sync_time,
        last_msg_id: config.last_msg_id,
      };
    } catch (error) {
      const message = (error as Error)?.message || '同步失败';
      config.last_sync_at = new Date();
      config.last_sync_status = 'failed';
      config.last_sync_error = message;
      // 失败不推进时间游标，下一轮从原位置重试
      await this.configRepository.save(config);

      await this.auditService.logAction({
        user_id: operator?.id,
        user_name: this.operatorName(operator),
        action: 'sync_qw',
        resource_type: 'scrm_chat_archive_config',
        resource_id: config.id,
        detail: JSON.stringify({
          organization_id: organizationId,
          failed: true,
          error: message,
          last_sync_time: config.last_sync_time,
        }),
      });
      throw new BadRequestException(message);
    }
  }

  // QWProject 消息映射成内部消息结构
  private mapQwMessage(item: QwArchiveMessage): any {
    return {
      msg_id: item.msgid,
      seq: item.seq !== undefined && item.seq !== null ? String(item.seq) : null,
      room_id: item.roomid,
      group_name: item.groupName || null,
      sender_id: item.senderId || null,
      sender_name: item.senderName || null,
      message_type: item.msgtype || 'text',
      content: item.content || '',
      sent_at: item.msgTime ? new Date(item.msgTime) : null,
      direction: item.senderRole === 'INTERNAL' ? 'send' : 'receive',
      session_type: 'group',
      client_id: item.roomid,
      employee_id: '',
    };
  }

  // 日期格式：YYYY-MM-DD
  private formatDate(date: Date): string {
    const pad = (num: number) => String(num).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // 计算下一批游标：优先用平台返回值，其次用本批最大 seq
  private resolveNextSeq(platformNextSeq: number, messages: any[], cursor: number): number {
    if (Number.isFinite(platformNextSeq) && platformNextSeq > cursor) {
      return platformNextSeq;
    }
    let maxSeq = cursor;
    for (const item of messages) {
      const value = Number(item?.seq);
      if (Number.isFinite(value) && value > maxSeq) {
        maxSeq = value;
      }
    }
    return maxSeq;
  }

  /**
   * 拉取会话存档消息
   * 约定同步地址返回 { messages: [{ msg_id, seq, client_id, employee_id, sender_name,
   *   direction, message_type, content, sent_at, encrypt_random_key, encrypt_chat_msg }], next_seq }
   * 请求时带上 seq 与 limit，由拉取服务按企微 GetChatData 语义返回该 seq 之后的数据。
   */
  private async fetchMessages(
    config: ChatArchiveConfig,
    seq: number,
    limit: number,
  ): Promise<{ messages: any[]; nextSeq: number }> {
    const url = new URL(config.sync_url);
    url.searchParams.set('seq', String(seq));
    url.searchParams.set('limit', String(limit));
    const response = await fetch(url.toString());
    if (!response.ok) {
      throw new BadRequestException(`同步地址请求失败：HTTP ${response.status}`);
    }
    const payload: any = await response.json();
    const raw: any[] = Array.isArray(payload?.messages) ? payload.messages : [];
    return {
      messages: raw.map((item) => this.normalizeMessage(item, config)),
      nextSeq: Number(payload?.next_seq ?? payload?.nextSeq ?? 0),
    };
  }

  // 有 encrypt_* 字段时解密出明文内容
  private normalizeMessage(item: any, config: ChatArchiveConfig): any {
    let content = item?.content;
    if (item?.encrypt_random_key && item?.encrypt_chat_msg) {
      if (!config.private_key_encrypted) {
        throw new BadRequestException('请先配置企业微信会话存档私钥');
      }
      const privateKey = decryptArchiveSecret(config.private_key_encrypted);
      content = decryptWecomChatMessage(
        privateKey,
        item.encrypt_random_key,
        item.encrypt_chat_msg,
      );
    }
    return {
      msg_id: item?.msg_id,
      seq: item?.seq,
      client_id: item?.client_id,
      employee_id: item?.employee_id,
      sender_name: item?.sender_name,
      direction: item?.direction,
      message_type: item?.message_type || 'text',
      content,
      sent_at: item?.sent_at,
      revoked: !!item?.revoked,
    };
  }

  private operatorName(user: any): string {
    return user?.real_name || user?.name || user?.phone || '';
  }
}
