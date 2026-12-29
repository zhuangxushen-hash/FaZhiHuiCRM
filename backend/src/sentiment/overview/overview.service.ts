import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { SentimentRun } from '../entities/sentiment-run.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { SentimentProxy } from '../entities/sentiment-proxy.entity';
import { SentimentAiSetting } from '../entities/sentiment-ai-setting.entity';
import { SENTIMENT_REVIEW_STATUS, SENTIMENT_RUN_STATUS } from '../sentiment.constants';

/**
 * 总览统计
 * 汇总任务、运行、内容、线索的数量与近 N 天趋势，供总览看板展示。
 * 组织隔离与其它舆情模块保持一致：非超管只统计本组织数据。
 */
@Injectable()
export class OverviewService {
  constructor(
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    @InjectRepository(SentimentRun)
    private readonly runRepository: Repository<SentimentRun>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    @InjectRepository(SentimentProxy)
    private readonly proxyRepository: Repository<SentimentProxy>,
    @InjectRepository(SentimentAiSetting)
    private readonly aiSettingRepository: Repository<SentimentAiSetting>,
  ) {}

  // 汇总看板数据
  async summary(user: any, days = 7): Promise<Record<string, any>> {
    const rangeDays = Math.min(90, Math.max(1, Number(days) || 7));
    const since = new Date(Date.now() - rangeDays * 24 * 60 * 60 * 1000);
    const orgId = user?.organization_id;
    const isSuper = user?.role === 'super_admin';

    const taskQuery = this.taskRepository.createQueryBuilder('task');
    const runQuery = this.runRepository.createQueryBuilder('run');
    const contentQuery = this.contentRepository.createQueryBuilder('content');
    const leadQuery = this.leadRepository.createQueryBuilder('lead');
    if (!isSuper) {
      taskQuery.andWhere('task.organization_id = :orgId', { orgId });
      runQuery.andWhere('run.organization_id = :orgId', { orgId });
      contentQuery.andWhere('content.organization_id = :orgId', { orgId });
      leadQuery.andWhere('lead.organization_id = :orgId', { orgId });
    }

    const taskTotal = await taskQuery.getCount();
    const taskEnabled = await taskQuery.clone().andWhere('task.enabled = :enabled', { enabled: true }).getCount();

    const runTotal = await runQuery.getCount();
    const runRunning = await runQuery
      .clone()
      .andWhere('run.status = :status', { status: SENTIMENT_RUN_STATUS.RUNNING })
      .getCount();
    const runSuccess = await runQuery
      .clone()
      .andWhere('run.status = :status', { status: SENTIMENT_RUN_STATUS.SUCCESS })
      .getCount();
    const runFailed = await runQuery
      .clone()
      .andWhere('run.status IN (:...status)', {
        status: [SENTIMENT_RUN_STATUS.FAILED, SENTIMENT_RUN_STATUS.PARTIAL_FAILED],
      })
      .getCount();
    const runInRange = await runQuery.clone().andWhere('run.started_at >= :since', { since }).getCount();

    const contentTotal = await contentQuery.getCount();
    const contentNew = await contentQuery.clone().andWhere('content.created_at >= :since', { since }).getCount();
    const leadTotal = await leadQuery.getCount();
    const leadPending = await leadQuery
      .clone()
      .andWhere('lead.review_status = :status', { status: SENTIMENT_REVIEW_STATUS.PENDING })
      .getCount();
    const leadConfirmed = await leadQuery
      .clone()
      .andWhere('lead.review_status = :status', { status: SENTIMENT_REVIEW_STATUS.CONFIRMED })
      .getCount();
    // 风险口径：AI 判定与风险等级都记在线索上
    const leadNegative = await leadQuery
      .clone()
      .andWhere('lead.ai_verdict = :verdict', { verdict: 'negative' })
      .getCount();
    const leadHighRisk = await leadQuery
      .clone()
      .andWhere('lead.risk_level IN (:...levels)', { levels: ['high', 'medium'] })
      .getCount();

    // 平台分布
    const platformRows = await contentQuery
      .clone()
      .select('content.platform', 'platform')
      .addSelect('COUNT(1)', 'count')
      .groupBy('content.platform')
      .orderBy('count', 'DESC')
      .getRawMany();

    // 近 N 天每日新增内容量
    const trendRows = await contentQuery
      .clone()
      .select("strftime('%Y-%m-%d', content.created_at)", 'date')
      .addSelect('COUNT(1)', 'count')
      .andWhere('content.created_at >= :since', { since })
      .groupBy('date')
      .orderBy('date', 'ASC')
      .getRawMany();

    // 最近运行记录
    const recentRuns = await runQuery
      .clone()
      .leftJoin(SentimentTask, 'task', 'task.id = run.task_id')
      .select([
        'run.id AS id',
        'run.status AS status',
        'run.item_count AS item_count',
        'run.new_count AS new_count',
        'run.negative_count AS negative_count',
        'run.started_at AS started_at',
        'run.fail_reason AS fail_reason',
        'task.name AS task_name',
      ])
      .orderBy('run.created_at', 'DESC')
      .limit(5)
      .getRawMany();

    // 资源概览：账号与代理是平台共享资源，AI 接入按当前组织统计
    const accountTotal = await this.accountRepository.count();
    const accountValid = await this.accountRepository.count({ where: { status: 'valid' } });
    const proxyTotal = await this.proxyRepository.count();
    const proxyActive = await this.proxyRepository.count({ where: { status: 'active' } });
    const aiEnabled = orgId
      ? await this.aiSettingRepository.count({
          where: { organization_id: orgId, enabled: true },
        })
      : 0;

    return {
      days: rangeDays,
      tasks: { total: taskTotal, enabled: taskEnabled },
      resources: {
        accounts: { total: accountTotal, valid: accountValid },
        proxies: { total: proxyTotal, active: proxyActive },
        ai: { enabled: aiEnabled },
      },
      runs: {
        total: runTotal,
        running: runRunning,
        success: runSuccess,
        failed: runFailed,
        in_range: runInRange,
      },
      contents: {
        total: contentTotal,
        new_in_range: contentNew,
      },
      leads: {
        total: leadTotal,
        pending: leadPending,
        confirmed: leadConfirmed,
        negative: leadNegative,
        high_or_medium: leadHighRisk,
      },
      platform_distribution: platformRows.map((row) => ({
        platform: row.platform,
        count: Number(row.count),
      })),
      trend: trendRows.map((row) => ({ date: row.date, count: Number(row.count) })),
      recent_runs: recentRuns.map((row) => ({
        id: row.id,
        task_name: row.task_name,
        status: row.status,
        item_count: Number(row.item_count || 0),
        new_count: Number(row.new_count || 0),
        negative_count: Number(row.negative_count || 0),
        started_at: row.started_at,
        fail_reason: row.fail_reason,
      })),
    };
  }
}
