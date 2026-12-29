import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { XhsEvidenceFetcherService } from './xhs-evidence-fetcher.service';
import { WeiboEvidenceFetcherService } from './weibo-evidence-fetcher.service';
import { BrowserManager } from '../crawler-provider/browser-manager';

// 证据抓取结果
export interface EvidenceResult {
  // 抖音号
  uniqueId: string;
  // 账号主页链接
  homeUrl: string;
  nickname: string;
  followerCount: number;
  totalFavorited: number;
  // 作品互动数据
  diggCount: number;
  commentCount: number;
  collectCount: number;
  shareCount: number;
  // 作品描述原文
  desc: string;
  // 作品页截图绝对路径
  workShot: string;
  // 账号主页截图绝对路径
  profileShot: string;
  // 作品封面/首图原图绝对路径（从详情接口下载，不依赖浏览器解码）
  coverShot: string;
  // 评论区截图绝对路径（佐证内容传播与跟评贬损情况）
  commentShot: string;
}

/**
 * 证据抓取
 * 打开作品页拦截详情接口，取账号 ID、主页链接、粉丝与互动数据，并保存页面截图为证据。
 * 必须依赖已登录的抖音账号，未配置账号时返回空，由调用方决定是否降级。
 */
@Injectable()
export class EvidenceFetcherService {
  private readonly logger = new Logger(EvidenceFetcherService.name);

  constructor(
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
    private readonly xhsEvidenceFetcher: XhsEvidenceFetcherService,
    private readonly weiboEvidenceFetcher: WeiboEvidenceFetcherService,
    private readonly browserManager: BrowserManager,
  ) {}

  // 按平台分派证据抓取：抖音沿用原有作品详情链路，小红书与微博走独立实现
  async fetchByPlatform(
    platform: string,
    rawId: string,
    contentId: string,
    url?: string,
  ): Promise<EvidenceResult | null> {
    if (platform === 'xhs') {
      return this.xhsEvidenceFetcher.fetch(rawId, contentId, url || '');
    }
    if (platform === 'weibo') {
      return this.weiboEvidenceFetcher.fetch(rawId, contentId, url || '');
    }
    // 公众号文章与视频号截屏内容没有账号主页与互动数据，截图已在导入时保存，不再走抖音抓取
    if (platform === 'wechat' || platform === 'channels') {
      return null;
    }
    return this.fetch(rawId, contentId);
  }

  // 抓取单条作品的证据
  async fetch(rawId: string, contentId: string): Promise<EvidenceResult | null> {
    if (!rawId) {
      return null;
    }
    const account = await this.accountRepository.findOne({
      where: { platform: 'douyin', status: 'valid' },
      order: { last_checked_at: 'DESC' },
    });
    if (!account?.profile_key) {
      this.logger.warn('未配置可用的抖音登录账号，跳过证据抓取');
      return null;
    }
    const outDir = path.join(process.cwd(), 'storage', 'evidence', contentId);
    fs.mkdirSync(outDir, { recursive: true });

    // 复用采集侧同一个浏览器上下文：不重复启动浏览器、不重开登录态，出口与采集保持一致
    const page = await this.browserManager.newPage(account.profile_key);
    try {
      let detail: any = null;
      // 事件驱动等待详情接口：接口一返回立刻继续，不再用固定轮询空等
      const detailArrived = new Promise<void>((resolve) => {
        page.on('response', async (res) => {
          if (detail || !res.url().includes('/aweme/detail/') || res.status() !== 200) {
            return;
          }
          try {
            const json = await res.json();
            if (json?.aweme_detail) {
              detail = json.aweme_detail;
              resolve();
            }
          } catch (error) {
            // 响应不是 JSON 时忽略
          }
        });
      });

      await page.goto(`https://www.douyin.com/video/${rawId}`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      // 详情接口未返回时最多等 20 秒，避免页面异常时无限挂住
      await Promise.race([detailArrived, page.waitForTimeout(20000)]);
      if (!detail) {
        this.logger.warn(`作品 ${rawId} 详情接口未返回，证据抓取失败`);
        return null;
      }

      // 下载作品封面/首图作为内容原图（不依赖浏览器解码，画面更可靠）
      const coverShot = await this.downloadCover(page, detail, outDir);
      // 等待作品画面真正渲染完成（视频首帧或图片加载），避免截到黑屏 / loading 占位
      await this.waitForMediaReady(page);
      // 回到页面顶部：持久化登录态会记住上次滚动位置，可能把作品信息区滚出视口，导致截图缺内容
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(800);
      // 移除坏掉的视频播放器，避免其合成层导致全屏截图全黑（note 页 headless 解码失败时必现）
      await this.hideBrokenVideo(page);
      await page.waitForTimeout(600);
      const workShot = path.join(outDir, 'work.png');
      // 注入地址栏后截图，让证据带上浏览器地址溯源
      await this.injectAddressBar(page);
      await page.waitForTimeout(300);
      await page.screenshot({ path: workShot });
      await this.removeAddressBar(page);
      // 截取评论区，佐证内容传播与跟评贬损情况，失败不阻塞主流程
      const commentShot = await this.captureCommentShot(page, outDir);

      const author = detail.author || {};
      const stats = detail.statistics || {};
      const homeUrl = author.sec_uid
        ? `https://www.douyin.com/user/${author.sec_uid}`
        : '';
      let profileShot = '';
      // 进主页截图，失败不影响主流程
      if (homeUrl) {
        try {
          await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
          // 等待作品卡片真正渲染出来，避免截到空白 / 转圈
          await this.waitForProfileWorks(page);
          // 回到顶部，确保账号昵称、抖音号、粉丝数据等顶部信息区在视口内
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(1200);
          profileShot = path.join(outDir, 'profile.png');
          // 注入地址栏后截图，让证据带上浏览器地址溯源
          await this.injectAddressBar(page);
          await page.waitForTimeout(300);
          await page.screenshot({ path: profileShot });
          await this.removeAddressBar(page);
        } catch (error) {
          this.logger.warn(`账号主页截图失败：${(error as Error).message}`);
        }
      }

      return {
        uniqueId: String(author.unique_id || author.short_id || ''),
        homeUrl,
        nickname: String(author.nickname || ''),
        followerCount: Number(author.follower_count) || 0,
        totalFavorited: Number(author.total_favorited) || 0,
        diggCount: Number(stats.digg_count) || 0,
        commentCount: Number(stats.comment_count) || 0,
        collectCount: Number(stats.collect_count) || 0,
        shareCount: Number(stats.share_count) || 0,
        desc: String(detail.desc || ''),
        workShot,
        profileShot,
        coverShot,
        commentShot,
      };
    } catch (error) {
      this.logger.warn(`证据抓取失败：${(error as Error).message}`);
      return null;
    } finally {
      // 只关页面不关上下文，采集侧的浏览器与登录态继续保留
      if (!page.isClosed()) {
        await page.close();
      }
    }
  }

  // 从详情接口取作品封面/首图并下载，作为不依赖浏览器解码的内容原图证据
  private async downloadCover(page: Page, detail: any, outDir: string): Promise<string> {
    const candidates: string[] = [];
    // 图文笔记：优先取首图
    const images = detail?.image_post_info?.images || detail?.images || [];
    for (const img of images) {
      if (img?.url_list?.[0]) {
        candidates.push(img.url_list[0]);
      }
    }
    // 视频：取封面（其次原始封面）
    if (detail?.video?.cover?.url_list?.[0]) {
      candidates.push(detail.video.cover.url_list[0]);
    }
    if (detail?.video?.origin_cover?.url_list?.[0]) {
      candidates.push(detail.video.origin_cover.url_list[0]);
    }
    for (const url of candidates) {
      try {
        const resp = await page.request.get(url, {
          headers: { Referer: 'https://www.douyin.com/' },
          timeout: 15000,
        });
        if (!resp.ok()) {
          continue;
        }
        const body = await resp.body();
        // 过滤掉过小的异常响应
        if (body && body.length > 1000) {
          const dest = path.join(outDir, 'cover.jpg');
          fs.writeFileSync(dest, body);
          return dest;
        }
      } catch {
        // 换下一个候选地址
      }
    }
    return '';
  }

  // 等待作品画面渲染完成：有视频时等解码出帧（并尝试触发播放），无视频时等大图加载
  private async waitForMediaReady(page: Page): Promise<void> {
    try {
      // 先尝试触发播放：部分视频需要交互后才会解码出画面
      try {
        await page.evaluate(() => {
          const v = document.querySelector('video') as HTMLVideoElement | null;
          if (v) {
            v.muted = true;
            v.play().catch(() => {});
          }
        });
      } catch {
        // 忽略播放触发异常
      }
      await page.waitForFunction(
        () => {
          const video = document.querySelector('video') as HTMLVideoElement | null;
          if (video) {
            // 有视频：等解码出至少一帧，或已开始播放
            return video.readyState >= 2 || video.currentTime > 0;
          }
          // 图片类作品：等一张较大的图加载完成（排除头像等小图）
          const imgs = document.querySelectorAll('img');
          for (const img of Array.from(imgs)) {
            if ((img as HTMLImageElement).naturalWidth > 200) {
              return true;
            }
          }
          return false;
        },
        { timeout: 25000 },
      );
      // 再留一点渲染缓冲，确保画面绘制到画布上
      await page.waitForTimeout(1500);
    } catch {
      // 超时不阻塞主流程，降级直接截图
    }
  }

  // 等待账号主页作品列表渲染完成
  private async waitForProfileWorks(page: Page): Promise<void> {
    try {
      // 先等顶部账号信息区（昵称、抖音号、粉丝数据）渲染出来，避免截到缺账号信息的页面
      await page.waitForSelector('[data-e2e="user-info"]', { timeout: 20000 });
      // 作品列表选择器兼容新旧两版：新版为 user-post-list，旧版为 user-post-item
      const listSelector = '[data-e2e="user-post-list"], [data-e2e="user-post-item"]';
      await page.waitForSelector(listSelector, { timeout: 20000 });
      // 至少 3 张作品封面加载完成，避免只抓到骨架屏
      await page.waitForFunction(
        () => {
          const imgs = document.querySelectorAll('[data-e2e="user-post-list"] img, [data-e2e="user-post-item"] img');
          let loaded = 0;
          imgs.forEach((img) => {
            if ((img as HTMLImageElement).naturalWidth > 0) {
              loaded += 1;
            }
          });
          return loaded >= 3;
        },
        { timeout: 15000 },
      );
    } catch {
      // 超时降级：等网络空闲后再截图
      try {
        await page.waitForLoadState('networkidle', { timeout: 8000 });
      } catch {
        // 忽略
      }
    }
  }

  // 在页面顶部注入模拟浏览器地址栏（显示当前真实 URL），用于证据截图带上地址溯源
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
      // 页面内容整体下移，避免顶部信息被地址栏遮挡
      document.body.style.paddingTop = '40px';
    });
  }

  // 移除注入的地址栏，恢复页面原状，避免影响后续页面操作
  private async removeAddressBar(page: Page): Promise<void> {
    await page.evaluate(() => {
      const bar = document.getElementById('__evidence_address_bar__');
      if (bar) bar.remove();
      document.body.style.paddingTop = '';
    });
  }

  // 移除页面中的视频播放器元素：headless 下视频解码失败时，其合成层会污染整页抓屏，导致全屏截图全黑
  // 移除后页面重排，作品信息（作者、标题、评论）正常显示；评论列表仍在 DOM 中，不影响后续评论区截图
  private async hideBrokenVideo(page: Page): Promise<void> {
    await page.evaluate(() => {
      document.querySelectorAll('video').forEach((v) => {
        try { v.pause(); } catch { /* 忽略暂停异常 */ }
        v.remove();
      });
      document.querySelectorAll('[data-e2e="player-container"], .xgplayer, xgplayer').forEach((el) => el.remove());
    });
  }

  // 截取评论区：定位右侧评论栏并滚进视口，切换到评论 tab 后截图，佐证跟评贬损与传播情况
  private async captureCommentShot(page: Page, outDir: string): Promise<string> {
    const dest = path.join(outDir, 'comment.png');
    try {
      // 等评论列表容器附加到 DOM（评论栏可能在视口右侧外，故用 attached 不要求可见）
      await page.waitForSelector('[data-e2e="comment-list"]', { state: 'attached', timeout: 20000 });
      await page.waitForTimeout(2500);
      // 先注入地址栏（页面内容下移），再定位评论栏，保证截图坐标准确并带上地址溯源
      await this.injectAddressBar(page);
      await page.waitForTimeout(300);
      // 定位右侧评论栏：页面最靠右的窄列元素（宽 200-520、高 >200），将其滚进视口
      const clip = (await page.evaluate(() => {
        let best: HTMLElement | null = null;
        let bestX = -Infinity;
        document.querySelectorAll('div').forEach(d => {
          const r = d.getBoundingClientRect();
          if (r.width >= 200 && r.width <= 520 && r.height > 200 && r.x > bestX) {
            best = d as HTMLElement;
            bestX = r.x;
          }
        });
        if (!best) return null;
        best.scrollIntoView({ block: 'nearest', inline: 'center' });
        const r = best.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      })) as { x: number; y: number; width: number; height: number } | null;
      if (!clip) {
        throw new Error('未定位到右侧评论栏');
      }
      // 切换到"评论"tab（默认可能停在"相关推荐"），等待评论列表渲染
      await page.evaluate(() => {
        const tab = Array.from(document.querySelectorAll('div, span')).find(e =>
          /^评论\(\d+\)$/.test((e.textContent || '').trim()),
        );
        if (tab) (tab as HTMLElement).click();
      }).catch(() => undefined);
      await page.waitForTimeout(2500);
      // 截图区域从页面顶部全宽延伸到评论栏底部，包含顶部地址栏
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
      // 失败时也要清理注入的地址栏，避免污染后续页面
      await this.removeAddressBar(page).catch(() => undefined);
      this.logger.warn(`评论区截图失败：${(error as Error).message}`);
      return '';
    }
  }
}
