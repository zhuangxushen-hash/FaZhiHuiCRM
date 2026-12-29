import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentAiSetting } from '../entities/sentiment-ai-setting.entity';
import { decryptSecret, encryptSecret } from '../utils/sentiment-crypto.util';

// AI 接入选参
export interface AiSettingPayload {
  name?: string;
  provider?: string;
  base_url?: string;
  model?: string;
  api_key?: string;
  temperature?: number;
  enabled?: boolean;
  is_default?: boolean;
}

/**
 * AI 接入配置服务
 * 1. 每个组织可维护多套接入，同组织只有一套默认接入；
 * 2. 密钥加密存储，接口只返回掩码；
 * 3. 提供连接测试，测试成功后写入状态；
 * 4. 任务可指定接入，未指定时使用默认接入，都没有则由调用方回落到环境变量默认模型。
 */
@Injectable()
export class AiSettingService {
  private readonly logger = new Logger(AiSettingService.name);

  constructor(
    @InjectRepository(SentimentAiSetting)
    private readonly settingRepository: Repository<SentimentAiSetting>,
  ) {}

  // 接入列表：默认接入优先，其次按更新时间倒序
  async list(organizationId: string): Promise<Record<string, any>[]> {
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    const rows = await this.settingRepository.find({
      where: { organization_id: organizationId },
      order: { is_default: 'DESC', updated_at: 'DESC' },
    });
    return rows.map((row) => this.toView(row));
  }

  // 新增接入
  async create(
    organizationId: string,
    payload: AiSettingPayload,
  ): Promise<Record<string, any>> {
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    const name = String(payload.name || '').trim();
    if (!name) {
      throw new BadRequestException('请填写接入名称');
    }
    const existingCount = await this.settingRepository.count({
      where: { organization_id: organizationId },
    });
    // 第一套接入自动成为默认，后续由运营手动指定
    const isDefault = payload.is_default === true || existingCount === 0;
    if (isDefault) {
      await this.clearDefault(organizationId);
    }
    const saved = await this.settingRepository.save(
      this.settingRepository.create({
        organization_id: organizationId,
        name,
        provider: payload.provider || 'openai',
        base_url: String(payload.base_url || '').trim() || null,
        model: String(payload.model || '').trim() || null,
        api_key_encrypted: payload.api_key ? encryptSecret(payload.api_key.trim()) : null,
        temperature: payload.temperature ?? 0.1,
        enabled: payload.enabled !== false,
        is_default: isDefault,
        last_test_status: 'untested',
      }),
    );
    return this.toView(saved);
  }

  // 修改接入：密钥留空表示不修改
  async update(
    id: string,
    organizationId: string,
    payload: AiSettingPayload,
  ): Promise<Record<string, any>> {
    const setting = await this.getById(id, organizationId);
    if (payload.name !== undefined) {
      const name = String(payload.name || '').trim();
      if (!name) {
        throw new BadRequestException('请填写接入名称');
      }
      setting.name = name;
    }
    if (payload.provider !== undefined) {
      setting.provider = payload.provider;
    }
    if (payload.base_url !== undefined) {
      setting.base_url = String(payload.base_url || '').trim() || null;
    }
    if (payload.model !== undefined) {
      setting.model = String(payload.model || '').trim() || null;
    }
    if (payload.api_key !== undefined && payload.api_key.trim()) {
      setting.api_key_encrypted = encryptSecret(payload.api_key.trim());
      setting.last_test_status = 'untested';
      setting.last_test_error = null;
    }
    if (payload.temperature !== undefined) {
      setting.temperature = payload.temperature;
    }
    if (payload.enabled !== undefined) {
      setting.enabled = payload.enabled;
    }
    if (payload.is_default === true) {
      await this.clearDefault(organizationId);
      setting.is_default = true;
    } else if (payload.is_default === false) {
      setting.is_default = false;
    }
    const saved = await this.settingRepository.save(setting);
    return this.toView(saved);
  }

  // 删除接入；删掉默认接入时把最近更新的一套提升为默认
  async remove(id: string, organizationId: string): Promise<{ success: boolean }> {
    const setting = await this.getById(id, organizationId);
    await this.settingRepository.delete(setting.id);
    if (setting.is_default) {
      const next = await this.settingRepository.findOne({
        where: { organization_id: organizationId },
        order: { updated_at: 'DESC' },
      });
      if (next) {
        next.is_default = true;
        await this.settingRepository.save(next);
      }
    }
    return { success: true };
  }

  // 设为默认接入
  async setDefault(id: string, organizationId: string): Promise<Record<string, any>> {
    const setting = await this.getById(id, organizationId);
    await this.clearDefault(organizationId);
    setting.is_default = true;
    const saved = await this.settingRepository.save(setting);
    return this.toView(saved);
  }

  // 测试连接：向指定接入的模型发一条最小请求
  async test(id: string, organizationId: string): Promise<Record<string, any>> {
    const setting = await this.getById(id, organizationId);
    if (!setting.base_url || !setting.api_key_encrypted || !setting.model) {
      throw new BadRequestException('请先填写接口地址、模型和密钥');
    }
    const apiKey = decryptSecret(setting.api_key_encrypted);
    try {
      const response = await fetch(`${setting.base_url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: setting.model,
          messages: [{ role: 'user', content: '回复 OK' }],
          max_tokens: 16,
        }),
        signal: AbortSignal.timeout(30000),
      });
      const payload: any = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error?.message || `接口返回 HTTP ${response.status}`);
      }
      const reply = payload?.choices?.[0]?.message?.content || '';
      setting.last_test_status = 'success';
      setting.last_test_at = new Date();
      setting.last_test_error = null;
      await this.settingRepository.save(setting);
      return { status: 'success', reply: String(reply).slice(0, 100) };
    } catch (error) {
      const message = (error as Error).message;
      this.logger.warn(`AI 接入测试失败：${message}`);
      setting.last_test_status = 'failed';
      setting.last_test_at = new Date();
      setting.last_test_error = message;
      await this.settingRepository.save(setting);
      return { status: 'failed', message };
    }
  }

  // 供 AI 初筛使用：优先取任务指定的接入，未指定时取默认接入
  async resolveForScreening(
    organizationId: string,
    settingId?: string,
  ): Promise<{ baseUrl: string; apiKey: string; model: string; temperature: number } | null> {
    if (!organizationId) {
      return null;
    }
    let setting: SentimentAiSetting | null = null;
    if (settingId) {
      setting = await this.settingRepository.findOne({
        where: { id: settingId, organization_id: organizationId },
      });
    } else {
      setting = await this.settingRepository.findOne({
        where: { organization_id: organizationId, is_default: true },
      });
      if (!setting) {
        setting = await this.settingRepository.findOne({
          where: { organization_id: organizationId, enabled: true },
          order: { updated_at: 'DESC' },
        });
      }
    }
    if (!setting || !setting.enabled || !setting.base_url || !setting.model || !setting.api_key_encrypted) {
      return null;
    }
    return {
      baseUrl: setting.base_url.replace(/\/$/, ''),
      apiKey: decryptSecret(setting.api_key_encrypted),
      model: setting.model,
      temperature: setting.temperature ?? 0.1,
    };
  }

  // 接入详情（含组织校验）
  async getById(id: string, organizationId: string): Promise<SentimentAiSetting> {
    const setting = await this.settingRepository.findOne({ where: { id } });
    if (!setting || setting.organization_id !== organizationId) {
      throw new NotFoundException('AI 接入不存在');
    }
    return setting;
  }

  // 取消同组织其他接入的默认标记
  private async clearDefault(organizationId: string): Promise<void> {
    await this.settingRepository.update(
      { organization_id: organizationId, is_default: true },
      { is_default: false },
    );
  }

  // 密钥掩码：只保留末 4 位
  private maskApiKey(encrypted: string): string {
    if (!encrypted) {
      return '';
    }
    try {
      const plain = decryptSecret(encrypted);
      return plain.length <= 8 ? '已配置' : `末 4 位 ${plain.slice(-4)}`;
    } catch {
      return '已配置';
    }
  }

  // 安全视图：密钥只给掩码
  private toView(setting: SentimentAiSetting): Record<string, any> {
    return {
      id: setting.id,
      organization_id: setting.organization_id,
      name: setting.name,
      provider: setting.provider,
      base_url: setting.base_url,
      model: setting.model,
      has_api_key: !!setting.api_key_encrypted,
      api_key_hint: this.maskApiKey(setting.api_key_encrypted),
      temperature: setting.temperature,
      enabled: setting.enabled,
      is_default: setting.is_default,
      last_test_status: setting.last_test_status,
      last_test_at: setting.last_test_at,
      last_test_error: setting.last_test_error,
    };
  }
}
