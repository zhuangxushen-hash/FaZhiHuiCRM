import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { SentimentRun } from '../entities/sentiment-run.entity';
import { AccountService } from '../account-proxy/account.service';
import { XhsProvider } from '../crawler-provider/xhs.provider';
import { WeiboProvider } from '../crawler-provider/weibo.provider';
import { WechatArticleService } from './wechat-article.service';
import { ChannelsCaptureService } from './channels-capture.service';

/**
 * 内容库
 * 展示采集到的全部内容，列表附带 AI 初筛结论（来自线索表）。
 */
@Injectable()
export class ContentService {
  constructor(
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    @InjectRepository(SentimentRun)
    private readonly runRepository: Repository<SentimentRun>,
    private readonly accountService: AccountService,
    private readonly xhsProvider: XhsProvider,
    private readonly weiboProvider: WeiboProvider,
    private readonly wechatArticleService: WechatArticleService,
    private readonly channelsCaptureService: ChannelsCaptureService,
  ) {}

  // 内容列表，支持平台、关键词、时间区间、运行ID 筛选
  async list(
    user: any,
    params: {
      platform?: string;
      keyword?: string;
      from?: string;
      to?: string;
      run_id?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ): Promise<{ items: any[]; total: number }> {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    const query = this.contentRepository.createQueryBuilder('content');
    if (user?.role !== 'super_admin') {
      query.andWhere('content.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
    }
    if (params.platform) {
      query.andWhere('content.platform = :platform', { platform: params.platform });
    }
    if (params.keyword) {
      query.andWhere('(content.title LIKE :keyword OR content.body LIKE :keyword)', {
        keyword: `%${params.keyword}%`,
      });
    }
    if (params.run_id) {
      query.andWhere('content.run_id = :runId', { runId: params.run_id });
    }
    if (params.from) {
      query.andWhere('content.publish_time >= :from', { from: new Date(params.from) });
    }
    if (params.to) {
      query.andWhere('content.publish_time <= :to', { to: new Date(params.to) });
    }
    query.orderBy('content.publish_time', 'DESC');
    query.skip((page - 1) * pageSize).take(pageSize);
    const [rows, total] = await query.getManyAndCount();

    const leadMap = await this.loadLeadMap(rows.map((item) => item.id));
    return {
      items: rows.map((item) => ({
        ...item,
        risk_level: leadMap.get(item.id)?.risk_level || 'none',
        ai_verdict: leadMap.get(item.id)?.ai_verdict || 'uncertain',
        review_status: leadMap.get(item.id)?.review_status || null,
        lead_id: leadMap.get(item.id)?.id || null,
      })),
      total,
    };
  }

  // 导入内容链接：按域名分派到对应平台，目前支持小红书笔记、微博与微信公众号文章
  async importLink(
    user: any,
    payload: { url?: string; firm_name?: string; organization_id?: string },
  ): Promise<Record<string, any>> {
    const rawUrl = String(payload?.url || '').trim();
    if (/^https?:\/\/([a-z0-9-]+\.)*mp\.weixin\.qq\.com\//i.test(rawUrl)) {
      return this.importWechatLink(user, payload);
    }
    if (/^https?:\/\/([a-z0-9-]+\.)*(weibo\.com|weibo\.cn)\//i.test(rawUrl)) {
      return this.importWeiboLink(user, payload);
    }
    return this.importXhsLink(user, payload);
  }

  // 导入单条小红书链接：抓取笔记详情后按组织去重入库，供举报书直接使用
  async importXhsLink(
    user: any,
    payload: { url?: string; firm_name?: string; organization_id?: string },
  ): Promise<Record<string, any>> {
    const rawUrl = String(payload?.url || '').trim();
    if (!rawUrl) {
      throw new BadRequestException('请粘贴小红书笔记链接');
    }
    // 只允许小红书官方域名，避免把导入接口当成任意站点抓取通道
    if (!/^https?:\/\/([a-z0-9-]+\.)*(xiaohongshu\.com|xhslink\.com)\//i.test(rawUrl)) {
      throw new BadRequestException('仅支持小红书笔记链接');
    }
    const organizationId =
      user?.role === 'super_admin'
        ? payload?.organization_id || user?.organization_id
        : user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定内容所属组织');
    }
    const account = await this.accountService.resolveUsableAccount('xhs');
    if (!account) {
      throw new BadRequestException('没有可用的小红书采集账号，请先在账号资源中完成登录');
    }
    // 登录态丢失时先用已保存的 Cookie 恢复，仍无效再提示重新登录
    let state = await this.xhsProvider.checkLogin(account.profile_key);
    if (state !== 'valid') {
      const savedCookie = await this.accountService.resolveCookie(account);
      if (savedCookie) {
        state = await this.xhsProvider.restoreCookies(account.profile_key, savedCookie);
      }
    }
    if (state !== 'valid') {
      throw new BadRequestException('小红书采集账号登录态已失效，请重新扫码登录');
    }
    const detail = await this.xhsProvider.fetchNoteByUrl(account.profile_key, rawUrl);
    if (!detail) {
      throw new BadRequestException('未抓取到笔记内容，请确认链接可访问且账号有查看权限');
    }

    const existing = await this.contentRepository.findOne({
      where: { organization_id: organizationId, platform: 'xhs', raw_id: detail.noteId },
    });
    const extras: Record<string, any> = {
      ...((existing?.extras as Record<string, any>) || {}),
      xsec_token: detail.xsecToken,
      xsec_source: 'link_import',
      user_id: detail.author.userId,
      xsec_token_user: detail.author.xsecToken,
      red_id: detail.author.redId,
      liked_count: detail.interact.liked,
      collected_count: detail.interact.collected,
      comment_count: detail.interact.comment,
      shared_count: detail.interact.shared,
    };
    // 链接导入时填写的律所全称，举报书优先使用该主体，避免多主体组织取错名称
    if (String(payload?.firm_name || '').trim()) {
      extras.firm_name = String(payload.firm_name).trim();
    }
    const publishTime =
      detail.publishTime && !Number.isNaN(detail.publishTime.getTime())
        ? detail.publishTime
        : new Date();

    if (existing) {
      existing.url = detail.url || rawUrl;
      existing.extras = extras;
      if (!existing.title && detail.title) {
        existing.title = detail.title.slice(0, 120);
      }
      if (!existing.body && detail.desc) {
        existing.body = detail.desc;
      }
      if (!existing.cover_url && detail.coverUrl) {
        existing.cover_url = detail.coverUrl;
      }
      const saved = await this.contentRepository.save(existing);
      return { ...saved, imported: false };
    }

    const saved = await this.contentRepository.save(
      this.contentRepository.create({
        run_id: null,
        organization_id: organizationId,
        platform: 'xhs',
        source_keyword: '链接导入',
        title: (detail.title || '').slice(0, 120),
        body: detail.desc || '',
        author: detail.author.nickname || '',
        publish_time: publishTime,
        url: detail.url || rawUrl,
        cover_url: detail.coverUrl || null,
        comments: null,
        dedupe_key: `xhs:${detail.noteId}`,
        raw_id: detail.noteId,
        collected_at: new Date(),
        provider_id: 'playwright-xhs',
        extras,
      }),
    );
    return { ...saved, imported: true };
  }

  // 导入单条微博链接：抓取博文详情后按组织去重入库，供举报书直接使用
  async importWeiboLink(
    user: any,
    payload: { url?: string; firm_name?: string; organization_id?: string },
  ): Promise<Record<string, any>> {
    const rawUrl = String(payload?.url || '').trim();
    if (!rawUrl) {
      throw new BadRequestException('请粘贴微博链接');
    }
    // 只允许微博官方域名，避免把导入接口当成任意站点抓取通道
    if (!/^https?:\/\/([a-z0-9-]+\.)*(weibo\.com|weibo\.cn)\//i.test(rawUrl)) {
      throw new BadRequestException('仅支持微博链接');
    }
    const organizationId =
      user?.role === 'super_admin'
        ? payload?.organization_id || user?.organization_id
        : user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定内容所属组织');
    }
    const account = await this.accountService.resolveUsableAccount('weibo');
    if (!account) {
      throw new BadRequestException('没有可用的微博采集账号，请先在账号资源中完成登录');
    }
    // 登录态丢失时先用已保存的 Cookie 恢复，仍无效再提示重新登录
    let state = await this.weiboProvider.checkLogin(account.profile_key);
    if (state !== 'valid') {
      const savedCookie = await this.accountService.resolveCookie(account);
      if (savedCookie) {
        state = await this.weiboProvider.restoreCookies(account.profile_key, savedCookie);
      }
    }
    if (state !== 'valid') {
      throw new BadRequestException('微博采集账号登录态已失效，请重新扫码登录');
    }
    const detail = await this.weiboProvider.fetchPostByUrl(account.profile_key, rawUrl);
    if (!detail) {
      throw new BadRequestException('未抓取到微博内容，请确认链接可访问且账号有查看权限');
    }

    const existing = await this.contentRepository.findOne({
      where: { organization_id: organizationId, platform: 'weibo', raw_id: detail.mid },
    });
    const extras: Record<string, any> = {
      ...((existing?.extras as Record<string, any>) || {}),
      uid: detail.author.uid,
      avatar: detail.author.avatar,
      liked_count: detail.interact.liked,
      comment_count: detail.interact.comment,
      repost_count: detail.interact.repost,
    };
    // 链接导入时填写的律所全称，举报书优先使用该主体，避免多主体组织取错名称
    if (String(payload?.firm_name || '').trim()) {
      extras.firm_name = String(payload.firm_name).trim();
    }
    const publishTime =
      detail.publishTime && !Number.isNaN(detail.publishTime.getTime())
        ? detail.publishTime
        : new Date();

    if (existing) {
      existing.url = detail.url || rawUrl;
      existing.extras = extras;
      if (!existing.title && detail.title) {
        existing.title = detail.title.slice(0, 120);
      }
      if (!existing.body && detail.text) {
        existing.body = detail.text;
      }
      if (!existing.cover_url && detail.coverUrl) {
        existing.cover_url = detail.coverUrl;
      }
      const saved = await this.contentRepository.save(existing);
      return { ...saved, imported: false };
    }

    const saved = await this.contentRepository.save(
      this.contentRepository.create({
        run_id: null,
        organization_id: organizationId,
        platform: 'weibo',
        source_keyword: '链接导入',
        title: (detail.title || '').slice(0, 120),
        body: detail.text || '',
        author: detail.author.nickname || '',
        publish_time: publishTime,
        url: detail.url || rawUrl,
        cover_url: detail.coverUrl || null,
        comments: detail.comments?.length ? detail.comments : null,
        dedupe_key: `weibo:${detail.mid}`,
        raw_id: detail.mid,
        collected_at: new Date(),
        provider_id: 'playwright-weibo',
        extras,
      }),
    );
    return { ...saved, imported: true };
  }

  // 导入单篇公众号文章：抓取正文后按组织去重入库，并保存文章页截图供举报书使用
  async importWechatLink(
    user: any,
    payload: { url?: string; firm_name?: string; organization_id?: string },
  ): Promise<Record<string, any>> {
    const rawUrl = String(payload?.url || '').trim();
    if (!rawUrl) {
      throw new BadRequestException('请粘贴公众号文章链接');
    }
    // 只允许公众号官方域名，避免把导入接口当成任意站点抓取通道
    if (!/^https?:\/\/([a-z0-9-]+\.)*mp\.weixin\.qq\.com\//i.test(rawUrl)) {
      throw new BadRequestException('仅支持微信公众号文章链接');
    }
    const organizationId =
      user?.role === 'super_admin'
        ? payload?.organization_id || user?.organization_id
        : user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定内容所属组织');
    }
    const article = await this.wechatArticleService.fetchArticle(rawUrl);
    if (!article) {
      throw new BadRequestException('未抓取到文章内容，请确认链接可在浏览器直接打开');
    }
    const extras: Record<string, any> = {
      gh_id: article.originalId,
      wechat_article: true,
    };
    // 导入时填写的律所全称，举报书优先使用该主体
    if (String(payload?.firm_name || '').trim()) {
      extras.firm_name = String(payload.firm_name).trim();
    }
    const existing = await this.contentRepository.findOne({
      where: { organization_id: organizationId, platform: 'wechat', raw_id: article.rawId },
    });
    if (existing) {
      existing.url = article.url;
      existing.extras = { ...((existing.extras as Record<string, any>) || {}), ...extras };
      if (!existing.title && article.title) {
        existing.title = article.title.slice(0, 120);
      }
      if (!existing.body && article.body) {
        existing.body = article.body;
      }
      if (!existing.cover_url && article.coverUrl) {
        existing.cover_url = article.coverUrl;
      }
      const saved = await this.contentRepository.save(existing);
      // 截图失败不阻塞导入，举报书生成时会再尝试
      await this.wechatArticleService.capture(article.url, saved.id).catch(() => null);
      return { ...saved, imported: false };
    }

    const saved = await this.contentRepository.save(
      this.contentRepository.create({
        run_id: null,
        organization_id: organizationId,
        platform: 'wechat',
        source_keyword: '链接导入',
        title: (article.title || '').slice(0, 120),
        body: article.body || '',
        author: article.author || '',
        publish_time: article.publishTime,
        url: article.url,
        cover_url: article.coverUrl || null,
        comments: null,
        dedupe_key: `wechat:${article.rawId}`,
        raw_id: article.rawId,
        collected_at: new Date(),
        provider_id: 'wechat-link',
        extras,
      }),
    );
    await this.wechatArticleService.capture(article.url, saved.id).catch(() => null);
    return { ...saved, imported: true };
  }

  // 截取微信窗口并识别文字，返回截图预览与 OCR 文本供经办人校对
  async captureChannels(): Promise<Record<string, any>> {
    return this.channelsCaptureService.capture();
  }

  // 保存视频号截屏录入：截图作为证据，标题、作者、时间与正文由经办人确认后入库
  async saveChannelsCapture(
    user: any,
    payload: {
      shot_path?: string;
      title?: string;
      author?: string;
      publish_time?: string;
      body?: string;
      firm_name?: string;
      organization_id?: string;
    },
  ): Promise<Record<string, any>> {
    const organizationId =
      user?.role === 'super_admin'
        ? payload?.organization_id || user?.organization_id
        : user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定内容所属组织');
    }
    const shotPath = String(payload?.shot_path || '');
    if (!shotPath || !fs.existsSync(shotPath)) {
      throw new BadRequestException('截屏文件已失效，请重新截取');
    }
    const title = String(payload?.title || '').trim().slice(0, 120);
    const body = String(payload?.body || '').trim();
    if (!title && !body) {
      throw new BadRequestException('请填写标题或正文后再保存');
    }
    // 视频号没有可引用的链接，用标题与正文的指纹去重
    const rawId = crypto.createHash('md5').update(`${title}|${body}`).digest('hex');
    const publishTime = payload?.publish_time ? new Date(payload.publish_time) : new Date();
    const extras: Record<string, any> = {
      channels_capture: true,
    };
    if (String(payload?.firm_name || '').trim()) {
      extras.firm_name = String(payload.firm_name).trim();
    }
    const saveShot = (contentId: string) => {
      const outDir = path.join(process.cwd(), 'storage', 'evidence', contentId);
      fs.mkdirSync(outDir, { recursive: true });
      fs.copyFileSync(shotPath, path.join(outDir, 'work.png'));
    };

    const existing = await this.contentRepository.findOne({
      where: { organization_id: organizationId, platform: 'channels', raw_id: rawId },
    });
    if (existing) {
      existing.title = title || existing.title;
      existing.body = body || existing.body;
      existing.author = String(payload?.author || '').trim() || existing.author;
      existing.extras = { ...((existing.extras as Record<string, any>) || {}), ...extras };
      const saved = await this.contentRepository.save(existing);
      saveShot(saved.id);
      return { ...saved, imported: false };
    }

    const saved = await this.contentRepository.save(
      this.contentRepository.create({
        run_id: null,
        organization_id: organizationId,
        platform: 'channels',
        source_keyword: '截屏录入',
        title,
        body,
        author: String(payload?.author || '').trim(),
        publish_time: Number.isNaN(publishTime.getTime()) ? new Date() : publishTime,
        url: null,
        cover_url: null,
        comments: null,
        dedupe_key: `channels:${rawId}`,
        raw_id: rawId,
        collected_at: new Date(),
        provider_id: 'channels-capture',
        extras,
      }),
    );
    saveShot(saved.id);
    return { ...saved, imported: true };
  }

  // 内容详情
  async detail(id: string, user: any): Promise<Record<string, any>> {
    const content = await this.contentRepository.findOne({ where: { id } });
    if (!content) {
      throw new NotFoundException('内容不存在');
    }
    if (user?.role !== 'super_admin' && content.organization_id !== user?.organization_id) {
      throw new NotFoundException('内容不存在');
    }
    const lead = await this.leadRepository.findOne({ where: { content_id: id } });
    const run = content.run_id
      ? await this.runRepository.findOne({ where: { id: content.run_id } })
      : null;
    return {
      ...content,
      lead,
      run: run
        ? { id: run.id, status: run.status, trigger_type: run.trigger_type, started_at: run.started_at }
        : null,
    };
  }

  // 批量取内容对应的线索结论
  private async loadLeadMap(contentIds: string[]): Promise<Map<string, SentimentLead>> {
    if (contentIds.length === 0) {
      return new Map();
    }
    const leads = await this.leadRepository.find({ where: { content_id: In(contentIds) } });
    return new Map(leads.map((item) => [item.content_id, item]));
  }
}
