import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Frame, Page } from 'playwright';
import { createHash } from 'crypto';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { BrowserManager } from './browser-manager';
import { ProviderRegistry } from './provider.registry';
import { humanMouseJitter, humanPause, humanWheelScroll, randomInt } from './humanize.util';
import {
  CrawlerProvider,
  CrawlError,
  NormalizedContent,
  ProviderDeclaration,
  ProviderError,
  ProviderErrorCode,
  LoginState,
  TaskInput,
} from './crawler-provider.interface';

/**
 * Playwright 采集引擎
 * 实现方式：用持久化浏览器打开平台页面，在页面内直接调用平台自身接口，
 * 让平台前端代码去计算签名参数（不逆向签名算法）。
 * P0 仅支持抖音关键词搜索；遇到验证码不做绕过，直接返回人工介入状态。
 */
@Injectable()
export class PlaywrightProvider implements CrawlerProvider, OnModuleInit {
  private readonly logger = new Logger(PlaywrightProvider.name);

  readonly declaration: ProviderDeclaration = {
    id: 'playwright',
    name: '浏览器采集（Playwright）',
    supportedPlatforms: ['douyin'],
    supportedLoginTypes: ['qrcode', 'cookie'],
    capabilities: {
      comments: false,
      secondaryComments: false,
      timeFilter: true,
      proxyBinding: false,
      serverMode: true,
    },
  };

  // 抖音搜索面板与二维码选择器，与原项目保持一致
  private static readonly LOGIN_DIALOG_SELECTOR = "xpath=//div[@id='login-panel-new']";
  private static readonly LOGIN_ENTRY_SELECTORS = [
    "button:has-text('登录')",
    "xpath=//button[contains(., '登录')]",
    "xpath=//p[text() = '登录']",
  ];
  private static readonly QRCODE_SELECTOR = "xpath=//div[@id='animate_qrcode_container']//img";

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  // 模块初始化时把自身注册到引擎注册表
  onModuleInit(): void {
    this.providerRegistry.register(this);
  }

  // 读取抖音登录态
  // 与原项目判定规则对齐：页面 localStorage 的 HasUserLogin 或 Cookie 的 LOGIN_STATUS 为 1 即已登录
  // Cookie 必须读全量，抖音把登录标记写在 host-only Cookie 上，按域名取会漏读
  async checkLogin(profileKey: string, page?: Page): Promise<LoginState> {
    if (page && !page.isClosed()) {
      const hasUserLogin = await page
        .evaluate(() => window.localStorage.getItem('HasUserLogin'))
        .catch(() => null);
      if (hasUserLogin === '1') {
        return 'valid';
      }
    }
    const cookies = await this.browserManager.readAllCookies(profileKey);
    const loginFlag = cookies.find((item) => item.name === 'LOGIN_STATUS');
    if (loginFlag && loginFlag.value === '1') {
      return 'valid';
    }
    const hasSession = cookies.some(
      (item) => item.name === 'sessionid' || item.name === 'sessionid_ss' || item.name === 'sid_tt',
    );
    if (hasSession && (!loginFlag || loginFlag.value === '1')) {
      return 'valid';
    }
    return 'expired';
  }

  // 抓取当前登录账号的头像地址：登录后首页右上角头像图带 aweme-avatar 路径
  // 只在账号已登录时调用，抓不到不影响登录态判定
  async captureAvatar(profileKey: string): Promise<string> {
    const page = await this.browserManager.newPage(profileKey);
    try {
      await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
      const handle = await page
        .waitForSelector('img[src*="aweme-avatar"]', { timeout: 12000 })
        .catch(() => null);
      if (!handle) {
        return '';
      }
      const src = await handle.evaluate((node) => {
        const img = node as HTMLImageElement;
        return img.currentSrc || img.src || '';
      });
      return typeof src === 'string' ? src.slice(0, 1000) : '';
    } finally {
      await this.closePage(page);
    }
  }

  // 打开登录页并抓取二维码，返回 base64 图片与页面句柄（页面由调用方保持并轮询登录结果）
  async openQrcodeLogin(
    profileKey: string,
  ): Promise<{ alreadyLoggedIn: boolean; qrcode: string; page: Page }> {
    if ((await this.checkLogin(profileKey)) === 'valid') {
      return { alreadyLoggedIn: true, qrcode: '', page: null };
    }
    const page = await this.browserManager.newPage(profileKey);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
    // 等页面主体渲染出来即继续，不再固定等 3 秒
    await page.waitForSelector('body', { timeout: 8000 }).catch(() => null);
    await humanPause(page, 1200, 2600);
    await humanMouseJitter(page);

    // 面板可能自动弹出，先等 10 秒；仍未弹出再点击登录入口
    let dialog = await page.$(PlaywrightProvider.LOGIN_DIALOG_SELECTOR);
    if (!dialog) {
      dialog = await page
        .waitForSelector(PlaywrightProvider.LOGIN_DIALOG_SELECTOR, { timeout: 10000 })
        .catch(() => null);
    }
    if (!dialog) {
      for (const selector of PlaywrightProvider.LOGIN_ENTRY_SELECTORS) {
        try {
          await page.click(selector, { timeout: 2000 });
          await page.waitForTimeout(800);
          break;
        } catch {
          // 选择器不适用时继续尝试下一个入口
        }
      }
    }

    const qrcode = await this.captureQrcode(page);
    if (!qrcode) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未获取到登录二维码，请稍后重试');
    }
    return { alreadyLoggedIn: false, qrcode, page };
  }

  // 打开登录面板并切换到手机验证码登录，填好手机号后点击获取验证码
  async openSmsLogin(profileKey: string, phone: string): Promise<Page> {
    const page = await this.browserManager.newPage(profileKey);
    await page.goto('https://www.douyin.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3000);

    const dialog = await page.$(PlaywrightProvider.LOGIN_DIALOG_SELECTOR);
    if (!dialog) {
      for (const selector of PlaywrightProvider.LOGIN_ENTRY_SELECTORS) {
        try {
          await page.click(selector, { timeout: 2000 });
          await page.waitForTimeout(800);
          break;
        } catch {
          // 选择器不适用时继续尝试下一个入口
        }
      }
    }
    await page.waitForTimeout(1500);

    await this.clickInFrames(page, '验证码登录');
    await page.waitForTimeout(1200);
    const filled = await this.fillInFrames(page, '手机号', phone);
    if (!filled) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未找到手机号输入框，请确认登录面板已打开');
    }
    await page.waitForTimeout(500);
    await this.clickInFrames(page, '获取验证码');
    return page;
  }

  // 提交短信验证码并返回登录态
  async submitSmsCode(profileKey: string, page: Page, code: string): Promise<LoginState> {
    const filled = await this.fillInFrames(page, '验证码', code);
    if (!filled) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未找到验证码输入框');
    }
    const clicked = await this.clickLoginSubmit(page);
    if (!clicked) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未找到登录面板内的登录按钮');
    }
    await page.waitForTimeout(7000);

    // 新设备登录会触发身份验证，优先在手机 App 上发起刷脸验证
    const identityPanel = page.getByText('身份验证', { exact: true }).first();
    if ((await identityPanel.count().catch(() => 0)) > 0) {
      const faceEntry = page.getByText('手机刷脸验证', { exact: false }).first();
      if ((await faceEntry.count().catch(() => 0)) > 0) {
        await faceEntry.click({ timeout: 5000, force: true }).catch(() => null);
        await page.waitForTimeout(3000);
      }
      if ((await this.checkLogin(profileKey)) === 'valid') {
        return 'valid';
      }
      return 'restricted';
    }
    return this.checkLogin(profileKey);
  }

  // 点击登录面板内的提交按钮，避免命中页面头部的登录入口
  private async clickLoginSubmit(page: Page): Promise<boolean> {
    const panel = page.locator('#login-panel-new');
    if ((await panel.count().catch(() => 0)) === 0) {
      return false;
    }
    // 面板内的提交区不一定是 button，优先按文本定位，取最后一个“登录”节点点击
    const byText = panel.getByText('登录', { exact: true }).last();
    if ((await byText.count().catch(() => 0)) > 0) {
      await byText.click({ timeout: 5000, force: true }).catch(() => null);
      return true;
    }
    const button = panel.locator('button', { hasText: '登录' }).last();
    if ((await button.count().catch(() => 0)) > 0) {
      await button.click({ timeout: 5000 }).catch(() => null);
      return true;
    }
    return false;
  }

  // 在页面所有帧中按占位符填写输入框
  private async fillInFrames(page: Page, placeholder: string, value: string): Promise<boolean> {
    for (const frame of page.frames()) {
      const input = frame.locator(`input[placeholder*="${placeholder}"]`).first();
      const count = await input.count().catch(() => 0);
      if (count > 0) {
        await input.fill(value).catch(() => null);
        return true;
      }
    }
    return false;
  }

  // 在页面所有帧中按文本精确点击
  private async clickInFrames(page: Page, text: string): Promise<boolean> {
    for (const frame of page.frames()) {
      const target = frame.getByText(text, { exact: true }).first();
      const count = await target.count().catch(() => 0);
      if (count > 0) {
        await target.click({ timeout: 5000 }).catch(() => null);
        return true;
      }
    }
    return false;
  }

  // 抓取二维码：登录面板的二维码在跨域 iframe 内，最长等待 30 秒
  private async captureQrcode(page: Page): Promise<string> {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const snapshot = await this.readQrcodeSnapshot(page);
      if (snapshot) {
        return snapshot;
      }
      await page.waitForTimeout(1000);
    }
    return '';
  }

  // 抓取当前页面上的二维码快照（单次扫描，不等待）
  // 与原项目对齐：优先用二维码容器的精确选择器，取 src 后统一转成 base64 data URI
  // 兼容 data:image / blob: / http 三种来源；都取不到时退回尺寸启发式，最后才截图
  async readQrcodeSnapshot(page: Page): Promise<string> {
    if (!page || page.isClosed()) {
      return '';
    }
    for (const frame of page.frames()) {
      const found = await frame
        .evaluate(() => {
          const readSrc = (el: Element) => {
            const src = (el as HTMLImageElement).currentSrc || el.getAttribute('src') || '';
            const style = window.getComputedStyle(el);
            const bg = style && style.backgroundImage ? style.backgroundImage : '';
            const match = bg.match(/url\(["']?(.*?)["']?\)/);
            return src || (match ? match[1] : '');
          };
          // 精确选择器优先，与原项目保持一致
          const exact = document.querySelector('#animate_qrcode_container img') as Element | null;
          if (exact) {
            const src = readSrc(exact);
            if (src) {
              return { kind: 'img', src };
            }
            return { kind: 'element', src: '' };
          }
          const panelImg = Array.from(document.querySelectorAll('#login-panel-new img')).find((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width >= 150 && rect.height >= 150;
          });
          if (panelImg) {
            const src = readSrc(panelImg);
            if (src) {
              return { kind: 'img', src };
            }
          }
          // 退路：按尺寸挑选正方形图片或画布
          const isSquare = (rect: DOMRect) =>
            Math.abs(rect.width - rect.height) <= Math.max(8, rect.width * 0.08);
          const candidates: Array<{ kind: string; src: string; area: number }> = [];
          document.querySelectorAll('img, canvas').forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width < 150 || rect.height < 150 || !isSquare(rect)) {
              return;
            }
            if (el.tagName === 'IMG') {
              const src = readSrc(el);
              if (src) {
                candidates.push({ kind: 'img', src, area: rect.width * rect.height });
              }
            } else if (el.tagName === 'CANVAS') {
              candidates.push({ kind: 'canvas', src: '', area: rect.width * rect.height });
            }
          });
          candidates.sort((a, b) => b.area - a.area);
          return candidates.length ? candidates[0] : null;
        })
        .catch(() => null);
      if (!found) {
        continue;
      }
      if (found.kind === 'img' && found.src) {
        const normalized = await this.normalizeQrcodeSource(frame, found.src);
        if (normalized) {
          return normalized;
        }
        continue;
      }
      if (found.kind === 'element') {
        const handle = await frame.$('#animate_qrcode_container img').catch(() => null);
        if (handle) {
          const buffer = await handle.screenshot({ type: 'png' });
          return `data:image/png;base64,${buffer.toString('base64')}`;
        }
      }
      if (found.kind === 'canvas') {
        const handle = await frame.$('canvas').catch(() => null);
        if (handle) {
          const buffer = await handle.screenshot({ type: 'png' });
          return `data:image/png;base64,${buffer.toString('base64')}`;
        }
      }
    }
    return '';
  }

  // 把二维码图片来源统一转成 base64 data URI，支持 data / blob / http 三种形式
  private async normalizeQrcodeSource(frame: Frame, src: string): Promise<string> {
    const value = String(src || '').trim();
    if (!value) {
      return '';
    }
    if (value.startsWith('data:image')) {
      return value;
    }
    if (value.startsWith('blob:')) {
      return frame
        .evaluate(async (blobUrl: string) => {
          try {
            const response = await fetch(blobUrl);
            const blob = await response.blob();
            const buffer = await blob.arrayBuffer();
            let binary = '';
            const bytes = new Uint8Array(buffer);
            for (let i = 0; i < bytes.byteLength; i += 1) {
              binary += String.fromCharCode(bytes[i]);
            }
            return `data:${blob.type || 'image/png'};base64,${btoa(binary)}`;
          } catch {
            return '';
          }
        }, value)
        .catch(() => '');
    }
    if (value.startsWith('http://') || value.startsWith('https://')) {
      try {
        const response = await frame.page().context().request.get(value);
        if (response.ok()) {
          const buffer = await response.body();
          return `data:image/png;base64,${buffer.toString('base64')}`;
        }
      } catch {
        return '';
      }
    }
    return '';
  }

  // 检测扫码后的二次验证（身份验证、安全验证、滑块、短信验证）
  // 与原项目一致：只回传验证类型和页面提示，不尝试自动绕过验证码
  async detectManualVerification(
    page: Page,
  ): Promise<{ required: boolean; label: string; detail: string }> {
    if (!page || page.isClosed()) {
      return { required: false, label: '', detail: '' };
    }
    // 抖音可能把验证页打开在新窗口/新标签中，逐个页面检查，当前页优先
    const candidates: Page[] = [page];
    const context = page.context();
    if (context) {
      for (const item of context.pages()) {
        if (item !== page && !item.isClosed()) {
          candidates.push(item);
        }
      }
    }
    for (const target of candidates) {
      const result = await this.detectVerificationOnPage(target);
      if (result.required) {
        return result;
      }
    }
    return { required: false, label: '', detail: '' };
  }

  // 单页验证检测：URL 关键字优先，其次按页面文本判断验证类型
  private async detectVerificationOnPage(
    page: Page,
  ): Promise<{ required: boolean; label: string; detail: string }> {
    const url = (page.url() || '').toLowerCase();
    if (['captcha', 'verify', 'challenge', 'risk'].some((marker) => url.includes(marker))) {
      return {
        required: true,
        label: '安全验证',
        detail: '页面已进入验证中间页，请在浏览器窗口内按提示完成验证',
      };
    }
    const hit = await page
      .evaluate(() => {
        // 关键词按优先级排列，避免把登录面板里的“验证码登录”误判成二次验证
        const markers: Array<{ type: string; words: string[] }> = [
          { type: '身份验证', words: ['身份验证', '手机刷脸', '刷脸验证', '人脸验证'] },
          { type: '安全验证', words: ['安全验证', '请完成验证', '请通过验证', '风险验证', '智能验证', '环境异常'] },
          { type: '滑块验证', words: ['拖动滑块', '按住滑块', '滑块验证', '完成拼图'] },
          { type: '短信验证', words: ['短信验证码', '手机验证码', '请输入验证码', '验证码已发送'] },
        ];
        const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
        for (const marker of markers) {
          const word = marker.words.find((item) => text.includes(item));
          if (word) {
            const index = text.indexOf(word);
            return {
              type: marker.type,
              detail: text.slice(Math.max(0, index - 40), index + 80),
            };
          }
        }
        return null;
      })
      .catch(() => null);
    if (!hit) {
      return { required: false, label: '', detail: '' };
    }
    return { required: true, label: hit.type, detail: hit.detail };
  }

  // 抖音身份验证阶段：点击页面上的“人脸识别/手机刷脸验证”入口，抓取生成的刷脸二维码
  // 该二维码由手机抖音 App 扫描后做人脸验证，网页端不绕过验证
  async captureFaceVerifyQrcode(page: Page): Promise<string> {
    if (!page || page.isClosed()) {
      return '';
    }
    // 验证页可能以新窗口/新标签打开，收集上下文内所有页面，当前页优先
    const pages: Page[] = [page];
    const context = page.context();
    if (context) {
      for (const item of context.pages()) {
        if (item !== page && !item.isClosed()) {
          pages.push(item);
        }
      }
    }
    for (const target of pages) {
      if (target.isClosed()) {
        continue;
      }
      const text = await target
        .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' '))
        .catch(() => '');
      if (!/身份验证|人脸识别|刷脸验证|人脸验证|安全验证/.test(text)) {
        continue;
      }
      // 部分版本把刷脸入口收在“选择其他验证方式”里，先展开再点击
      const moreEntry = target
        .getByText(/选择其他验证方式|其他验证方式/, { exact: false })
        .first();
      if ((await moreEntry.count().catch(() => 0)) > 0) {
        await moreEntry.click({ timeout: 3000, force: true }).catch(() => null);
        await target.waitForTimeout(800);
      }
      // 入口文案随版本变化，按优先级依次尝试
      for (const label of ['人脸识别', '手机刷脸验证', '刷脸验证', '人脸验证']) {
        const entry = target.getByText(label, { exact: false }).first();
        if ((await entry.count().catch(() => 0)) > 0) {
          await entry.click({ timeout: 4000, force: true }).catch(() => null);
          break;
        }
      }
      await target.waitForTimeout(2500);
      const qrcode = await this.readVerificationQrcode(target);
      if (qrcode) {
        return qrcode;
      }
    }
    return '';
  }

  // 抓取验证二维码：优先 base64 图片，其次 canvas，并覆盖 iframe 场景
  private async readVerificationQrcode(page: Page): Promise<string> {
    for (const frame of page.frames()) {
      const image = await frame
        .evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('img')) as HTMLImageElement[];
          const target = nodes.find((node) => {
            const src = node.currentSrc || node.src || '';
            const rect = node.getBoundingClientRect();
            return (
              rect.width >= 120 &&
              rect.height >= 120 &&
              (src.startsWith('data:image') || /qr/i.test(`${node.className} ${node.id}`))
            );
          });
          return target ? target.currentSrc || target.src || '' : '';
        })
        .catch(() => '');
      if (image) {
        return image;
      }
      const canvas = await frame
        .evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('canvas')) as HTMLCanvasElement[];
          const target = nodes.find((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width >= 120 && rect.height >= 120;
          });
          return target ? target.toDataURL('image/png') : '';
        })
        .catch(() => '');
      if (canvas) {
        return canvas;
      }
      // 兜底：二维码可能是不带 data: 前缀的普通图片，按近似正方形尺寸截图转成 base64
      try {
        const images = frame.locator('img');
        const total = Math.min(await images.count(), 15);
        for (let index = 0; index < total; index += 1) {
          const box = await images.nth(index).boundingBox().catch(() => null);
          if (!box) {
            continue;
          }
          const square = Math.abs(box.width - box.height) <= 24;
          if (box.width >= 120 && box.width <= 320 && square) {
            const buffer = await images.nth(index).screenshot({ type: 'png' }).catch(() => null);
            if (buffer) {
              return `data:image/png;base64,${buffer.toString('base64')}`;
            }
          }
        }
      } catch {
        // 截图兜底失败不影响其他 frame 的检查
      }
    }
    return '';
  }

  // 关闭登录用的临时页面
  async closePage(page: Page): Promise<void> {
    if (page && !page.isClosed()) {
      await page.close();
    }
  }

  // 解析 Cookie 字符串（key=value; key2=value2）
  parseCookieString(raw: string): Array<{ name: string; value: string }> {
    return raw
      .split(';')
      .map((item) => item.trim())
      .filter((item) => item.includes('='))
      .map((item) => {
        const index = item.indexOf('=');
        return { name: item.slice(0, index).trim(), value: item.slice(index + 1).trim() };
      })
      .filter((item) => item.name && item.value);
  }

  // 写入 Cookie 并返回登录态
  async importCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    const cookies = this.parseCookieString(cookieString);
    if (cookies.length === 0) {
      throw new CrawlError('UNKNOWN', 'Cookie 内容格式不正确，未解析到有效字段', false);
    }
    await this.browserManager.addCookies(profileKey, 'douyin.com', cookies);
    return this.checkLogin(profileKey);
  }

  // 用已保存的 Cookie 恢复登录态（进程重启后 Profile 未落盘时使用）
  async restoreCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    return this.importCookies(profileKey, cookieString);
  }

  // 执行采集：按关键词翻页，逐条产出归一化内容
  async *run(input: TaskInput): AsyncGenerator<NormalizedContent> {
    const profileKey = input.profileKey;
    if (!profileKey) {
      throw new CrawlError('LOGIN_EXPIRED', '未选择采集账号，请先在账号资源中绑定登录态');
    }
    if (!input.platforms.includes('douyin')) {
      throw new CrawlError('PROVIDER_UNAVAILABLE', '当前采集引擎仅支持抖音平台');
    }
    if ((await this.checkLogin(profileKey)) !== 'valid') {
      throw new CrawlError('LOGIN_EXPIRED', '采集账号登录态已失效，请重新扫码登录');
    }

    const page = await this.browserManager.newPage(profileKey, input.proxy);
    page.setDefaultTimeout(45000);
    // 用户点击停止时立即关闭页面，打断正在等待的页面请求
    const onAbort = () => {
      if (!page.isClosed()) {
        void page.close().catch(() => null);
      }
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });
    // 采集阶段只取接口数据，拦掉图片/视频/字体等资源，减少加载耗时与流量消耗
    await page
      .route('**/*', (route) => {
        const type = route.request().resourceType();
        if (type === 'image' || type === 'media' || type === 'font') {
          return route.abort();
        }
        return route.continue();
      })
      .catch(() => null);
    const fromTime = new Date(Date.now() - input.crawlDays * 24 * 60 * 60 * 1000);
    // 有增量起点时以增量起点为准，避免每次全量翻页
    const cutoff = input.since && input.since > fromTime ? input.since : fromTime;
    let total = 0;
    try {
      for (const keyword of input.keywords) {
        if (input.signal?.aborted) {
          throw new CrawlError('CANCELLED', '任务已被用户停止');
        }
        if (total >= input.maxItems) {
          break;
        }
        input.onLog?.('info', `开始采集关键词：${keyword}`);
        await page.goto(`https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=general`, {
          waitUntil: 'domcontentloaded',
          timeout: 60000,
        });
        // 搜索结果页加载后先做一次真人式的鼠标移动与浏览停顿，再调用页面内接口
        await humanMouseJitter(page, input.signal);
        await humanPause(page, 1200, 2600, input.signal);
        if (input.signal?.aborted) {
          throw new CrawlError('CANCELLED', '任务已被用户停止');
        }
        let searchId = '';
        // 抖音 AI 总结：结果页顶部由平台 AI 生成的总结文字，单独作为一条内容入库
        const aiSummary = await this.captureAiSummary(page, keyword);
        if (aiSummary) {
          total += 1;
          input.onLog?.('info', `已采集抖音 AI 总结：${keyword}`);
          yield aiSummary;
        }
        // 时间范围交给平台筛选，避免综合排序返回大量历史内容后被本地过滤成空结果
        const publishTime = this.resolvePublishTime(input.crawlDays);
        const searchSort = String(input.searchSort ?? 2);
        for (let pageIndex = 0; pageIndex < input.maxPages; pageIndex++) {
          if (input.signal?.aborted) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          if (total >= input.maxItems) {
            break;
          }
          const offset = pageIndex * 10;
          // 翻页前像真人一样滚一段结果列表，避免每页都是同一时刻的机械请求
          await humanWheelScroll(page, randomInt(1, 2), 800, input.signal);
          const response = await this.searchPage(
            page,
            keyword,
            offset,
            searchId,
            publishTime,
            searchSort,
          );
          if (!response) {
            throw new CrawlError('TIMEOUT', '搜索接口无响应，请稍后重试', true);
          }
          const list: any[] = Array.isArray(response.data) ? response.data : [];
          if (list.length === 0) {
            input.onLog?.('info', `关键词「${keyword}」第 ${pageIndex + 1} 页无更多内容`);
            break;
          }
          searchId = response.extra?.logid || searchId;
          // 连续遇到多条早于增量起点的内容即认为已翻到历史区间，停止后续翻页
          let oldStreak = 0;
          let hitHistory = false;
          for (const item of list) {
            if (input.signal?.aborted) {
              throw new CrawlError('CANCELLED', '任务已被用户停止');
            }
            if (total >= input.maxItems) {
              break;
            }
            const aweme = item?.aweme_info || item?.aweme_mix_info?.mix_items?.[0];
            if (!aweme || !aweme.aweme_id) {
              continue;
            }
            const publishTime = new Date((aweme.create_time || 0) * 1000);
            if (publishTime < cutoff) {
              oldStreak += 1;
              if (oldStreak >= 20) {
                hitHistory = true;
                break;
              }
              continue;
            }
            oldStreak = 0;
            const text = `${aweme.desc || ''}`;
            if (input.excludeWords.some((word) => word && text.includes(word))) {
              continue;
            }
            total += 1;
            yield this.normalizeAweme(aweme, keyword);
          }
          input.onLog?.('info', `关键词「${keyword}」第 ${pageIndex + 1} 页采集完成，累计 ${total} 条`);
          // 已翻到早于增量起点的历史区间，提前结束翻页
          if (hitHistory) {
            break;
          }
          // 翻页之间随机停顿，降低触发风控的概率（15~30 秒，节奏接近真人浏览）
          await humanPause(page, 15000, 30000, input.signal);
        }
        // 多个关键词之间再加长停顿，避免连续搜索被平台判定为自动化（30~60 秒）
        if (input.keywords.length > 1) {
          await humanPause(page, 30000, 60000, input.signal);
        }
      }
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 把采集天数映射成平台的时间筛选档位，与原项目 PublishTimeType 一致
  private resolvePublishTime(crawlDays: number): string {
    if (crawlDays <= 1) {
      return '1';
    }
    if (crawlDays <= 7) {
      return '7';
    }
    if (crawlDays <= 180) {
      return '180';
    }
    return '0';
  }

  // 在页面内调用平台搜索接口，签名与通用参数由页面环境提供
  private async searchPage(
    page: Page,
    keyword: string,
    offset: number,
    searchId: string,
    publishTime: string,
    searchSort: string,
  ): Promise<any | null> {
    try {
      const result = await page.evaluate(
        async (payload: {
          keyword: string;
          offset: number;
          searchId: string;
          publishTime: string;
          searchSort: string;
        }) => {
          const storage = window.localStorage;
          const msToken = storage.getItem('xmst') || '';
          const webid =
            storage.getItem('webid') || Math.random().toString().slice(2, 21);
          // 从真实浏览器读取指纹，避免硬编码 UA 与系统信息产生矛盾被判定为自动化
          const realUserAgent = navigator.userAgent;
          const chromeVersion = realUserAgent.match(/Chrome\/([\d.]+)/)?.[1] || '';
          const isEdge = /Edg\//.test(realUserAgent);
          const realOsName = /Mac/.test(realUserAgent)
            ? 'Mac OS'
            : /Windows/.test(realUserAgent)
              ? 'Windows'
              : 'Linux';
          const realOsVersion =
            realUserAgent.match(/Mac OS X ([\d_]+)/)?.[1]?.replace(/_/g, '.') || '';
          // 平台要求的基础参数，缺少时会被判定为非法应用
          const common: Record<string, string> = {
            device_platform: 'webapp',
            aid: '6383',
            channel: 'channel_pc_web',
            version_code: '190600',
            version_name: '19.6.0',
            update_version_code: '170400',
            pc_client_type: '1',
            cookie_enabled: 'true',
            browser_language: 'zh-CN',
            browser_platform: navigator.platform,
            browser_name: isEdge ? 'Edge' : 'Chrome',
            browser_version: chromeVersion,
            browser_online: 'true',
            engine_name: 'Blink',
            os_name: realOsName,
            os_version: realOsVersion,
            cpu_core_num: String(navigator.hardwareConcurrency || 8),
            device_memory: String((navigator as any).deviceMemory || 8),
            engine_version: chromeVersion,
            platform: 'PC',
            screen_width: String(window.screen.width),
            screen_height: String(window.screen.height),
            effective_type: '4g',
            round_trip_time: '50',
            webid,
            msToken,
          };
          const params: Record<string, string> = {
            search_channel: 'aweme_general',
            enable_history: '1',
            keyword: payload.keyword,
            search_source: 'tab_search',
            query_correct_type: '1',
            is_filter_search: payload.publishTime === '0' ? '0' : '1',
            from_group_id: '7378810571505847586',
            offset: String(payload.offset),
            count: '10',
            need_filter_settings: '1',
            list_type: 'multi',
            search_id: payload.searchId || '',
            ...common,
          };
          // 排序与时间筛选都走平台参数，最新排序能保证多次巡检结果稳定
          if (payload.publishTime !== '0' || payload.searchSort !== '0') {
            params.filter_selected = JSON.stringify({
              sort_type: payload.searchSort,
              publish_time: payload.publishTime,
            });
          }
          // 加 30 秒超时：触发验证码时请求会一直挂起，超时后由外层识别验证页
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 30000);
          let response: Response;
          try {
            response = await fetch(
              `/aweme/v1/web/general/search/single/?${new URLSearchParams(params).toString()}`,
              {
                method: 'GET',
                credentials: 'include',
                headers: { accept: 'application/json, text/plain, */*' },
                signal: controller.signal,
              },
            );
          } finally {
            clearTimeout(timeoutId);
          }
          if (!response.ok) {
            return { transportError: response.status } as any;
          }
          return (await response.json()) as any;
        },
        { keyword, offset, searchId, publishTime, searchSort },
      );
      if (!result || result.transportError) {
        return null;
      }
      if (result.status_code !== 0) {
        // 2483 表示未登录，平台要求登录后才能搜索
        if (result.status_code === 2483) {
          throw new CrawlError('LOGIN_EXPIRED', '采集账号登录态已失效，请重新扫码登录');
        }
        // 平台在风控拦截时会在状态描述里返回验证关键词
        const statusMessage = String(result.status_msg || result.message || '').toLowerCase();
        if (statusMessage.includes('verify') || statusMessage.includes('captcha')) {
          throw new CrawlError(
            'VERIFICATION_REQUIRED',
            '触发平台人机验证，请先在采集窗口完成验证后重试',
          );
        }
        throw new CrawlError(
          'ACCOUNT_RESTRICTED',
          `平台返回异常状态：${result.status_msg || result.status_code}，请稍后重试`,
        );
      }
      return result;
    } catch (error) {
      if (error instanceof CrawlError) {
        throw error;
      }
      // 请求超时或页面被验证码接管时，优先判断是否出现人机验证页
      if (await this.hasVerification(page)) {
        throw new CrawlError(
          'VERIFICATION_REQUIRED',
          '触发平台人机验证，请先在采集窗口完成验证后重试',
        );
      }
      this.logger.error(`抖音搜索接口调用失败：${(error as Error).message}`);
      return null;
    }
  }

  // 检测页面上是否出现了人机验证容器
  private async hasVerification(page: Page): Promise<boolean> {
    try {
      const count = await page
        .locator(
          '#captcha_container, .captcha_verify_container, [class*="captcha_verify"], [id*="captcha-verify"]',
        )
        .count();
      return count > 0;
    } catch {
      return false;
    }
  }

  // 抓取搜索结果页顶部的抖音 AI 总结：平台把总结直出在 #search-markdown 节点，没有则返回 null
  private async captureAiSummary(
    page: Page,
    keyword: string,
  ): Promise<NormalizedContent | null> {
    const node = page.locator('#search-markdown').first();
    // AI 总结为流式生成，首屏加载慢时会延迟插入，多等一会避免漏采
    const existed = await node
      .waitFor({ state: 'attached', timeout: 25000 })
      .then(() => true)
      .catch(() => false);
    if (!existed) {
      return null;
    }
    // 等流式生成结束：连续两次读取文本一致才认为生成完成，避免截到半截内容
    let text = '';
    let lastText = '';
    for (let i = 0; i < 12; i += 1) {
      const current = (await node.innerText().catch(() => '')).trim();
      if (current && current.length >= 30 && current === lastText) {
        text = current;
        break;
      }
      lastText = current;
      await page.waitForTimeout(1000);
    }
    if (!text) {
      text = lastText;
    }
    if (!text || text.length < 30) {
      return null;
    }
    // AI 总结默认折叠只显示部分内容，先点「展开查看更多」露出全文，再摘抄与截图
    await this.expandAiSummary(page);
    // 展开后重新读取，确保摘抄的是展开后的完整正文
    const expandedText = (await node.innerText().catch(() => '')).trim();
    if (expandedText) {
      text = expandedText;
    }
    const hash = createHash('sha1').update(`${keyword}|${text}`).digest('hex').slice(0, 16);
    // AI 总结没有作品页，截搜索页（含顶部 AI 总结）作为侵权证据，供投诉书复用
    let shotPath = '';
    try {
      const shotDir = join(process.cwd(), 'storage', 'evidence', 'ai-summary');
      mkdirSync(shotDir, { recursive: true });
      shotPath = join(shotDir, `${hash}.png`);
      if (!existsSync(shotPath)) {
        // 展开后 AI 总结可能略超一屏，先把 AI 总结底部滚到视口内再截，顶部搜索栏仍可见
        // 注意：采集浏览器使用真实窗口（viewport: null），不能临时改视口尺寸，否则截图会卡住
        await page
          .evaluate(() => {
            const markdown = document.querySelector('#search-markdown');
            const bottom = markdown
              ? markdown.getBoundingClientRect().bottom + window.scrollY
              : 0;
            const target = Math.max(0, bottom + 60 - window.innerHeight);
            window.scrollTo(0, target);
          })
          .catch(() => {});
        await page.waitForTimeout(600);
        await page.screenshot({ path: shotPath });
      }
    } catch {
      // 截图失败不阻塞采集，交给投诉书生成时再补
      shotPath = '';
    }
    return {
      platform: 'douyin',
      sourceKeyword: keyword,
      title: `抖音AI总结：${keyword}`.slice(0, 120),
      body: text,
      author: 'AI抖音',
      publishTime: new Date(),
      url: page.url(),
      coverUrl: '',
      dedupeKey: `douyin:ai_summary:${hash}`,
      rawId: `ai_summary_${hash}`,
      collectedAt: new Date(),
      providerId: this.declaration.id,
      extras: {
        ai_summary: true,
        ai_generated: true,
        ai_marker: 'AI抖音',
        ai_summary_shot: shotPath,
      },
    };
  }

  // 展开抖音 AI 总结：点击卡片底部的「展开查看更多」，最多展开 3 次以兼容分段加载
  private async expandAiSummary(page: Page): Promise<void> {
    let clickedTimes = 0;
    for (let round = 0; round < 3; round += 1) {
      const result = await page
        .evaluate(() => {
          const markdown = document.querySelector('#search-markdown');
          if (!markdown) {
            return { matched: 0, point: null as { x: number; y: number } | null };
          }
          // 「展开查看更多」是 AI 总结专属文案，按文本精确定位，不依赖正文高度
          const candidates = Array.from(
            document.querySelectorAll<HTMLElement>('div,span,button'),
          ).filter((el) => {
            // 已点过的按钮打标记跳过，避免重复点击同一个
            if (el.hasAttribute('data-ai-expand-clicked')) {
              return false;
            }
            const label = (el.textContent || '').trim();
            if (!label) {
              return false;
            }
            if (!(label.startsWith('展开查看更多') || label === '展开全部')) {
              return false;
            }
            const rect = el.getBoundingClientRect();
            return rect.width >= 20 && rect.height >= 10;
          });
          if (!candidates.length) {
            return { matched: 0, point: null as { x: number; y: number } | null };
          }
          // 取页面最靠上的匹配元素，AI 总结在搜索结果页顶部
          const target = candidates.sort(
            (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          )[0];
          target.setAttribute('data-ai-expand-clicked', '1');
          // 按钮可能在视口外，先滚动到可见位置再取中心坐标
          target.scrollIntoView({ block: 'center' });
          const rect = target.getBoundingClientRect();
          return {
            matched: candidates.length,
            point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
          };
        })
        .catch(() => ({ matched: 0, point: null as { x: number; y: number } | null }));
      if (!result.point) {
        // 预留诊断：没找到按钮时记录候选数量，便于排查页面改版
        if (round === 0) {
          this.logger.log(`未找到抖音 AI 总结展开按钮（候选 ${result.matched} 个）`);
        }
        break;
      }
      // 用真实鼠标坐标点击，兼容依赖鼠标事件的展开控件
      await page.mouse.click(result.point.x, result.point.y).catch(() => {});
      clickedTimes += 1;
      await page.waitForTimeout(1200);
    }
    if (clickedTimes > 0) {
      this.logger.log(`已展开抖音 AI 总结，共点击 ${clickedTimes} 次`);
    }
  }

  // 归一化抖音作品数据
  private normalizeAweme(aweme: any, keyword: string): NormalizedContent {
    const awemeId = String(aweme.aweme_id);
    const desc: string = aweme.desc || '';
    const cover: string =
      aweme.video?.cover?.url_list?.[0] ||
      aweme.video?.origin_cover?.url_list?.[0] ||
      aweme.images?.[0]?.url_list?.[0] ||
      '';
    return {
      platform: 'douyin',
      sourceKeyword: keyword,
      title: desc.slice(0, 80),
      body: desc,
      author: aweme.author?.nickname || '',
      publishTime: new Date((aweme.create_time || 0) * 1000),
      url: `https://www.douyin.com/video/${awemeId}`,
      coverUrl: cover,
      dedupeKey: `douyin:${awemeId}`,
      rawId: awemeId,
      collectedAt: new Date(),
      providerId: this.declaration.id,
    };
  }

  // 将引擎异常归一化为业务可读状态
  normalizeError(error: unknown): ProviderError {
    if (error instanceof CrawlError) {
      return { code: error.code, message: error.message, retryable: error.retryable, raw: error };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('Timeout') || message.includes('timeout')) {
      return { code: 'TIMEOUT', message: '采集超时，请稍后重试', retryable: true, raw: error };
    }
    if (message.includes('Executable doesn') || message.includes('browserType.launch')) {
      return {
        code: 'LAUNCH_FAILED',
        message: '采集浏览器启动失败，请联系管理员检查服务器浏览器环境',
        retryable: false,
        raw: error,
      };
    }
    return { code: 'UNKNOWN', message: '采集执行失败，请稍后重试', retryable: false, raw: error };
  }
}
