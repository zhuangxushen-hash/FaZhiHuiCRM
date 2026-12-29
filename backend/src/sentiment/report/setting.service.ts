import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentSetting } from '../entities/sentiment-setting.entity';
import { encryptSecret } from '../utils/sentiment-crypto.util';

/**
 * 舆情邮件设置服务
 * 一个组织一条设置；SMTP 密码只落密文（AES-256-GCM），接口不回传明文。
 * 组织取值规则与线索模块一致：以登录用户身上的 organization_id 为准。
 */
@Injectable()
export class SettingService {
  constructor(
    @InjectRepository(SentimentSetting)
    private readonly settingRepository: Repository<SentimentSetting>,
  ) {}

  // 安全视图：密码只返回是否已配置
  private toSafeView(setting: SentimentSetting | null): Record<string, any> {
    if (!setting) {
      return {
        organization_id: '',
        smtp_host: '',
        smtp_port: 465,
        smtp_secure: true,
        smtp_user: '',
        sender_name: '',
        report_emails: [],
        enabled: false,
        smtp_password_set: false,
      };
    }
    return {
      organization_id: setting.organization_id,
      smtp_host: setting.smtp_host || '',
      smtp_port: setting.smtp_port || 465,
      smtp_secure: !!setting.smtp_secure,
      smtp_user: setting.smtp_user || '',
      sender_name: setting.sender_name || '',
      report_emails: setting.report_emails || [],
      enabled: !!setting.enabled,
      smtp_password_set: !!setting.smtp_password_encrypted,
      updated_at: setting.updated_at,
    };
  }

  // 当前组织邮件设置
  async get(user: any): Promise<Record<string, any>> {
    const organizationId = user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    const setting = await this.settingRepository.findOne({
      where: { organization_id: organizationId },
    });
    return this.toSafeView(setting);
  }

  // 保存邮件设置
  async save(user: any, payload: Record<string, any>): Promise<Record<string, any>> {
    const organizationId = user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    if (payload.enabled && !payload.smtp_host) {
      throw new BadRequestException('启用邮件外发前请先填写 SMTP 主机');
    }
    if (payload.enabled && !payload.smtp_user) {
      throw new BadRequestException('启用邮件外发前请先填写 SMTP 账号');
    }

    let setting = await this.settingRepository.findOne({
      where: { organization_id: organizationId },
    });
    if (!setting) {
      setting = this.settingRepository.create({ organization_id: organizationId });
    }
    if (payload.smtp_host !== undefined) {
      setting.smtp_host = String(payload.smtp_host || '').trim();
    }
    if (payload.smtp_port !== undefined) {
      const port = Number(payload.smtp_port);
      if (Number.isNaN(port) || port <= 0 || port > 65535) {
        throw new BadRequestException('SMTP 端口不合法');
      }
      setting.smtp_port = port;
    }
    if (payload.smtp_secure !== undefined) {
      setting.smtp_secure = !!payload.smtp_secure;
    }
    if (payload.smtp_user !== undefined) {
      setting.smtp_user = String(payload.smtp_user || '').trim();
    }
    // 密码有值才更新，避免前端留空覆盖已保存的密文
    if (payload.smtp_password) {
      setting.smtp_password_encrypted = encryptSecret(String(payload.smtp_password));
    }
    if (payload.sender_name !== undefined) {
      setting.sender_name = String(payload.sender_name || '').trim();
    }
    if (payload.report_emails !== undefined) {
      const emails = Array.isArray(payload.report_emails) ? payload.report_emails : [];
      setting.report_emails = emails
        .map((item: string) => String(item || '').trim())
        .filter((item: string) => !!item);
    }
    if (payload.enabled !== undefined) {
      setting.enabled = !!payload.enabled;
    }
    const saved = await this.settingRepository.save(setting);
    return this.toSafeView(saved);
  }
}
