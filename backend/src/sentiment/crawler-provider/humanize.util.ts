import type { Page } from 'playwright';

/**
 * 人类化行为工具
 * 采集链路的固定等待与匀速操作容易被平台按「机械节奏」识别，这里统一提供带随机抖动的停顿、
 * 分段滚动与鼠标微动，只打散节奏特征，不做任何绕过验证的行为。
 * 所有等待都支持传入停止信号，用户点击停止时立即结束等待，不再空耗。
 */

// 生成闭区间随机整数
export function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * Math.max(1, max - min + 1));
}

// 可被停止信号打断的休眠
async function cancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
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

// 随机停顿：页面已关闭或收到停止信号时直接跳过，避免打断采集主流程
export async function humanPause(
  page: Page,
  min = 800,
  max = 2200,
  signal?: AbortSignal,
): Promise<void> {
  if (page.isClosed() || signal?.aborted) {
    return;
  }
  const ms = randomInt(min, max);
  if (signal) {
    await cancellableSleep(ms, signal);
    return;
  }
  await page.waitForTimeout(ms).catch(() => null);
}

// 分段滚动：模拟真人滚轮阅读，每段距离与停顿都带随机抖动
export async function humanWheelScroll(
  page: Page,
  steps = 3,
  distance = 900,
  signal?: AbortSignal,
): Promise<void> {
  if (page.isClosed() || signal?.aborted) {
    return;
  }
  for (let index = 0; index < steps; index += 1) {
    if (page.isClosed() || signal?.aborted) {
      return;
    }
    const delta = randomInt(Math.round(distance * 0.6), Math.round(distance * 1.4));
    await page.mouse.wheel(0, delta).catch(() => null);
    await humanPause(page, 250, 800, signal);
  }
}

// 鼠标微动：在视口内随机移动两次，制造真实指针轨迹
export async function humanMouseJitter(
  page: Page,
  signal?: AbortSignal,
): Promise<void> {
  if (page.isClosed() || signal?.aborted) {
    return;
  }
  // viewport 为 null（跟随窗口尺寸）时用常见桌面分辨率兜底
  const viewport = page.viewportSize() || { width: 1280, height: 800 };
  for (let index = 0; index < 2; index += 1) {
    if (page.isClosed() || signal?.aborted) {
      return;
    }
    const x = randomInt(60, Math.max(120, viewport.width - 80));
    const y = randomInt(80, Math.max(160, viewport.height - 80));
    await page.mouse.move(x, y, { steps: randomInt(8, 20) }).catch(() => null);
    await humanPause(page, 120, 420, signal);
  }
}
