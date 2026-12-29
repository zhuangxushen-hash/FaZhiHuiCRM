import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThanOrEqual, Repository } from 'typeorm';
import { Cron } from '@nestjs/schedule';
import { SentimentComplaint } from '../entities/sentiment-complaint.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { BrowserManager } from '../crawler-provider/browser-manager';
import { CrawlConcurrencyService } from '../crawler-scheduler/crawl-concurrency.service';

// 复查节奏：提交后 24 小时、72 小时、7 天各查一次，之后不再自动复查
const RECHECK_OFFSETS_MS = [24 * 60 * 60 * 1000, 72 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000];

// 页面出现这些文案时判定为已下架
const REMOVED_MARKERS = [
  '该内容已被删除',
  '内容已被删除',
  '该作品已被删除',
  '视频已删除',
  '作品不存在',
  '笔记不存在',
  '该笔记已被删除',
  '此微博已被作者删除',
  '抱歉，此微博已被删除',
  '微博不存在',
  '内容不存在',
  '页面不存在',
  '你访问的页面不见了',
  '当前内容无法展示',
  '该内容暂不可见',
  '内容已失效',
  '内容已被下架',
];

/**
 * 举报后复查闭环
 * 举报书提交后按 24 小时 / 72 小时 / 7 天自动重抓原链接，判断内容是否已下架：
 * 1. 已下架：处置状态置为 removed，停止复查；
 * 2. 仍在线：状态置为 online 并在复查说明里提示运营跟进，同时安排下一个节点继续复查；
 * 3. 无法判定：保留 unknown 状态继续按节点复查，需要人工核查。
 */
@Injectable()
export class ComplaintRecheckService {
  private readonly logger = new Logger(ComplaintRecheckService.name);
  // 防止上一轮还没跑完又触发下一轮
  private running = false;

  constructor(
    @InjectRepository(SentimentComplaint)
    private readonly complaintRepository: Repository<SentimentComplaint>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    private readonly browserManager: BrowserManager,
    private readonly concurrency: CrawlConcurrencyService,
  ) {}

  // 每 30 分钟扫描一次到期的举报，逐条复查
  @Cron('*/30 * * * *')
  async runDueChecks(limit = 5): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const due = await this.complaintRepository.find({
        where: {
          disposal_status: In(['submitted', 'online', 'unknown']),
          recheck_at: LessThanOrEqual(new Date()),
        },
        order: { recheck_at: 'ASC' },
        take: limit,
      });
      if (due.length === 0) {
        return;
      }
      this.logger.log(`开始复查到期举报 ${due.length} 条`);
      for (const record of due) {
        await this.recheck(record);
      }
    } catch (error) {
      this.logger.warn(`举报复查任务执行失败：${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  // 复查单条举报
  private async recheck(record: SentimentComplaint): Promise<void> {
    const attempt = (record.recheck_count || 0) + 1;
    const label = this.stageLabel(attempt);
    const content = await this.contentRepository.findOne({ where: { id: record.content_id } });
    // 原文缺失时无法复查，直接结束，避免反复空跑
    if (!content?.url) {
      record.disposal_status = 'unknown';
      record.recheck_count = attempt;
      record.last_recheck_at = new Date();
      record.recheck_at = null;
      record.recheck_note = `${label}复查：未找到原文链接，无法自动复查，需人工核查`;
      await this.complaintRepository.save(record);
      return;
    }

    const verdict = await this.checkUrl(content.platform, content.url, content.body || '');
    record.recheck_count = attempt;
    record.last_recheck_at = new Date();

    if (verdict === 'removed') {
      record.disposal_status = 'removed';
      record.recheck_at = null;
      record.recheck_note = `${label}复查：原链接已无法访问，判定内容已下架`;
      await this.complaintRepository.save(record);
      this.logger.log(`举报 ${record.id} 已下架：${content.url}`);
      return;
    }

    // 未下架或无法判定：还有后续节点就继续排期，到最后一个节点后收口
    if (attempt < RECHECK_OFFSETS_MS.length && record.submitted_at) {
      record.disposal_status = verdict === 'online' ? 'online' : 'unknown';
      record.recheck_at = new Date(
        new Date(record.submitted_at).getTime() + RECHECK_OFFSETS_MS[attempt],
      );
      record.recheck_note =
        verdict === 'online'
          ? `${label}复查：内容仍在架，需运营跟进，已安排下次复查`
          : `${label}复查：内容状态无法判定，已安排下次复查`;
    } else {
      record.disposal_status = verdict === 'online' ? 'online' : 'unknown';
      record.recheck_at = null;
      record.recheck_note =
        verdict === 'online'
          ? `${label}复查：内容仍在架，自动复查已结束，请转线下投诉或法务处置`
          : `${label}复查：内容状态无法判定，自动复查已结束，请人工核查`;
    }
    await this.complaintRepository.save(record);
    this.logger.warn(
      `举报 ${record.id} ${verdict === 'online' ? '复查仍未下架' : '复查状态无法判定'}：${content.url}`,
    );
  }

  // 复查节点文案
  private stageLabel(attempt: number): string {
    if (attempt === 1) {
      return '提交后 24 小时';
    }
    if (attempt === 2) {
      return '提交后 72 小时';
    }
    return '提交后 7 天';
  }

  /**
   * 判断原链接当前状态
   * 用已登录账号打开原链接：HTTP 404/410 或页面出现删除提示即判定下架；
   * 页面里能匹配到原文片段则判定仍在线；其余情况返回无法判定，交给下一次复查。
   */
  private async checkUrl(
    platform: string,
    url: string,
    body: string,
  ): Promise<'removed' | 'online' | 'unknown'> {
    const account = await this.accountRepository.findOne({
      where: { platform, status: 'valid' },
      order: { last_checked_at: 'DESC' },
    });
    if (!account?.profile_key) {
      return 'unknown';
    }
    // 与采集共用账号串行闸门，避免复查和采集同时打开同一账号的浏览器
    const release = await this.concurrency.acquireAccount(account.profile_key);
    let page: Awaited<ReturnType<BrowserManager['newPage']>> | null = null;
    try {
      page = await this.browserManager.newPage(account.profile_key);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const status = response?.status() || 0;
      if (status === 404 || status === 410) {
        return 'removed';
      }
      await page.waitForTimeout(2500);
      const text = await page
        .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ''))
        .catch(() => '');
      if (!text) {
        return 'unknown';
      }
      if (REMOVED_MARKERS.some((marker) => text.includes(marker))) {
        return 'removed';
      }
      // 用原文片段反查：页面上还能看到原文，说明内容仍在架
      const excerpt = (body || '').replace(/\s+/g, '').slice(0, 20);
      if (excerpt && text.includes(excerpt)) {
        return 'online';
      }
      return 'unknown';
    } catch (error) {
      this.logger.warn(`复查打开原链接失败：${(error as Error).message}`);
      return 'unknown';
    } finally {
      if (page && !page.isClosed()) {
        await page.close();
      }
      release();
    }
  }
}
