import { Injectable, Logger } from '@nestjs/common';
import { chromium } from 'playwright-extra';
import type { Browser } from 'playwright';
// 与抖音、小红书证据抓取保持一致，用 stealth 插件降低自动化识别概率
import stealth = require('puppeteer-extra-plugin-stealth');
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

chromium.use(stealth());

// 公众号文章抓取结果
export interface WechatArticleData {
  // 文章唯一标识，用于去重
  rawId: string;
  title: string;
  // 公众号名称
  author: string;
  // 公众号原始ID（gh_ 开头），拿不到时为空
  originalId: string;
  publishTime: Date;
  body: string;
  coverUrl: string;
  url: string;
}

/**
 * 微信公众号文章抓取
 * 公众号文章有公开网页版，不需要登录态：直接打开 mp.weixin.qq.com 文章页，
 * 读取标题、公众号名称与原始ID、发布时间、正文与封面，并保存文章页截图作为证据。
 */
@Injectable()
export class WechatArticleService {
  private readonly logger = new Logger(WechatArticleService.name);

  // 抓取文章正文信息
  async fetchArticle(url: string): Promise<WechatArticleData | null> {
    const browser = await this.launchBrowser();
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        locale: 'zh-CN',
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(1500);
      const info = await page.evaluate(() => {
        const meta = (name: string) =>
          document.querySelector(`meta[property="${name}"]`)?.getAttribute('content') || '';
        const node = (selector: string) => document.querySelector(selector) as HTMLElement | null;
        const win = window as any;
        return {
          title: node('#activity-name')?.innerText?.trim() || meta('og:title'),
          author: node('#js_name')?.innerText?.trim() || '',
          originalId: String(win.user_name || ''),
          createTime: String(win.create_time || win.ct || ''),
          msgLink: String(win.msg_link || ''),
          body: (node('#js_content')?.innerText || '').replace(/\n{3,}/g, '\n\n').trim(),
          coverUrl: meta('og:image'),
          pageText: (document.body?.innerText || '').slice(0, 500),
        };
      });
      // 文章被限制访问时页面只有验证提示，视为抓取失败
      if (
        !info.title ||
        info.pageText.includes('环境异常') ||
        info.pageText.includes('访问过于频繁') ||
        info.pageText.includes('请在微信客户端打开')
      ) {
        this.logger.warn(`公众号文章无法抓取：${url}`);
        return null;
      }
      // create_time 为秒级时间戳，解析失败时回退为当前时间
      const seconds = Number(info.createTime);
      const publishTime = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
      return {
        rawId: this.resolveRawId(url, info.msgLink),
        title: info.title,
        author: info.author,
        originalId: info.originalId,
        publishTime,
        body: info.body,
        coverUrl: info.coverUrl,
        url,
      };
    } catch (error) {
      this.logger.warn(`公众号文章抓取异常：${(error as Error).message}`);
      return null;
    } finally {
      await browser.close();
    }
  }

  // 保存文章页截图，作为举报书中的侵权内容证据
  async capture(url: string, contentId: string): Promise<string> {
    const outDir = path.join(process.cwd(), 'storage', 'evidence', contentId);
    fs.mkdirSync(outDir, { recursive: true });
    const browser = await this.launchBrowser();
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
        locale: 'zh-CN',
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      // 等正文渲染出来再截图，避免截到空白骨架
      await page.waitForSelector('#js_content', { timeout: 15000 }).catch(() => null);
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
      const file = path.join(outDir, 'work.png');
      await page.screenshot({ path: file });
      return file;
    } finally {
      await browser.close();
    }
  }

  // 浏览器启动参数与采集侧保持一致，可通过环境变量切换为本机 Chrome
  private async launchBrowser(): Promise<Browser> {
    const useChrome = process.env.SENTIMENT_BROWSER_CHANNEL === 'chrome';
    return chromium.launch({
      headless: true,
      channel: useChrome ? 'chrome' : undefined,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-infobars',
        '--exclude-switches=enable-automation',
        '--no-sandbox',
        '--disable-dev-shm-usage',
      ],
    });
  }

  // 文章唯一标识：优先取页面 msg_link 中的 mid/sn，其次取 /s/ 短路径，最后对链接取哈希
  private resolveRawId(url: string, msgLink: string): string {
    const midMatch = msgLink.match(/[?&]mid=(\d+)/);
    const snMatch = msgLink.match(/[?&]sn=([0-9a-f]+)/i);
    if (midMatch && snMatch) {
      return `mid${midMatch[1]}_${snMatch[1]}`;
    }
    const shortMatch = url.match(/\/s\/([\w-]+)/);
    if (shortMatch) {
      return shortMatch[1];
    }
    return crypto.createHash('md5').update(url).digest('hex');
  }
}
