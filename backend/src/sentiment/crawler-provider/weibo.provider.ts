import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Page } from 'playwright';
import { BrowserManager } from './browser-manager';
import { humanMouseJitter, humanPause, humanWheelScroll } from './humanize.util';
import { ProviderRegistry } from './provider.registry';
import {
  CrawlerProvider,
  CrawlError,
  LoginState,
  NormalizedContent,
  ProviderDeclaration,
  ProviderError,
  TaskInput,
} from './crawler-provider.interface';

// 微博博文详情：采集入库、链接导入与举报书证据抓取共用同一份结构
export interface WeiboPostDetail {
  mid: string;
  url: string;
  title: string;
  text: string;
  publishTime: Date;
  author: {
    uid: string;
    nickname: string;
    avatar: string;
    homeUrl: string;
  };
  interact: {
    liked: number;
    comment: number;
    repost: number;
  };
  images: string[];
  coverUrl: string;
  comments: Array<{ author: string; content: string; time: Date }>;
  raw: any;
}

// 微博采集与登录
// 采用移动端 m.weibo.cn 页面内调用平台自身接口，不逆向签名算法
@Injectable()
export class WeiboProvider implements CrawlerProvider, OnModuleInit {
  private readonly logger = new Logger(WeiboProvider.name);

  readonly declaration: ProviderDeclaration = {
    id: 'playwright-weibo',
    name: '微博浏览器采集（Playwright）',
    supportedPlatforms: ['weibo'],
    supportedLoginTypes: ['qrcode', 'cookie'],
    capabilities: {
      comments: true,
      secondaryComments: false,
      timeFilter: true,
      proxyBinding: false,
      serverMode: true,
    },
  };

  private static readonly HOME_URL = 'https://m.weibo.cn';
  private static readonly DESKTOP_HOME = 'https://weibo.com';
  private static readonly LOGIN_URL =
    'https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog';
  // 微博登录二维码在登录框中，不同版本容器不同，按顺序尝试
  private static readonly QRCODE_SELECTORS = [
    'img[src*="qr.weibo.cn"]',
    'img[src*="qr"]',
    '.qrcode img',
    '#login_form img',
    'img[src^="data:image"]',
  ];

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  onModuleInit(): void {
    this.providerRegistry.register(this);
  }

  // 读取微博登录态：以移动端 /api/config 的 login 标记为准，Cookie 只做辅助
  async checkLogin(profileKey: string, page?: Page): Promise<LoginState> {
    // 扫码轮询传入的是登录二维码页，跳转会让二维码失效，因此只按 Cookie 与页面标记判定
    if (page && !page.isClosed()) {
      if (await this.hasLoginCookie(profileKey)) {
        return 'valid';
      }
      // 登录成功后页面会跳回微博站内，再按页面登录态兜底判定
      const userId = await page
        .evaluate(() => (window as any).$CONFIG?.user?.id || '')
        .catch(() => '');
      return userId ? 'valid' : 'expired';
    }
    const probe = await this.browserManager.newPage(profileKey);
    try {
      if (!probe.url().includes('weibo.cn')) {
        await probe.goto(WeiboProvider.HOME_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await probe.waitForTimeout(2000);
      }
      const config = await probe
        .evaluate(async () => {
          try {
            const response = await fetch('/api/config', { credentials: 'include' });
            const json = await response.json();
            return json?.data || null;
          } catch {
            return null;
          }
        })
        .catch(() => null);
      if (config?.login) {
        return 'valid';
      }
      // 接口不可用时回退到 Cookie 判定：微博游客也会下发 SUB/SUBP，只能以 SSOLoginState 作为登录标记
      return (await this.hasLoginCookie(profileKey)) ? 'valid' : 'expired';
    } catch {
      return 'expired';
    } finally {
      if (probe !== page && !probe.isClosed()) {
        await probe.close();
      }
    }
  }

  // 判断登录 Cookie：SSOLoginState 只在登录成功后下发，游客不会有
  private async hasLoginCookie(profileKey: string): Promise<boolean> {
    const cookies = await this.browserManager.readAllCookies(profileKey, 'weibo');
    const loginState = cookies.find((item) => item.name === 'SSOLoginState' && item.value);
    const sub = cookies.find((item) => item.name === 'SUB' && item.value);
    return Boolean(loginState && sub);
  }

  // 打开微博登录页并抓取二维码
  async openQrcodeLogin(
    profileKey: string,
  ): Promise<{ alreadyLoggedIn: boolean; qrcode: string; page: Page }> {
    if ((await this.checkLogin(profileKey)) === 'valid') {
      return { alreadyLoggedIn: true, qrcode: '', page: null };
    }
    const page = await this.browserManager.newPage(profileKey);
    await page.goto(WeiboProvider.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(5000);
    const qrcode = await this.captureQrcode(page);
    // 抓不到二维码时不终止会话，保留登录窗口供人工直接扫码
    return { alreadyLoggedIn: false, qrcode, page };
  }

  // 微博本期开放扫码与 Cookie 两种登录方式，短信登录留给抖音、小红书账号使用
  async openSmsLogin(_profileKey: string, _phone: string): Promise<Page> {
    throw new CrawlError(
      'VERIFICATION_REQUIRED',
      '微博暂不支持验证码登录，请使用扫码登录或导入 Cookie',
    );
  }

  // 微博不支持短信登录，提交验证码时直接给出提示
  async submitSmsCode(_profileKey: string, _page: Page, _code: string): Promise<LoginState> {
    throw new CrawlError(
      'VERIFICATION_REQUIRED',
      '微博暂不支持验证码登录，请使用扫码登录或导入 Cookie',
    );
  }

  // 抓取二维码快照：微博二维码会定时刷新，轮询期间同步最新码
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
      for (const selector of WeiboProvider.QRCODE_SELECTORS) {
        const handle = await page.$(selector).catch(() => null);
        if (!handle) {
          continue;
        }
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

  // 检测登录后的二次验证，只回传状态，不尝试绕过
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
      await page.goto(WeiboProvider.HOME_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(2500);
      const config = await page
        .evaluate(async () => {
          try {
            const response = await fetch('/api/config', { credentials: 'include' });
            const json = await response.json();
            return json?.data || null;
          } catch {
            return null;
          }
        })
        .catch(() => null);
      return String(config?.avatar || '');
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 执行关键词搜索采集：移动端搜索接口按页返回卡片，逐条产出归一化内容
  async *run(input: TaskInput): AsyncGenerator<NormalizedContent> {
    const profileKey = input.profileKey;
    if (!profileKey) {
      throw new CrawlError('LOGIN_EXPIRED', '未选择采集账号，请先在账号资源中绑定登录态');
    }
    if (!input.platforms.includes('weibo')) {
      throw new CrawlError('PROVIDER_UNAVAILABLE', '微博采集引擎仅支持微博平台');
    }
    if ((await this.checkLogin(profileKey)) !== 'valid') {
      throw new CrawlError('LOGIN_EXPIRED', '微博采集账号登录态已失效，请重新扫码登录');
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
      await page.goto(WeiboProvider.HOME_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(2500);
      // 首页加载完成后先做一次人类化停顿与指针微动，避免刚进站就连续请求接口
      await humanMouseJitter(page, input.signal);
      await humanPause(page, 1200, 2800, input.signal);
      for (const keyword of input.keywords) {
        if (input.signal?.aborted) {
          throw new CrawlError('CANCELLED', '任务已被用户停止');
        }
        if (total >= input.maxItems) {
          break;
        }
        input.onLog?.('info', `开始采集微博关键词：${keyword}`);
        for (let pageIndex = 1; pageIndex <= input.maxPages; pageIndex++) {
          if (input.signal?.aborted) {
            throw new CrawlError('CANCELLED', '任务已被用户停止');
          }
          if (total >= input.maxItems) {
            break;
          }
          // 翻页之间插入随机停顿与滚轮动作，打散固定节奏的接口请求特征
          if (pageIndex > 1) {
            await humanWheelScroll(page, 1, 600, input.signal);
            await humanPause(page, 2500, 6000, input.signal);
          }
          const containerId = `100103type=1&q=${keyword}`;
          const apiUrl =
            `/api/container/getIndex?containerid=${encodeURIComponent(containerId)}` +
            `&page_type=searchall&page=${pageIndex}`;
          const json = await page
            .evaluate(async (url) => {
              try {
                const response = await fetch(url, { credentials: 'include' });
                return await response.json();
              } catch {
                return null;
              }
            }, apiUrl)
            .catch(() => null);
          if (!json) {
            input.onLog?.('warn', `微博关键词「${keyword}」第 ${pageIndex} 页请求失败`);
            break;
          }
          const cards: any[] = Array.isArray(json?.data?.cards) ? json.data.cards : [];
          const posts: any[] = [];
          for (const card of cards) {
            if (card?.mblog) {
              posts.push(card.mblog);
            }
            if (Array.isArray(card?.card_group)) {
              for (const group of card.card_group) {
                if (group?.mblog) {
                  posts.push(group.mblog);
                }
              }
            }
          }
          if (posts.length === 0) {
            break;
          }
          // 连续遇到多条早于增量起点的内容即认为已进入历史区间，停止后续翻页
          let oldStreak = 0;
          let pageHasNew = false;
          for (const post of posts) {
            if (input.signal?.aborted) {
              throw new CrawlError('CANCELLED', '任务已被用户停止');
            }
            if (total >= input.maxItems) {
              break;
            }
            const publishTime = this.parseWeiboTime(post?.created_at);
            if (publishTime < cutoff) {
              oldStreak += 1;
              if (oldStreak >= 20) {
                break;
              }
              continue;
            }
            oldStreak = 0;
            const text = this.stripHtml(String(post?.text || ''));
            if (input.excludeWords.some((word) => word && text.includes(word))) {
              continue;
            }
            total += 1;
            pageHasNew = true;
            yield this.normalizePost(post, keyword, text);
          }
          // 整页都早于增量起点时，后续页只会更旧，提前结束翻页
          if (!pageHasNew) {
            break;
          }
        }
        input.onLog?.('info', `关键词「${keyword}」采集完成，累计 ${total} 条`);
        // 关键词之间留出较长间隔，避免短时间内高频搜索触发平台风控
        await humanMouseJitter(page, input.signal);
        await humanPause(page, 6000, 12000, input.signal);
      }
    } finally {
      input.signal?.removeEventListener('abort', onAbort);
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 归一化搜索卡片
  private normalizePost(post: any, keyword: string, text: string): NormalizedContent {
    const mid = String(post?.mid || post?.id || '');
    const user = post?.user || {};
    const images: string[] = Array.isArray(post?.pics)
      ? post.pics.map((item: any) => String(item?.large?.url || item?.url || '')).filter(Boolean)
      : [];
    const cover = String(post?.page_info?.page_pic?.url || images[0] || '');
    return {
      platform: 'weibo',
      sourceKeyword: keyword,
      title: text.slice(0, 120),
      body: text,
      author: String(user?.screen_name || ''),
      publishTime: this.parseWeiboTime(post?.created_at),
      url: mid ? `${WeiboProvider.HOME_URL}/detail/${mid}` : '',
      coverUrl: cover,
      dedupeKey: `weibo:${mid}`,
      rawId: mid,
      collectedAt: new Date(),
      providerId: this.declaration.id,
      extras: {
        uid: String(user?.id || ''),
        avatar: String(user?.profile_image_url || ''),
        liked_count: Number(post?.attitudes_count) || 0,
        comment_count: Number(post?.comments_count) || 0,
        repost_count: Number(post?.reposts_count) || 0,
        is_long_text: Boolean(post?.isLongText),
      },
    };
  }

  // 用指定账号抓取单条微博详情：链接导入与举报书生成共用
  async fetchPostByUrl(profileKey: string, url: string): Promise<WeiboPostDetail | null> {
    if (!profileKey) {
      throw new CrawlError('LOGIN_EXPIRED', '未配置可用的微博采集账号');
    }
    if ((await this.checkLogin(profileKey)) !== 'valid') {
      throw new CrawlError('LOGIN_EXPIRED', '微博采集账号登录态已失效，请重新扫码登录');
    }
    const mid = this.extractMid(url);
    if (!mid) {
      throw new CrawlError('UNKNOWN', '未从链接中解析出微博 ID，请确认链接格式');
    }
    const page = await this.browserManager.newPage(profileKey);
    try {
      const detailUrl = `${WeiboProvider.HOME_URL}/detail/${mid}`;
      await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(3000);
      const json = await page
        .evaluate(async (id) => {
          try {
            const response = await fetch(`/statuses/show?id=${id}`, { credentials: 'include' });
            return await response.json();
          } catch {
            return null;
          }
        }, mid)
        .catch(() => null);
      const post = json?.data || null;
      // 接口失败时从页面正文兜底，至少保留链接与可见文本
      const dom = await page
        .evaluate(() => ({
          text: (document.querySelector('.weibo-text, .m-text, .detail-text')?.textContent || '').trim(),
          nickname: (document.querySelector('.m-text-cut, .profile-nickname, .user-name')?.textContent || '').trim(),
        }))
        .catch(() => ({ text: '', nickname: '' }));
      const text = this.stripHtml(String(post?.text || dom.text || ''));
      if (!post && !text) {
        return null;
      }
      const user = post?.user || {};
      const images: string[] = Array.isArray(post?.pics)
        ? post.pics.map((item: any) => String(item?.large?.url || item?.url || '')).filter(Boolean)
        : [];
      const uid = String(user?.id || '');
      const comments = await this.fetchCommentsOnPage(page, mid);
      return {
        mid,
        url: detailUrl,
        title: text.slice(0, 120),
        text,
        publishTime: this.parseWeiboTime(post?.created_at),
        author: {
          uid,
          nickname: String(user?.screen_name || dom.nickname || ''),
          avatar: String(user?.profile_image_url || ''),
          homeUrl: uid ? `${WeiboProvider.HOME_URL}/u/${uid}` : '',
        },
        interact: {
          liked: Number(post?.attitudes_count) || 0,
          comment: Number(post?.comments_count) || 0,
          repost: Number(post?.reposts_count) || 0,
        },
        images,
        coverUrl: String(post?.page_info?.page_pic?.url || images[0] || ''),
        comments,
        raw: post,
      };
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 抓取评论区：举报书引用典型跟评时使用，失败返回空数组
  async captureComments(
    profileKey: string,
    mid: string,
    maxPages = 2,
  ): Promise<Array<{ author: string; content: string; time: Date }>> {
    const page = await this.browserManager.newPage(profileKey);
    try {
      await page.goto(`${WeiboProvider.HOME_URL}/detail/${mid}`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      await page.waitForTimeout(2500);
      return await this.fetchCommentsOnPage(page, mid, maxPages);
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 在已打开的详情页上抓评论，按 max_id 翻页
  private async fetchCommentsOnPage(
    page: Page,
    mid: string,
    maxPages = 1,
  ): Promise<Array<{ author: string; content: string; time: Date }>> {
    const list: Array<{ author: string; content: string; time: Date }> = [];
    let maxId = '';
    for (let index = 0; index < maxPages; index++) {
      const apiUrl =
        `/comments/hotflow?id=${mid}&mid=${mid}&max_id_type=0` + (maxId ? `&max_id=${maxId}` : '');
      const json = await page
        .evaluate(async (url) => {
          try {
            const response = await fetch(url, { credentials: 'include' });
            return await response.json();
          } catch {
            return null;
          }
        }, apiUrl)
        .catch(() => null);
      const items: any[] = Array.isArray(json?.data) ? json.data : [];
      if (items.length === 0) {
        break;
      }
      for (const item of items) {
        list.push({
          author: String(item?.user?.screen_name || ''),
          content: this.stripHtml(String(item?.text || '')),
          time: this.parseWeiboTime(item?.created_at),
        });
      }
      maxId = String(json?.max_id || '');
      if (!maxId) {
        break;
      }
    }
    return list;
  }

  // 抓取作者主页信息：昵称、UID、简介、粉丝数
  async captureAuthorProfile(
    profileKey: string,
    uid: string,
  ): Promise<{ nickname: string; uid: string; desc: string; followers: number; homeUrl: string } | null> {
    if (!uid) {
      return null;
    }
    const page = await this.browserManager.newPage(profileKey);
    try {
      await page.goto(`${WeiboProvider.HOME_URL}/u/${uid}`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      await page.waitForTimeout(2500);
      const json = await page
        .evaluate(async (id) => {
          try {
            const response = await fetch(
              `/api/container/getIndex?type=uid&value=${id}`,
              { credentials: 'include' },
            );
            return await response.json();
          } catch {
            return null;
          }
        }, uid)
        .catch(() => null);
      const info = json?.data?.userInfo || null;
      if (!info) {
        return null;
      }
      return {
        nickname: String(info.screen_name || ''),
        uid: String(info.id || uid),
        desc: String(info.description || ''),
        followers: Number(info.followers_count) || 0,
        homeUrl: `${WeiboProvider.HOME_URL}/u/${uid}`,
      };
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 从微博链接中解析博文 ID
  extractMid(url: string): string {
    const text = String(url || '').trim();
    const patterns = [
      /weibo\.com\/\d+\/([0-9A-Za-z]+)/,
      /weibo\.com\/detail\/([0-9A-Za-z]+)/,
      /m\.weibo\.cn\/detail\/([0-9A-Za-z]+)/,
      /m\.weibo\.cn\/status\/([0-9A-Za-z]+)/,
      /weibo\.com\/ttarticle\/p\/show\?id=([0-9A-Za-z]+)/,
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        return match[1];
      }
    }
    return '';
  }

  // 解析微博时间文本：兼容“刚刚/分钟前/今天/月-日/完整日期”
  parseWeiboTime(raw: unknown): Date {
    const text = String(raw || '').trim();
    const now = new Date();
    if (!text) {
      return now;
    }
    if (text.includes('刚刚')) {
      return now;
    }
    const minute = text.match(/(\d+)\s*分钟前/);
    if (minute) {
      return new Date(now.getTime() - Number(minute[1]) * 60 * 1000);
    }
    if (text.includes('今天')) {
      const time = text.match(/今天\s*(\d{1,2}):(\d{2})/);
      if (time) {
        const date = new Date(now);
        date.setHours(Number(time[1]), Number(time[2]), 0, 0);
        return date;
      }
      return now;
    }
    const monthDay = text.match(/^(\d{1,2})-(\d{1,2})/);
    if (monthDay) {
      return new Date(now.getFullYear(), Number(monthDay[1]) - 1, Number(monthDay[2]));
    }
    const full = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (full) {
      return new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]));
    }
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? now : parsed;
  }

  // 去掉微博正文里的 HTML 标签与多余空白
  private stripHtml(raw: string): string {
    return raw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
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

  // 写入微博 Cookie 并返回登录态
  async importCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    const cookies = this.parseCookieString(cookieString);
    if (cookies.length === 0) {
      throw new CrawlError('UNKNOWN', 'Cookie 内容格式不正确，未解析到有效字段', false);
    }
    // 微博桌面站与移动站分属两个域名，两边都写入才能保证登录态与采集接口同时可用
    await this.browserManager.addCookies(profileKey, 'weibo.com', cookies);
    await this.browserManager.addCookies(profileKey, 'weibo.cn', cookies);
    return this.checkLogin(profileKey);
  }

  // 用已保存的 Cookie 恢复登录态
  async restoreCookies(profileKey: string, cookieString: string): Promise<LoginState> {
    return this.importCookies(profileKey, cookieString);
  }

  // 关闭临时页面
  async closePage(page: Page): Promise<void> {
    if (page && !page.isClosed()) {
      await page.close();
    }
  }

  // 引擎异常归一化
  normalizeError(error: unknown): ProviderError {
    if (error instanceof CrawlError) {
      return {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        raw: error,
      };
    }
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    this.logger.error(`微博采集异常：${message}`);
    if (/timeout/i.test(message)) {
      return { code: 'TIMEOUT', message: '页面加载超时，请稍后重试', retryable: true, raw: error };
    }
    if (/login|登录/i.test(message)) {
      return { code: 'LOGIN_EXPIRED', message: '微博登录态已失效，请重新扫码登录', retryable: false, raw: error };
    }
    return { code: 'UNKNOWN', message: '微博采集失败，请稍后重试', retryable: true, raw: error };
  }
}
