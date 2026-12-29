import {
  CrawlerCapability,
  CrawlerProvider,
  CrawlError,
  LoginState,
  NormalizedContent,
  ProviderDeclaration,
  ProviderError,
  TaskInput,
} from './crawler-provider.interface';
import { BrowserManager } from './browser-manager';
import { Injectable, Logger } from '@nestjs/common';
import { SENTIMENT_PLATFORMS } from '../sentiment.constants';
import { humanPause } from './humanize.util';

/**
 * 搜狗微信公众号关键词搜索 Provider
 * 数据源：weixin.sogou.com（搜狗微信搜索，type=2 搜公众号文章）
 *
 * 设计要点：
 * 1. 搜狗有滑块验证码 + IP 限流 + Cookie 检测，遇到风控不尝试自动绕过，只返回 VERIFICATION_REQUIRED；
 * 2. 未登录态即可返回前几页搜索结果（标题、公众号名、发布时间、摘要、搜狗跳转链接），够用；
 * 3. 不主动 follow 搜狗跳转链接（跳 mp.weixin.qq.com 要 referrer + Cookie，且耗时），
 *    真实链接留待上层做证据抓取时再解析；
 * 4. 选择器多套容错（搜狗 UI 频繁迭代），任何一层拿不到都不中断，标记空值继续；
 * 5. 复用 BrowserManager 的持久化 Profile，搜狗登录态（如果有）能跨进程保持。
 */

const SOGOU_SEARCH_URL = 'https://weixin.sogou.com/weixin';

const CAPABILITY: CrawlerCapability = {
  comments: false,
  secondaryComments: false,
  timeFilter: true,
  proxyBinding: true,
  serverMode: false,
};

const DECLARATION: ProviderDeclaration = {
  id: 'sogou-wx',
  name: '搜狗微信公众号搜索',
  supportedPlatforms: ['wechat_article'],
  supportedLoginTypes: ['cookie'],
  capabilities: CAPABILITY,
};

@Injectable()
export class SogouWxProvider implements CrawlerProvider {
  readonly declaration = DECLARATION;
  private readonly logger = new Logger(SogouWxProvider.name);

  constructor(private readonly browserManager: BrowserManager) {}

  async *run(input: TaskInput): AsyncGenerator<NormalizedContent> {
    const profileKey = input.profileKey || 'sogou-wx-default';
    const page = await this.browserManager.newPage(profileKey, input.proxy);
    // 用户点击停止时立即关闭页面，打断正在等待的页面请求
    const onAbort = () => {
      if (!page.isClosed()) {
        void page.close().catch(() => null);
      }
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      for (const keyword of input.keywords || []) {
        if (this.isCancelled(input.signal)) {
          throw new CrawlError('CANCELLED', '任务已被用户停止');
        }
        input.onLog?.('info', `搜狗微信搜索：「${keyword}」`);
        const items = await this.searchKeyword(page, keyword, input);
        for (const raw of items) {
          if (this.isCancelled(input.signal)) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          const normalized = this.normalize(raw, keyword, input);
          if (normalized) {
            yield normalized;
          }
        }
      }
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      await page.close().catch(() => undefined);
    }
  }

  async checkLogin(profileKey: string): Promise<LoginState> {
    // 搜狗未登录态也能搜索，不存在严格的登录过期问题；始终返回 valid
    const cookies = await this.browserManager.readAllCookies(profileKey, 'sogou');
    if (cookies.length === 0) {
      return 'valid'; // 无 Cookie 也能用，不视为过期
    }
    return 'valid';
  }

  async restoreCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    // 从 "name1=value1; name2=value2" 格式解析并写入搜狗域名
    const pairs = cookieString
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (pairs.length === 0) {
      return 'expired';
    }
    const cookies = pairs.map((pair) => {
      const [name, ...rest] = pair.split('=');
      return { name: name.trim(), value: rest.join('=').trim() };
    });
    await this.browserManager.addCookies(profileKey, 'sogou.com', cookies);
    return 'valid';
  }

  normalizeError(error: unknown): ProviderError {
    if (error instanceof CrawlError) {
      return {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      };
    }
    const msg = error instanceof Error ? error.message : String(error);
    // 搜狗网络异常通常可重试，选择器/结构变更则不可重试
    return {
      code: 'UNKNOWN',
      message: msg || '搜狗微信搜索异常',
      retryable: msg.includes('timeout') || msg.includes('net::') || msg.includes('ERR_'),
      raw: error,
    };
  }

  // ---- 内部实现 ----

  private isCancelled(signal?: AbortSignal): boolean {
    // 由 Runner 传入的停止信号判断是否已被用户停止
    return signal?.aborted === true;
  }

  /**
   * 按关键词 + 翻页抓取搜狗微信搜索结果
   * 选择器做了多套容错：搜狗 UI 频繁迭代，任何一层拿不到都不中断，标记空值继续。
   */
  private async searchKeyword(
    page: import('playwright').Page,
    keyword: string,
    input: TaskInput,
  ): Promise<RawResult[]> {
    const maxPages = Math.max(1, input.maxPages || 3);
    const collected: RawResult[] = [];
    // 搜狗支持时间筛选：tsn=1 一天内, tsn=2 一周内, tsn=3 一月内, tsn=4 一年内
    const tsn = this.resolveTimeFilter(input.crawlDays);

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      if (this.isCancelled(input.signal)) break;

      const url = this.buildSearchUrl(keyword, pageNum, tsn);
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      } catch (error) {
        this.logger.warn(`搜狗第 ${pageNum} 页加载失败：${(error as Error).message}`);
        break;
      }

      // 风控检测：滑块验证码 / 搜索频率限制
      const restricted = await this.detectRestriction(page);
      if (restricted) {
        throw new CrawlError(
          'VERIFICATION_REQUIRED',
          `搜狗触发风控（第 ${pageNum} 页），需人工处理验证码或稍后重试`,
          false,
        );
      }

      // 解析当前页结果
      const items = await this.parseResultItems(page);
      if (items.length === 0) {
        // 没结果不代表被封，可能真的搜不到；不报错，安静退出翻页
        this.logger.debug(`搜狗第 ${pageNum} 页关键词「${keyword}」无结果`);
        break;
      }

      collected.push(...items);
      input.onLog?.('info', `搜狗第 ${pageNum} 页拿到 ${items.length} 条`);

      // 翻页间随机停顿，模拟真人
      if (pageNum < maxPages) {
        const gap = Math.round(2000 + Math.random() * 4000);
        await humanPause(page, gap, gap, input.signal);
      }
    }

    // 按 maxItems 截断
    const limit = input.maxItems;
    if (limit && collected.length > limit) {
      collected.length = limit;
    }

    return collected;
  }

  /**
   * 构建搜狗微信搜索 URL
   * type=2 表示搜公众号文章，type=1 搜公众号号主页，type=3 搜小程序
   */
  private buildSearchUrl(keyword: string, page: number, tsn: number): string {
    const params = new URLSearchParams({
      type: '2',
      query: keyword,
      page: String(page),
      tsn: String(tsn),
      ie: 'utf8',
    });
    return `${SOGOU_SEARCH_URL}?${params.toString()}`;
  }

  /**
   * 根据 crawlDays 映射搜狗时间筛选参数
   */
  private resolveTimeFilter(crawlDays: number): number {
    if (crawlDays <= 1) return 1; // 一天内
    if (crawlDays <= 7) return 2; // 一周内
    if (crawlDays <= 30) return 3; // 一月内
    return 4; // 一年内
  }

  /**
   * 检测搜狗是否返回了验证码 / 频率限制页面
   * 不尝试绕过，只上报状态
   */
  private async detectRestriction(page: import('playwright').Page): Promise<boolean> {
    const title = await page.title().catch(() => '');
    const body = await page.content().catch(() => '');
    const combined = `${title}\n${body}`;
    return (
      /请输入验证码|security|verifyCode|该请求来自|频率过高|访问过于频繁/.test(combined)
    );
  }

  /**
   * 解析搜索结果列表
   * 搜狗结果列表 DOM 结构历史上有多种变体（.results > .rb / ul.news-list2 > li / .vrwrap），
   * 这里用多套选择器挨个尝试，谁先命中用谁，保证不会因搜狗 UI 微调就整条失效。
   */
  private async parseResultItems(page: import('playwright').Page): Promise<RawResult[]> {
    const containers = [
      '.results .rb',
      'ul.news-list2 > li',
      '.vrwrap',
      '.wx-rb',
    ];

    let rows: import('playwright').ElementHandle[] = [];
    for (const sel of containers) {
      rows = await page.$$(sel);
      if (rows.length > 0) break;
    }

    const results: RawResult[] = [];
    for (const row of rows) {
      const parsed = await this.extractRow(row);
      if (parsed) results.push(parsed);
    }
    return results;
  }

  private async extractRow(row: import('playwright').ElementHandle): Promise<RawResult | null> {
    try {
      // 标题 & 链接：h3 a 或 .vr-title a 或直接 a
      const titleSel = ['h3 a', '.vr-title a', 'a[href*="/link?"]'];
      let title = '';
      let url = '';
      for (const sel of titleSel) {
        const el = await row.$(sel);
        if (el) {
          title = (await el.textContent()).trim();
          url = (await el.getAttribute('href')) || '';
          break;
        }
      }
      if (!title && !url) {
        // 整条都没拿到标题和链接，视为无效
        return null;
      }

      // 公众号名：.account / .s-p / .wx-acct
      const accountSel = ['.account', '.s-p', '.wx-acct', '.vr-info .account'];
      let account = '';
      for (const sel of accountSel) {
        const el = await row.$(sel);
        if (el) {
          account = (await el.textContent()).trim();
          break;
        }
      }

      // 发布时间：.s2 / .time / .str_info .time
      const timeSel = ['.s2', '.time', '.str_info span.s2'];
      let timeText = '';
      for (const sel of timeSel) {
        const el = await row.$(sel);
        if (el) {
          timeText = (await el.textContent()).trim();
          break;
        }
      }

      // 摘要：.txt-info / .str_info / .content
      const summarySel = ['.txt-info', '.str_info', '.content', 'p'];
      let summary = '';
      for (const sel of summarySel) {
        const el = await row.$(sel);
        if (el) {
          summary = (await el.textContent()).trim();
          if (summary.length >= 20) break; // 摘要够长就停
        }
      }

      return {
        title,
        url,
        account,
        timeText,
        summary,
      };
    } catch (error) {
      // 单行解析失败不中断整体
      this.logger.debug(`单行解析失败：${(error as Error).message}`);
      return null;
    }
  }

  private normalize(
    raw: RawResult,
    keyword: string,
    input: TaskInput,
  ): NormalizedContent | null {
    if (!raw.title) return null;

    const publishTime = this.parseTimeText(raw.timeText);
    const rawId = this.buildRawId(raw.url, raw.title);

    return {
      platform: 'wechat_article',
      sourceKeyword: keyword,
      title: raw.title,
      body: raw.summary || '',
      author: raw.account || undefined,
      publishTime,
      url: raw.url,
      dedupeKey: `wechat_article:${rawId}`,
      rawId,
      collectedAt: new Date(),
      providerId: this.declaration.id,
      extras: {
        sogou_account: raw.account,
        sogou_time_text: raw.timeText,
      },
    };
  }

  /**
   * 搜狗返回的时间是"X 天前"/"X 小时前"/"2025-12-14" 这类中文相对时间，需要解析
   */
  private parseTimeText(text: string | undefined): Date {
    if (!text) return new Date();

    // 绝对时间：2025-12-14 / 2025/12/14
    const abs = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2}))?/);
    if (abs) {
      const [, y, m, d, hh, mm] = abs;
      return new Date(
        Number(y),
        Number(m) - 1,
        Number(d),
        hh ? Number(hh) : 0,
        mm ? Number(mm) : 0,
      );
    }

    // 相对时间
    const now = Date.now();
    const dayMatch = text.match(/(\d+)\s*天前/);
    if (dayMatch) return new Date(now - Number(dayMatch[1]) * 86_400_000);
    const hourMatch = text.match(/(\d+)\s*小时前/);
    if (hourMatch) return new Date(now - Number(hourMatch[1]) * 3_600_000);
    const minMatch = text.match(/(\d+)\s*分钟前/);
    if (minMatch) return new Date(now - Number(minMatch[1]) * 60_000);
    if (/昨天/.test(text)) return new Date(now - 86_400_000);

    return new Date();
  }

  private buildRawId(url: string, title: string): string {
    // 搜狗跳转链接里带很多参数，取 query 里的 "url=" 部分做 hash
    const match = url.match(/[?&]url=([^&]+)/);
    if (match) {
      try {
        return decodeURIComponent(match[1]).slice(0, 128);
      } catch {
        // ignore
      }
    }
    return title.slice(0, 64);
  }
}

interface RawResult {
  title: string;
  url: string; // 搜狗跳转链接，非 mp.weixin.qq.com 真实链接
  account: string;
  timeText: string;
  summary: string;
}

// 防止未使用常量告警
void SENTIMENT_PLATFORMS;
