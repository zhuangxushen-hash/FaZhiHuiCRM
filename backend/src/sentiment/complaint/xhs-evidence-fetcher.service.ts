import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { XhsProvider } from '../crawler-provider/xhs.provider';
import { BrowserManager } from '../crawler-provider/browser-manager';

// 小红书证据抓取结果，字段与抖音证据结构保持一致，举报书渲染层无需区分平台
export interface XhsEvidenceResult {
  uniqueId: string;
  homeUrl: string;
  nickname: string;
  followerCount: number;
  totalFavorited: number;
  diggCount: number;
  commentCount: number;
  collectCount: number;
  shareCount: number;
  desc: string;
  workShot: string;
  profileShot: string;
  coverShot: string;
  commentShot: string;
}

/**
 * 小红书证据抓取
 * 打开笔记页拦截 feed 接口取标题、正文、作者与互动数据，并保存笔记页、作者主页、评论区截图为证据。
 * 必须依赖已登录的小红书账号，未配置账号时返回空，由调用方决定是否降级。
 */
@Injectable()
export class XhsEvidenceFetcherService {
  private readonly logger = new Logger(XhsEvidenceFetcherService.name);

  constructor(
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    private readonly xhsProvider: XhsProvider,
    private readonly browserManager: BrowserManager,
  ) {}

  // 抓取单篇小红书笔记的证据
  async fetch(rawId: string, contentId: string, url: string): Promise<XhsEvidenceResult | null> {
    if (!rawId) {
      return null;
    }
    const account = await this.accountRepository.findOne({
      where: { platform: 'xhs', status: 'valid' },
      order: { last_checked_at: 'DESC' },
    });
    if (!account?.profile_key) {
      this.logger.warn('未配置可用的小红书登录账号，跳过证据抓取');
      return null;
    }
    const profileDir = path.join(process.cwd(), 'sentiment-profiles', account.profile_key);
    // CDP 模式复用日常 Chrome，不依赖本地 Profile 目录
    const useCdp = !!process.env.SENTIMENT_CDP_URL;
    if (!useCdp && !fs.existsSync(profileDir)) {
      this.logger.warn(`小红书登录态目录不存在：${profileDir}`);
      return null;
    }
    const noteUrl =
      url || `https://www.xiaohongshu.com/explore/${rawId}`;

    const outDir = path.join(process.cwd(), 'storage', 'evidence', contentId);
    fs.mkdirSync(outDir, { recursive: true });

    // 复用采集侧同一个浏览器上下文：不重复启动浏览器、不重开登录态，出口与采集保持一致
    const page = await this.browserManager.newPage(account.profile_key);
    try {
      const detail = await this.xhsProvider.fetchNoteOnPage(page, noteUrl);
      if (!detail) {
        this.logger.warn(`小红书笔记 ${rawId} 详情未返回，证据抓取失败`);
        return null;
      }

      // 下载封面原图，不依赖浏览器解码，画面更可靠
      const coverShot = await this.downloadCover(page, detail.coverUrl, outDir);
      // 等笔记正文与互动区渲染完成，回到顶部后注入地址栏截图
      await this.waitForNoteReady(page);
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
      await page.waitForTimeout(800);
      const workShot = path.join(outDir, 'work.png');
      await this.injectAddressBar(page);
      await page.waitForTimeout(300);
      await page.screenshot({ path: workShot });
      await this.removeAddressBar(page);
      // 截取评论区，佐证内容传播与跟评贬损情况，失败不阻塞主流程
      const commentShot = await this.captureCommentShot(page, outDir);

      let profileShot = '';
      let redId = detail.author.redId;
      let followerCount = 0;
      let totalFavorited = 0;
      let nickname = detail.author.nickname;
      if (detail.homeUrl) {
        try {
          await page.goto(detail.homeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await this.waitForProfileReady(page);
          await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
          await page.waitForTimeout(1200);
          profileShot = path.join(outDir, 'profile.png');
          await this.injectAddressBar(page);
          await page.waitForTimeout(300);
          await page.screenshot({ path: profileShot });
          await this.removeAddressBar(page);
          // 小红书号、粉丝、获赞数据只在该账号主页完整展示，从页面文本提取
          const profileInfo = await page
            .evaluate(() => (document.body?.innerText || '').replace(/\r/g, ''))
            .catch(() => '');
          const redIdMatch = profileInfo.match(/小红书号[：:]\s*([\w-]+)/);
          const fansMatch = profileInfo.match(/粉丝\s*([\d.]+[万wW]?)/);
          const likeMatch = profileInfo.match(/获赞与收藏\s*([\d.]+[万wW]?)/);
          if (redIdMatch) {
            redId = redIdMatch[1];
          }
          followerCount = this.parseCount(fansMatch?.[1]);
          totalFavorited = this.parseCount(likeMatch?.[1]);
        } catch (error) {
          this.logger.warn(`小红书账号主页截图失败：${(error as Error).message}`);
        }
      }

      return {
        uniqueId: String(redId || detail.author.userId || ''),
        homeUrl: detail.homeUrl,
        nickname,
        followerCount,
        totalFavorited,
        diggCount: detail.interact.liked,
        commentCount: detail.interact.comment,
        collectCount: detail.interact.collected,
        shareCount: detail.interact.shared,
        desc: detail.desc,
        workShot,
        profileShot,
        coverShot,
        commentShot,
      };
    } catch (error) {
      this.logger.warn(`小红书证据抓取失败：${(error as Error).message}`);
      return null;
    } finally {
      // 只关页面不关上下文，采集侧的浏览器与登录态继续保留
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 下载笔记首图/封面
  private async downloadCover(page: Page, url: string, outDir: string): Promise<string> {
    if (!url) {
      return '';
    }
    try {
      const resp = await page.request.get(url, {
        headers: { Referer: 'https://www.xiaohongshu.com/' },
        timeout: 15000,
      });
      if (!resp.ok()) {
        return '';
      }
      const body = await resp.body();
      if (!body || body.length < 1000) {
        return '';
      }
      const dest = path.join(outDir, 'cover.jpg');
      fs.writeFileSync(dest, body);
      return dest;
    } catch {
      return '';
    }
  }

  // 等待笔记正文与互动区渲染完成
  private async waitForNoteReady(page: Page): Promise<void> {
    try {
      await page.waitForSelector(
        '#detail-title, #detail-desc, .note-content, .interact-container',
        { timeout: 15000 },
      );
      await page.waitForTimeout(1500);
    } catch {
      try {
        await page.waitForLoadState('networkidle', { timeout: 8000 });
      } catch {
        // 超时降级直接截图
      }
    }
  }

  // 等待账号主页信息区渲染完成
  private async waitForProfileReady(page: Page): Promise<void> {
    try {
      await page.waitForSelector('.user-name, .user-info, .user-interactions', { timeout: 20000 });
      await page.waitForTimeout(1500);
    } catch {
      try {
        await page.waitForLoadState('networkidle', { timeout: 8000 });
      } catch {
        // 超时降级直接截图
      }
    }
  }

  // 在页面顶部注入模拟浏览器地址栏，用于证据截图带上地址溯源
  private async injectAddressBar(page: Page): Promise<void> {
    await page.evaluate(() => {
      const old = document.getElementById('__evidence_address_bar__');
      if (old) old.remove();
      const bar = document.createElement('div');
      bar.id = '__evidence_address_bar__';
      bar.style.cssText =
        'position:fixed;top:0;left:0;right:0;height:40px;z-index:2147483647;' +
        'background:#ffffff;border-bottom:1px solid #e2e2e2;display:flex;align-items:center;' +
        'padding:0 12px;box-sizing:border-box;box-shadow:0 1px 3px rgba(0,0,0,0.08);';
      const field = document.createElement('div');
      field.style.cssText =
        'flex:1;min-width:0;background:#f5f5f6;border-radius:18px;padding:5px 14px;' +
        'font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",Arial,sans-serif;' +
        'color:#222;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      field.textContent = location.href;
      bar.appendChild(field);
      document.documentElement.appendChild(bar);
      document.body.style.paddingTop = '40px';
    });
  }

  // 移除注入的地址栏，恢复页面原状
  private async removeAddressBar(page: Page): Promise<void> {
    await page.evaluate(() => {
      const bar = document.getElementById('__evidence_address_bar__');
      if (bar) bar.remove();
      document.body.style.paddingTop = '';
    });
  }

  // 截取评论区：小红书笔记页评论在右侧，定位最右侧宽栏后裁剪截图
  private async captureCommentShot(page: Page, outDir: string): Promise<string> {
    const dest = path.join(outDir, 'comment.png');
    try {
      await this.injectAddressBar(page);
      await page.waitForTimeout(300);
      const clip = (await page.evaluate(() => {
        let best: HTMLElement | null = null;
        let bestX = -Infinity;
        document.querySelectorAll('div').forEach((node) => {
          const r = node.getBoundingClientRect();
          // 小红书评论栏比抖音宽，范围放宽到 280-680
          if (r.width >= 280 && r.width <= 680 && r.height > 200 && r.x > bestX) {
            best = node as HTMLElement;
            bestX = r.x;
          }
        });
        if (!best) return null;
        best.scrollIntoView({ block: 'nearest', inline: 'center' });
        const r = best.getBoundingClientRect();
        return {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        };
      })) as { x: number; y: number; width: number; height: number } | null;
      if (!clip) {
        throw new Error('未定位到右侧评论区');
      }
      const vp = page.viewportSize();
      const addressClip = {
        x: 0,
        y: 0,
        width: vp?.width || clip.x + clip.width,
        height: clip.y + clip.height,
      };
      await page.screenshot({ path: dest, clip: addressClip });
      await this.removeAddressBar(page);
      return dest;
    } catch (error) {
      await this.removeAddressBar(page).catch(() => undefined);
      this.logger.warn(`小红书评论区截图失败：${(error as Error).message}`);
      return '';
    }
  }

  // 解析 "1.2万" 这类中文计数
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
}
