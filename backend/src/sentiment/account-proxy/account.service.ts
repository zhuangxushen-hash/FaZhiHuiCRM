import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { Page } from 'playwright';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { PlaywrightProvider } from '../crawler-provider/playwright.provider';
import { XhsProvider } from '../crawler-provider/xhs.provider';
import { WeiboProvider } from '../crawler-provider/weibo.provider';
import { BrowserManager } from '../crawler-provider/browser-manager';
import { AvatarCacheService } from './avatar-cache.service';
import { decryptSecret, encryptSecret, maskCookie } from '../utils/sentiment-crypto.util';
import { SENTIMENT_ACCOUNT_STATUS } from '../sentiment.constants';

// 扫码登录会话（内存态，不落库；二维码本身有时效，落库没有意义）
export interface LoginSession {
  accountId: string;
  qrcode: string;
  // verification：平台要求二次验证（身份验证/安全验证等），等待人工处理
  status: 'waiting' | 'verification' | 'success' | 'expired' | 'failed';
  message: string;
  // 二次验证类型，如 身份验证 / 安全验证 / 滑块验证 / 短信验证
  verification_type?: string;
  // 是否已拿到人脸验证二维码：进入刷脸阶段后不再用普通登录二维码覆盖
  face_qrcode_ready?: boolean;
  // 人脸出码失败诊断是否已记录，避免每轮轮询重复刷日志
  face_logged?: boolean;
  updatedAt: Date;
}

/**
 * 平台采集账号服务（共享资源池，仅平台运营可见）
 * 登录态只保存密文 Cookie 与本地浏览器 Profile，接口一律返回掩码。
 */
@Injectable()
export class AccountService implements OnModuleDestroy {
  private readonly logger = new Logger(AccountService.name);
  private readonly loginSessions = new Map<string, LoginSession>();
  private readonly loginPages = new Map<string, Page>();
  // 短信验证码登录会话：保存已填入手机号的登录页，等待提交验证码
  private readonly smsPages = new Map<string, Page>();
  private readonly loginTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    private readonly browserManager: BrowserManager,
    private readonly playwrightProvider: PlaywrightProvider,
    private readonly xhsProvider: XhsProvider,
    private readonly weiboProvider: WeiboProvider,
    private readonly avatarCacheService: AvatarCacheService,
  ) {}

  // 按账号平台选择浏览器登录提供者：抖音、小红书与微博的登录页、登录态判定、二维码结构都不同
  private resolveBrowserProvider(
    platform: string,
  ): PlaywrightProvider | XhsProvider | WeiboProvider {
    if (platform === 'xhs') {
      return this.xhsProvider;
    }
    if (platform === 'weibo') {
      return this.weiboProvider;
    }
    return this.playwrightProvider;
  }

  // 平台展示名，用于登录提示文案
  private platformLabel(platform: string): string {
    if (platform === 'xhs') {
      return '小红书';
    }
    if (platform === 'weibo') {
      return '微博';
    }
    return '抖音';
  }

  // 各平台登录态 Cookie 所在域名
  private cookieDomain(platform: string): string {
    if (platform === 'xhs') {
      return 'xiaohongshu.com';
    }
    if (platform === 'weibo') {
      return 'weibo.com';
    }
    return 'douyin.com';
  }

  // 账号列表，只返回掩码字段
  async list(params: { platform?: string; status?: string } = {}): Promise<any[]> {
    const query = this.accountRepository.createQueryBuilder('account');
    if (params.platform) {
      query.andWhere('account.platform = :platform', { platform: params.platform });
    }
    if (params.status) {
      query.andWhere('account.status = :status', { status: params.status });
    }
    query.orderBy('account.created_at', 'DESC');
    const rows = await query.getMany();
    return rows.map((row) => this.toSafeView(row));
  }

  // 账号详情
  async getById(id: string): Promise<SentimentAccount> {
    const account = await this.accountRepository.findOne({ where: { id } });
    if (!account) {
      throw new NotFoundException('采集账号不存在');
    }
    return account;
  }

  // 账号安全视图：不返回密文与 Profile 标识
  toSafeView(account: SentimentAccount): Record<string, any> {
    return {
      id: account.id,
      name: account.name,
      platform: account.platform,
      login_type: account.login_type,
      status: account.status,
      cookie_hint: account.cookie_hint,
      // 有缓存头像时前端才去拉取图片
      has_avatar: !!account.avatar_cached_at,
      last_checked_at: account.last_checked_at,
      error_msg: account.error_msg,
      // 固定出口代理：前端按代理列表回显名称
      proxy_id: account.proxy_id || null,
      created_at: account.created_at,
      updated_at: account.updated_at,
    };
  }

  // 新增账号，自动生成 Profile 标识
  async create(data: {
    name: string;
    platform: string;
    login_type?: string;
    proxy_id?: string | null;
  }): Promise<Record<string, any>> {
    if (!data.name) {
      throw new BadRequestException('账号名称不能为空');
    }
    if (!data.platform) {
      throw new BadRequestException('请选择所属平台');
    }
    const account = this.accountRepository.create({
      name: data.name,
      platform: data.platform,
      login_type: data.login_type || 'qrcode',
      status: SENTIMENT_ACCOUNT_STATUS.UNBOUND,
      // 账号固定出口代理，未指定则跟随任务代理或直连
      proxy_id: data.proxy_id || null,
      profile_key: `acc_${randomUUID().replace(/-/g, '')}`,
    });
    const saved = await this.accountRepository.save(account);
    return this.toSafeView(saved);
  }

  // 修改账号名称、登录方式与固定出口代理
  async update(
    id: string,
    data: { name?: string; login_type?: string; proxy_id?: string | null },
  ): Promise<Record<string, any>> {
    const account = await this.getById(id);
    if (data.name) {
      account.name = data.name;
    }
    if (data.login_type) {
      account.login_type = data.login_type;
    }
    // 显式传入 proxy_id 才更新：空值表示解绑固定代理，改为跟随任务代理或直连
    if (data.proxy_id !== undefined) {
      account.proxy_id = data.proxy_id || null;
    }
    const saved = await this.accountRepository.save(account);
    return this.toSafeView(saved);
  }

  // 删除账号，同时关闭该账号的浏览器上下文
  async remove(id: string): Promise<void> {
    const account = await this.getById(id);
    this.stopLoginSession(id);
    await this.browserManager.close(account.profile_key);
    await this.accountRepository.delete(id);
  }

  // 发起扫码登录：立即返回等待状态，浏览器准备与二维码抓取在后台进行，避免接口超时
  async startQrcodeLogin(id: string, force = false): Promise<LoginSession> {
    const account = await this.getById(id);
    const existing = this.loginSessions.get(id);
    if (force && existing) {
      await this.stopLoginSession(id);
      // 重新扫码前释放旧浏览器上下文，避免残留 Chromium 占用 Profile 导致新二维码打不开
      await this.browserManager.close(account.profile_key);
    }
    // 仅复用 3 分钟内的等待会话，避免展示已失效的旧二维码
    if (
      existing &&
      existing.status === 'waiting' &&
      Date.now() - new Date(existing.updatedAt).getTime() < 180000
    ) {
      return existing;
    }
    if (existing && existing.status === 'waiting') {
      await this.stopLoginSession(id);
    }
    const session: LoginSession = {
      accountId: id,
      qrcode: '',
      status: 'waiting',
      message: '正在打开登录页面，请稍候',
      updatedAt: new Date(),
    };
    this.loginSessions.set(id, session);
    // 后台准备二维码，前端通过查询接口轮询结果
    void this.prepareQrcodeLogin(account, session);
    return session;
  }

  // 打开登录页并抓取二维码，完成后启动登录结果轮询
  private async prepareQrcodeLogin(
    account: SentimentAccount,
    session: LoginSession,
  ): Promise<void> {
    try {
      const provider = this.resolveBrowserProvider(account.platform);
      const result = await provider.openQrcodeLogin(account.profile_key);
      if (result.alreadyLoggedIn) {
        session.status = 'success';
        session.message = '账号已是登录状态';
        session.updatedAt = new Date();
        await this.markValid(account);
        return;
      }
      session.qrcode = result.qrcode;
      session.message = `请使用${this.platformLabel(account.platform)} App 扫码登录`;
      session.updatedAt = new Date();
      this.loginPages.set(account.id, result.page);
      this.startLoginPolling(account, result.page, provider);
    } catch (error) {
      session.status = 'failed';
      session.message = (error as Error).message;
      session.updatedAt = new Date();
      await this.accountRepository.update(account.id, {
        status: SENTIMENT_ACCOUNT_STATUS.EXPIRED,
        error_msg: (error as Error).message,
        last_checked_at: new Date(),
      });
    }
  }

  // 发送短信验证码：打开登录面板并填入手机号，触发抖音下发验证码
  async sendSmsCode(id: string, phone: string): Promise<Record<string, any>> {
    if (!/^1\d{10}$/.test(phone || '')) {
      throw new BadRequestException('请输入正确的 11 位手机号');
    }
    const account = await this.getById(id);
    // 同一账号同时只保留一条登录通道
    await this.stopLoginSession(id);
    const oldPage = this.smsPages.get(id);
    if (oldPage) {
      await this.playwrightProvider.closePage(oldPage);
      this.smsPages.delete(id);
    }
    const provider = this.resolveBrowserProvider(account.platform);
    const page = await provider.openSmsLogin(account.profile_key, phone);
    this.smsPages.set(id, page);
    return { sent: true, message: '验证码已下发，请查看手机短信' };
  }

  // 提交短信验证码完成登录
  async verifySmsCode(id: string, code: string): Promise<Record<string, any>> {
    if (!/^\d{4,6}$/.test(code || '')) {
      throw new BadRequestException('请输入收到的短信验证码');
    }
    const account = await this.getById(id);
    const page = this.smsPages.get(id);
    if (!page) {
      throw new BadRequestException('请先获取短信验证码');
    }
    try {
      const provider = this.resolveBrowserProvider(account.platform);
      const state = await provider.submitSmsCode(account.profile_key, page, code);
      if (state === 'valid') {
        await this.markValid(account);
        await provider.closePage(page);
        this.smsPages.delete(id);
        return { status: 'success', message: '登录成功' };
      }
      if (state === 'restricted') {
        // 保留页面等待人工完成身份验证，验证完成后可通过账号检测同步登录态
        return {
          status: 'identity_required',
          message: `验证码已通过，${this.platformLabel(account.platform)}要求完成安全验证，请在浏览器窗口或手机端按提示处理后重新检测登录态`,
        };
      }
      return { status: 'failed', message: '验证码不正确或已过期，请重新获取' };
    } catch (error) {
      await this.accountRepository.update(account.id, {
        status: SENTIMENT_ACCOUNT_STATUS.EXPIRED,
        error_msg: (error as Error).message,
        last_checked_at: new Date(),
      });
      throw new BadRequestException((error as Error).message);
    }
  }

  // 查询扫码登录进度
  getQrcodeSession(id: string): LoginSession {
    const session = this.loginSessions.get(id);
    if (!session) {
      throw new NotFoundException('当前没有进行中的扫码登录，请重新发起');
    }
    return session;
  }

  // 轮询登录结果：最长等待 600 秒，期间同步刷新二维码快照并检测二次验证
  private startLoginPolling(
    account: SentimentAccount,
    page: Page,
    provider: PlaywrightProvider | XhsProvider | WeiboProvider,
  ): void {
    const deadline = Date.now() + 600000;
    // 记录最近一次下发的二维码，用于判断页面上的二维码是否已刷新
    let lastQrcode = this.loginSessions.get(account.id)?.qrcode || '';
    let ticks = 0;
    // 页面跳转瞬间可能短暂出现登录用户信息，连续两次判定有效才保存 Cookie
    let validStreak = 0;
    const timer = setInterval(async () => {
      try {
        // 用户关闭了登录窗口时直接结束会话，避免继续空转
        if (!page || page.isClosed()) {
          const session = this.loginSessions.get(account.id);
          if (session && (session.status === 'waiting' || session.status === 'verification')) {
            session.status = 'failed';
            session.message = '登录窗口已关闭，请重新发起扫码';
            session.updatedAt = new Date();
          }
          this.stopLoginSession(account.id);
          return;
        }
        const state = await provider.checkLogin(account.profile_key, page);
        // 网络被风控拦截时二维码页会被安全限制页替换，继续轮询没有意义，直接提示换网络
        if (state === 'restricted') {
          const session = this.loginSessions.get(account.id);
          if (session) {
            session.status = 'failed';
            session.message = '当前网络被平台风控拦截，请切换网络或配置代理后重试';
            session.updatedAt = new Date();
          }
          this.stopLoginSession(account.id);
          return;
        }
        if (state === 'valid') {
          validStreak += 1;
          if (validStreak < 2) {
            return;
          }
          await this.markValid(account);
          const session = this.loginSessions.get(account.id);
          if (session) {
            session.status = 'success';
            session.message = '登录成功';
            session.updatedAt = new Date();
          }
          this.stopLoginSession(account.id);
          return;
        }
        validStreak = 0;

        // 抖音二维码会周期性刷新，这里同步最新快照，保证前端展示的码始终可用
        // 进入人脸验证阶段后不再用普通登录二维码覆盖刷脸二维码
        const snapshot = await provider.readQrcodeSnapshot(page);
        const activeSession = this.loginSessions.get(account.id);
        if (snapshot && snapshot !== lastQrcode && !activeSession?.face_qrcode_ready) {
          lastQrcode = snapshot;
          if (activeSession) {
            activeSession.qrcode = snapshot;
            activeSession.updatedAt = new Date();
          }
        }

        // 扫码后平台可能要求二次验证（身份验证/安全验证/滑块/短信），检测到就把状态回传前端
        // 与原项目一致：不自动绕过验证，等人工在手机或浏览器窗口处理完再继续判定登录态
        const verification = await provider.detectManualVerification(page);
        const current = this.loginSessions.get(account.id);
        if (current) {
          if (verification.required) {
            current.status = 'verification';
            current.verification_type = verification.label;
            current.message = `平台要求完成${verification.label}：${verification.detail || '请在页面提示的位置完成验证'}`;
            current.updatedAt = new Date();
          } else if (current.status === 'verification') {
            // 验证已完成后回到等待态，继续等登录结果
            current.status = 'waiting';
            current.verification_type = '';
            current.message = current.face_qrcode_ready
              ? '请使用抖音 App 扫码，在手机上完成人脸验证'
              : '验证已提交，正在等待登录结果';
            current.updatedAt = new Date();
          }
        }

        // 抖音身份验证：点击页面上的“人脸识别”入口，抓取刷脸二维码给前端展示
        // 不绕过验证，由用户用手机抖音 App 扫码完成人脸
        if (
          provider instanceof PlaywrightProvider &&
          current?.verification_type === '身份验证' &&
          !current.face_qrcode_ready
        ) {
          const faceQrcode = await provider.captureFaceVerifyQrcode(page).catch(() => '');
          if (faceQrcode) {
            current.qrcode = faceQrcode;
            current.face_qrcode_ready = true;
            current.message = '请使用抖音 App 扫码，在手机上完成人脸验证';
            current.updatedAt = new Date();
          } else if (!current.face_logged) {
            // 出码失败只记录一次诊断：页面地址与文本便于定位验证页结构
            current.face_logged = true;
            const pageUrls = (page.context()?.pages() || []).map((item) => item.url()).join(' | ');
            const pageText = await page
              .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 200))
              .catch(() => '');
            this.logger.warn(`人脸验证出码失败诊断：pages=${pageUrls} 文本=${pageText}`);
          }
        }

        // 每 5 次轮询记录一次诊断信息，便于定位扫码后仍判定未登录的原因
        ticks += 1;
        if (ticks % 5 === 0) {
          if (account.platform === 'xhs') {
            // 小红书登录标记是 web_session，页面结构比抖音简单，只记录关键项
            const cookies = await this.browserManager.readCookies(account.profile_key, 'xiaohongshu.com');
            const hasSession = cookies.some((item) => item.name === 'web_session' && item.value);
            const pageInfo = await page
              .evaluate(() => ({
                title: document.title,
                loggedIn: Boolean((window as any).__INITIAL_STATE__?.user?.userInfo?.userId),
                text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
              }))
              .catch(() => null);
            // 本地开发时保存登录页截图，便于确认扫码后页面停在待确认还是二维码失效
            if (process.env.NODE_ENV === 'development') {
              await page.screenshot({ path: '/tmp/xhs_login_page.png' }).catch(() => null);
            }
            this.logger.log(
              `小红书扫码登录诊断：url=${page.url()} title=${pageInfo?.title || '未知'} ` +
                `页面登录态=${pageInfo?.loggedIn ? '已登录' : '未登录'} ` +
                `web_session=${hasSession ? '有' : '无'} cookie数=${cookies.length} ` +
                `页面文本=${pageInfo?.text || '空'}`,
            );
          } else if (account.platform === 'weibo') {
            // 微博登录标记是 SSOLoginState，游客也会有 SUB，单独记录便于定位扫码后未判定的原因
            const cookies = await this.browserManager.readAllCookies(account.profile_key, 'weibo');
            const ssoState = cookies.find((item) => item.name === 'SSOLoginState');
            const sub = cookies.find((item) => item.name === 'SUB');
            const pageText = await page
              .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 100))
              .catch(() => '');
            // 本地开发时保存登录页截图，便于确认扫码后页面停在待确认还是已跳转
            if (process.env.NODE_ENV === 'development') {
              await page.screenshot({ path: '/tmp/weibo_login_page.png' }).catch(() => null);
            }
            this.logger.log(
              `微博扫码登录诊断：url=${page.url()} SSOLoginState=${ssoState ? '有' : '无'} ` +
                `SUB=${sub ? '有' : '无'} cookie数=${cookies.length} 页面文本=${pageText || '空'}`,
            );
          } else {
            const cookies = await this.browserManager.readAllCookies(account.profile_key);
            const loginFlag = cookies.find((item) => item.name === 'LOGIN_STATUS');
            const hasSession = cookies.some(
              (item) =>
                item.name === 'sessionid' || item.name === 'sessionid_ss' || item.name === 'sid_tt',
            );
            const pageInfo = await page
              .evaluate(() => {
                const panel = document.querySelector('#login-panel-new');
                return {
                  title: document.title,
                  hasPanel: !!panel,
                  panelText: panel ? (panel.textContent || '').replace(/\s+/g, ' ').slice(0, 100) : '',
                  hasUserLogin: window.localStorage.getItem('HasUserLogin') || '',
                };
              })
              .catch(() => null);
            this.logger.log(
              `扫码登录诊断：url=${page.url()} title=${pageInfo?.title || '未知'} ` +
                `面板=${pageInfo?.hasPanel ? '有' : '无'} 面板文本=${pageInfo?.panelText || '空'} ` +
                `localStorage=${pageInfo?.hasUserLogin || '空'} sessionid=${hasSession ? '有' : '无'} ` +
                `LOGIN_STATUS=${loginFlag ? loginFlag.value : '缺失'} 码指纹=${lastQrcode.slice(-16)} ` +
                `cookie数=${cookies.length}`,
            );
          }
        }

        if (Date.now() > deadline) {
          const session = this.loginSessions.get(account.id);
          if (session) {
            const wasVerifying = session.status === 'verification';
            session.status = 'expired';
            session.message = wasVerifying
              ? '等待二次验证超时，请重新发起扫码'
              : '二维码已过期，请重新获取';
            session.updatedAt = new Date();
          }
          this.stopLoginSession(account.id);
        }
      } catch (error) {
        this.logger.error(`扫码登录轮询失败：${(error as Error).message}`);
        this.stopLoginSession(account.id);
      }
    }, 2000);
    this.loginTimers.set(account.id, timer);
  }

  // 结束登录会话并关闭临时页面
  private async stopLoginSession(accountId: string): Promise<void> {
    const timer = this.loginTimers.get(accountId);
    if (timer) {
      clearInterval(timer);
      this.loginTimers.delete(accountId);
    }
    const page = this.loginPages.get(accountId);
    if (page) {
      this.loginPages.delete(accountId);
      await this.playwrightProvider.closePage(page);
    }
  }

  // 标记账号登录态有效，并保存加密 Cookie
  private async markValid(account: SentimentAccount): Promise<void> {
    // 微博登录态分散在 weibo.com 与 weibo.cn 两个域名，只取一个域名会导致后续恢复登录失效
    const cookies =
      account.platform === 'weibo'
        ? await this.browserManager.readAllCookies(account.profile_key, 'weibo')
        : await this.browserManager.readCookies(
            account.profile_key,
            this.cookieDomain(account.platform),
          );
    const cookieString = cookies.map((item) => `${item.name}=${item.value}`).join('; ');
    await this.accountRepository.update(account.id, {
      status: SENTIMENT_ACCOUNT_STATUS.VALID,
      encrypted_cookie: encryptSecret(cookieString),
      cookie_hint: maskCookie(cookieString),
      last_checked_at: new Date(),
      error_msg: null,
      // 登录态恢复有效后清除风控冷却，允许重新参与采集
      restricted_until: null as unknown as Date,
    });
    // 头像抓取较慢，后台执行，不阻塞登录结果返回
    void this.refreshAvatar(account);
  }

  // 抓取并缓存账号头像：抓不到时保留原头像，不影响登录态
  private async refreshAvatar(account: SentimentAccount): Promise<void> {
    try {
      const provider = this.resolveBrowserProvider(account.platform);
      const avatarUrl = await provider.captureAvatar(account.profile_key);
      if (!avatarUrl) {
        return;
      }
      const cached = await this.avatarCacheService.cache(account.id, avatarUrl);
      await this.accountRepository.update(account.id, {
        platform_avatar_url: avatarUrl,
        avatar_cached_at: cached ? new Date() : account.avatar_cached_at || null,
      });
    } catch (error) {
      this.logger.warn(`账号头像抓取失败：${(error as Error).message}`);
    }
  }

  // 读取账号头像字节：优先本地缓存，缓存缺失时按平台地址补一次
  async readAvatar(id: string): Promise<{ buffer: Buffer; contentType: string } | null> {
    const account = await this.getById(id);
    const cached = this.avatarCacheService.read(account.id);
    if (cached) {
      return cached;
    }
    if (!account.platform_avatar_url) {
      return null;
    }
    const ok = await this.avatarCacheService.cache(account.id, account.platform_avatar_url);
    if (!ok) {
      return null;
    }
    await this.accountRepository.update(account.id, { avatar_cached_at: new Date() });
    return this.avatarCacheService.read(account.id);
  }

  // 供运行层在登录态恢复成功后同步账号状态
  async markValidById(id: string): Promise<void> {
    const account = await this.getById(id);
    await this.markValid(account);
  }

  // Cookie 导入
  async importCookie(id: string, cookie: string): Promise<Record<string, any>> {
    const account = await this.getById(id);
    if (!cookie) {
      throw new BadRequestException('请粘贴 Cookie 内容');
    }
    const state = await this.resolveBrowserProvider(account.platform).importCookies(
      account.profile_key,
      cookie,
    );
    const status =
      state === 'valid' ? SENTIMENT_ACCOUNT_STATUS.VALID : SENTIMENT_ACCOUNT_STATUS.EXPIRED;
    await this.accountRepository.update(id, {
      login_type: 'cookie',
      status,
      encrypted_cookie: encryptSecret(cookie),
      cookie_hint: maskCookie(cookie),
      last_checked_at: new Date(),
      error_msg: state === 'valid' ? null : 'Cookie 无效或已过期',
    });
    if (state === 'valid') {
      await this.refreshAvatar(account);
    }
    return this.toSafeView(await this.getById(id));
  }

  // 检测登录态
  async checkLogin(id: string): Promise<Record<string, any>> {
    const account = await this.getById(id);
    await this.accountRepository.update(id, { status: SENTIMENT_ACCOUNT_STATUS.CHECKING });
    try {
      const state = await this.resolveBrowserProvider(account.platform).checkLogin(
        account.profile_key,
      );
      // 网络被风控拦截时单独标记为受限，避免误报成登录失效让运营反复扫码
      const status =
        state === 'valid'
          ? SENTIMENT_ACCOUNT_STATUS.VALID
          : state === 'restricted'
            ? SENTIMENT_ACCOUNT_STATUS.RESTRICTED
            : SENTIMENT_ACCOUNT_STATUS.EXPIRED;
      await this.accountRepository.update(id, {
        status,
        last_checked_at: new Date(),
        error_msg:
          state === 'valid'
            ? null
            : state === 'restricted'
              ? '当前网络被平台风控拦截，请切换网络或配置代理后重新检测'
              : '登录态已失效，请重新登录',
      });
      // 检测同时刷新头像，保持账号资源展示与平台一致
      if (state === 'valid') {
        await this.refreshAvatar(account);
      }
    } catch (error) {
      await this.accountRepository.update(id, {
        status: SENTIMENT_ACCOUNT_STATUS.EXPIRED,
        last_checked_at: new Date(),
        error_msg: (error as Error).message,
      });
    }
    return this.toSafeView(await this.getById(id));
  }

    // 为任务挑选可用账号：优先使用指定账号，否则取该平台最近一次有效的账号
  async resolveUsableAccount(
    platform: string,
    preferredId?: string,
    excludeIds: string[] = [],
  ): Promise<SentimentAccount | null> {
    const now = new Date();
    // 处于风控冷却期的账号直接跳过，避免连续触发风控把账号打死
    const inCooldown = (account: SentimentAccount | null): boolean =>
      Boolean(account?.restricted_until && account.restricted_until > now);
    if (preferredId) {
      const preferred = await this.accountRepository.findOne({ where: { id: preferredId } });
      // 指定账号必须与任务平台一致，避免用抖音账号跑小红书任务
      if (
        preferred &&
        preferred.status === SENTIMENT_ACCOUNT_STATUS.VALID &&
        preferred.platform === platform &&
        !inCooldown(preferred) &&
        !excludeIds.includes(preferred.id)
      ) {
        return preferred;
      }
    }
    const fallback = await this.accountRepository.findOne({
      where: {
        platform,
        status: SENTIMENT_ACCOUNT_STATUS.VALID,
        id: excludeIds.length ? Not(In(excludeIds)) : undefined,
      },
      order: { last_checked_at: 'DESC' },
    });
    return inCooldown(fallback) ? null : fallback;
  }

  // 标记账号命中平台风控：进入冷却期，期间不再自动用于采集
  async markRestricted(id: string, message: string, hours = 6): Promise<void> {
    const until = new Date(Date.now() + hours * 60 * 60 * 1000);
    await this.accountRepository.update(id, {
      status: SENTIMENT_ACCOUNT_STATUS.RESTRICTED,
      error_msg: message,
      restricted_until: until,
      last_checked_at: new Date(),
    });
    this.logger.warn(`账号 ${id} 命中风控，冷却至 ${until.toISOString()}`);
  }

  // 读取账号明文 Cookie（仅供采集运行时写入浏览器，禁止对外返回）
  async resolveCookie(account: SentimentAccount): Promise<string> {
    if (!account.encrypted_cookie) {
      return '';
    }
    return decryptSecret(account.encrypted_cookie);
  }

  // 服务停止时清理登录轮询
  async onModuleDestroy(): Promise<void> {
    for (const accountId of [...this.loginTimers.keys()]) {
      await this.stopLoginSession(accountId);
    }
  }
}
