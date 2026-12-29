import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChatArchiveConfig } from './chat-archive-config.entity';
import { ChatArchiveSyncService } from './chat-archive-sync.service';
import {
  ARCHIVE_SECRET_KEY_MESSAGE,
  encryptArchiveSecret,
  isArchiveSecretKeyConfigured,
} from './chat-archive-secret.util';
import { UserRole } from '../types';

// 保存配置入参
export interface ChatArchiveConfigInput {
  org_id?: string;
  corp_id?: string;
  secret?: string;
  private_key?: string;
  sync_url?: string;
  enabled?: boolean;
  // QWProject 时间增量模式
  qw_base_url?: string;
  qw_username?: string;
  qw_password?: string;
}

@Injectable()
export class ChatArchiveConfigService {
  constructor(
    @InjectRepository(ChatArchiveConfig)
    private readonly configRepository: Repository<ChatArchiveConfig>,
    private readonly syncService: ChatArchiveSyncService,
  ) {}

  /**
   * 当前组织的会话存档配置（secret / 私钥只回传是否已配置）
   */
  async getConfig(user: any, orgIdInput?: string): Promise<any> {
    const organizationId = this.resolveOrgId(user, orgIdInput);
    const config = await this.configRepository.findOne({ where: { organization_id: organizationId } });
    return this.toView(organizationId, config);
  }

  /**
   * 保存配置：密文字段有值才更新
   */
  async saveConfig(user: any, input: ChatArchiveConfigInput): Promise<any> {
    const organizationId = this.resolveOrgId(user, input?.org_id);
    // 未配置环境变量密钥时直接拒绝保存，避免用默认密钥静默加密
    if (!isArchiveSecretKeyConfigured()) {
      throw new BadRequestException(ARCHIVE_SECRET_KEY_MESSAGE);
    }

    let config = await this.configRepository.findOne({ where: { organization_id: organizationId } });
    if (!config) {
      config = this.configRepository.create({ organization_id: organizationId, enabled: false });
    }
    if (input?.corp_id !== undefined) config.corp_id = input.corp_id;
    if (input?.sync_url !== undefined) config.sync_url = input.sync_url;
    if (input?.enabled !== undefined) config.enabled = !!input.enabled;
    if (input?.qw_base_url !== undefined) config.qw_base_url = input.qw_base_url.trim() || null;
    if (input?.qw_username !== undefined) config.qw_username = input.qw_username.trim() || null;
    if (input?.secret) config.secret_encrypted = encryptArchiveSecret(input.secret);
    if (input?.private_key) config.private_key_encrypted = encryptArchiveSecret(input.private_key);
    if (input?.qw_password) config.qw_password_encrypted = encryptArchiveSecret(input.qw_password);

    const saved = await this.configRepository.save(config);
    return this.toView(organizationId, saved);
  }

  /**
   * 立即触发一次同步，失败信息原样抛出
   * 配置了 QWProject 接口时走时间增量，否则走原有同步地址拉取
   */
  async testSync(user: any, orgIdInput?: string): Promise<any> {
    const organizationId = this.resolveOrgId(user, orgIdInput);
    const config = await this.configRepository.findOne({
      where: { organization_id: organizationId },
    });
    const result = config?.qw_base_url
      ? await this.syncService.syncFromQwProject(organizationId, user)
      : await this.syncService.sync(organizationId, user);
    return { ...result, config: await this.getConfig(user, organizationId) };
  }

  // 解析配置归属组织：非超管强制本人组织，超管需显式指定
  private resolveOrgId(user: any, orgIdInput?: string): string {
    if (!user?.id) {
      throw new BadRequestException('未登录');
    }
    if (user.role === UserRole.SUPER_ADMIN) {
      if (!orgIdInput) {
        throw new BadRequestException('请指定组织');
      }
      return orgIdInput;
    }
    if (!user.organization_id) {
      throw new ForbiddenException('当前账号未归属组织，无法配置会话存档');
    }
    return user.organization_id;
  }

  // 脱敏输出：只给是否已配置
  private toView(organizationId: string, config: ChatArchiveConfig | null): any {
    if (!config) {
      return {
        id: null,
        organization_id: organizationId,
        corp_id: '',
        sync_url: '',
        qw_base_url: '',
        qw_username: '',
        enabled: false,
        has_secret: false,
        has_private_key: false,
        has_qw_password: false,
        last_seq: 0,
        last_sync_time: null,
        last_msg_id: null,
        last_sync_at: null,
        last_sync_status: null,
        last_sync_error: null,
        created_at: null,
        updated_at: null,
      };
    }
    return {
      id: config.id,
      organization_id: config.organization_id,
      corp_id: config.corp_id || '',
      sync_url: config.sync_url || '',
      qw_base_url: config.qw_base_url || '',
      qw_username: config.qw_username || '',
      enabled: !!config.enabled,
      has_secret: !!config.secret_encrypted,
      has_private_key: !!config.private_key_encrypted,
      has_qw_password: !!config.qw_password_encrypted,
      last_seq: Number(config.last_seq || 0),
      last_sync_time: config.last_sync_time,
      last_msg_id: config.last_msg_id,
      last_sync_at: config.last_sync_at,
      last_sync_status: config.last_sync_status,
      last_sync_error: config.last_sync_error,
      created_at: config.created_at,
      updated_at: config.updated_at,
    };
  }
}
