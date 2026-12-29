import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { ChatConversation } from './chat-conversation.entity';
import { ChatArchive } from './chat-archive.entity';
import { User } from '../user/user.entity';
import { AuditService } from '../audit/audit.service';
import { ContactService } from './contact/contact.service';
import {
  ChatArchiveScope,
  assertChatArchiveInScope,
  resolveChatArchiveScope,
} from './chat-archive-access.util';

// 会话聚合入参
export interface ConversationMessageInput {
  organizationId?: string;
  clientId: string;
  clientName?: string;
  employeeId: string;
  employeeName?: string;
  externalUserid?: string;
  sentAt?: Date;
  // 该条消息合规结果是否非 pass
  riskMessage?: boolean;
  // 会话类型：single=单聊 / group=群聊
  sessionType?: string;
  // 群聊房间 ID
  roomId?: string;
}

@Injectable()
export class ChatConversationService {
  constructor(
    @InjectRepository(ChatConversation)
    private readonly conversationRepository: Repository<ChatConversation>,
    @InjectRepository(ChatArchive)
    private readonly chatArchiveRepository: Repository<ChatArchive>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly auditService: AuditService,
    private readonly contactService: ContactService,
  ) {}

  /**
   * 按消息聚合会话：不存在则创建，存在则累加消息数、风险数与最后消息时间
   */
  async upsertByMessage(input: ConversationMessageInput): Promise<ChatConversation> {
    const organizationId = input.organizationId || null;
    const sessionType = input.sessionType || 'single';
    const where: any = {
      organization_id: organizationId ? organizationId : IsNull(),
      employee_id: input.employeeId,
      client_id: input.clientId,
      session_type: sessionType,
    };
    let conversation = await this.conversationRepository.findOne({ where });
    if (!conversation) {
      conversation = this.conversationRepository.create({
        organization_id: organizationId,
        client_id: input.clientId,
        client_name: input.clientName || null,
        employee_id: input.employeeId,
        employee_name: input.employeeName || null,
        external_userid: input.externalUserid || null,
        room_id: input.roomId || null,
        session_type: sessionType,
        last_message_at: input.sentAt || null,
        message_count: 0,
        risk_count: 0,
      });
    } else {
      // 名称类信息以最新消息为准，但允许为空（不覆盖已有值）
      if (input.clientName) conversation.client_name = input.clientName;
      if (input.employeeName) conversation.employee_name = input.employeeName;
      if (input.externalUserid) conversation.external_userid = input.externalUserid;
      if (input.roomId) conversation.room_id = input.roomId;
      if (input.sentAt) {
        const last = conversation.last_message_at ? new Date(conversation.last_message_at).getTime() : 0;
        if (new Date(input.sentAt).getTime() >= last) {
          conversation.last_message_at = input.sentAt;
        }
      }
    }
    conversation.message_count = (conversation.message_count || 0) + 1;
    if (input.riskMessage) {
      conversation.risk_count = (conversation.risk_count || 0) + 1;
    }
    return this.conversationRepository.save(conversation);
  }


  /**
   * 历史数据回填：把尚未关联会话的存档消息重新聚合成会话
   * 模块上线前已存在的消息 conversation_id 为空，不处理会导致会话列表看不到历史记录
   */
  async rebuildFromArchives(orgId?: string): Promise<{ groups: number; linked: number }> {
    const groupQuery = this.chatArchiveRepository
      .createQueryBuilder('archive')
      .select('archive.organization_id', 'organization_id')
      .addSelect('archive.employee_id', 'employee_id')
      .addSelect('archive.client_id', 'client_id')
      .addSelect('archive.session_type', 'session_type')
      .addSelect('archive.room_id', 'room_id')
      .where('archive.deleted_at IS NULL')
      .andWhere('archive.conversation_id IS NULL')
      .groupBy('archive.organization_id')
      .addGroupBy('archive.employee_id')
      .addGroupBy('archive.client_id')
      .addGroupBy('archive.session_type')
      .addGroupBy('archive.room_id');
    if (orgId) {
      groupQuery.andWhere('archive.organization_id = :orgId', { orgId });
    }
    const groups = await groupQuery.getRawMany();

    let linked = 0;
    for (const group of groups) {
      // 群聊按 room_id 聚合成一个会话，单聊按员工+客户
      const isGroup = group.session_type === 'group' || !!group.room_id;
      const messages = await this.chatArchiveRepository.find({
        where: {
          organization_id: group.organization_id || IsNull(),
          employee_id: group.employee_id,
          client_id: group.client_id,
          conversation_id: IsNull(),
          deleted_at: IsNull(),
        } as any,
        order: { sent_at: 'ASC' },
      });
      if (!messages.length) {
        continue;
      }

      const conversationWhere: any = {
        organization_id: group.organization_id || IsNull(),
        employee_id: group.employee_id,
        client_id: group.client_id,
        session_type: isGroup ? 'group' : 'single',
      };
      let conversation = await this.conversationRepository.findOne({ where: conversationWhere });
      if (!conversation) {
        conversation = this.conversationRepository.create({
          organization_id: group.organization_id || null,
          client_id: group.client_id,
          client_name: null,
          employee_id: group.employee_id,
          employee_name: null,
          external_userid: null,
          room_id: isGroup ? group.room_id || group.client_id : null,
          session_type: isGroup ? 'group' : 'single',
          last_message_at: null,
          message_count: 0,
          risk_count: 0,
        });
      }

      // 用实际消息重算统计，避免历史回填出现累加错乱
      if (isGroup) {
        // 群聊没有单一客户，会话名取消息里带回的群名
        const groupName = messages.find((item) => item.group_name)?.group_name;
        if (groupName) conversation.client_name = groupName;
      } else {
        const receiveName = messages.find((item) => item.direction === 'receive' && item.sender_name)?.sender_name;
        const sendName = messages.find((item) => item.direction === 'send' && item.sender_name)?.sender_name;
        if (receiveName) conversation.client_name = receiveName;
        if (sendName) conversation.employee_name = sendName;
      }
      conversation.message_count = messages.length;
      conversation.risk_count = messages.filter(
        (item) => item.compliance_result && item.compliance_result !== 'pass',
      ).length;
      const lastMessage = messages[messages.length - 1];
      conversation.last_message_at = lastMessage.sent_at || lastMessage.archived_at || null;
      const saved = await this.conversationRepository.save(conversation);

      await this.chatArchiveRepository.update(
        { id: In(messages.map((item) => item.id)) },
        { conversation_id: saved.id },
      );
      linked += messages.length;
    }

    return { groups: groups.length, linked };
  }

  // 合规检出风险时累加会话风险条数
  async increaseRiskCount(conversationId: string): Promise<void> {
    if (!conversationId) return;
    await this.conversationRepository.increment({ id: conversationId }, 'risk_count', 1);
  }

  /**
   * 消息查询结果补姓名与群聊标识
   * 消息表只存 client_id / employee_id，姓名与群名在会话表上，按会话ID批量回填。
   */
  async fillArchiveNames(rows: any[]): Promise<void> {
    const conversationIds = [
      ...new Set(rows.map((item) => item?.conversation_id).filter((item) => !!item)),
    ] as string[];
    // 没有会话关联时仍要继续走身份映射兜底，不能直接返回
    const conversations = conversationIds.length
      ? await this.conversationRepository.find({
          where: { id: In(conversationIds) },
        })
      : [];
    const map = new Map(conversations.map((item) => [item.id, item]));
    for (const row of rows) {
      const conversation = map.get(row.conversation_id);
      if (!conversation) {
        continue;
      }
      row.client_name = conversation.client_name || row.client_name || '';
      row.employee_name = conversation.employee_name || row.employee_name || '';
      row.session_type = conversation.session_type || row.session_type || 'single';
      // 群聊的客户名就是群名，消息查询里统一用 group_name 展示
      row.group_name = row.group_name || (row.session_type === 'group' ? conversation.client_name : '');
    }

    // 会话缺失或姓名仍为空时，用身份映射兜底（历史消息可能挂在已不存在的会话上）
    const unresolved = rows.filter(
      (row) => row.organization_id && (!row.client_name || !row.employee_name),
    );
    if (!unresolved.length) {
      return;
    }
    const byOrg = new Map<string, any[]>();
    for (const row of unresolved) {
      const list = byOrg.get(row.organization_id) || [];
      list.push(row);
      byOrg.set(row.organization_id, list);
    }
    // 员工ID很可能就是本系统用户ID，先从用户表补姓名
    const employeeIds = [
      ...new Set(unresolved.map((row) => row.employee_id).filter((item) => !!item)),
    ] as string[];
    const userMap = new Map<string, string>();
    if (employeeIds.length) {
      const users = await this.userRepository.find({
        where: { id: In(employeeIds) },
        select: { id: true, real_name: true },
      });
      users.forEach((item) => userMap.set(item.id, item.real_name));
    }
    for (const row of unresolved) {
      if (!row.employee_name && userMap.has(row.employee_id)) {
        row.employee_name = userMap.get(row.employee_id);
      }
    }
    for (const [organizationId, list] of byOrg) {
      const { employees, clients } = await this.contactService.resolveNames(
        organizationId,
        list.map((item) => item.employee_id).filter(Boolean),
        list.map((item) => item.client_id).filter(Boolean),
      );
      for (const row of list) {
        if (!row.employee_name && employees.has(row.employee_id)) {
          row.employee_name = employees.get(row.employee_id);
        }
        if (!row.client_name && clients.has(row.client_id)) {
          row.client_name = clients.get(row.client_id);
        }
      }
    }
  }

  /**
   * 会话列表：组织隔离 + 销售本人限制 + 模糊搜索 + 分页
   */
  async list(
    user: any,
    params: {
      org_id?: string;
      client_name?: string;
      employee_name?: string;
      keyword?: string;
      session_type?: string;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<{ data: any[]; total: number }> {
    const scope = resolveChatArchiveScope(user, params.org_id);
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));

    const qb = this.conversationRepository.createQueryBuilder('conv');
    this.applyScope(qb, scope);
    if (params.client_name) {
      qb.andWhere('conv.client_name LIKE :clientName', { clientName: `%${params.client_name}%` });
    }
    if (params.employee_name) {
      qb.andWhere('conv.employee_name LIKE :employeeName', { employeeName: `%${params.employee_name}%` });
    }
    if (params.session_type) {
      qb.andWhere('conv.session_type = :sessionType', { sessionType: params.session_type });
    }
    if (params.keyword) {
      qb.andWhere(
        '(conv.client_name LIKE :keyword OR conv.employee_name LIKE :keyword OR conv.client_id LIKE :keyword OR conv.employee_id LIKE :keyword)',
        { keyword: `%${params.keyword}%` },
      );
    }
    qb.orderBy('conv.last_message_at', 'DESC').addOrderBy('conv.created_at', 'DESC');
    const total = await qb.getCount();
    qb.skip((page - 1) * limit).take(limit);
    const data = await qb.getMany();
    // 有时 employee_id 直接就是本系统用户ID，先从用户表取真实姓名
    await this.fillEmployeeNames(data);
    // 其余（企微 userid 形式）再用身份映射兜底，映射缺失时保留原值
    await this.fillContactNames(data);
    return { data, total };
  }

  // 按本系统用户表补员工姓名：会话里的 employee_id 可能就是 users.id
  private async fillEmployeeNames(rows: ChatConversation[]): Promise<void> {
    const missing = rows.filter((item) => !item.employee_name && item.employee_id);
    if (!missing.length) {
      return;
    }
    const ids = [...new Set(missing.map((item) => item.employee_id))];
    const users = await this.userRepository.find({
      where: { id: In(ids) },
      select: { id: true, real_name: true },
    });
    const nameMap = new Map(users.map((item) => [item.id, item.real_name]));
    for (const item of missing) {
      if (nameMap.has(item.employee_id)) {
        item.employee_name = nameMap.get(item.employee_id);
      }
    }
  }

  // 按组织批量补客户名与员工名，映射缺失时保留原值
  private async fillContactNames(rows: ChatConversation[]): Promise<void> {
    const groups = new Map<string, ChatConversation[]>();
    for (const row of rows) {
      if (!row.organization_id) {
        continue;
      }
      const list = groups.get(row.organization_id) || [];
      list.push(row);
      groups.set(row.organization_id, list);
    }
    for (const [organizationId, list] of groups) {
      const { employees, clients } = await this.contactService.resolveNames(
        organizationId,
        list.map((item) => item.employee_id).filter(Boolean),
        list.map((item) => item.client_id).filter(Boolean),
      );
      for (const item of list) {
        if (!item.employee_name && employees.has(item.employee_id)) {
          item.employee_name = employees.get(item.employee_id);
        }
        if (!item.client_name && clients.has(item.client_id)) {
          item.client_name = clients.get(item.client_id);
        }
      }
    }
  }

  /**
   * 会话详情（写查看详情审计）
   */
  async detail(user: any, id: string): Promise<ChatConversation> {
    const conversation = await this.getScopedConversation(user, id);
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'view_detail',
      resource_type: 'scrm_chat_conversation',
      resource_id: conversation.id,
      detail: JSON.stringify({
        organization_id: conversation.organization_id,
        client_id: conversation.client_id,
        employee_id: conversation.employee_id,
        message_count: conversation.message_count,
      }),
    });
    return conversation;
  }

  /**
   * 会话时间线：按 sent_at 升序分页，支持关键词/类型过滤
   */
  async messages(
    user: any,
    id: string,
    params: { keyword?: string; message_type?: string; page?: number; limit?: number } = {},
  ): Promise<{ data: any[]; total: number }> {
    const conversation = await this.getScopedConversation(user, id);
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(params.limit) || 50));

    const qb = this.chatArchiveRepository.createQueryBuilder('chat');
    qb.where('chat.conversation_id = :conversationId', { conversationId: conversation.id });
    qb.andWhere('chat.deleted_at IS NULL');
    if (params.keyword) {
      qb.andWhere('chat.content LIKE :keyword', { keyword: `%${params.keyword}%` });
    }
    if (params.message_type) {
      qb.andWhere('chat.message_type = :messageType', { messageType: params.message_type });
    }
    qb.orderBy('chat.sent_at', 'ASC').addOrderBy('chat.archived_at', 'ASC');
    const total = await qb.getCount();
    qb.skip((page - 1) * limit).take(limit);
    const data = await qb.getMany();
    return { data: data.map((item) => this.toSafeArchive(item)), total };
  }

  /**
   * 导出整段会话（写导出审计），返回文件名与文本内容
   */
  async exportConversation(
    user: any,
    id: string,
    format: string,
  ): Promise<{ filename: string; content: string; contentType: string }> {
    const conversation = await this.getScopedConversation(user, id);
    const messages = await this.chatArchiveRepository.find({
      where: { conversation_id: conversation.id },
      order: { sent_at: 'ASC', archived_at: 'ASC' },
    });
    const visibleMessages = messages.filter((item) => !item.deleted_at);
    const ext = format === 'txt' ? 'txt' : 'md';
    const content = ext === 'md'
      ? this.buildMarkdown(conversation, visibleMessages)
      : this.buildPlainText(conversation, visibleMessages);

    await this.auditService.logAction({
      user_id: user?.id,
      user_name: this.operatorName(user),
      action: 'export',
      resource_type: 'scrm_chat_conversation',
      resource_id: conversation.id,
      detail: JSON.stringify({
        organization_id: conversation.organization_id,
        format: ext,
        message_count: visibleMessages.length,
      }),
    });

    const safeName = `${conversation.client_name || conversation.client_id}-${conversation.employee_name || conversation.employee_id}`;
    return {
      filename: `chat-${safeName}-${Date.now()}.${ext}`,
      content,
      contentType: ext === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
    };
  }

  // 按访问范围取会话，越权抛 403
  private async getScopedConversation(user: any, id: string): Promise<ChatConversation> {
    const conversation = await this.conversationRepository.findOne({ where: { id } });
    if (!conversation) {
      throw new NotFoundException('会话不存在');
    }
    const scope = resolveChatArchiveScope(user);
    assertChatArchiveInScope(scope, conversation);
    return conversation;
  }

  // 组织/销售范围过滤
  private applyScope(qb: any, scope: ChatArchiveScope): void {
    if (scope.organizationId) {
      qb.andWhere('conv.organization_id = :organizationId', { organizationId: scope.organizationId });
    }
    if (scope.employeeId) {
      qb.andWhere('conv.employee_id = :employeeId', { employeeId: scope.employeeId });
    }
  }

  // 不向前端暴露真实文件路径，仅给出是否存在附件
  private toSafeArchive(archive: ChatArchive): any {
    const result = { ...archive, has_file: !!archive.file_path } as any;
    delete result.file_path;
    return result;
  }

  private buildMarkdown(conversation: ChatConversation, messages: ChatArchive[]): string {
    const lines: string[] = [];
    lines.push(`# 会话记录：${conversation.client_name || conversation.client_id} / ${conversation.employee_name || conversation.employee_id}`);
    lines.push('');
    lines.push(`- 客户：${conversation.client_name || conversation.client_id}`);
    lines.push(`- 员工：${conversation.employee_name || conversation.employee_id}`);
    lines.push(`- 消息条数：${messages.length}`);
    lines.push(`- 风险条数：${conversation.risk_count || 0}`);
    lines.push('');
    lines.push('---');
    lines.push('');
    for (const msg of messages) {
      const time = this.formatTime(msg.sent_at || msg.archived_at);
      const sender = msg.sender_name || (msg.direction === 'send'
        ? conversation.employee_name || conversation.employee_id
        : conversation.client_name || conversation.client_id);
      const body = msg.revoked
        ? '[已撤回]'
        : (msg.message_type === 'text'
          ? (msg.content || '[空消息]')
          : `[${msg.message_type}]${msg.file_path ? ' 附件见存档' : ''}${msg.content ? ` ${msg.content}` : ''}`);
      lines.push(`**${sender}** ${time}`);
      lines.push('');
      lines.push(body);
      lines.push('');
    }
    return lines.join('\n');
  }

  private buildPlainText(conversation: ChatConversation, messages: ChatArchive[]): string {
    const lines: string[] = [];
    lines.push(`会话记录：${conversation.client_name || conversation.client_id} / ${conversation.employee_name || conversation.employee_id}`);
    lines.push(`消息条数：${messages.length}  风险条数：${conversation.risk_count || 0}`);
    lines.push('----------------------------------------');
    for (const msg of messages) {
      const time = this.formatTime(msg.sent_at || msg.archived_at);
      const sender = msg.sender_name || (msg.direction === 'send'
        ? conversation.employee_name || conversation.employee_id
        : conversation.client_name || conversation.client_id);
      const body = msg.revoked
        ? '[已撤回]'
        : (msg.message_type === 'text'
          ? (msg.content || '[空消息]')
          : `[${msg.message_type}]${msg.content ? ` ${msg.content}` : ''}`);
      lines.push(`[${time}] ${sender}: ${body}`);
    }
    return lines.join('\n');
  }

  private formatTime(value: Date | string): string {
    if (!value) return '-';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '-';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  private operatorName(user: any): string {
    return user?.real_name || user?.name || user?.phone || '';
  }
}
