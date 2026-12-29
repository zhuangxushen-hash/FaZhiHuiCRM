import { Injectable } from '@nestjs/common';
import { CrawlError } from '../crawler-provider/crawler-provider.interface';

/**
 * 采集并发闸门
 * 1. 同一账号串行：一个账号（Profile）同一时间只跑一个采集，避免同账号多窗口并发被平台判定异常；
 * 2. 同一代理限流：按代理配置的 max_concurrency 放行，超出上限排队等待，避免同一出口 IP 瞬间高并发。
 * 闸门只做排队与计数，不改变采集流程本身，释放动作可重复调用。
 * 排队与等待都支持传入停止信号，用户点击停止后立即退出排队并归还占位。
 */
@Injectable()
export class CrawlConcurrencyService {
  // 账号串行锁：key 为 profile_key，tail 为队尾等待链
  private readonly accountLocks = new Map<string, Promise<void>>();
  // 代理占用数：包含正在执行与排队中的占用，保证并发上限不被瞬时抢占突破
  private readonly proxyBusy = new Map<string, number>();
  // 代理排队等待者：释放名额时按先来后到唤醒
  private readonly proxyQueue = new Map<string, Array<() => void>>();

  /**
   * 占用账号执行权，返回释放函数
   * 相同 profile_key 的调用会依次排队，前一个释放后下一个才开始
   * 传入停止信号时，排队中被停止会立即退出并释放占位
   */
  async acquireAccount(profileKey: string, signal?: AbortSignal): Promise<() => void> {
    if (!profileKey) {
      return () => undefined;
    }
    if (signal?.aborted) {
      throw new CrawlError('CANCELLED', '任务已被用户停止');
    }
    const tail = this.accountLocks.get(profileKey) || Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 当前调用排在队尾之后，等前一个占用者释放才继续
    const chained = tail.then(() => gate);
    this.accountLocks.set(profileKey, chained);
    let released = false;
    const releaseAccount = () => {
      if (released) {
        return;
      }
      released = true;
      release();
      // 队列已走到本次调用时清理映射，避免账号数量增长后内存里堆积空链
      if (this.accountLocks.get(profileKey) === chained) {
        this.accountLocks.delete(profileKey);
      }
    };
    if (signal) {
      await new Promise<void>((resolve, reject) => {
        let done = false;
        const onAbort = () => {
          if (done) {
            return;
          }
          done = true;
          // 排队中被停止：释放自己的占位，让后续排队者继续，同时正常退出
          releaseAccount();
          reject(new CrawlError('CANCELLED', '任务已被用户停止'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        tail.then(() => {
          if (done) {
            return;
          }
          done = true;
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    } else {
      await tail;
    }
    return releaseAccount;
  }

  /**
   * 占用代理并发名额，返回释放函数
   * 达到 maxConcurrency 后排队，直到有正在执行的采集释放名额
   * 传入停止信号时，排队中被停止会立即退出并归还排队占位，不唤醒其他等待者
   */
  async acquireProxy(
    proxyKey: string,
    maxConcurrency: number,
    signal?: AbortSignal,
  ): Promise<{ release: () => void; waited: boolean }> {
    if (!proxyKey) {
      return { release: () => undefined, waited: false };
    }
    if (signal?.aborted) {
      throw new CrawlError('CANCELLED', '任务已被用户停止');
    }
    const limit = Math.max(1, maxConcurrency || 1);
    const current = this.proxyBusy.get(proxyKey) || 0;
    // 先占位再排队：占用数包含等待者，释放时统一递减
    this.proxyBusy.set(proxyKey, current + 1);
    const waited = current >= limit;
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      const busy = this.proxyBusy.get(proxyKey) || 1;
      this.proxyBusy.set(proxyKey, Math.max(0, busy - 1));
      const queue = this.proxyQueue.get(proxyKey);
      if (queue && queue.length) {
        const next = queue.shift();
        next?.();
        return;
      }
      if (this.proxyBusy.get(proxyKey) === 0) {
        this.proxyBusy.delete(proxyKey);
        this.proxyQueue.delete(proxyKey);
      }
    };
    if (waited) {
      await new Promise<void>((resolve, reject) => {
        const queue = this.proxyQueue.get(proxyKey) || [];
        let done = false;
        const wake = () => {
          if (done) {
            return;
          }
          done = true;
          cleanup();
          resolve();
        };
        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
          if (done) {
            return;
          }
          done = true;
          const index = queue.indexOf(wake);
          if (index >= 0) {
            queue.splice(index, 1);
          }
          cleanup();
          // 排队中被停止：只归还排队占位，不唤醒后续等待者；不占用当前名额
          released = true;
          const busy = this.proxyBusy.get(proxyKey) || 1;
          const remain = Math.max(0, busy - 1);
          if (remain === 0) {
            this.proxyBusy.delete(proxyKey);
          } else {
            this.proxyBusy.set(proxyKey, remain);
          }
          if (queue.length === 0) {
            this.proxyQueue.delete(proxyKey);
          }
          reject(new CrawlError('CANCELLED', '任务已被用户停止'));
        };
        queue.push(wake);
        this.proxyQueue.set(proxyKey, queue);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return { waited, release };
  }
}
