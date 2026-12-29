import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentAiRule } from '../entities/sentiment-ai-rule.entity';
import { AiScreeningService } from './ai-screening.service';

/**
 * AI 评估规则维护（按组织一条）
 * 组织管理员只能维护自己组织的规则。
 */
@Injectable()
export class AiRuleService {
  constructor(
    @InjectRepository(SentimentAiRule)
    private readonly ruleRepository: Repository<SentimentAiRule>,
    private readonly aiScreeningService: AiScreeningService,
  ) {}

  // 查询规则，未配置时返回默认提示词供前端展示
  async get(organizationId: string): Promise<Record<string, any>> {
    const rule = await this.ruleRepository.findOne({ where: { organization_id: organizationId } });
    if (!rule) {
      return {
        organization_id: organizationId,
        relevance_prompt: '',
        negative_prompt: '',
        risk_prompt: '',
        enabled: true,
        is_default: true,
      };
    }
    return rule;
  }

  // 保存规则（有则更新，无则新建）
  async save(
    organizationId: string,
    data: {
      relevance_prompt?: string;
      negative_prompt?: string;
      risk_prompt?: string;
      enabled?: boolean;
    },
  ): Promise<SentimentAiRule> {
    const existing = await this.ruleRepository.findOne({
      where: { organization_id: organizationId },
    });
    if (!existing) {
      const created = this.ruleRepository.create({
        organization_id: organizationId,
        relevance_prompt: data.relevance_prompt || '',
        negative_prompt: data.negative_prompt || '',
        risk_prompt: data.risk_prompt || '',
        enabled: data.enabled !== false,
      });
      return this.ruleRepository.save(created);
    }
    if (data.relevance_prompt !== undefined) {
      existing.relevance_prompt = data.relevance_prompt;
    }
    if (data.negative_prompt !== undefined) {
      existing.negative_prompt = data.negative_prompt;
    }
    if (data.risk_prompt !== undefined) {
      existing.risk_prompt = data.risk_prompt;
    }
    if (data.enabled !== undefined) {
      existing.enabled = data.enabled;
    }
    return this.ruleRepository.save(existing);
  }

  // 提供给调度与测试使用的规则读取
  async findRule(organizationId: string): Promise<SentimentAiRule | null> {
    return this.aiScreeningService.findRule(organizationId);
  }
}
