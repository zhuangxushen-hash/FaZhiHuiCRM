import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { SentimentRun } from '../entities/sentiment-run.entity';
import { SentimentRunLog } from '../entities/sentiment-run-log.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { ProviderRegistry } from '../crawler-provider/provider.registry';
import { DouyinApiSourceService } from '../crawler-provider/douyin-api-source.service';
import {
  CrawlError,
  CrawlerProvider,
  NormalizedContent,
  TaskInput,
} from '../crawler-provider/crawler-provider.interface';
import { AccountService } from '../account-proxy/account.service';
import { ProxyService } from '../account-proxy/proxy.service';
import { CrawlConcurrencyService } from './crawl-concurrency.service';
import { ProviderRateLimitService } from './provider-rate-limit.service';
import { AccountGuardService, RestrictedCode } from './account-guard.service';
import { AiScreeningService, ScreeningResult } from '../ai-screening/ai-screening.service';
import { OcrService } from '../utils/ocr.util';
import { ComplaintDocumentService } from '../complaint/complaint-document.service';
import {
  SENTIMENT_DISCLAIMER,
  SENTIMENT_RUN_STATUS,
} from '../sentiment.constants';

/**
 * 采集运行执行器
 * 流程：选账号 → 取引擎 → 逐条采集 → 去重入库 → AI 初筛 → 生成线索 → 更新运行统计。
 * 同一任务同一时间只允许一个运行，避免重复采集与账号争用。
 */
@Injectable()
export class SentimentRunnerService {
  private readonly logger = new Logger(SentimentRunnerService.name);
  // 运行中的停止标记，key 为运行ID
  private readonly stopFlags = new Map<string, boolean>();
  // 运行中的停止信号：用户点击停止时触发，采集器、排队等待与大模型请求据此立即中断
  private readonly runAborts = new Map<string, AbortController>();

  constructor(
    @InjectRepository(SentimentRun)
    private readonly runRepository: Repository<SentimentRun>,
    @InjectRepository(SentimentRunLog)
    private readonly runLogRepository: Repository<SentimentRunLog>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    private readonly accountService: AccountService,
    private readonly proxyService: ProxyService,
    private readonly concurrency: CrawlConcurrencyService,
    private readonly providerRegistry: ProviderRegistry,
    // 抖音 API 备源：浏览器主源被风控时自动接管
    private readonly douyinApiSource: DouyinApiSourceService,
    // 风控：Profile 级滑动窗口限流，避免单账号跑太猛触发平台风控
    private readonly rateLimit: ProviderRateLimitService,
    // 风控：连续触发风控自动冷却 + 指数退避，保护账号不被封
    private readonly accountGuard: AccountGuardService,
    private readonly aiScreeningService: AiScreeningService,
    private readonly ocrService: OcrService,
    private readonly complaintDocumentService: ComplaintDocumentService,
  ) {}

  // 发起一次运行
  async start(task: SentimentTask, triggerType: 'manual' | 'scheduled'): Promise<SentimentRun> {
    const activeRun = await this.runRepository.findOne({
      where: {
        task_id: task.id,
        status: In([SENTIMENT_RUN_STATUS.PENDING, SENTIMENT_RUN_STATUS.RUNNING]),
      },
    });
    if (activeRun) {
      throw new BadRequestException('该任务正在运行中，请等待本次运行结束');
    }
    const run = await this.runRepository.save(
      this.runRepository.create({
        task_id: task.id,
        organization_id: task.organization_id,
        status: SENTIMENT_RUN_STATUS.PENDING,
        trigger_type: triggerType,
        provider_id: task.provider_id,
        progress: 0,
      }),
    );
    // 后台执行，接口立即返回运行ID供前端轮询
    void this.execute(run.id, task);
    return run;
  }

  // 停止运行
  async stop(runId: string, organizationId: string): Promise<SentimentRun> {
    const run = await this.runRepository.findOne({ where: { id: runId } });
    if (!run || run.organization_id !== organizationId) {
      throw new BadRequestException('运行记录不存在');
    }
    // 已结束的运行不再处理，避免重复停止或残留标记
    if (
      run.status !== SENTIMENT_RUN_STATUS.PENDING &&
      run.status !== SENTIMENT_RUN_STATUS.RUNNING
    ) {
      return run;
    }
    this.stopFlags.set(runId, true);
    // 触发停止信号：中断页面操作、排队等待与大模型请求
    this.runAborts.get(runId)?.abort();
    await this.appendLog(runId, 'warn', '收到停止指令，正在结束本次采集');
    // 立即把状态改为已停止，避免列表一直显示运行中
    const finishedAt = new Date();
    await this.runRepository.update(runId, {
      status: SENTIMENT_RUN_STATUS.STOPPED,
      finished_at: finishedAt,
      duration_ms: run.started_at
        ? finishedAt.getTime() - new Date(run.started_at).getTime()
        : 0,
    });
    return (await this.runRepository.findOne({ where: { id: runId } })) || run;
  }

  // 是否已收到停止指令
  private isStopped(runId: string): boolean {
    return this.stopFlags.get(runId) === true;
  }

  // 关键环节检查停止指令：已停止则抛出取消错误，由 execute 统一走停止收尾
  private throwIfStopped(runId: string): void {
    if (this.isStopped(runId)) {
      throw new CrawlError('CANCELLED', '任务已被用户停止');
    }
  }

  // 等待指定毫秒，用户点击停止时立即结束等待
  private async waitWithStop(runId: string, ms: number): Promise<void> {
    const signal = this.runAborts.get(runId)?.signal;
    if (!signal) {
      await new Promise((res) => setTimeout(res, ms));
      return;
    }
    if (signal.aborted) {
      return;
    }
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        resolve();
      };
      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // 运行结束后清理停止标记与信号，避免内存堆积
  private cleanupRun(runId: string): void {
    this.stopFlags.delete(runId);
    this.runAborts.delete(runId);
  }

  // 执行采集主流程（含账号自动重试）
  private async execute(runId: string, task: SentimentTask): Promise<void> {
    const startedAt = new Date();
    // 本次运行的中断控制器，用户点击停止时触发
    this.runAborts.set(runId, new AbortController());
    try {
      await this.runRepository.update(runId, {
        status: SENTIMENT_RUN_STATUS.RUNNING,
        started_at: startedAt,
      });
      await this.appendLog(runId, 'info', `任务「${task.name}」开始运行`);

      const platform = (task.platforms || [])[0];
      let providerId = task.provider_id;
      let itemCount = 0;
      let newCount = 0;
      let negativeCount = 0;
      let highRiskCount = 0;
      let processedCount = 0;
      let filteredCount = 0;
      let skippedCount = 0;
      let accountRef: SentimentAccount | null = null;
      // 大模型熔断状态：首次调用失败后本次运行不再调用模型，后续内容直接标记待人工复核
      const aiState = { failed: false };

      // 风控类错误集合：这些错误意味着当前账号短时间不能再用，应尝试切备用账号
      const restrictedCodes = new Set(['ACCOUNT_RESTRICTED', 'VERIFICATION_REQUIRED', 'LOGIN_EXPIRED']);
      const attemptedAccountIds = new Set<string>();
      const maxAccountSwitches = 2;
      let lastError: { code: string; message: string } | null = null;
      const currentStats = () => ({
        itemCount, newCount, negativeCount, highRiskCount,
        processedCount, filteredCount, skippedCount,
        startedAt,
      });

      // 启动后立刻被停止的情况：直接按停止收尾，不再进入采集
      if (this.isStopped(runId)) {
        await this.finalizeStoppedRun(runId, currentStats());
        return;
      }

      // 外层循环：尝试账号切换，最多 maxAccountSwitches + 1 次
      for (let switchCount = 0; switchCount <= maxAccountSwitches; switchCount++) {
        if (this.isStopped(runId)) {
          await this.finalizeStoppedRun(runId, currentStats());
          return;
        }
        const provider = this.providerRegistry.findForPlatform(platform)[0] ||
          this.providerRegistry.get(providerId);

        // 1. 选账号（排除已尝试过的）
        const account = await this.accountService.resolveUsableAccount(
          platform,
          switchCount === 0 ? task.account_id : undefined,
          [...attemptedAccountIds],
        );
        if (!account) {
          await this.finalizeFailedRun(runId, {
            itemCount, newCount, negativeCount, highRiskCount,
            processedCount, filteredCount, skippedCount,
            startedAt,
            message: lastError?.message || '没有可用的采集账号，请先在账号资源中完成登录并检测为有效',
          });
          return;
        }

        // 2. 进程内守卫冷却检查（兜一层数据库 resolveUsableAccount 未覆盖到的快速冷却）
        const guardStatus = this.accountGuard.isCoolingDown(account.profile_key);
        if (guardStatus.cooling) {
          const minutes = Math.round(guardStatus.remainingMs / 60_000);
          await this.appendLog(
            runId, 'warn',
            `账号 ${account.name} 处于进程内冷却（还需 ${minutes} 分钟）`,
          );
          attemptedAccountIds.add(account.id);
          continue;
        }

        accountRef = account;
        attemptedAccountIds.add(account.id);
        await this.runRepository.update(runId, { account_id: account.id });
        await this.appendLog(runId, 'info', `使用采集账号：${account.name}${switchCount > 0 ? `（第 ${switchCount + 1} 次自动切换）` : ''}`);

        // 3. 单次尝试：闸门 + 登录预检 + 采集循环
        try {
          const result = await this.attemptOnce({
            runId, task, provider, platform, account, startedAt,
            providerId, itemCount, newCount, negativeCount, highRiskCount,
            processedCount, filteredCount, skippedCount,
            aiState,
          });

          // attemptOnce 正常返回表示成功跑通
          itemCount = result.itemCount;
          newCount = result.newCount;
          negativeCount = result.negativeCount;
          highRiskCount = result.highRiskCount;
          processedCount = result.processedCount;
          filteredCount = result.filteredCount;
          skippedCount = result.skippedCount;

          // 成功 → 清零风控计数
          this.accountGuard.markSuccess(account.profile_key);

          // 收尾
          const stopped = this.stopFlags.get(runId) === true;
          const finishedAt = new Date();
          await this.runRepository.update(runId, {
            status: stopped ? SENTIMENT_RUN_STATUS.STOPPED : SENTIMENT_RUN_STATUS.SUCCESS,
            finished_at: finishedAt,
            duration_ms: finishedAt.getTime() - startedAt.getTime(),
            progress: 100,
            item_count: itemCount,
            new_count: newCount,
            negative_count: negativeCount,
            high_risk_count: highRiskCount,
          });
          await this.appendLog(runId, 'info', stopped
            ? `运行已停止，采集 ${processedCount} 条，保留 ${itemCount} 条，过滤噪音 ${filteredCount} 条，已入库跳过 ${skippedCount} 条，新增 ${newCount} 条`
            : `运行完成，采集 ${processedCount} 条，保留 ${itemCount} 条，过滤噪音 ${filteredCount} 条，已入库跳过 ${skippedCount} 条，新增 ${newCount} 条，疑似负面 ${negativeCount} 条`);
          return; // 成功结束
        } catch (error) {
          const normalized = provider.normalizeError(error);
          // 收到停止指令导致的中断：直接按停止收尾，不再记风控、不切备用账号
          if (this.isStopped(runId) || normalized.code === 'CANCELLED') {
            await this.finalizeStoppedRun(runId, currentStats());
            return;
          }
          // 登记风控计数
          lastError = { code: normalized.code, message: normalized.message };
          this.logger.error(`运行 ${runId} 尝试 ${switchCount + 1} 失败：${normalized.code} ${normalized.message}`);

          if (accountRef) {
            const isRestrictedCode = restrictedCodes.has(normalized.code);
            const guardCode = this.mapToGuardCode(normalized.code);
            if (guardCode) {
              this.accountGuard.markRestricted(accountRef.profile_key, guardCode);
            }
            // 只有明确的平台风控才写数据库冷却（网络抖动/超时不持久化）
            if (isRestrictedCode && normalized.code === 'ACCOUNT_RESTRICTED') {
              await this.accountService
                .markRestricted(accountRef.id, normalized.message)
                .catch(() => null);
            }
          }

          // 风控类错误且还有切换机会 → 下一轮 attempt 自动换号
          if (restrictedCodes.has(normalized.code) && switchCount < maxAccountSwitches) {
            await this.appendLog(
              runId, 'warn',
              `账号触发风控（${normalized.code}），尝试切换备用账号继续采集`,
            );
            continue;
          }

          // 非风控类错误 或 已尝试所有账号 → 最终失败
          await this.finalizeFailedRun(runId, {
            itemCount, newCount, negativeCount, highRiskCount,
            processedCount, filteredCount, skippedCount,
            startedAt,
            message: normalized.message,
          });
          return;
        }
      }
    } finally {
      this.cleanupRun(runId);
    }
  }

  // 统一的停止收尾：更新运行状态为已停止 + 写日志
  private async finalizeStoppedRun(
    runId: string,
    stats: {
      itemCount: number; newCount: number; negativeCount: number; highRiskCount: number;
      processedCount: number; filteredCount: number; skippedCount: number;
      startedAt: Date;
    },
  ): Promise<void> {
    const finishedAt = new Date();
    await this.runRepository.update(runId, {
      status: SENTIMENT_RUN_STATUS.STOPPED,
      finished_at: finishedAt,
      duration_ms: finishedAt.getTime() - stats.startedAt.getTime(),
      item_count: stats.itemCount,
      new_count: stats.newCount,
      negative_count: stats.negativeCount,
      high_risk_count: stats.highRiskCount,
    });
    await this.appendLog(runId, 'info',
      `运行已停止，采集 ${stats.processedCount} 条，保留 ${stats.itemCount} 条，过滤噪音 ${stats.filteredCount} 条，已入库跳过 ${stats.skippedCount} 条，新增 ${stats.newCount} 条`);
  }

  // 把 ProviderErrorCode 映射到 AccountGuardService 需要的 RestrictedCode
  private mapToGuardCode(code: string): RestrictedCode | null {
    if (code === 'VERIFICATION_REQUIRED' || code === 'ACCOUNT_RESTRICTED' || code === 'LOGIN_EXPIRED') {
      return code as RestrictedCode;
    }
    return null;
  }

  // 统一的失败收尾：更新运行状态 + 写日志
  private async finalizeFailedRun(
    runId: string,
    stats: {
      itemCount: number; newCount: number; negativeCount: number; highRiskCount: number;
      processedCount: number; filteredCount: number; skippedCount: number;
      startedAt: Date; message: string;
    },
  ): Promise<void> {
    const finishedAt = new Date();
    await this.runRepository.update(runId, {
      status: SENTIMENT_RUN_STATUS.FAILED,
      finished_at: finishedAt,
      duration_ms: finishedAt.getTime() - stats.startedAt.getTime(),
      item_count: stats.itemCount,
      new_count: stats.newCount,
      negative_count: stats.negativeCount,
      high_risk_count: stats.highRiskCount,
      fail_reason: stats.message,
    });
    await this.appendLog(runId, 'error', `运行失败：${stats.message}`);
  }

  /**
   * 单次尝试：闸门 → 登录预检 → 采集循环 → 去重入库 → AI 初筛
   * 成功跑通后返回统计值；任何错误直接抛出，由外层 execute 处理
   */
  private async attemptOnce(params: {
    runId: string;
    task: SentimentTask;
    provider: CrawlerProvider;
    platform: string;
    account: SentimentAccount;
    startedAt: Date;
    providerId: string;
    itemCount: number; newCount: number; negativeCount: number; highRiskCount: number;
    processedCount: number; filteredCount: number; skippedCount: number;
    aiState: { failed: boolean };
  }): Promise<{
    itemCount: number; newCount: number; negativeCount: number; highRiskCount: number;
    processedCount: number; filteredCount: number; skippedCount: number;
  }> {
    const { runId, task, provider, platform, account, providerId, aiState } = params;
    let { itemCount, newCount, negativeCount, highRiskCount, processedCount, filteredCount, skippedCount } = params;
    const signal = this.runAborts.get(runId)?.signal;

    // 并发闸门：先等代理名额再占账号，避免账号被占用后干等代理出口
    let releaseAccount: () => void = () => undefined;
    let releaseProxy: () => void = () => undefined;
    try {
      this.throwIfStopped(runId);
      const gateProxyId = account.proxy_id || task.proxy_id;
      if (gateProxyId) {
        const limit = await this.proxyService.getMaxConcurrency(gateProxyId);
        const gate = await this.concurrency.acquireProxy(gateProxyId, limit, signal);
        releaseProxy = gate.release;
        if (gate.waited) {
          await this.appendLog(runId, 'info', `代理出口并发已达上限（${limit}），本次采集排队等待后开始`);
        }
      }
      releaseAccount = await this.concurrency.acquireAccount(account.profile_key, signal);
      this.throwIfStopped(runId);

      // 账号绑定固定代理优先走账号出口，避免同一账号 IP 漂移
      const accountProxy = account.proxy_id
        ? await this.proxyService.resolveForPlaywright(account.proxy_id)
        : null;
      const proxyBinding = accountProxy || (await this.proxyService.resolveForPlaywright(task.proxy_id));
      if (account.proxy_id) {
        await this.appendLog(runId, accountProxy ? 'info' : 'warn',
          accountProxy ? `使用账号固定代理：${accountProxy.server}` : '账号绑定的固定代理不可用，本次改用任务代理或直连');
      } else if (task.proxy_id) {
        await this.appendLog(runId, proxyBinding ? 'info' : 'warn',
          proxyBinding ? `使用采集代理：${proxyBinding.server}` : '任务绑定的代理不可用，本次改为直连采集');
      }
      this.throwIfStopped(runId);

      // 登录态预检：出口网络被平台风控拦截时直接失败，换代理即可
      const loginState = await provider.checkLogin(account.profile_key);
      this.throwIfStopped(runId);
      if (loginState === 'restricted') {
        await this.accountService.markRestricted(account.id, '当前网络被平台风控拦截，请切换网络出口或为账号配置代理');
        throw new CrawlError('ACCOUNT_RESTRICTED', '当前网络被平台风控拦截，请切换网络出口或为账号配置代理后重试');
      }
      if (loginState !== 'valid') {
        const savedCookie = await this.accountService.resolveCookie(account);
        if (!savedCookie) {
          throw new CrawlError('LOGIN_EXPIRED', '采集账号登录态已失效，请重新扫码登录');
        }
        await this.appendLog(runId, 'warn', '浏览器登录态缺失，尝试用已保存的 Cookie 恢复');
        const restored = await provider.restoreCookies(account.profile_key, savedCookie);
        this.throwIfStopped(runId);
        if (restored === 'restricted') {
          await this.accountService.markRestricted(account.id, '当前网络被平台风控拦截，请切换网络出口或为账号配置代理');
          throw new CrawlError('ACCOUNT_RESTRICTED', '当前网络被平台风控拦截，请切换网络出口或为账号配置代理后重试');
        }
        if (restored !== 'valid') {
          throw new CrawlError('LOGIN_EXPIRED', '采集账号登录态已失效，请重新扫码登录');
        }
        await this.accountService.markValidById(account.id);
        await this.appendLog(runId, 'info', '登录态恢复成功');
      }

      // 增量采集起点：取该平台最近一条已采集内容的发布时间，再回退 6 小时做重叠，避免边界内容漏采
      const latestContent = await this.contentRepository.findOne({
        where: { organization_id: task.organization_id, platform },
        order: { publish_time: 'DESC' },
      });
      this.throwIfStopped(runId);
      const since = latestContent?.publish_time
        ? new Date(new Date(latestContent.publish_time).getTime() - 6 * 60 * 60 * 1000)
        : undefined;
      if (since) {
        await this.appendLog(runId, 'info',
          `增量采集：只处理 ${since.toISOString().slice(0, 19).replace('T', ' ')} 之后发布的内容`);
      }

      const input: TaskInput = {
        runId,
        organizationId: task.organization_id,
        lawFirmName: task.law_firm_name,
        aliases: task.aliases || [],
        keywords: task.keywords || [],
        excludeWords: task.exclude_words || [],
        platforms: task.platforms || [],
        crawlDays: task.crawl_days,
        collectComments: task.collect_comments,
        maxPages: task.max_pages,
        maxItems: task.max_items,
        since,
        searchSort: task.search_sort ?? 2,
        profileKey: account.profile_key,
        proxy: proxyBinding,
        signal,
        onLog: (level, message) => { void this.appendLog(runId, level, message); },
      };

      // 采集循环（带 Profile 级限流）
      for await (const item of this.collect(provider, input, runId, platform)) {
        if (this.stopFlags.get(runId)) break;

        // Profile 级滑动窗口限流：额度耗尽时 sleep 等待，不中断采集；收到停止指令则立即结束等待
        const rateStatus = this.rateLimit.tryAcquire(account.profile_key, platform);
        if (!rateStatus.ok) {
          const waitSec = Math.round(rateStatus.waitMs / 1000);
          await this.appendLog(runId, 'info', `达到限流阈值，等待 ${waitSec} 秒后继续采集`);
          await this.waitWithStop(runId, rateStatus.waitMs);
          if (this.isStopped(runId)) break;
        }

        processedCount += 1;
        const existed = await this.contentRepository.findOne({
          where: { organization_id: task.organization_id, platform, raw_id: item.rawId },
          select: { id: true },
        });
        if (existed) { skippedCount += 1; continue; }

        let coverText = '';
        if (task.cover_ocr !== false && item.coverUrl) {
          coverText = await this.ocrService.recognizeUrl(item.coverUrl, item.platform);
        }
        if (this.isStopped(runId)) break;
        if (task.strict_match && !this.matchKeyword(task, item, coverText)) {
          filteredCount += 1;
          const progressed = Math.min(99, Math.round((processedCount / Math.max(1, task.max_items)) * 100));
          await this.runRepository.update(runId, { progress: progressed });
          continue;
        }

        itemCount += 1;
        const saved = await this.saveContent(task, runId, item, coverText);
        if (saved.isNew) {
          newCount += 1;
          // 大模型熔断：本次运行首次调用失败后，后续内容不再调用模型，直接标记待人工复核
          let screening: ScreeningResult;
          if (aiState.failed) {
            screening = this.aiScreeningService.unavailableResult('AI 服务暂不可用，本次运行已停止调用模型，待人工复核');
          } else {
            screening = await this.aiScreeningService.screen(
              task.organization_id,
              item,
              coverText,
              task.ai_setting_id || undefined,
              { signal },
            );
            if (
              screening.degraded &&
              screening.degradedReason &&
              screening.degradedReason !== 'disabled' &&
              screening.degradedReason !== 'aborted'
            ) {
              aiState.failed = true;
              await this.appendLog(runId, 'warn', '大模型调用异常，本次运行后续内容不再调用模型，统一标记为待人工复核');
            }
          }
          await this.saveLead(task, runId, saved.content, screening);
          if (screening.ai_verdict === 'negative') negativeCount += 1;
          if (screening.risk_level === 'high') highRiskCount += 1;
          if (screening.ai_verdict === 'negative' && !aiState.failed && !this.isStopped(runId)) {
            try {
              await this.complaintDocumentService.generate(task.organization_id, saved.content.id, { signal });
              await this.appendLog(runId, 'info', `已自动生成投诉文书：${saved.content.title || saved.content.raw_id}`);
            } catch (error) {
              this.logger.warn(`投诉文书自动生成失败：${(error as Error).message}`);
            }
          }
        }

        const progress = Math.min(99, Math.round((processedCount / Math.max(1, task.max_items)) * 100));
        await this.runRepository.update(runId, {
          item_count: itemCount, new_count: newCount, negative_count: negativeCount,
          high_risk_count: highRiskCount, progress,
        });
      }

      return { itemCount, newCount, negativeCount, highRiskCount, processedCount, filteredCount, skippedCount };
    } finally {
      releaseProxy();
      releaseAccount();
    }
  }

  /**
   * 主源 + 备源采集
   * 抖音浏览器采集命中风控或登录失效时，自动切到 API 备源继续取数，避免反复登录加重封号风险。
   * 其他平台或未配置备源时，直接把主源错误抛给上层处理。
   */
  private async *collect(
    provider: CrawlerProvider,
    input: TaskInput,
    runId: string,
    platform: string,
  ): AsyncGenerator<NormalizedContent> {
    let primaryError: unknown = null;
    try {
      for await (const item of provider.run(input)) {
        yield item;
      }
      return;
    } catch (error) {
      primaryError = error;
    }
    // 已收到停止指令时直接抛出，不再切备源继续采集
    if (this.isStopped(runId)) {
      throw primaryError;
    }
    if (platform !== 'douyin' || !this.douyinApiSource.isEnabled()) {
      throw primaryError;
    }
    const normalized = provider.normalizeError(primaryError);
    // 只有风控类失败才切备源，参数错误、任务配置错误等问题备源同样解决不了
    const switchable = ['ACCOUNT_RESTRICTED', 'LOGIN_EXPIRED', 'VERIFICATION_REQUIRED'];
    if (!switchable.includes(normalized.code)) {
      throw primaryError;
    }
    await this.appendLog(
      runId,
      'warn',
      `抖音浏览器采集失败（${normalized.message}），自动切换 API 备源继续采集`,
    );
    yield* this.douyinApiSource.run(input);
  }

  // 关键词命中判定：标题、正文、封面文字任一包含关键词或别名即视为相关
  private matchKeyword(
    task: SentimentTask,
    item: NormalizedContent,
    coverText: string,
  ): boolean {
    const words = [...(task.keywords || []), ...(task.aliases || [])].filter(Boolean);
    if (!words.length) {
      return true;
    }
    const haystack = `${item.title || ''} ${item.body || ''} ${coverText || ''}`;
    return words.some((word) => haystack.includes(String(word)));
  }

  // 内容去重入库：按「组织 + 平台 + 平台原始ID」判定是否新增
  private async saveContent(
    task: SentimentTask,
    runId: string,
    item: NormalizedContent,
    coverText = '',
  ): Promise<{ isNew: boolean; content: SentimentContent }> {
    const existing = await this.contentRepository.findOne({
      where: {
        organization_id: task.organization_id,
        platform: item.platform,
        raw_id: item.rawId,
      },
    });
    if (existing) {
      return { isNew: false, content: existing };
    }
    // 识别平台标注的 AI 生成内容：标题、正文、封面文字出现标记即记录，便于追溯与后续处置
    const aiMarker = this.detectAiMarker(
      `${item.title || ''}\n${item.body || ''}\n${coverText}`,
    );
    const extras = aiMarker
      ? { ...(item.extras || {}), ai_generated: true, ai_marker: aiMarker }
      : item.extras;
    const content = await this.contentRepository.save(
      this.contentRepository.create({
        run_id: runId,
        organization_id: task.organization_id,
        platform: item.platform,
        source_keyword: item.sourceKeyword,
        title: item.title,
        body: item.body,
        author: item.author,
        publish_time: item.publishTime,
        url: item.url,
        cover_url: item.coverUrl,
        cover_text: coverText || null,
        comments: item.comments,
        dedupe_key: item.dedupeKey,
        raw_id: item.rawId,
        collected_at: item.collectedAt,
        provider_id: item.providerId,
        extras,
      }),
    );
    return { isNew: true, content };
  }

  // 从标题、正文、封面文字中识别平台 AI 生成标识，返回命中的标识原文
  private detectAiMarker(text: string): string {
    const match = text.match(
      /(内容由\s*AI\s*生成|AI\s*生成|AI\s*创作|AIGC|人工智能生成)/i,
    );
    return match ? match[1] : '';
  }

  // 生成/更新疑似负面线索；人工已复核的线索不被覆盖
  private async saveLead(
    task: SentimentTask,
    runId: string,
    content: SentimentContent,
    screening: {
      relevant: boolean;
      ai_verdict: string;
      risk_level: string;
      evidence: string;
      dimensions?: Record<string, string>;
    },
  ): Promise<void> {
    const existing = await this.leadRepository.findOne({ where: { content_id: content.id } });
    if (existing) {
      if (existing.review_status !== 'pending') {
        return;
      }
      await this.leadRepository.update(existing.id, {
        run_id: runId,
        risk_level: screening.risk_level,
        ai_verdict: screening.ai_verdict,
        relevant: screening.relevant,
        evidence: screening.evidence,
        dimensions: screening.dimensions || existing.dimensions,
      });
      return;
    }
    await this.leadRepository.save(
      this.leadRepository.create({
        run_id: runId,
        content_id: content.id,
        organization_id: task.organization_id,
        risk_level: screening.risk_level,
        ai_verdict: screening.ai_verdict,
        relevant: screening.relevant,
        evidence: screening.evidence,
        dimensions: screening.dimensions || null,
        review_status: 'pending',
        disclaimer: SENTIMENT_DISCLAIMER,
      }),
    );
  }

  // 写运行日志
  private async appendLog(runId: string, level: string, message: string): Promise<void> {
    await this.runLogRepository.save(
      this.runLogRepository.create({ run_id: runId, level, message }),
    );
  }
}
