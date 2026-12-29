import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { chromium } from 'playwright-extra';
import type { Browser, BrowserContext, Page } from 'playwright';
// puppeteer-extra-plugin-stealth 为 CommonJS export= 导出，改用 import = require 语法避免 .default 取值问题
import stealth = require('puppeteer-extra-plugin-stealth');
import { join } from 'path';

// 注册 stealth 反检测插件：覆盖 navigator.webdriver、chrome 对象、permissions 等自动化特征
chromium.use(stealth());

// Playwright 代理配置
export type PlaywrightProxy = { server: string; username?: string; password?: string };

/**
 * 浏览器上下文管理
 * 1. 按 profile_key 复用同一个持久化上下文，登录态保存在服务器本地目录；
 * 2. 目录路径只在本类内部使用，不写库、不返回前端；
 * 3. 服务停止时统一关闭上下文，避免 Chromium 残留进程；
 * 4. 任务绑定代理时按代理启动，切换代理需要重建上下文（同一 profile 目录不能被两个上下文同时打开）；
 * 5. 账号绑定固定代理时优先走账号出口，保证同一账号的 IP 不漂移。
 */
@Injectable()
export class BrowserManager implements OnModuleDestroy {
  private readonly logger = new Logger(BrowserManager.name);
  private readonly contexts = new Map<string, BrowserContext>();
  // 启动中的上下文，避免并发重复启动同一个 Profile
  private readonly launching = new Map<string, Promise<BrowserContext>>();
  // 记录每个 Profile 当前使用的代理，用于判断是否需要重建
  private readonly contextProxy = new Map<string, string>();
  // 账号固定代理解析器：由模块初始化时注入，浏览器管理层不直接依赖数据库
  private profileProxyResolver:
    | ((profileKey: string) => Promise<PlaywrightProxy | null>)
    | null = null;
  // CDP 模式：直接连接用户本机已登录的真实 Chrome
  private cdpBrowser: Browser | null = null;

  // Profile 根目录：由环境变量指定，默认放在后端进程工作目录下
  private profileRoot(): string {
    return process.env.SENTIMENT_PROFILE_DIR || join(process.cwd(), 'sentiment-profiles');
  }

  // Profile 目录（内部使用，禁止外泄）
  profileDir(profileKey: string): string {
    return join(this.profileRoot(), profileKey);
  }

  // 注册账号固定代理解析器：按 Profile 返回账号绑定的代理，未绑定返回 null
  setProfileProxyResolver(
    resolver: (profileKey: string) => Promise<PlaywrightProxy | null>,
  ): void {
    this.profileProxyResolver = resolver;
  }

  // 解析实际出口：账号固定代理优先，其次任务代理，都没有则直连
  private async resolveEffectiveProxy(
    profileKey: string,
    explicitProxy?: PlaywrightProxy | null,
  ): Promise<PlaywrightProxy | null> {
    if (this.profileProxyResolver) {
      try {
        const bound = await this.profileProxyResolver(profileKey);
        if (bound?.server) {
          return bound;
        }
      } catch (error) {
        // 代理查询异常不能阻断登录与采集，退化为任务代理或直连
        this.logger.warn(`账号固定代理解析失败，本次按任务代理或直连执行：${(error as Error).message}`);
      }
    }
    return explicitProxy || null;
  }

  // 获取（或启动）指定 Profile 的浏览器上下文
  async getContext(
    profileKey: string,
    proxy?: { server: string; username?: string; password?: string } | null,
  ): Promise<BrowserContext> {
    // CDP 模式复用用户日常 Chrome 的登录态，适合平台对自动化浏览器风控较严的场景
    const cdpUrl = process.env.SENTIMENT_CDP_URL;
    if (cdpUrl) {
      if (!this.cdpBrowser?.isConnected()) {
        try {
          this.cdpBrowser = await chromium.connectOverCDP(cdpUrl);
        } catch (error) {
          // 调试端口不可用时给出可操作的提示，避免任务只报“采集失败”无从排查
          throw new Error(
            `无法连接本机 Chrome 调试端口 ${cdpUrl}。请先在终端执行：open -na "Google Chrome" --args --remote-debugging-port=9222`,
          );
        }
        this.logger.log(`已连接本机 Chrome 调试端口：${cdpUrl}`);
      }
      const cdpContext = this.cdpBrowser.contexts()[0];
      if (!cdpContext) {
        throw new Error('CDP 连接的 Chrome 没有可用浏览器上下文');
      }
      this.contexts.set(profileKey, cdpContext);
      return cdpContext;
    }
    const effectiveProxy = await this.resolveEffectiveProxy(profileKey, proxy);
    const wantedProxy = effectiveProxy?.server || '';
    const existing = this.contexts.get(profileKey);
    if (existing) {
      // 浏览器进程退出或崩溃后，缓存里的上下文已经失效，必须重建
      // 持久化上下文的 browser() 恒为 null，只能用一个轻量调用探活
      const alive = await existing
        .cookies()
        .then(() => true)
        .catch(() => false);
      if (!alive) {
        this.logger.warn(`采集浏览器已断开，重新启动上下文：${profileKey}`);
        this.contexts.delete(profileKey);
        this.contextProxy.delete(profileKey);
      } else {
        const currentProxy = this.contextProxy.get(profileKey) || '';
        if (currentProxy === wantedProxy) {
          return existing;
        }
        // 代理发生变更时重建上下文，否则会继续走旧出口
        this.logger.log(`代理变更，重建浏览器上下文：${profileKey}`);
        await this.close(profileKey);
      }
    }
    const pending = this.launching.get(profileKey);
    if (pending) {
      return pending;
    }
    const launchTask = this.launch(profileKey, effectiveProxy);
    this.launching.set(profileKey, launchTask);
    try {
      const context = await launchTask;
      this.contexts.set(profileKey, context);
      this.contextProxy.set(profileKey, wantedProxy);
      return context;
    } finally {
      this.launching.delete(profileKey);
    }
  }

  // 启动持久化上下文
  private async launch(
    profileKey: string,
    proxy?: { server: string; username?: string; password?: string } | null,
  ): Promise<BrowserContext> {
    const headless = process.env.SENTIMENT_HEADLESS !== 'false';
    // 小红书等平台对内置 Chromium 风控较严，可通过环境变量切换为本机真实 Chrome
    const useChrome = process.env.SENTIMENT_BROWSER_CHANNEL === 'chrome';
    const context = await chromium.launchPersistentContext(this.profileDir(profileKey), {
      headless,
      channel: useChrome ? 'chrome' : undefined,
      // 使用窗口真实尺寸，避免固定视口与真实屏幕分辨率不符
      viewport: null,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      // 不再覆盖 User-Agent，保留浏览器真实 UA，避免与 navigator.platform 产生矛盾
      args: ['--disable-blink-features=AutomationControlled'],
      // 任务绑定代理时从这里出口
      proxy: proxy
        ? {
            server: proxy.server,
            username: proxy.username || undefined,
            password: proxy.password || undefined,
          }
        : undefined,
    });
    context.setDefaultTimeout(30000);
    this.logger.log(
      `已启动采集浏览器上下文：${profileKey}${proxy ? `（代理 ${proxy.server}）` : ''}`,
    );
    return context;
  }

  // 打开一个新页面
  async newPage(
    profileKey: string,
    proxy?: { server: string; username?: string; password?: string } | null,
  ): Promise<Page> {
    const context = await this.getContext(profileKey, proxy);
    return context.newPage();
  }

  // 读取指定域名下的 Cookie
  async readCookies(profileKey: string, domain: string): Promise<Array<{ name: string; value: string }>> {
    const context = await this.getContext(profileKey);
    const cookies = await context.cookies(`https://${domain}`);
    return cookies.map((item) => ({ name: item.name, value: item.value }));
  }

  // 读取该 Profile 下的全部 Cookie，domainKeyword 用于按平台过滤（抖音 douyin、微博 weibo）
  // 抖音把登录标记写在 host-only Cookie 上，按域名取会漏读，导致已登录被判成失效
  async readAllCookies(
    profileKey: string,
    domainKeyword = 'douyin',
  ): Promise<Array<{ name: string; value: string; domain: string }>> {
    const context = await this.getContext(profileKey);
    const cookies = await context.cookies();
    return cookies
      .filter((item) => item.domain.includes(domainKeyword))
      .map((item) => ({ name: item.name, value: item.value, domain: item.domain }));
  }

  // 写入 Cookie（用于 Cookie 导入）
  async addCookies(
    profileKey: string,
    domain: string,
    cookies: Array<{ name: string; value: string; expires?: number }>,
  ): Promise<void> {
    const context = await this.getContext(profileKey);
    await context.addCookies(
      cookies.map((item) => ({
        name: item.name,
        value: item.value,
        domain: `.${domain}`,
        path: '/',
        // 传入过期时间才会写成持久化 Cookie，否则浏览器关闭即丢弃
        expires: item.expires,
      })),
    );
  }

  // 关闭指定 Profile 的上下文
  async close(profileKey: string): Promise<void> {
    const context = this.contexts.get(profileKey);
    if (!context) {
      return;
    }
    this.contexts.delete(profileKey);
    this.contextProxy.delete(profileKey);
    // CDP 模式连接的是用户日常 Chrome，不能随任务关闭，只解除引用
    if (process.env.SENTIMENT_CDP_URL) {
      return;
    }
    await context.close();
    this.logger.log(`已关闭采集浏览器上下文：${profileKey}`);
  }

  // 服务停止时关闭全部上下文
  async onModuleDestroy(): Promise<void> {
    for (const profileKey of [...this.contexts.keys()]) {
      await this.close(profileKey);
    }
  }
}
