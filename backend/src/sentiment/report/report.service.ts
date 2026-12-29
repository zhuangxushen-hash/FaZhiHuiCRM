import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SentimentReport } from '../entities/sentiment-report.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { Organization } from '../../user/organization.entity';
import { User } from '../../user/user.entity';
import { LlmService } from '../../ai/llm.service';
import {
  SENTIMENT_DISCLAIMER,
  SENTIMENT_PLATFORM_LABELS,
} from '../sentiment.constants';
import { ReportSummary } from './report.export';

// 生成报告入参
export interface GenerateReportParams {
  organizationId: string;
  taskId?: string;
  periodStart: Date;
  periodEnd: Date;
  user?: any;
}

// AI 结论展示名
const VERDICT_LABELS: Record<string, string> = {
  negative: '疑似负面',
  neutral: '中性',
  positive: '正面',
  uncertain: '无法判断',
};

// 风险等级展示名
const RISK_LABELS: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低',
  none: '无',
};

// 同作者聚集判定窗口（天）与最少条数
const AUTHOR_WINDOW_DAYS = 7;
const AUTHOR_WINDOW_MIN_COUNT = 3;

// 数据库时间格式：YYYY-MM-DD HH:mm:ss（与 TypeORM 写入 sqlite 的格式一致，可直接字符串比较）
function toSqlDateTime(date: Date): string {
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// 展示用时间
function toDateText(value: Date | null | undefined): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 内容的时间口径：优先发布时间，其次采集时间，最后入库时间
const CONTENT_TIME_EXPR = 'COALESCE(content.publish_time, content.collected_at, content.created_at)';

/**
 * 舆情报告生成
 * 报告完全基于已采集内容与其线索结论产出，AI 只做风险研判，不做事实认定。
 * 组织隔离与线索模块保持一致：非超管只能访问本组织报告，超管可看全部。
 */
@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);

  constructor(
    @InjectRepository(SentimentReport)
    private readonly reportRepository: Repository<SentimentReport>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly llmService: LlmService,
  ) {}

  // 生成报告
  async generate(params: GenerateReportParams): Promise<SentimentReport> {
    const { organizationId, taskId, user } = params;
    if (!organizationId) {
      throw new BadRequestException('无法确定报告所属组织');
    }
    const periodStart = new Date(params.periodStart);
    const periodEnd = new Date(params.periodEnd);
    if (Number.isNaN(periodStart.getTime()) || Number.isNaN(periodEnd.getTime())) {
      throw new BadRequestException('统计时间范围不合法');
    }
    if (periodStart.getTime() > periodEnd.getTime()) {
      throw new BadRequestException('统计开始时间不能晚于结束时间');
    }

    const task = taskId ? await this.taskRepository.findOne({ where: { id: taskId } }) : null;
    if (taskId && !task) {
      throw new NotFoundException('舆情任务不存在');
    }
    if (task && task.organization_id !== organizationId) {
      throw new NotFoundException('舆情任务不属于当前组织');
    }

    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
    });
    const subjectName = task?.law_firm_name || organization?.name || '本组织';

    const contents = await this.loadContents({ organizationId, taskId, periodStart, periodEnd });
    const leads = await this.loadLeads({ organizationId, taskId, periodStart, periodEnd });
    const taskCount = await this.countTasks({ organizationId, taskId, periodStart, periodEnd });

    const contentMap = new Map(contents.map((item) => [item.id, item]));
    const leadMap = new Map(leads.map((item) => [item.content_id, item]));

    const overview = this.buildOverview({ contents, leads, taskCount, periodStart, periodEnd });
    const riskItems = this.buildRiskItems(leads, contentMap);
    const clusters = this.buildClusters(contents);
    const aiSummary = await this.buildAiSummary({ subjectName, overview, riskItems, clusters });

    const title = `${subjectName} 舆情报告（${toDateText(periodStart)} 至 ${toDateText(periodEnd)}）`;
    const summaryJson: ReportSummary = {
      overview,
      riskItems,
      clusters,
      aiSummary,
      disclaimer: SENTIMENT_DISCLAIMER,
    };

    const report = this.reportRepository.create({
      organization_id: organizationId,
      task_id: taskId || null,
      period_start: periodStart,
      period_end: periodEnd,
      title,
      summary_json: summaryJson as unknown as Record<string, any>,
      content_ids: contents.map((item) => item.id),
      created_by: user?.id || null,
    });
    return this.reportRepository.save(report);
  }

  // 报告列表
  async list(
    user: any,
    params: { page?: number; pageSize?: number; task_id?: string } = {},
  ): Promise<{ items: any[]; total: number }> {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    const query = this.reportRepository.createQueryBuilder('report');
    if (user?.role !== 'super_admin') {
      query.andWhere('report.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
    }
    if (params.task_id) {
      query.andWhere('report.task_id = :taskId', { taskId: params.task_id });
    }
    query.orderBy('report.created_at', 'DESC');
    query.skip((page - 1) * pageSize).take(pageSize);
    const [rows, total] = await query.getManyAndCount();

    const creatorIds = Array.from(
      new Set(rows.map((item) => item.created_by).filter((item) => !!item) as string[]),
    );
    const creators = creatorIds.length
      ? await this.userRepository.find({ where: { id: In(creatorIds) } })
      : ([] as User[]);
    const creatorMap = new Map(creators.map((item) => [item.id, item.real_name || item.phone]));

    const items = rows.map((item) => {
      const summary = (item.summary_json || {}) as Partial<ReportSummary>;
      return {
        id: item.id,
        organization_id: item.organization_id,
        task_id: item.task_id,
        title: item.title,
        period_start: item.period_start,
        period_end: item.period_end,
        created_by: item.created_by,
        created_by_name: item.created_by ? creatorMap.get(item.created_by) || '-' : '-',
        created_at: item.created_at,
        overview: summary.overview || null,
      };
    });
    return { items, total };
  }

  // 报告详情
  async detail(id: string, user: any): Promise<SentimentReport> {
    const report = await this.reportRepository.findOne({ where: { id } });
    if (!report) {
      throw new NotFoundException('舆情报告不存在');
    }
    if (user?.role !== 'super_admin' && report.organization_id !== user?.organization_id) {
      throw new NotFoundException('舆情报告不存在');
    }
    return report;
  }

  // 下载用：按 ID 取报告并校验组织权限
  async getForExport(id: string, user: any): Promise<SentimentReport> {
    return this.detail(id, user);
  }

  // 取组织名称，用于邮件主题
  async resolveOrganizationName(organizationId: string): Promise<string> {
    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
    });
    return organization?.name || '本组织';
  }

  // 统计区间内的采集内容
  private async loadContents(params: {
    organizationId: string;
    taskId?: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<SentimentContent[]> {
    const query = this.contentRepository.createQueryBuilder('content');
    query.where('content.organization_id = :organizationId', {
      organizationId: params.organizationId,
    });
    query.andWhere(`${CONTENT_TIME_EXPR} >= :periodStart`, {
      periodStart: toSqlDateTime(params.periodStart),
    });
    query.andWhere(`${CONTENT_TIME_EXPR} <= :periodEnd`, {
      periodEnd: toSqlDateTime(params.periodEnd),
    });
    if (params.taskId) {
      query.andWhere(
        'content.run_id IN (SELECT run.id FROM sentiment_run run WHERE run.task_id = :taskId)',
        { taskId: params.taskId },
      );
    }
    query.orderBy(`${CONTENT_TIME_EXPR}`, 'DESC');
    return query.getMany();
  }

  // 统计区间内的线索结论（与内容按时间口径对齐）
  private async loadLeads(params: {
    organizationId: string;
    taskId?: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<SentimentLead[]> {
    const query = this.leadRepository.createQueryBuilder('lead');
    query.innerJoin(SentimentContent, 'content', 'content.id = lead.content_id');
    query.where('lead.organization_id = :organizationId', {
      organizationId: params.organizationId,
    });
    query.andWhere(`${CONTENT_TIME_EXPR} >= :periodStart`, {
      periodStart: toSqlDateTime(params.periodStart),
    });
    query.andWhere(`${CONTENT_TIME_EXPR} <= :periodEnd`, {
      periodEnd: toSqlDateTime(params.periodEnd),
    });
    if (params.taskId) {
      query.andWhere(
        'content.run_id IN (SELECT run.id FROM sentiment_run run WHERE run.task_id = :taskId)',
        { taskId: params.taskId },
      );
    }
    return query.getMany();
  }

  // 涉及任务数：内容通过运行记录关联任务
  private async countTasks(params: {
    organizationId: string;
    taskId?: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<number> {
    const rows = await this.contentRepository.query(
      `SELECT COUNT(DISTINCT run.task_id) AS cnt
       FROM sentiment_content content
       INNER JOIN sentiment_run run ON run.id = content.run_id
       WHERE content.organization_id = ?
         AND ${CONTENT_TIME_EXPR} >= ?
         AND ${CONTENT_TIME_EXPR} <= ?
         ${params.taskId ? 'AND run.task_id = ?' : ''}`,
      params.taskId
        ? [
            params.organizationId,
            toSqlDateTime(params.periodStart),
            toSqlDateTime(params.periodEnd),
            params.taskId,
          ]
        : [
            params.organizationId,
            toSqlDateTime(params.periodStart),
            toSqlDateTime(params.periodEnd),
          ],
    );
    return Number(rows?.[0]?.cnt || 0);
  }

  // 概览
  private buildOverview(params: {
    contents: SentimentContent[];
    leads: SentimentLead[];
    taskCount: number;
    periodStart: Date;
    periodEnd: Date;
  }): ReportSummary['overview'] {
    const { contents, leads, taskCount, periodStart, periodEnd } = params;
    const platformCounter = new Map<string, number>();
    contents.forEach((item) => {
      const key = item.platform || 'other';
      platformCounter.set(key, (platformCounter.get(key) || 0) + 1);
    });
    const platformDistribution = Array.from(platformCounter.entries())
      .map(([key, count]) => ({
        key,
        label: SENTIMENT_PLATFORM_LABELS[key] || key,
        count,
      }))
      .sort((a, b) => b.count - a.count);

    // 本期新增入库：入库时间落在统计区间内
    const startTime = periodStart.getTime();
    const endTime = periodEnd.getTime();
    const newCount = contents.filter((item) => {
      if (!item.created_at) return false;
      const time = new Date(item.created_at).getTime();
      return time >= startTime && time <= endTime;
    }).length;

    const negativeCount = leads.filter((item) => item.ai_verdict === 'negative').length;
    const midHighRiskCount = leads.filter(
      (item) => item.risk_level === 'high' || item.risk_level === 'medium',
    ).length;

    return {
      total: contents.length,
      newCount,
      negativeCount,
      midHighRiskCount,
      taskCount,
      platformDistribution,
    };
  }

  // 中高风险管理明细
  private buildRiskItems(
    leads: SentimentLead[],
    contentMap: Map<string, SentimentContent>,
  ): ReportSummary['riskItems'] {
    const riskLeads = leads
      .filter((item) => item.risk_level === 'high' || item.risk_level === 'medium')
      .filter((item) => contentMap.has(item.content_id))
      .sort((a, b) => {
        const weightA = a.risk_level === 'high' ? 0 : 1;
        const weightB = b.risk_level === 'high' ? 0 : 1;
        if (weightA !== weightB) return weightA - weightB;
        const timeA = new Date(contentMap.get(a.content_id)?.publish_time || 0).getTime();
        const timeB = new Date(contentMap.get(b.content_id)?.publish_time || 0).getTime();
        return timeB - timeA;
      });

    return riskLeads.map((lead) => {
      const content = contentMap.get(lead.content_id) as SentimentContent;
      return {
        contentId: content.id,
        platform: content.platform,
        platformLabel: SENTIMENT_PLATFORM_LABELS[content.platform] || content.platform,
        publishTime: content.publish_time ? toDateText(content.publish_time) : '-',
        title: content.title || '',
        author: content.author || '',
        url: content.url || '',
        verdictLabel: VERDICT_LABELS[lead.ai_verdict] || '无法判断',
        riskLevel: lead.risk_level,
        riskLabel: RISK_LABELS[lead.risk_level] || lead.risk_level,
      };
    });
  }

  // 重复与聚集
  private buildClusters(contents: SentimentContent[]): ReportSummary['clusters'] {
    const duplicates: ReportSummary['clusters']['duplicates'] = [];
    const reportedIds = new Set<string>();

    // 相同去重键（内容指纹）聚簇
    const hashGroups = new Map<string, SentimentContent[]>();
    contents.forEach((item) => {
      if (!item.dedupe_key) return;
      const group = hashGroups.get(item.dedupe_key) || [];
      group.push(item);
      hashGroups.set(item.dedupe_key, group);
    });
    hashGroups.forEach((group, key) => {
      if (group.length <= 1) return;
      group.forEach((item) => reportedIds.add(item.id));
      const representative = group[0];
      duplicates.push({
        type: '相同内容指纹',
        key,
        platform: representative.platform,
        platformLabel: SENTIMENT_PLATFORM_LABELS[representative.platform] || representative.platform,
        count: group.length,
        title: representative.title || '',
        url: representative.url || '',
      });
    });

    // 相同链接聚簇（已按指纹聚簇的不重复统计）
    const urlGroups = new Map<string, SentimentContent[]>();
    contents.forEach((item) => {
      if (!item.url) return;
      const group = urlGroups.get(item.url) || [];
      group.push(item);
      urlGroups.set(item.url, group);
    });
    urlGroups.forEach((group, key) => {
      if (group.length <= 1) return;
      if (group.every((item) => reportedIds.has(item.id))) return;
      group.forEach((item) => reportedIds.add(item.id));
      const representative = group[0];
      duplicates.push({
        type: '相同链接',
        key,
        platform: representative.platform,
        platformLabel: SENTIMENT_PLATFORM_LABELS[representative.platform] || representative.platform,
        count: group.length,
        title: representative.title || '',
        url: representative.url || '',
      });
    });

    // 同作者 7 天内出现 3 条及以上
    const authorGroups = new Map<string, SentimentContent[]>();
    contents.forEach((item) => {
      if (!item.author) return;
      const group = authorGroups.get(item.author) || [];
      group.push(item);
      authorGroups.set(item.author, group);
    });
    const authors: ReportSummary['clusters']['authors'] = [];
    const windowMs = AUTHOR_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    authorGroups.forEach((group, author) => {
      const sorted = group
        .map((item) => ({
          item,
          time: new Date(item.publish_time || item.collected_at || item.created_at).getTime(),
        }))
        .filter((entry) => !Number.isNaN(entry.time))
        .sort((a, b) => a.time - b.time);
      let best = { count: 0, start: 0, end: 0 };
      for (let index = 0; index < sorted.length; index += 1) {
        let end = index;
        while (end + 1 < sorted.length && sorted[end + 1].time - sorted[index].time <= windowMs) {
          end += 1;
        }
        const count = end - index + 1;
        if (count > best.count) {
          best = { count, start: sorted[index].time, end: sorted[end].time };
        }
      }
      if (best.count < AUTHOR_WINDOW_MIN_COUNT) return;
      const platforms = Array.from(new Set(group.map((item) => item.platform)))
        .map((item) => SENTIMENT_PLATFORM_LABELS[item] || item)
        .join('、');
      authors.push({
        author,
        platforms,
        count: best.count,
        firstTime: toDateText(new Date(best.start)),
        lastTime: toDateText(new Date(best.end)),
      });
    });
    authors.sort((a, b) => b.count - a.count);

    return { duplicates, authors };
  }

  // AI 研判摘要：失败时如实提示人工研判，不伪造结论
  private async buildAiSummary(params: {
    subjectName: string;
    overview: ReportSummary['overview'];
    riskItems: ReportSummary['riskItems'];
    clusters: ReportSummary['clusters'];
  }): Promise<string> {
    const { subjectName, overview, riskItems, clusters } = params;
    const topRisks = riskItems.slice(0, 10).map((item, index) => {
      return `${index + 1}. [${item.riskLabel}] ${item.platformLabel} ${item.publishTime} ${item.title || '（无标题）'}（AI 结论：${item.verdictLabel}）`;
    });
    const platformText = overview.platformDistribution.length
      ? overview.platformDistribution.map((item) => `${item.label} ${item.count} 条`).join('、')
      : '无';

    const prompt = [
      `监控主体：${subjectName}`,
      `采集内容总数：${overview.total} 条，本期新增入库：${overview.newCount} 条`,
      `疑似负面：${overview.negativeCount} 条，中高风险：${overview.midHighRiskCount} 条，涉及任务数：${overview.taskCount}`,
      `平台分布：${platformText}`,
      `重复内容聚簇：${clusters.duplicates.length} 处，同作者聚集：${clusters.authors.length} 个账号`,
      topRisks.length ? `中高风险内容（最多 10 条）：\n${topRisks.join('\n')}` : '本期无中高风险内容',
    ].join('\n');

    try {
      const text = await this.llmService.chat(
        [
          {
            role: 'system',
            content:
              '你是法律行业舆情分析助手。只做风险研判，不做事实认定：不得判断内容真假、不得对当事人作定性、不得给出对外发布口径。语言为中文，不使用表情符号。',
          },
          {
            role: 'user',
            content: `以下是某个律所在统计区间内的舆情概况与中高风险清单，请输出 200-300 字中文研判摘要：概括整体态势、指出主要风险点与平台分布特征、给出内部处置建议（先做人工复核、再决定是否对外沟通）。\n\n${prompt}`,
          },
        ],
        { temperature: 0.3 },
      );
      const trimmed = (text || '').trim();
      if (!trimmed) {
        return 'AI 摘要生成失败，请人工研判';
      }
      return trimmed;
    } catch (error) {
      this.logger.error(`报告 AI 摘要生成失败：${(error as Error).message}`);
      return 'AI 摘要生成失败，请人工研判';
    }
  }
}
