import { Injectable, Logger } from '@nestjs/common';
import { CrawlError, NormalizedContent, TaskInput } from './crawler-provider.interface';

/**
 * 抖音 API 备源
 * 浏览器自动化采集受平台风控影响时（账号被限制、登录态失效、验证页拦截），改用第三方数据接口继续取数，
 * 减少频繁登录与页面访问带来的封号风险。
 * 不绑定具体厂商：接口地址、密钥、参数名全部通过环境变量配置，响应结构做多路径兼容。
 * 配置项：
 *   SENTIMENT_API_SOURCE_URL            接口地址（必填，支持已带查询参数）
 *   SENTIMENT_API_SOURCE_KEY            密钥（必填）
 *   SENTIMENT_API_SOURCE_TOKEN_HEADER   密钥放在请求头时填头名称，不填则按查询参数传递
 *   SENTIMENT_API_SOURCE_KEY_PARAM      密钥作为查询参数时的参数名，默认 key
 *   SENTIMENT_API_SOURCE_KEYWORD_PARAM  关键词参数名，默认 keyword
 *   SENTIMENT_API_SOURCE_PAGE_PARAM     页码参数名，默认 page
 *   SENTIMENT_API_SOURCE_PAGE_SIZE_PARAM 每页条数参数名，默认 page_size
 *   SENTIMENT_API_SOURCE_PAGE_SIZE      每页条数，默认 20
 *   SENTIMENT_API_SOURCE_MAX_PAGES      单个关键词最多翻页数，默认 3
 */
@Injectable()
export class DouyinApiSourceService {
  private readonly logger = new Logger(DouyinApiSourceService.name);

  // 备源是否可用：地址与密钥都配置了才启用
  isEnabled(): boolean {
    return Boolean(process.env.SENTIMENT_API_SOURCE_URL && process.env.SENTIMENT_API_SOURCE_KEY);
  }

  // 按关键词逐页取数：接口返回空或整页都早于增量起点时提前结束
  async *run(input: TaskInput): AsyncGenerator<NormalizedContent> {
    if (!this.isEnabled()) {
      throw new CrawlError('PROVIDER_UNAVAILABLE', 'API 备源未配置，请填写接口地址与密钥');
    }
    const maxPages = Math.max(1, Number(process.env.SENTIMENT_API_SOURCE_MAX_PAGES) || 3);
    input.onLog?.('info', '抖音改用 API 备源采集');
    for (const keyword of input.keywords) {
      for (let page = 1; page <= maxPages; page += 1) {
        if (input.signal?.aborted) {
          throw new CrawlError('CANCELLED', '任务已被用户停止');
        }
        const rows = await this.fetchPage(keyword, page, input.signal);
        if (rows.length === 0) {
          break;
        }
        let pageHits = 0;
        for (const row of rows) {
          if (input.signal?.aborted) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          const item = this.normalize(row, keyword);
          if (!item) {
            continue;
          }
          // 增量采集起点之前的内容直接丢弃，避免重复入库
          if (input.since && item.publishTime < input.since) {
            continue;
          }
          if (input.excludeWords.some((word) => word && `${item.title}${item.body}`.includes(word))) {
            continue;
          }
          pageHits += 1;
          yield item;
        }
        input.onLog?.('info', `API 备源关键词「${keyword}」第 ${page} 页取到 ${pageHits} 条`);
        if (pageHits === 0) {
          break;
        }
      }
    }
  }

  // 请求一页数据并取出列表：不同厂商的返回层级不同，按常见路径逐个尝试
  private async fetchPage(keyword: string, page: number, signal?: AbortSignal): Promise<any[]> {
    const baseUrl = String(process.env.SENTIMENT_API_SOURCE_URL || '');
    const key = String(process.env.SENTIMENT_API_SOURCE_KEY || '');
    const tokenHeader = String(process.env.SENTIMENT_API_SOURCE_TOKEN_HEADER || '');
    const params = new URLSearchParams();
    params.set(process.env.SENTIMENT_API_SOURCE_KEYWORD_PARAM || 'keyword', keyword);
    params.set(process.env.SENTIMENT_API_SOURCE_PAGE_PARAM || 'page', String(page));
    params.set(
      process.env.SENTIMENT_API_SOURCE_PAGE_SIZE_PARAM || 'page_size',
      String(Number(process.env.SENTIMENT_API_SOURCE_PAGE_SIZE) || 20),
    );
    if (!tokenHeader) {
      params.set(process.env.SENTIMENT_API_SOURCE_KEY_PARAM || 'key', key);
    }
    const url = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${params.toString()}`;
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.1 Safari/537.36',
      Accept: 'application/json',
    };
    if (tokenHeader) {
      headers[tokenHeader] = key;
    }
    let payload: any = null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    // 用户点击停止时同时中断正在进行的备源请求
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (!response.ok) {
        throw new CrawlError('PROVIDER_UNAVAILABLE', `API 备源返回 HTTP ${response.status}`);
      }
      payload = await response.json();
    } catch (error) {
      if (signal?.aborted) {
        throw new CrawlError('CANCELLED', '任务已被用户停止');
      }
      if (error instanceof CrawlError) {
        throw error;
      }
      this.logger.warn(`API 备源请求失败：${(error as Error).message}`);
      throw new CrawlError(
        'PROVIDER_UNAVAILABLE',
        `API 备源请求失败：${(error as Error).message}`,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    return this.extractRows(payload);
  }

  // 从返回体中提取内容数组：兼容 data/list/items/videos/awemes 等常见结构
  private extractRows(payload: any): any[] {
    if (Array.isArray(payload)) {
      return payload;
    }
    const candidates = [
      payload?.data?.list,
      payload?.data?.items,
      payload?.data?.videos,
      payload?.data?.awemes,
      payload?.data?.data,
      payload?.data,
      payload?.result?.list,
      payload?.result,
      payload?.list,
      payload?.items,
      payload?.videos,
      payload?.awemes,
    ];
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) {
        return candidate;
      }
    }
    return [];
  }

  // 归一化为采集内容：字段名在不同厂商之间差异较大，按常见命名逐个取值
  private normalize(row: any, keyword: string): NormalizedContent | null {
    if (!row || typeof row !== 'object') {
      return null;
    }
    const rawId = String(
      row.aweme_id || row.awemeId || row.item_id || row.itemId || row.video_id || row.id || '',
    );
    if (!rawId) {
      return null;
    }
    const title = String(row.desc || row.title || row.text || row.content || '').slice(0, 200);
    const body = String(row.desc || row.title || row.text || row.content || '');
    const author =
      row.author?.nickname || row.author_name || row.nickname || row.user_name || row.user?.nickname;
    const cover =
      row.cover ||
      row.cover_url ||
      row.video?.cover?.url_list?.[0] ||
      (Array.isArray(row.images) && (row.images[0]?.url_list?.[0] || row.images[0])) ||
      '';
    const statistics = row.statistics || row.stats || {};
    const url = String(row.share_url || row.url || row.link || `https://www.douyin.com/video/${rawId}`);
    return {
      platform: 'douyin',
      sourceKeyword: keyword,
      title: title || body.slice(0, 120),
      body,
      author: String(author || ''),
      publishTime: this.parseTime(
        row.create_time || row.publish_time || row.create_at || row.publishTime,
      ),
      url,
      coverUrl: String(cover || ''),
      dedupeKey: `douyin:${rawId}`,
      rawId,
      collectedAt: new Date(),
      providerId: 'douyin-api-source',
      extras: {
        liked_count: Number(statistics.digg_count || row.digg_count || row.like_count) || 0,
        comment_count: Number(statistics.comment_count || row.comment_count) || 0,
        repost_count: Number(statistics.share_count || row.share_count || row.repost_count) || 0,
        source: 'api_backup',
      },
    };
  }

  // 发布时间兼容秒级时间戳、毫秒级时间戳与常见日期字符串
  private parseTime(value: any): Date {
    if (!value) {
      return new Date();
    }
    if (typeof value === 'number') {
      const timestamp = value > 1e12 ? value : value * 1000;
      return new Date(timestamp);
    }
    const text = String(value);
    if (/^\d+$/.test(text)) {
      const timestamp = Number(text);
      return new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
    }
    const parsed = new Date(text.replace(/-/g, '/'));
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }
}
