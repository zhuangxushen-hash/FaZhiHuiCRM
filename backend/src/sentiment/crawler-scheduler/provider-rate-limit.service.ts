import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { SENTIMENT_RATE_LIMIT } from '../sentiment.constants';

/**
 * Profile 级别的滑动窗口限流
 * - 每个 Profile 独立计数，避免多账号并发时互相挤占额度
 * - 按平台差异化限速（公众号搜索相对宽松，抖音/小红书风控较严）
 * - 纯内存实现，进程重启后重置；额度耗尽时返回建议等待时长
 */
@Injectable()
export class ProviderRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(ProviderRateLimitService.name);
  // profileKey -> 最近一次请求时间戳队列
  private readonly timestamps = new Map<string, number[]>();
  // 过期清理定时器
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    // 每分钟清理一次过期计数，避免长期运行后内存膨胀
    this.cleanupTimer = setInterval(() => this.prune(), 60_000);
  }

  // 获取指定 Profile + 平台在当前窗口内剩余可用的请求次数
  remaining(profileKey: string, platform: string): number {
    const limit = this.resolveLimit(platform);
    const bucket = this.timestamps.get(profileKey);
    if (!bucket || bucket.length === 0) {
      return limit;
    }
    const valid = bucket.filter((ts) => Date.now() - ts < SENTIMENT_RATE_LIMIT.WINDOW_MS);
    return Math.max(0, limit - valid.length);
  }

  // 尝试消耗一个额度；返回 true 表示成功，false 表示已达上限
  // 失败时会同时返回建议等待时长（毫秒），供上层做指数退避前的最小等待
  tryAcquire(profileKey: string, platform: string): { ok: boolean; waitMs: number } {
    const now = Date.now();
    const windowStart = now - SENTIMENT_RATE_LIMIT.WINDOW_MS;
    let bucket = this.timestamps.get(profileKey) || [];
    bucket = bucket.filter((ts) => ts >= windowStart);
    const limit = this.resolveLimit(platform);
    if (bucket.length >= limit) {
      // 窗口里最旧的请求再过多久过期，就是必须等待的时间
      const oldest = bucket[0];
      const waitMs = oldest + SENTIMENT_RATE_LIMIT.WINDOW_MS - now + 500; // +500ms 缓冲
      this.logger.debug(
        `Profile ${profileKey} 达 ${platform} 限流（${bucket.length}/${limit}），需等待 ${Math.round(waitMs / 1000)}s`,
      );
      return { ok: false, waitMs: Math.max(1000, waitMs) };
    }
    bucket.push(now);
    this.timestamps.set(profileKey, bucket);
    return { ok: true, waitMs: 0 };
  }

  // 主动清理过期条目
  private prune(): void {
    const windowStart = Date.now() - SENTIMENT_RATE_LIMIT.WINDOW_MS;
    for (const [key, bucket] of this.timestamps.entries()) {
      const filtered = bucket.filter((ts) => ts >= windowStart);
      if (filtered.length === 0) {
        this.timestamps.delete(key);
      } else if (filtered.length !== bucket.length) {
        this.timestamps.set(key, filtered);
      }
    }
  }

  private resolveLimit(platform: string): number {
    return (
      SENTIMENT_RATE_LIMIT.PLATFORM_OVERRIDES[platform] ||
      SENTIMENT_RATE_LIMIT.DEFAULT_REQUESTS_PER_MINUTE
    );
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.timestamps.clear();
  }
}
