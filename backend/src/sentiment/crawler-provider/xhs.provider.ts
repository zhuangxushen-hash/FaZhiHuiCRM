import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Page } from 'playwright';
import { BrowserManager } from './browser-manager';
import { ProviderRegistry } from './provider.registry';
import { humanMouseJitter, humanPause, humanWheelScroll, randomInt } from './humanize.util';
import {
  CrawlerProvider,
  CrawlError,
  LoginState,
  NormalizedContent,
  ProviderDeclaration,
  ProviderError,
  TaskInput,
} from './crawler-provider.interface';

// 小红书笔记详情：采集入库与举报书证据抓取共用同一份结构
export interface XhsNoteDetail {
  noteId: string;
  xsecToken: string;
  url: string;
  title: string;
  desc: string;
  type: string;
  publishTime: Date;
  author: {
    userId: string;
    nickname: string;
    avatar: string;
    xsecToken: string;
    redId: string;
  };
  homeUrl: string;
  interact: {
    liked: number;
    collected: number;
    comment: number;
    shared: number;
  };
  coverUrl: string;
  images: string[];
  raw: any;
}

// 小红书账号登录态检测与页面操作
// 实现方式与抖音一致：打开平台页面，拦截平台自身接口，不逆向签名算法。
@Injectable()
export class XhsProvider implements CrawlerProvider, OnModuleInit {
  private readonly logger = new Logger(XhsProvider.name);

  readonly declaration: ProviderDeclaration = {
    id: 'playwright-xhs',
    name: '小红书浏览器采集（Playwright）',
    supportedPlatforms: ['xhs'],
    supportedLoginTypes: ['qrcode', 'cookie'],
    capabilities: {
      comments: false,
      secondaryComments: false,
      timeFilter: true,
      proxyBinding: false,
      serverMode: true,
    },
  };

  private static readonly HOME_URL = 'https://www.xiaohongshu.com';
  private static readonly LOGIN_URL = 'https://www.xiaohongshu.com/login';
  // 搜索接口：小红书已由 v1 迁到 v2，这里只匹配公共后缀，避免版本升级后漏收结果
  private static readonly SEARCH_API = '/search/notes';
  private static readonly FEED_API = '/api/sns/web/v1/feed';
  // 登录页二维码为页面内图片，src 直接是 base64
  private static readonly QRCODE_SELECTOR = 'img.qrcode-img';
  private static readonly PHONE_SELECTOR = 'input[placeholder="输入手机号"]';
  private static readonly CODE_SELECTOR = 'input[placeholder="输入验证码"]';
  private static readonly CODE_BUTTON_SELECTOR = 'span.code-button';
  private static readonly SUBMIT_SELECTOR = 'button.submit';

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.providerRegistry.register(this);
  }

  // 读取小红书登录态
  // 注意：未登录访客同样会拿到 web_session Cookie，不能只看 Cookie 判定；
  // 必须看页面是否被重定向到登录页、页面状态里是否有登录用户ID。
  async checkLogin(profileKey: string, page?: Page): Promise<LoginState> {
    if (page && !page.isClosed()) {
      return this.detectPageLogin(page);
    }
    // 没有现成页面时临时打开首页探测，避免把访客态误判为已登录
    const probe = await this.browserManager.newPage(profileKey);
    try {
      await probe.goto(`${XhsProvider.HOME_URL}/explore`, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await probe.waitForTimeout(4000);
      return await this.detectPageLogin(probe);
    } catch {
      return 'expired';
    } finally {
      if (!probe.isClosed()) {
        await probe.close();
      }
    }
  }

  // 页面级登录态判定：登录页/登录墙视为失效，状态里有 userId 才视为有效
  private async detectPageLogin(page: Page): Promise<LoginState> {
    const currentUrl = page.url() || '';
    // 小红书登录错误页：错误码 300012 或报文含「当前网络存在风险」，代表出口网络被风控
    if (currentUrl.includes('/website-login/error')) {
      let decoded = currentUrl;
      try {
        decoded = decodeURIComponent(currentUrl);
      } catch {
        decoded = currentUrl;
      }
      if (decoded.includes('300012') || decoded.includes('网络存在风险')) {
        return 'restricted';
      }
      return 'expired';
    }
    if ((page.url() || '').includes('/login')) {
      return 'expired';
    }
    const snapshot = await page
      .evaluate(() => {
        // 小红书用 Vue 管理状态，loggedIn / userInfo 都是 ref 对象，必须先解包再判断
        const unwrap = (value: any) => {
          if (value && typeof value === 'object' && ('_rawValue' in value || '_value' in value)) {
            return value._value ?? value._rawValue;
          }
          return value;
        };
        const state = (window as any).__INITIAL_STATE__;
        const user = state?.user || {};
        const userInfo = unwrap(user.userInfo) || {};
        const userId = userInfo.userId || userInfo.user_id;
        const text = (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 800);
        return {
          userId: userId ? String(userId) : '',
          loggedIn: unwrap(user.loggedIn) === true,
          loginWall: text.includes('登录后推荐更懂你的笔记') || text.includes('手机号登录'),
          // 风控提示页正文：当前网络存在风险，请切换可靠网络后重试
          riskBlocked: text.includes('当前网络存在风险') || text.includes('安全限制'),
        };
      })
      .catch(() => null);
    if (snapshot?.userId || snapshot?.loggedIn) {
      return 'valid';
    }
    if (snapshot?.riskBlocked) {
      return 'restricted';
    }
    if (snapshot?.loginWall) {
      return 'expired';
    }
    return 'expired';
  }

  // 打开登录页并抓取二维码：小红书登录页默认同时展示二维码与手机号登录
  async openQrcodeLogin(
    profileKey: string,
  ): Promise<{ alreadyLoggedIn: boolean; qrcode: string; page: Page }> {
    if ((await this.checkLogin(profileKey)) === 'valid') {
      return { alreadyLoggedIn: true, qrcode: '', page: null };
    }
    const page = await this.browserManager.newPage(profileKey);
    await page.goto(XhsProvider.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(4000);
    const qrcode = await this.captureQrcode(page);
    // 抓不到二维码时不终止会话，保留登录窗口供人工直接扫码
    return { alreadyLoggedIn: false, qrcode, page };
  }

  // 打开登录页并填入手机号，点击获取验证码
  async openSmsLogin(profileKey: string, phone: string): Promise<Page> {
    const page = await this.browserManager.newPage(profileKey);
    await page.goto(XhsProvider.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(4000);
    // 登录页默认展示二维码，手机号输入框在右侧；找不到时点「手机号登录」切换
    let phoneInput = page.locator(XhsProvider.PHONE_SELECTOR).first();
    if ((await phoneInput.count().catch(() => 0)) === 0) {
      await page.getByText('手机号登录', { exact: true }).first().click({ timeout: 3000 }).catch(() => null);
      await page.waitForTimeout(1000);
      phoneInput = page.locator(XhsProvider.PHONE_SELECTOR).first();
    }
    if ((await phoneInput.count().catch(() => 0)) === 0) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未找到小红书手机号输入框，请确认登录页已打开');
    }
    await phoneInput.fill(phone).catch(() => null);
    await page.waitForTimeout(500);
    const codeButton = page.locator(XhsProvider.CODE_BUTTON_SELECTOR).first();
    if ((await codeButton.count().catch(() => 0)) > 0) {
      await codeButton.click({ timeout: 5000 }).catch(() => null);
    } else {
      await page.getByText('获取验证码', { exact: true }).first().click({ timeout: 5000 }).catch(() => null);
    }
    return page;
  }

  // 提交短信验证码并返回登录态
  async submitSmsCode(profileKey: string, page: Page, code: string): Promise<LoginState> {
    const codeInput = page.locator(XhsProvider.CODE_SELECTOR).first();
    if ((await codeInput.count().catch(() => 0)) === 0) {
      throw new CrawlError('VERIFICATION_REQUIRED', '未找到小红书验证码输入框');
    }
    await codeInput.fill(code).catch(() => null);
    await page.waitForTimeout(500);
    const submit = page.locator(XhsProvider.SUBMIT_SELECTOR).first();
    if ((await submit.count().catch(() => 0)) > 0) {
      await submit.click({ timeout: 5000 }).catch(() => null);
    } else {
      await page.getByText('登录', { exact: true }).last().click({ timeout: 5000 }).catch(() => null);
    }
    await page.waitForTimeout(7000);
    // 短信登录可能触发滑块或安全验证，检测到就让调用方提示人工处理
    const verification = await this.detectManualVerification(page);
    if (verification.required) {
      return 'restricted';
    }
    return this.checkLogin(profileKey);
  }

  // 抓取二维码快照：二维码 src 已经是 base64，直接返回
  async readQrcodeSnapshot(page: Page): Promise<string> {
    return this.captureQrcode(page);
  }

  // 单次扫描二维码图片，未出现时返回空
  private async captureQrcode(page: Page): Promise<string> {
    if (!page || page.isClosed()) {
      return '';
    }
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const handle = await page.$(XhsProvider.QRCODE_SELECTOR).catch(() => null);
      if (handle) {
        const src = await handle
          .evaluate((node) => (node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src || '')
          .catch(() => '');
        if (typeof src === 'string' && src.startsWith('data:image')) {
          return src;
        }
        if (typeof src === 'string' && src) {
          try {
            const response = await page.request.get(src);
            if (response.ok()) {
              const buffer = await response.body();
              return `data:image/png;base64,${buffer.toString('base64')}`;
            }
          } catch {
            // 远程图片拉取失败时继续等待下一帧
          }
        }
      }
      await page.waitForTimeout(1000);
    }
    return '';
  }

  // 检测扫码/登录后的二次验证，只回传状态，不尝试绕过
  async detectManualVerification(
    page: Page,
  ): Promise<{ required: boolean; label: string; detail: string }> {
    if (!page || page.isClosed()) {
      return { required: false, label: '', detail: '' };
    }
    const url = (page.url() || '').toLowerCase();
    if (['captcha', 'verify', 'challenge', 'risk'].some((marker) => url.includes(marker))) {
      return {
        required: true,
        label: '安全验证',
        detail: '页面已进入验证中间页，请按页面提示完成验证',
      };
    }
    const hit = await page
      .evaluate(() => {
        const markers: Array<{ type: string; words: string[] }> = [
          { type: '身份验证', words: ['身份验证', '人脸验证', '实名验证'] },
          { type: '安全验证', words: ['安全验证', '请完成验证', '请通过验证', '风险验证', '环境异常'] },
          { type: '滑块验证', words: ['拖动滑块', '按住滑块', '滑块验证', '完成拼图'] },
          { type: '短信验证', words: ['短信验证码', '请输入验证码', '验证码已发送'] },
        ];
        const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
        for (const marker of markers) {
          const word = marker.words.find((item) => text.includes(item));
          if (word) {
            const index = text.indexOf(word);
            return { type: marker.type, detail: text.slice(Math.max(0, index - 40), index + 80) };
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

  // 抓取当前登录账号头像，抓不到不影响登录态
  async captureAvatar(profileKey: string): Promise<string> {
    const page = await this.browserManager.newPage(profileKey);
    try {
      await page.goto(XhsProvider.HOME_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(3000);
      const src = await page
        .evaluate(() => {
          // 优先取链接到自己主页的头像图，避免命中笔记卡片里的小头像
          const links = Array.from(document.querySelectorAll('a[href*="/user/profile/"]'));
          for (const link of links) {
            const img = link.querySelector('img') as HTMLImageElement | null;
            if (img && img.currentSrc && img.naturalWidth > 20) {
              return img.currentSrc;
            }
          }
          const avatar = document.querySelector('img.avatar, img[class*="avatar"]') as HTMLImageElement | null;
          return avatar?.currentSrc || '';
        })
        .catch(() => '');
      return typeof src === 'string' ? src.slice(0, 1000) : '';
    } finally {
      await this.closePage(page);
    }
  }

  // 关闭临时页面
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

  // 写入小红书 Cookie 并返回登录态
  async importCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    const cookies = this.parseCookieString(cookieString);
    if (cookies.length === 0) {
      throw new CrawlError('UNKNOWN', 'Cookie 内容格式不正确，未解析到有效字段', false);
    }
    // 小红书登录凭据是会话级 Cookie，浏览器一关就丢，恢复时统一写成 30 天持久化，避免频繁掉线
    const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    await this.browserManager.addCookies(
      profileKey,
      'xiaohongshu.com',
      cookies.map((item) => ({ ...item, expires })),
    );
    return this.checkLogin(profileKey);
  }

  // 用已保存的 Cookie 恢复登录态
  async restoreCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    return this.importCookies(profileKey, cookieString);
  }

  // 执行关键词搜索采集：打开搜索页，滚动触发平台分页接口，再逐条产出归一化内容
  async *run(input: TaskInput): AsyncGenerator<NormalizedContent> {
    const profileKey = input.profileKey;
    if (!profileKey) {
      throw new CrawlError('LOGIN_EXPIRED', '未选择采集账号，请先在账号资源中绑定登录态');
    }
    if (!input.platforms.includes('xhs')) {
      throw new CrawlError('PROVIDER_UNAVAILABLE', '小红书采集引擎仅支持小红书平台');
    }
    if ((await this.checkLogin(profileKey)) !== 'valid') {
      throw new CrawlError('LOGIN_EXPIRED', '小红书采集账号登录态已失效，请重新扫码登录');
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
        input.onLog?.('info', `开始采集小红书关键词：${keyword}`);
        const sort = (input.searchSort ?? 2) === 2 ? 'time_descending' : 'general';
        const searchUrl =
          `${XhsProvider.HOME_URL}/search_result?keyword=${encodeURIComponent(keyword)}` +
          `&source=web_search_result_notes&type=51&sort=${sort}`;
        // 先挂响应监听再打开页面，避免首个搜索响应漏收
        const notes = new Map<string, any>();
        const links = new Map<string, string>();
        const onResponse = async (res: any) => {
          if (!res.url().includes(XhsProvider.SEARCH_API) || res.status() !== 200) {
            return;
          }
          try {
            const json = await res.json();
            const items: any[] = Array.isArray(json?.data?.items) ? json.data.items : [];
            for (const item of items) {
              const card = item?.note_card;
              const noteId = card?.note_id || item?.id;
              if (noteId && card) {
                // xsec_token 在 item 外层，详情页访问依赖它，回填到卡片上供后续使用
                card.xsec_token = item?.xsec_token || card.xsec_token || '';
                notes.set(String(noteId), card);
              }
            }
          } catch {
            // 响应不是 JSON 时忽略
          }
        };
        page.on('response', onResponse);
        try {
          await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
          // 等搜索结果卡片真正出现即继续，不再固定等 3.5 秒
          await page.waitForSelector('a[href*="/explore/"]', { timeout: 8000 }).catch(() => null);
          await humanMouseJitter(page, input.signal);
          await humanPause(page, 1200, 2600, input.signal);
          if (input.signal?.aborted) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          // 登录态失效时会跳登录页，直接给出明确原因
          if (page.url().includes('/login')) {
            throw new CrawlError('LOGIN_EXPIRED', '小红书采集账号登录态已失效，请重新扫码登录');
          }
          // 搜索页默认综合排序，切换到最新排序，保证多次巡检结果稳定
          if (sort === 'time_descending') {
            await page
              .getByText('最新', { exact: true })
              .first()
              .click({ timeout: 3000 })
              .catch(() => null);
            await humanPause(page, 1500, 2800, input.signal);
          }
          // 滚动加载：每次滚动触发一页搜索请求，最多滚动 maxPages 次
          for (let pageIndex = 0; pageIndex < input.maxPages; pageIndex++) {
            if (input.signal?.aborted) {
              throw new CrawlError('CANCELLED', '任务已被用户停止');
            }
            if (notes.size >= input.maxItems) {
              break;
            }
            const before = notes.size;
            // 先像真人一样滚轮阅读两段，再滚到底触发分页，兼顾节奏与加载成功率
            await humanWheelScroll(page, randomInt(1, 2), 800, input.signal);
            await page
              .evaluate(() => window.scrollTo(0, document.body.scrollHeight))
              .catch(() => null);
            await humanPause(page, 1400, 2800, input.signal);
            // 从页面链接补充每条笔记的 xsec_token，详情页访问依赖该参数
            const pageLinks = await page
              .evaluate(() =>
                Array.from(document.querySelectorAll('a[href*="/explore/"]')).map(
                  (node) => (node as HTMLAnchorElement).getAttribute('href') || '',
                ),
              )
              .catch(() => [] as string[]);
            for (const href of pageLinks) {
              const match = href.match(/\/explore\/([0-9a-zA-Z]+)/);
              if (match) {
                links.set(match[1], href.startsWith('http') ? href : `${XhsProvider.HOME_URL}${href}`);
              }
            }
            if (notes.size === before && pageIndex > 2) {
              break;
            }
          }
        } finally {
          page.off('response', onResponse);
        }

        if (notes.size === 0) {
          input.onLog?.('warn', `关键词「${keyword}」未获取到搜索结果，可能是登录态失效或触发风控`);
          continue;
        }

        // 连续遇到多条早于增量起点的内容即认为已翻到历史区间，停止后续翻页
        let oldStreak = 0;
        for (const [noteId, card] of notes) {
          if (input.signal?.aborted) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          if (total >= input.maxItems) {
            break;
          }
          // 新版搜索接口不再返回发布时间，用笔记ID前 8 位时间戳兜底
          const publishTime = new Date(Number(card?.time) || this.timeFromNoteId(noteId));
          if (publishTime < cutoff) {
            oldStreak += 1;
            if (oldStreak >= 20) {
              break;
            }
            continue;
          }
          oldStreak = 0;
          const title = String(card?.display_title || card?.title || '');
          if (input.excludeWords.some((word) => word && title.includes(word))) {
            continue;
          }
          const token = String(card?.xsec_token || '');
          const href = links.get(noteId) || '';
          // 详情页必须带 xsec_token，页面链接缺失时补上，否则证据抓取会失败
          let url = href || `${XhsProvider.HOME_URL}/explore/${noteId}`;
          if (token && !url.includes('xsec_token=')) {
            url += `${url.includes('?') ? '&' : '?'}xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search`;
          }
          total += 1;
          yield this.normalizeNoteCard(card, keyword, url, noteId);
        }
        input.onLog?.('info', `关键词「${keyword}」采集完成，累计 ${total} 条`);
      }
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 归一化搜索结果卡片
  private normalizeNoteCard(
    card: any,
    keyword: string,
    url: string,
    fallbackId = '',
  ): NormalizedContent {
    // 新版接口把笔记ID放在外层 item 上，卡片里没有 note_id，需要调用方回传
    const noteId = String(card?.note_id || fallbackId || '');
    const user = card?.user || {};
    const interact = card?.interact_info || {};
    const cover =
      card?.cover?.url_default ||
      card?.cover?.url_pre ||
      card?.image_list?.[0]?.url_default ||
      card?.image_list?.[0]?.url_pre ||
      '';
    return {
      platform: 'xhs',
      sourceKeyword: keyword,
      title: String(card?.display_title || card?.title || '').slice(0, 120),
      // 搜索卡片不带正文，正文在生成举报书时由详情接口回填
      body: String(card?.desc || ''),
      author: String(user?.nickname || ''),
      publishTime: new Date(Number(card?.time) || this.timeFromNoteId(noteId)),
      url,
      coverUrl: String(cover || ''),
      dedupeKey: `xhs:${noteId}`,
      rawId: noteId,
      collectedAt: new Date(),
      providerId: this.declaration.id,
      extras: {
        user_id: String(user?.user_id || ''),
        xsec_token: String(card?.xsec_token || ''),
        xsec_source: 'pc_search',
        liked_count: Number(interact?.liked_count) || 0,
        collected_count: Number(interact?.collected_count) || 0,
        comment_count: Number(card?.interact_info?.comment_count) || 0,
        shared_count: Number(interact?.shared_count) || 0,
      },
    };
  }

  // 小红书笔记ID前 8 位是十六进制秒级时间戳，搜索卡片缺发布时间时用它兜底
  private timeFromNoteId(noteId: string): number {
    const prefix = String(noteId || '').slice(0, 8);
    if (!/^[0-9a-fA-F]{8}$/.test(prefix)) {
      return 0;
    }
    const seconds = parseInt(prefix, 16);
    // 限定在 2015 年之后且不晚于明天，避免异常ID被当成时间
    if (seconds < 1420070400 || seconds > Math.floor(Date.now() / 1000) + 86400) {
      return 0;
    }
    return seconds * 1000;
  }

  // 用指定账号抓取单篇笔记详情：链接导入与举报书证据抓取共用
  async fetchNoteByUrl(profileKey: string, url: string): Promise<XhsNoteDetail | null> {
    if (!profileKey) {
      throw new CrawlError('LOGIN_EXPIRED', '未配置可用的小红书采集账号');
    }
    if ((await this.checkLogin(profileKey)) !== 'valid') {
      throw new CrawlError('LOGIN_EXPIRED', '小红书采集账号登录态已失效，请重新扫码登录');
    }
    const page = await this.browserManager.newPage(profileKey);
    try {
      return await this.fetchNoteOnPage(page, url);
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 在已打开的页面上抓取单篇笔记详情：拦截 feed 接口，失败时从页面正文兜底
  async fetchNoteOnPage(page: Page, url: string, timeoutMs = 20000): Promise<XhsNoteDetail | null> {
    let card: any = null;
    const onResponse = async (res: any) => {
      if (card || !res.url().includes(XhsProvider.FEED_API) || res.status() !== 200) {
        return;
      }
      try {
        const json = await res.json();
        const items: any[] = Array.isArray(json?.data?.items) ? json.data.items : [];
        const first = items[0]?.note_card;
        if (first) {
          card = first;
        }
      } catch {
        // 响应不是 JSON 时忽略
      }
    };
    page.on('response', onResponse);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      const deadline = Date.now() + timeoutMs;
      while (!card && Date.now() < deadline) {
        await page.waitForTimeout(1000);
      }
      // 短链会重定向到带 xsec_token 的最终地址，必须以最终地址解析
      const finalUrl = page.url() || url;
      if (finalUrl.includes('/login')) {
        throw new CrawlError('LOGIN_EXPIRED', '小红书采集账号登录态已失效，请重新扫码登录');
      }
      return await this.buildDetail(page, finalUrl, card);
    } finally {
      page.off('response', onResponse);
    }
  }

  // 把 feed 响应或页面 DOM 组装成统一详情结构
  private async buildDetail(page: Page, url: string, card: any): Promise<XhsNoteDetail | null> {
    const dom = await page
      .evaluate(() => {
        const pickText = (selectors: string[]) => {
          for (const selector of selectors) {
            const node = document.querySelector(selector);
            const text = (node?.textContent || '').trim();
            if (text) {
              return text;
            }
          }
          return '';
        };
        const bodyText = (document.body?.innerText || '').replace(/\r/g, '');
        const redIdMatch = bodyText.match(/小红书号[：:]\s*([\w-]+)/);
        const homeLink = document.querySelector('a[href*="/user/profile/"]') as HTMLAnchorElement | null;
        return {
          title: pickText(['#detail-title', '.note-content .title', '.note-scroller .title']),
          desc: pickText(['#detail-desc', '.note-content .desc', '.note-scroller .desc', '.note-text']),
          nickname: pickText(['.username', '.author-wrapper .name', '.user-nickname']),
          redId: redIdMatch ? redIdMatch[1] : '',
          homeHref: homeLink?.getAttribute('href') || '',
        };
      })
      .catch(() => ({ title: '', desc: '', nickname: '', redId: '', homeHref: '' }));

    const noteCard = card || {};
    const user = noteCard.user || {};
    const interact = noteCard.interact_info || {};
    const noteId =
      String(noteCard.note_id || '') ||
      (url.match(/\/explore\/([0-9a-zA-Z]+)/) || url.match(/\/discovery\/item\/([0-9a-zA-Z]+)/) || [])[1] ||
      '';
    if (!noteId) {
      return null;
    }
    const token = this.extractToken(url);
    const images: string[] = Array.isArray(noteCard.image_list)
      ? noteCard.image_list
          .map((item: any) => item?.url_default || item?.url_pre || '')
          .filter(Boolean)
      : [];
    const cover = noteCard.cover?.url_default || noteCard.cover?.url_pre || images[0] || '';
    const userId = String(user.user_id || '');
    const userToken = String(user.xsec_token || '');
    const homeUrl = userId
      ? `${XhsProvider.HOME_URL}/user/profile/${userId}${userToken ? `?xsec_token=${encodeURIComponent(userToken)}&xsec_source=pc_note` : ''}`
      : dom.homeHref
        ? dom.homeHref.startsWith('http')
          ? dom.homeHref
          : `${XhsProvider.HOME_URL}${dom.homeHref}`
        : '';
    const title = String(noteCard.title || dom.title || '');
    const desc = String(noteCard.desc || dom.desc || '');
    if (!title && !desc && !noteCard.note_id) {
      return null;
    }
    return {
      noteId,
      xsecToken: token,
      url,
      title,
      desc,
      type: String(noteCard.type || ''),
      publishTime: new Date(Number(noteCard.time) || 0),
      author: {
        userId,
        nickname: String(user.nickname || dom.nickname || ''),
        avatar: String(user.avatar || ''),
        xsecToken: userToken,
        redId: String(user.red_id || dom.redId || ''),
      },
      homeUrl,
      interact: {
        liked: this.parseCount(interact.liked_count),
        collected: this.parseCount(interact.collected_count),
        comment: this.parseCount(interact.comment_count),
        shared: this.parseCount(interact.shared_count),
      },
      coverUrl: String(cover || ''),
      images,
      raw: noteCard,
    };
  }

  // 从笔记链接里取 xsec_token
  extractToken(url: string): string {
    try {
      return new URL(url, XhsProvider.HOME_URL).searchParams.get('xsec_token') || '';
    } catch {
      return '';
    }
  }

  // 解析链接里的笔记ID
  extractNoteId(url: string): string {
    const match = String(url || '').match(/\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/);
    return match ? match[1] : '';
  }

  // 小红书互动数可能是 "1.2万" 这种文本
  private parseCount(value: any): number {
    if (typeof value === 'number') {
      return value;
    }
    const text = String(value || '').trim();
    if (!text) {
      return 0;
    }
    const match = text.match(/([\d.]+)\s*([万wW]?)/);
    if (!match) {
      return 0;
    }
    const base = Number(match[1]) || 0;
    return match[2] ? Math.round(base * 10000) : Math.round(base);
  }

  // 归一化异常
  normalizeError(error: unknown): ProviderError {
    if (error instanceof CrawlError) {
      return { code: error.code, message: error.message, retryable: error.retryable, raw: error };
    }
    const message = error instanceof Error ? error.message : String(error);
    // 风控拦截不是登录失效，重扫也无效，必须换网络出口或代理
    if (message.includes('300012') || message.includes('网络存在风险')) {
      return {
        code: 'ACCOUNT_RESTRICTED',
        message: '小红书判定当前网络存在风险（错误码 300012），请切换网络出口或配置代理后重试',
        retryable: true,
        raw: error,
      };
    }
    if (message.includes('Timeout') || message.includes('timeout')) {
      return { code: 'TIMEOUT', message: '小红书采集超时，请稍后重试', retryable: true, raw: error };
    }
    if (message.includes('Executable doesn') || message.includes('browserType.launch')) {
      return {
        code: 'LAUNCH_FAILED',
        message: '采集浏览器启动失败，请联系管理员检查服务器浏览器环境',
        retryable: false,
        raw: error,
      };
    }
    return { code: 'UNKNOWN', message: '小红书采集执行失败，请稍后重试', retryable: false, raw: error };
  }
}
