import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { ChatArchive } from './chat-archive.entity';
import { ChatConversationService } from './chat-conversation.service';
import { ComplianceService } from '../compliance/compliance.service';
import { AuditService } from '../audit/audit.service';
import { ComplianceType } from '../types';
import {
  ChatArchiveScope,
  assertChatArchiveInScope,
  resolveChatArchiveScope,
} from './chat-archive-access.util';

@Injectable()
export class ChatArchiveService {
  constructor(
    @InjectRepository(ChatArchive)
    private chatArchiveRepository: Repository<ChatArchive>,
    private complianceService: ComplianceService,
    private chatConversationService: ChatConversationService,
    private auditService: AuditService,
  ) {}

  /**
   * 存档聊天消息(全类型)
   * 组织归属由登录用户决定，入库时同步聚合会话
   */
  async create(user: any, data: Partial<ChatArchive>): Promise<ChatArchive> {
    const scope = resolveChatArchiveScope(user, data?.organization_id);
    if (!scope.organizationId) {
      throw new BadRequestException('请指定组织');
    }
    if (!data?.client_id || !data?.employee_id) {
      throw new BadRequestException('客户与员工不能为空');
    }
    const result = await this.createWithAggregation(scope.organizationId, data);
    if (result.duplicated) {
      throw new BadRequestException('该消息已归档，请勿重复提交');
    }
    return result.archive;
  }

  /**
   * 批量导入消息：逐条走会话聚合入库，重复 msg_id 跳过
   */
  async importMessages(
    organizationId: string,
    messages: any[],
  ): Promise<{ total: number; created: number; skipped: number }> {
    if (!organizationId) {
      throw new BadRequestException('请指定组织');
    }
    if (!Array.isArray(messages)) {
      throw new BadRequestException('messages 必须是数组');
    }
    let created = 0;
    let skipped = 0;
    for (const message of messages) {
      // 群聊以 room_id 为会话主体，单聊必须有客户与员工
      const isGroup = !!(message?.room_id || message?.session_type === 'group');
      if (isGroup && !message?.room_id) {
        skipped += 1;
        continue;
      }
      if (!isGroup && (!message?.client_id || !message?.employee_id)) {
        skipped += 1;
        continue;
      }
      const normalized = isGroup
        ? {
            ...message,
            session_type: 'group',
            client_id: String(message.room_id),
            employee_id: message.employee_id || '',
          }
        : { ...message, session_type: 'single' };
      try {
        const result = await this.createWithAggregation(organizationId, normalized);
        if (result.duplicated) {
          skipped += 1;
        } else {
          created += 1;
        }
      } catch {
        // 单条失败（如 msg_id 冲突）不阻断整批导入
        skipped += 1;
      }
    }
    return { total: messages.length, created, skipped };
  }

  async findAll(user: any, orgIdInput?: string, filters?: {
    client_id?: string;
    employee_id?: string;
    message_type?: string;
  }): Promise<any[]> {
    const scope = resolveChatArchiveScope(user, orgIdInput);
    const qb = this.chatArchiveRepository.createQueryBuilder('chat');
    this.applyScope(qb, scope);
    if (filters?.client_id) {
      qb.andWhere('chat.client_id = :clientId', { clientId: filters.client_id });
    }
    if (filters?.employee_id) {
      qb.andWhere('chat.employee_id = :employeeId', { employeeId: filters.employee_id });
    }
    if (filters?.message_type) {
      qb.andWhere('chat.message_type = :messageType', { messageType: filters.message_type });
    }
    qb.orderBy('chat.sent_at', 'DESC');
    const data = await qb.getMany();
    return data.map((item) => this.toSafeArchive(item));
  }

  /**
   * 查看单条消息详情（写查看详情审计）
   */
  async findById(user: any, id: string): Promise<any> {
    const archive = await this.getScopedEntity(user, id);
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'view_detail',
      resource_type: 'scrm_chat_archive',
      resource_id: archive.id,
      detail: JSON.stringify({
        organization_id: archive.organization_id,
        conversation_id: archive.conversation_id,
        client_id: archive.client_id,
        employee_id: archive.employee_id,
      }),
    });
    return this.toSafeArchive(archive);
  }

  async update(user: any, id: string, data: Partial<ChatArchive>): Promise<any> {
    const archive = await this.getScopedEntity(user, id);
    // 不允许通过更新接口变更组织归属、会话归属与软删除标记
    const payload: any = { ...data };
    delete payload.organization_id;
    delete payload.conversation_id;
    delete payload.deleted_at;
    delete payload.deleted_by;
    await this.chatArchiveRepository.update(archive.id, payload);
    const updated = await this.getScopedEntity(user, id);
    return this.toSafeArchive(updated);
  }

  /**
   * 软删除：仅写入 deleted_at / deleted_by（写删除审计）
   */
  async delete(user: any, id: string): Promise<void> {
    const archive = await this.getScopedEntity(user, id);
    await this.chatArchiveRepository.update(archive.id, {
      deleted_at: new Date(),
      deleted_by: user?.id || null,
    });
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'delete',
      resource_type: 'scrm_chat_archive',
      resource_id: archive.id,
      detail: JSON.stringify({
        organization_id: archive.organization_id,
        conversation_id: archive.conversation_id,
        client_id: archive.client_id,
        employee_id: archive.employee_id,
      }),
    });
  }

  /**
   * 检索聊天记录
   * 支持按 客户/员工/时间区间/关键词/会话类型 过滤
   */
  async search(user: any, params: {
    org_id?: string;
    client_id?: string;
    employee_id?: string;
    client_name?: string;
    employee_name?: string;
    message_type?: string;
    session_type?: string;
    keyword?: string;
    start_time?: string;
    end_time?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: any[]; total: number }> {
    const scope = resolveChatArchiveScope(user, params.org_id);
    const qb = this.chatArchiveRepository.createQueryBuilder('chat');
    this.applyScope(qb, scope);

    if (params.client_id) {
      qb.andWhere('chat.client_id = :clientId', { clientId: params.client_id });
    }
    if (params.employee_id) {
      qb.andWhere('chat.employee_id = :employeeId', { employeeId: params.employee_id });
    }
    if (params.message_type) {
      qb.andWhere('chat.message_type = :type', { type: params.message_type });
    }
    if (params.session_type) {
      qb.andWhere('chat.session_type = :sessionType', { sessionType: params.session_type });
    }
    // 姓名不在消息表上，按会话表子查询匹配姓名或ID
    if (params.employee_name) {
      qb.andWhere(
        `chat.conversation_id IN (
          SELECT conv.id FROM scrm_chat_conversations conv
          WHERE conv.organization_id = chat.organization_id
            AND (conv.employee_name LIKE :employeeName OR conv.employee_id LIKE :employeeName)
        )`,
        { employeeName: `%${params.employee_name}%` },
      );
    }
    if (params.client_name) {
      qb.andWhere(
        `chat.conversation_id IN (
          SELECT conv.id FROM scrm_chat_conversations conv
          WHERE conv.organization_id = chat.organization_id
            AND (conv.client_name LIKE :clientName OR conv.client_id LIKE :clientName)
        )`,
        { clientName: `%${params.client_name}%` },
      );
    }
    if (params.keyword) {
      qb.andWhere('chat.content LIKE :keyword', { keyword: `%${params.keyword}%` });
    }
    if (params.start_time) {
      qb.andWhere('chat.sent_at >= :startTime', { startTime: new Date(params.start_time) });
    }
    if (params.end_time) {
      qb.andWhere('chat.sent_at <= :endTime', { endTime: new Date(params.end_time) });
    }

    qb.orderBy('chat.sent_at', 'DESC');

    const total = await qb.getCount();
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    qb.skip((page - 1) * limit).take(limit);

    const data = await qb.getMany();
    const rows = data.map((item) => this.toSafeArchive(item));
    // 消息表只存客户/员工ID，姓名与群名从会话表批量回填
    await this.chatConversationService.fillArchiveNames(rows);
    return { data: rows, total };
  }

  /**
   * 消息上下文：取同一会话内目标消息前后各若干条，供查询页抽屉展示
   */
  async context(
    user: any,
    id: string,
    params: { before?: number; after?: number } = {},
  ): Promise<{ target: any; messages: any[] }> {
    const target = await this.getScopedEntity(user, id);
    const before = Math.min(50, Math.max(0, Number(params.before) || 10));
    const after = Math.min(50, Math.max(0, Number(params.after) || 10));
    const targetTime = target.sent_at || target.archived_at;

    let messages: ChatArchive[] = [target];
    if (target.conversation_id && targetTime) {
      const beforeRows = await this.chatArchiveRepository
        .createQueryBuilder('chat')
        .where('chat.conversation_id = :conversationId', { conversationId: target.conversation_id })
        .andWhere('chat.deleted_at IS NULL')
        .andWhere('chat.sent_at < :targetTime', { targetTime })
        .orderBy('chat.sent_at', 'DESC')
        .addOrderBy('chat.archived_at', 'DESC')
        .take(before)
        .getMany();
      const afterRows = await this.chatArchiveRepository
        .createQueryBuilder('chat')
        .where('chat.conversation_id = :conversationId', { conversationId: target.conversation_id })
        .andWhere('chat.deleted_at IS NULL')
        .andWhere('chat.sent_at > :targetTime', { targetTime })
        .orderBy('chat.sent_at', 'ASC')
        .addOrderBy('chat.archived_at', 'ASC')
        .take(after)
        .getMany();
      messages = [...beforeRows.reverse(), target, ...afterRows];
    }

    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'view_context',
      resource_type: 'scrm_chat_archive',
      resource_id: target.id,
      detail: JSON.stringify({
        organization_id: target.organization_id,
        conversation_id: target.conversation_id,
        before,
        after,
      }),
    });

    return {
      target: this.toSafeArchive(target),
      messages: messages.map((item) => this.toSafeArchive(item)),
    };
  }

  /**
   * 同步至合规质检模块
   * 仅对文本类型消息进行合规检测
   */
  async syncToCompliance(user: any, id: string, operatorId: string): Promise<any> {
    const archive = await this.getScopedEntity(user, id);
    const result = await this.doSyncToCompliance(archive, operatorId);
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'sync',
      resource_type: 'scrm_chat_archive',
      resource_id: archive.id,
      detail: JSON.stringify({
        organization_id: archive.organization_id,
        compliance_result: result.compliance_result,
      }),
    });
    return this.toSafeArchive(result);
  }

  /**
   * 批量同步合规质检
   */
  async batchSyncToCompliance(user: any, orgIdInput: string, operatorId: string, limit = 100): Promise<{
    total: number;
    synced: number;
    violations: number;
  }> {
    const scope = resolveChatArchiveScope(user, orgIdInput);
    if (!scope.organizationId) {
      throw new BadRequestException('请指定组织');
    }
    const qb = this.chatArchiveRepository.createQueryBuilder('chat');
    qb.where('chat.organization_id = :organizationId', { organizationId: scope.organizationId });
    qb.andWhere('chat.deleted_at IS NULL');
    qb.andWhere('chat.compliance_synced = :synced', { synced: false });
    qb.andWhere('chat.message_type = :type', { type: 'text' });
    if (scope.employeeId) {
      qb.andWhere('chat.employee_id = :employeeId', { employeeId: scope.employeeId });
    }
    qb.take(limit);
    const archives = await qb.getMany();

    let violations = 0;
    for (const archive of archives) {
      if (!archive.content) continue;
      try {
        const updated = await this.doSyncToCompliance(archive, operatorId);
        if (updated.compliance_result !== 'pass') {
          violations += 1;
        }
      } catch {
        // 忽略单条错误, 继续处理后续
      }
    }

    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'sync',
      resource_type: 'scrm_chat_archive',
      resource_id: null,
      detail: JSON.stringify({
        organization_id: scope.organizationId,
        batch: true,
        total: archives.length,
        violations,
      }),
    });

    return {
      total: archives.length,
      synced: archives.length,
      violations,
    };
  }

  /**
   * 附件下载：校验归属后返回绝对路径与文件名（写下载审计）
   */
  async getFileForDownload(user: any, id: string): Promise<{ absolutePath: string; filename: string }> {
    const archive = await this.getScopedEntity(user, id);
    if (!archive.file_path) {
      throw new NotFoundException('该消息没有附件');
    }
    const absolutePath = path.isAbsolute(archive.file_path)
      ? archive.file_path
      : path.resolve(process.cwd(), archive.file_path);
    if (!fs.existsSync(absolutePath)) {
      throw new NotFoundException('附件文件不存在');
    }
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'download_file',
      resource_type: 'scrm_chat_archive',
      resource_id: archive.id,
      detail: JSON.stringify({
        organization_id: archive.organization_id,
        file_name: path.basename(absolutePath),
      }),
    });
    return { absolutePath, filename: path.basename(absolutePath) };
  }

  // 单条入库：写消息 + 聚合会话
  private async createWithAggregation(
    organizationId: string,
    data: Partial<ChatArchive>,
  ): Promise<{ archive: ChatArchive; duplicated: boolean }> {
    if (data.msg_id) {
      const exist = await this.chatArchiveRepository.findOne({ where: { msg_id: data.msg_id } });
      if (exist) {
        return { archive: exist, duplicated: true };
      }
    }
    const sentAt = data.sent_at ? new Date(data.sent_at) : null;
    const riskMessage = !!data.compliance_result && data.compliance_result !== 'pass';
    // 群聊以 room_id 作为会话主体，employee_id 留空；单聊沿用员工+客户
    const isGroup = data.session_type === 'group' || !!data.room_id;
    const clientId = isGroup ? String(data.room_id) : data.client_id;
    const employeeId = isGroup ? '' : data.employee_id;
    const conversation = await this.chatConversationService.upsertByMessage({
      organizationId,
      clientId,
      clientName: isGroup ? data.group_name : (data as any).client_name,
      employeeId,
      employeeName: isGroup
        ? null
        : data.sender_name && data.direction === 'send'
          ? data.sender_name
          : (data as any).employee_name,
      externalUserid: (data as any).external_userid,
      sentAt: sentAt || undefined,
      riskMessage,
      sessionType: isGroup ? 'group' : 'single',
      roomId: isGroup ? data.room_id : null,
    });

    const entity = this.chatArchiveRepository.create({
      ...data,
      organization_id: organizationId,
      conversation_id: conversation.id,
      session_type: isGroup ? 'group' : 'single',
      client_id: clientId,
      employee_id: employeeId,
      direction: data.direction || 'receive',
      revoked: data.revoked === undefined ? false : data.revoked,
      sent_at: sentAt || undefined,
    });
    const saved = await this.chatArchiveRepository.save(entity);
    return { archive: saved, duplicated: false };
  }

  // 单条合规质检（原逻辑保留）
  private async doSyncToCompliance(archive: ChatArchive, operatorId: string): Promise<ChatArchive> {
    if (archive.compliance_synced) {
      return archive;
    }

    // 仅文本消息有内容可检测; 其他类型跳过(标记为已同步)
    if (archive.message_type !== 'text' || !archive.content) {
      archive.compliance_synced = true;
      archive.compliance_result = 'pass';
      return this.chatArchiveRepository.save(archive);
    }

    const record = await this.complianceService.checkCompliance(
      archive.content,
      ComplianceType.SALES,
      archive.organization_id,
      operatorId,
      archive.id,
    );

    archive.compliance_synced = true;
    archive.compliance_result = record.result;
    const saved = await this.chatArchiveRepository.save(archive);
    if (record.result !== 'pass' && saved.conversation_id) {
      await this.chatConversationService.increaseRiskCount(saved.conversation_id);
    }
    return saved;
  }

  // 按访问范围取记录：不存在 404，越权 403
  private async getScopedEntity(user: any, id: string): Promise<ChatArchive> {
    const archive = await this.chatArchiveRepository.findOne({ where: { id } });
    if (!archive || archive.deleted_at) {
      throw new NotFoundException('聊天记录不存在');
    }
    const scope = resolveChatArchiveScope(user);
    assertChatArchiveInScope(scope, archive);
    return archive;
  }

  // 统一附加组织/销售范围与软删除过滤
  private applyScope(qb: any, scope: ChatArchiveScope): void {
    qb.andWhere('chat.deleted_at IS NULL');
    if (scope.organizationId) {
      qb.andWhere('chat.organization_id = :organizationId', { organizationId: scope.organizationId });
    }
    if (scope.employeeId) {
      qb.andWhere('chat.employee_id = :employeeId', { employeeId: scope.employeeId });
      // 群聊暂只对超管与组织管理员开放，销售只能看单聊
      qb.andWhere('chat.session_type = :sessionType', { sessionType: 'single' });
    }
  }

  // 不向前端暴露真实文件路径，仅给出是否存在附件
  private toSafeArchive(archive: ChatArchive): any {
    const result = { ...archive, has_file: !!archive.file_path } as any;
    delete result.file_path;
    return result;
  }

  private operatorName(user: any): string {
    return user?.real_name || user?.name || user?.phone || '';
  }
}
