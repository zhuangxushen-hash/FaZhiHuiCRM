import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ScrmContact } from './contact.entity';
import { ChatConversation } from '../chat-conversation.entity';
import { AuditService } from '../../audit/audit.service';
import { resolveChatArchiveScope } from '../chat-archive-access.util';

// 手工绑定入参
export interface ContactPayload {
  contact_type: 'employee' | 'client';
  wecom_id: string;
  name: string;
  linked_user_id?: string;
  linked_client_id?: string;
  remark?: string;
  org_id?: string;
}

// 批量导入的行结构
export interface ContactImportRow {
  contact_type?: string;
  wecom_id?: string;
  name?: string;
}

/**
 * 企微身份映射服务
 * 1. 维护「企微ID → 姓名」对照，支持手工绑定、批量导入、后续通讯录同步；
 * 2. 会话列表与详情展示时按映射补姓名，映射缺失时回退展示原始ID；
 * 3. 提供历史回填，把已有会话的姓名一次性补齐。
 */
@Injectable()
export class ContactService {
  constructor(
    @InjectRepository(ScrmContact)
    private readonly contactRepository: Repository<ScrmContact>,
    @InjectRepository(ChatConversation)
    private readonly conversationRepository: Repository<ChatConversation>,
    private readonly auditService: AuditService,
  ) {}

  // 映射列表：按组织隔离，可按类型与关键词筛选
  async list(
    user: any,
    params: { org_id?: string; contact_type?: string; keyword?: string } = {},
  ): Promise<ScrmContact[]> {
    const scope = resolveChatArchiveScope(user, params.org_id);
    const query = this.contactRepository.createQueryBuilder('contact');
    if (scope.organizationId) {
      query.andWhere('contact.organization_id = :organizationId', {
        organizationId: scope.organizationId,
      });
    }
    if (params.contact_type) {
      query.andWhere('contact.contact_type = :contactType', {
        contactType: params.contact_type,
      });
    }
    if (params.keyword) {
      query.andWhere('(contact.name LIKE :keyword OR contact.wecom_id LIKE :keyword)', {
        keyword: `%${params.keyword}%`,
      });
    }
    query.orderBy('contact.updated_at', 'DESC');
    return query.take(200).getMany();
  }

  // 手工绑定或更新一条映射（同组织同类型同企微ID视为一条）
  async upsert(user: any, payload: ContactPayload): Promise<ScrmContact> {
    const wecomId = String(payload.wecom_id || '').trim();
    const name = String(payload.name || '').trim();
    if (!wecomId) {
      throw new BadRequestException('请填写企微ID');
    }
    if (!name) {
      throw new BadRequestException('请填写姓名');
    }
    if (payload.contact_type !== 'employee' && payload.contact_type !== 'client') {
      throw new BadRequestException('请选择联系人类型');
    }
    const scope = resolveChatArchiveScope(user, payload.org_id);
    if (!scope.organizationId) {
      throw new BadRequestException('请指定组织');
    }

    let contact = await this.contactRepository.findOne({
      where: {
        organization_id: scope.organizationId,
        contact_type: payload.contact_type,
        wecom_id: wecomId,
      },
    });
    if (contact) {
      contact.name = name;
      contact.source = 'manual';
      if (payload.linked_user_id !== undefined) {
        contact.linked_user_id = payload.linked_user_id || null;
      }
      if (payload.linked_client_id !== undefined) {
        contact.linked_client_id = payload.linked_client_id || null;
      }
      if (payload.remark !== undefined) {
        contact.remark = payload.remark || null;
      }
    } else {
      contact = this.contactRepository.create({
        organization_id: scope.organizationId,
        contact_type: payload.contact_type,
        wecom_id: wecomId,
        name,
        source: 'manual',
        linked_user_id: payload.linked_user_id || null,
        linked_client_id: payload.linked_client_id || null,
        remark: payload.remark || null,
      });
    }
    const saved = await this.contactRepository.save(contact);
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: user?.real_name || user?.phone,
      action: 'bind_contact',
      resource_type: 'scrm_contact',
      resource_id: saved.id,
      detail: JSON.stringify({
        organization_id: saved.organization_id,
        contact_type: saved.contact_type,
        wecom_id: saved.wecom_id,
        name: saved.name,
      }),
    });
    return saved;
  }

  // 删除映射
  async remove(user: any, id: string): Promise<{ success: boolean }> {
    const contact = await this.contactRepository.findOne({ where: { id } });
    if (!contact) {
      throw new BadRequestException('映射不存在');
    }
    const scope = resolveChatArchiveScope(user);
    if (scope.organizationId && contact.organization_id !== scope.organizationId) {
      throw new BadRequestException('无权操作该映射');
    }
    await this.contactRepository.delete(id);
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: user?.real_name || user?.phone,
      action: 'unbind_contact',
      resource_type: 'scrm_contact',
      resource_id: id,
      detail: JSON.stringify({
        organization_id: contact.organization_id,
        wecom_id: contact.wecom_id,
      }),
    });
    return { success: true };
  }

  // 批量导入：逐行校验后入库，返回成功与失败明细
  async importBatch(
    user: any,
    rows: ContactImportRow[],
    orgId?: string,
  ): Promise<{ imported: number; skipped: number; errors: string[] }> {
    const scope = resolveChatArchiveScope(user, orgId);
    if (!scope.organizationId) {
      throw new BadRequestException('请指定组织');
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new BadRequestException('导入内容为空');
    }
    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];
    for (const [index, row] of rows.entries()) {
      const wecomId = String(row.wecom_id || '').trim();
      const name = String(row.name || '').trim();
      const type = String(row.contact_type || '').trim();
      if (!wecomId || !name || (type !== 'employee' && type !== 'client')) {
        skipped += 1;
        errors.push(`第 ${index + 1} 行缺少企微ID、姓名或类型不合法`);
        continue;
      }
      const existing = await this.contactRepository.findOne({
        where: {
          organization_id: scope.organizationId,
          contact_type: type,
          wecom_id: wecomId,
        },
      });
      if (existing) {
        existing.name = name;
        existing.source = 'import';
        await this.contactRepository.save(existing);
      } else {
        await this.contactRepository.save(
          this.contactRepository.create({
            organization_id: scope.organizationId,
            contact_type: type,
            wecom_id: wecomId,
            name,
            source: 'import',
          }),
        );
      }
      imported += 1;
    }
    await this.auditService.logAction({
      user_id: user?.id,
      user_name: user?.real_name || user?.phone,
      action: 'import_contacts',
      resource_type: 'scrm_contact',
      resource_id: scope.organizationId,
      detail: JSON.stringify({ imported, skipped }),
    });
    return { imported, skipped, errors };
  }

  // 按组织把映射姓名回填到会话表，历史会话一次性补齐
  async backfillConversations(
    user: any,
    orgId?: string,
  ): Promise<{ employees: number; clients: number }> {
    const scope = resolveChatArchiveScope(user, orgId);
    const organizationId = scope.organizationId;
    if (!organizationId) {
      throw new BadRequestException('请指定组织');
    }
    // 先统计可回填的会话数，SQLite 的 UPDATE 不返回影响行数
    const employeeCount = await this.conversationRepository.query(
      `SELECT COUNT(*) AS total FROM scrm_chat_conversations conv
         JOIN scrm_contacts contact
           ON contact.organization_id = conv.organization_id
          AND contact.contact_type = 'employee'
          AND contact.wecom_id = conv.employee_id
        WHERE conv.organization_id = ?`,
      [organizationId],
    );
    const clientCount = await this.conversationRepository.query(
      `SELECT COUNT(*) AS total FROM scrm_chat_conversations conv
         JOIN scrm_contacts contact
           ON contact.organization_id = conv.organization_id
          AND contact.contact_type = 'client'
          AND contact.wecom_id = conv.client_id
        WHERE conv.organization_id = ?`,
      [organizationId],
    );
    // 员工姓名回填
    await this.conversationRepository.query(
      `UPDATE scrm_chat_conversations
         SET employee_name = (
           SELECT contact.name FROM scrm_contacts contact
            WHERE contact.organization_id = ?
              AND contact.contact_type = 'employee'
              AND contact.wecom_id = scrm_chat_conversations.employee_id
         )
       WHERE organization_id = ?
         AND EXISTS (
           SELECT 1 FROM scrm_contacts contact
            WHERE contact.organization_id = ?
              AND contact.contact_type = 'employee'
              AND contact.wecom_id = scrm_chat_conversations.employee_id
         )`,
      [organizationId, organizationId, organizationId],
    );
    // 客户姓名回填
    await this.conversationRepository.query(
      `UPDATE scrm_chat_conversations
         SET client_name = (
           SELECT contact.name FROM scrm_contacts contact
            WHERE contact.organization_id = ?
              AND contact.contact_type = 'client'
              AND contact.wecom_id = scrm_chat_conversations.client_id
         )
       WHERE organization_id = ?
         AND EXISTS (
           SELECT 1 FROM scrm_contacts contact
            WHERE contact.organization_id = ?
              AND contact.contact_type = 'client'
              AND contact.wecom_id = scrm_chat_conversations.client_id
         )`,
      [organizationId, organizationId, organizationId],
    );
    return {
      employees: Number(employeeCount?.[0]?.total || 0),
      clients: Number(clientCount?.[0]?.total || 0),
    };
  }

  // 查询一批企微ID对应的姓名，供会话列表即时补齐
  async resolveNames(
    organizationId: string,
    employeeIds: string[],
    clientIds: string[],
  ): Promise<{ employees: Map<string, string>; clients: Map<string, string> }> {
    const employees = new Map<string, string>();
    const clients = new Map<string, string>();
    if (!organizationId) {
      return { employees, clients };
    }
    if (employeeIds.length) {
      const rows = await this.contactRepository.find({
        where: {
          organization_id: organizationId,
          contact_type: 'employee',
          wecom_id: In(employeeIds),
        },
      });
      rows.forEach((row) => employees.set(row.wecom_id, row.name));
    }
    if (clientIds.length) {
      const rows = await this.contactRepository.find({
        where: {
          organization_id: organizationId,
          contact_type: 'client',
          wecom_id: In(clientIds),
        },
      });
      rows.forEach((row) => clients.set(row.wecom_id, row.name));
    }
    return { employees, clients };
  }
}
