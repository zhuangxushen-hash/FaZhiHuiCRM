import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { WeiboProvider } from '../crawler-provider/weibo.provider';
import { BrowserManager } from '../crawler-provider/browser-manager';

// 微博证据抓取结果，字段与抖音、小红书证据结构保持一致，举报书渲染层无需区分平台
export interface WeiboEvidenceResult {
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
 * 微博证据抓取
 * 打开博文页取正文、作者与互动数据，并保存博文页、作者主页、评论区截图为证据。
 * 必须依赖已登录的微博账号，未配置账号时返回空，由调用方决定是否降级。
 */
@Injectable()
export class WeiboEvidenceFetcherService {
  private readonly logger = new Logger(WeiboEvidenceFetcherService.name);

  constructor(
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    private readonly weiboProvider: WeiboProvider,
    private readonly browserManager: BrowserManager,
  ) {}

  // 抓取单条微博的证据
  async fetch(rawId: string, contentId: string, url: string): Promise<WeiboEvidenceResult | null> {
    if (!rawId) {
      return null;
    }
    const account = await this.accountRepository.findOne({
      where: { platform: 'weibo', status: 'valid' },
      order: { last_checked_at: 'DESC' },
    });
    if (!account?.profile_key) {
      this.logger.warn('未配置可用的微博登录账号，跳过证据抓取');
      return null;
    }
    const outDir = path.join(process.cwd(), 'storage', 'evidence', contentId);
    fs.mkdirSync(outDir, { recursive: true });
    const workShot = path.join(outDir, 'work.png');
    const profileShot = path.join(outDir, 'profile.png');
    const commentShot = path.join(outDir, 'comment.png');
    const coverShot = path.join(outDir, 'cover.jpg');

    const detailUrl = url || `https://m.weibo.cn/detail/${rawId}`;
    const page = await this.browserManager.newPage(account.profile_key);
    try {
      await page.setViewportSize({ width: 1280, height: 1600 }).catch(() => null);
      await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(3000);
      // 博文详情数据：优先走平台接口，失败时用页面文本兜底
      const detail = await page
        .evaluate(async (id) => {
          try {
            const response = await fetch(`/statuses/show?id=${id}`, { credentials: 'include' });
            return await response.json();
          } catch {
            return null;
          }
        }, rawId)
        .catch(() => null);
      const post = detail?.data || null;
      const text = this.stripHtml(String(post?.text || '')) ||
        ((await page.locator('.weibo-text, .m-text, .detail-text').first().innerText().catch(() => '')) || '');
      const user = post?.user || {};
      const uid = String(user?.id || '');
      const nickname = String(user?.screen_name || '');
      const homeUrl = uid ? `https://m.weibo.cn/u/${uid}` : '';

      // 博文页截图：注入地址栏后截图，确保证据包含访问地址
      await this.injectAddressBar(page, detailUrl);
      await page.waitForTimeout(600);
      await page.screenshot({ path: workShot }).catch(() => null);

      // 作者主页截图
      if (homeUrl) {
        await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(2500);
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
        await this.injectAddressBar(page, homeUrl);
        await page.waitForTimeout(600);
        await page.screenshot({ path: profileShot }).catch(() => null);
      }

      // 评论区截图：回到博文页，滚动到评论区
      await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(2500);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => null);
      await page.waitForTimeout(1500);
      await this.injectAddressBar(page, detailUrl);
      await page.waitForTimeout(600);
      await page.screenshot({ path: commentShot }).catch(() => null);

      // 封面下载，失败不影响主流程
      const coverUrl = String(post?.page_info?.page_pic?.url || post?.pics?.[0]?.large?.url || '');
      if (coverUrl) {
        await this.downloadImage(page, coverUrl, coverShot);
      }

      // 作者主页信息：粉丝数等，抓不到时保留默认值
      const profile = uid ? await this.weiboProvider.captureAuthorProfile(account.profile_key, uid) : null;
      return {
        uniqueId: uid,
        homeUrl,
        nickname: nickname || profile?.nickname || '',
        followerCount: Number(profile?.followers) || 0,
        totalFavorited: Number(post?.attitudes_count) || 0,
        diggCount: Number(post?.attitudes_count) || 0,
        commentCount: Number(post?.comments_count) || 0,
        collectCount: 0,
        shareCount: Number(post?.reposts_count) || 0,
        desc: text,
        workShot: fs.existsSync(workShot) ? workShot : '',
        profileShot: fs.existsSync(profileShot) ? profileShot : '',
        coverShot: fs.existsSync(coverShot) ? coverShot : '',
        commentShot: fs.existsSync(commentShot) ? commentShot : '',
      };
    } catch (error) {
      this.logger.warn(`微博证据抓取失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 在页面顶部注入访问地址栏，与抖音、小红书取证截图保持一致
  private async injectAddressBar(page: Page, url: string): Promise<void> {
    await page
      .evaluate((target) => {
        const id = '__evidence_address_bar__';
        document.getElementById(id)?.remove();
        const bar = document.createElement('div');
        bar.id = id;
        bar.textContent = target;
        Object.assign(bar.style, {
          position: 'fixed',
          top: '0',
          left: '0',
          right: '0',
          zIndex: '2147483647',
          background: '#ffffff',
          color: '#1f2329',
          font: '13px/32px -apple-system, BlinkMacSystemFont, sans-serif',
          padding: '0 12px',
          borderBottom: '1px solid #e5e6eb',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        });
        document.body.appendChild(bar);
      }, url)
      .catch(() => null);
  }

  // 下载封面图，失败忽略
  private async downloadImage(page: Page, url: string, dest: string): Promise<void> {
    try {
      const response = await page.request.get(url);
      if (!response.ok()) {
        return;
      }
      fs.writeFileSync(dest, await response.body());
    } catch {
      // 封面下载失败不影响证据主流程
    }
  }

  // 去掉微博正文里的 HTML 标签
  private stripHtml(raw: string): string {
    return raw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
