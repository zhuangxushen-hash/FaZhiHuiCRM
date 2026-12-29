import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { PublicOpinion } from '../../public-opinion/public-opinion.entity';
import { SENTIMENT_DISCLAIMER } from '../sentiment.constants';

/**
 * 疑似负面线索
 * 线索必须展示「非事实认定」声明；人工复核结果会锁定，后续采集不会覆盖。
 * 旧舆情模块的历史记录以只读方式并入列表（source=legacy）。
 */
@Injectable()
export class LeadService {
  constructor(
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(PublicOpinion)
    private readonly legacyRepository: Repository<PublicOpinion>,
  ) {}

  // 线索列表（新采集线索 + 旧模块历史记录）
  async list(
    user: any,
    params: {
      review_status?: string;
      risk_level?: string;
      ai_verdict?: string;
      platform?: string;
      keyword?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ): Promise<{ items: any[]; total: number; disclaimer: string }> {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    const query = this.leadRepository.createQueryBuilder('lead');
    if (user?.role !== 'super_admin') {
      query.andWhere('lead.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
    }
    if (params.review_status) {
      query.andWhere('lead.review_status = :reviewStatus', { reviewStatus: params.review_status });
    }
    if (params.risk_level) {
      query.andWhere('lead.risk_level = :riskLevel', { riskLevel: params.risk_level });
    }
    if (params.ai_verdict) {
      query.andWhere('lead.ai_verdict = :verdict', { verdict: params.ai_verdict });
    }
    query.orderBy('lead.created_at', 'DESC');
    query.skip((page - 1) * pageSize).take(pageSize);
    const [leads, total] = await query.getManyAndCount();

    const contentIds = leads.map((item) => item.content_id);
    const contents = contentIds.length
      ? await this.contentRepository.find({ where: { id: In(contentIds) } })
      : ([] as SentimentContent[]);
    const contentMap = new Map(contents.map((item) => [item.id, item]));

    const items = leads
      .map((lead) => {
        const content = contentMap.get(lead.content_id);
        if (!content) {
          return null;
        }
        if (params.platform && content.platform !== params.platform) {
          return null;
        }
        if (
          params.keyword &&
          !`${content.title || ''}${content.body || ''}`.includes(params.keyword)
        ) {
          return null;
        }
        return {
          id: lead.id,
          source: 'ai',
          review_status: lead.review_status,
          risk_level: lead.risk_level,
          ai_verdict: lead.ai_verdict,
          relevant: lead.relevant,
          evidence: lead.evidence,
          // 维度化标注：主体指向、内容类型、侵权类型、传播量级、情绪强度、处置建议
          dimensions: lead.dimensions || null,
          disclaimer: lead.disclaimer || SENTIMENT_DISCLAIMER,
          reviewed_at: lead.reviewed_at,
          created_at: lead.created_at,
          content: {
            id: content.id,
            platform: content.platform,
            title: content.title,
            body: content.body,
            author: content.author,
            url: content.url,
            cover_url: content.cover_url,
            publish_time: content.publish_time,
            source_keyword: content.source_keyword,
          },
        };
      })
      .filter((item) => item !== null);

    return { items, total, disclaimer: SENTIMENT_DISCLAIMER };
  }

  // 旧舆情模块历史记录（只读，供列表合并展示）
  async listLegacy(user: any, params: { page?: number; pageSize?: number } = {}) {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    const query = this.legacyRepository.createQueryBuilder('opinion');
    if (user?.role !== 'super_admin') {
      query.andWhere('opinion.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
    }
    query.orderBy('opinion.published_at', 'DESC');
    query.skip((page - 1) * pageSize).take(pageSize);
    const [rows, total] = await query.getManyAndCount();
    return {
      items: rows.map((row) => ({
        id: `legacy:${row.id}`,
        source: 'legacy',
        review_status: row.status === 'pending' ? 'pending' : 'dismissed',
        risk_level: row.sentiment === 'negative' ? 'medium' : 'none',
        ai_verdict: row.sentiment,
        relevant: true,
        evidence: '历史舆情记录，由旧版舆情模块手工维护',
        dimensions: null,
        disclaimer: SENTIMENT_DISCLAIMER,
        reviewed_at: row.handled_at,
        created_at: row.created_at,
        content: {
          id: row.id,
          platform: row.platform,
          title: row.title,
          body: row.content,
          author: '',
          url: row.url,
          cover_url: '',
          publish_time: row.published_at,
          source_keyword: row.keyword,
        },
      })),
      total,
    };
  }

  // 人工复核
  async review(
    id: string,
    user: any,
    data: { review_status: string; remark?: string },
  ): Promise<SentimentLead> {
    const lead = await this.leadRepository.findOne({ where: { id } });
    if (!lead) {
      throw new NotFoundException('线索不存在');
    }
    if (user?.role !== 'super_admin' && lead.organization_id !== user?.organization_id) {
      throw new NotFoundException('线索不存在');
    }
    if (!['confirmed', 'dismissed', 'pending'].includes(data.review_status)) {
      throw new NotFoundException('复核状态不合法');
    }
    lead.review_status = data.review_status;
    lead.reviewed_by = user?.id;
    lead.reviewed_at = new Date();
    return this.leadRepository.save(lead);
  }
}
