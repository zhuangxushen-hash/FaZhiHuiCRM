import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AlignmentType, Document, ImageRun, Packer, Paragraph, TextRun } from 'docx';
import * as fs from 'fs';
import * as path from 'path';
import { SentimentComplaint } from '../entities/sentiment-complaint.entity';
import { SentimentContent } from '../entities/sentiment-content.entity';
import { SentimentRun } from '../entities/sentiment-run.entity';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { Organization } from '../../user/organization.entity';
import { AiScreeningService } from '../ai-screening/ai-screening.service';
import { MailDeliveryService } from '../report/mail-delivery.service';
import { EvidenceFetcherService } from './evidence-fetcher.service';
import {
  ComplaintData,
  ComplaintParagraph,
  ComplaintType,
  COMPLAINT_TYPE_LABELS,
  detectComplaintType,
  renderComplaintParagraphs,
  resolveTemplate,
} from './complaint-templates';

// 律所固定信息，可通过环境变量覆盖
const DEFAULT_FIRM_NAME = '湖南炳坤律师事务所';
const DEFAULT_CREDIT_CODE = '314300003293457178';

/**
 * 投诉文书生成
 * 舆情内容命中后按平台模板生成 Word 举报书：原文摘抄保持逐字不变，
 * 描述性段落交给大模型补写，模型不可用时使用模板内置文案，保证文书仍可产出。
 */
@Injectable()
export class ComplaintDocumentService {
  private readonly logger = new Logger(ComplaintDocumentService.name);

  constructor(
    @InjectRepository(SentimentComplaint)
    private readonly complaintRepository: Repository<SentimentComplaint>,
    @InjectRepository(SentimentContent)
    private readonly contentRepository: Repository<SentimentContent>,
    @InjectRepository(SentimentRun)
    private readonly runRepository: Repository<SentimentRun>,
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly aiScreeningService: AiScreeningService,
    private readonly mailDeliveryService: MailDeliveryService,
    private readonly evidenceFetcher: EvidenceFetcherService,
  ) {}

  // 生成指定内容的举报书
  // confirmRelated=true 表示经办人已人工确认内容指向本所，用于内容未出现律所全称的场景
  async generate(
    organizationId: string,
    contentId: string,
    options?: { confirmRelated?: boolean; signal?: AbortSignal },
  ): Promise<SentimentComplaint> {
    const content = await this.contentRepository.findOne({ where: { id: contentId } });
    if (!content) {
      throw new NotFoundException('舆情内容不存在');
    }
    if (content.organization_id !== organizationId) {
      throw new BadRequestException('无权操作该内容');
    }
    const template = resolveTemplate(content.platform);
    // 平台 AI 总结类举报书要与普通举报书使用同一标题，文档开头不出现「AI 生成」字样；
    // 正文与证据仍按平台自有 AI 功能的口径描述
    const isAiSummary = (content.extras as Record<string, any>)?.ai_summary === true;
    const activeTemplate = template;
    const firmName = await this.resolveFirmName(content);
    // 生成前先确认内容确实指向本所，避免对无关内容出具举报书
    await this.assertRelated(content, firmName, options?.confirmRelated === true);
    // 已有本地证据截图时直接复用，避免重复打开浏览器抓取
    const localShots = this.resolveLocalEvidenceShots(content);
    // 抓取账号 ID、主页链接与页面截图，抓取失败时用占位值，不阻塞文书生成
    // AI 总结没有作品页，跳过作品详情抓取，避免打开不存在的视频地址空等
    const evidence = localShots || isAiSummary
      ? null
      : await this.evidenceFetcher.fetchByPlatform(
          content.platform,
          content.raw_id,
          content.id,
          content.url,
        );
    // 小红书搜索卡片不带正文，用详情接口返回的正文回填，保证举报书摘抄完整
    if (evidence?.desc && !String(content.body || '').trim()) {
      content.body = evidence.desc;
      await this.contentRepository.update(content.id, { body: evidence.desc });
    }
    const aiText = await this.composeAiText(organizationId, content, options?.signal);
    // 模型判定的类型优先，模型未给出时按内容特征判定
    const complaintType: ComplaintType =
      aiText.type ||
      detectComplaintType(
        `${content.title || ''}${content.body || ''}${content.cover_text || ''}`,
      );

    // 摘抄优先取正文，正文为空时用封面识别文字，均保留原文不做改写
    const excerpt = this.buildExcerpt(content);
    // 具体侵权定位：优先使用已分析结果，缺省时从正文提取负面表述
    const infringementItems = this.resolveInfringementItems(content);
    const accountId = evidence?.uniqueId || this.pickAccountId(content);
    const accountHomeUrl = evidence?.homeUrl || content.url || '';
    // 证据截图按 slot 分组穿插到证据清单：1=侵权内容 2=账号信息 3=主体资质 4=其他佐证
    const licenseAsset = path.join(process.cwd(), 'storage', 'evidence-assets', 'law-firm-license.jpg');
    const coverShot = evidence?.coverShot || localShots?.coverShot || '';
    const workShot = evidence?.workShot || localShots?.workShot || '';
    const profileShot = evidence?.profileShot || localShots?.profileShot || '';
    const commentShot = evidence?.commentShot || localShots?.commentShot || '';
    const evidenceShots: ComplaintData['evidenceShots'] = [
      // slot 1：侵权内容（原图 + 页面截图）
      ...(coverShot && fs.existsSync(coverShot)
        ? [{ path: coverShot, caption: '侵权内容原图（作品封面/首图，证实侵权内容本身）', slot: 1 as const }]
        : []),
      ...(workShot && fs.existsSync(workShot)
        ? [
            {
              path: workShot,
              caption: isAiSummary
                ? '搜索结果页截图（含 AI 总结全文、搜索关键词、展示位置及检索结果）'
                : '侵权内容页面截图（含账号、标题、发布时间、互动数据）',
              slot: 1 as const,
            },
          ]
        : []),
      // 关键侵权图片（榜单、付款凭证、客服对话等），逐张作为侵权证据
      ...this.listKeyShots(contentId).map((shot) => ({ ...shot, slot: 1 as const })),
      // slot 2：被举报账号信息
      ...(profileShot && fs.existsSync(profileShot)
        ? [{ path: profileShot, caption: `被举报账号主页截图（含账号名称、${template.accountIdLabel}、粉丝数据）`, slot: 2 as const }]
        : []),
      // slot 3：主体资质证明（固定素材，律师事务所执业许可证）
      ...(fs.existsSync(licenseAsset)
        ? [{ path: licenseAsset, caption: '律师事务所执业许可证扫描件（加盖公章）', slot: 3 as const }]
        : []),
      // slot 4：其他佐证材料（评论区跟评）
      ...(commentShot && fs.existsSync(commentShot)
        ? [{ path: commentShot, caption: '评论区跟评截图（佐证传播与贬损情况）', slot: 4 as const }]
        : []),
    ];
    // 有真实互动数据时优先用真实数据描述影响，比模板默认表述更具说服力
    const impactText = evidence
      ? `该侵权内容发布后，已产生点赞 ${evidence.diggCount}、评论 ${evidence.commentCount}、收藏 ${evidence.collectCount}、转发 ${evidence.shareCount} 等互动数据；被举报账号现有粉丝 ${evidence.followerCount}、获赞 ${evidence.totalFavorited}。上述内容导致我所的用户受虚假内容误导，对我所产生负面评价，严重干扰我所正常经营秩序，损害我所合法权益。且侵权内容具备广泛传播性，若不及时处理，将持续扩大影响，造成更严重的名誉及经济损失。`
      : aiText.impact;
    const data: ComplaintData = {
      accountName: isAiSummary
        ? `${template.platformName}官方 AI（AI抖音）`
        : content.author || evidence?.nickname || '',
      accountId: isAiSummary ? '不适用（平台自有 AI 功能，无独立账号）' : accountId,
      accountHomeUrl: isAiSummary ? '不适用（无账号主页）' : accountHomeUrl,
      publishTime: isAiSummary
        ? '以平台当前实时展示为准'
        : this.formatPublishTime(content.publish_time),
      contentForm: isAiSummary
        ? '平台自动汇总的搜索总结文字（搜索结果页顶部「AI抖音」板块）'
        : '',
      contentTitle: String(content.title || '').replace(/\s+/g, ' ').trim() || '无标题',
      excerpt,
      presentWay: isAiSummary ? '平台 AI 自动汇总搜索结果并置顶展示' : '',
      detail: aiText.detail,
      impact: isAiSummary
        ? `该 AI 总结在“${content.source_keyword || '涉案关键词'}”等搜索结果页顶部持续展示，用户检索我所名称时首先看到上述不实指控，传播范围广、误导性强，已导致我所用户产生负面评价，严重干扰我所正常经营秩序，损害我所合法权益。若不及时处理，将持续扩大影响，造成更严重的名誉及经济损失。`
        : impactText,
      firmName,
      firmCreditCode: process.env.COMPLAINT_FIRM_CREDIT_CODE || DEFAULT_CREDIT_CODE,
      firmPhone: process.env.COMPLAINT_FIRM_PHONE || '',
      contactName: process.env.COMPLAINT_CONTACT_NAME || '待补充',
      contactPhone: process.env.COMPLAINT_CONTACT_PHONE || '待补充',
      contactEmail: process.env.COMPLAINT_CONTACT_EMAIL || '待补充',
      dateText: this.formatDateText(new Date()),
      evidenceShots,
      infringementItems,
      aiSummary: isAiSummary,
      aiSummaryKeyword: content.source_keyword || '',
    };

    const paragraphs = renderComplaintParagraphs(activeTemplate, data, complaintType);
    const buffer = await this.toDocxBuffer(paragraphs);
    const fileName = this.buildFileName(activeTemplate.docTitle, data.accountName);
    const relativePath = path.join('storage', 'complaints', organizationId, fileName);
    const absolutePath = path.join(process.cwd(), relativePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, buffer);

    const record = this.complaintRepository.create({
      organization_id: organizationId,
      content_id: content.id,
      platform: template.key,
      template_key: template.key,
      complaint_type: complaintType,
      doc_title: activeTemplate.docTitle,
      target_name: data.accountName || null,
      file_name: fileName,
      file_path: relativePath,
      status: 'generated',
      error_msg: null,
      snapshot: {
        title: content.title,
        body: content.body,
        cover_text: content.cover_text,
        author: content.author,
        url: content.url,
        publish_time: content.publish_time,
        excerpt,
        complaint_type: complaintType,
      },
    });
    return this.complaintRepository.save(record);
  }

  // 组织下的文书列表
  async list(params: {
    organizationId: string;
    contentId?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: SentimentComplaint[]; total: number }> {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const where: any = { organization_id: params.organizationId };
    if (params.contentId) {
      where.content_id = params.contentId;
    }
    const [data, total] = await this.complaintRepository.findAndCount({
      where,
      order: { created_at: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { data, total };
  }

  // 标记已提交：从提交时间起按 24 小时 / 72 小时 / 7 天三次自动复查是否下架
  async markSubmitted(organizationId: string, id: string): Promise<SentimentComplaint> {
    const record = await this.complaintRepository.findOne({ where: { id } });
    if (!record || record.organization_id !== organizationId) {
      throw new NotFoundException('文书不存在');
    }
    const now = new Date();
    record.disposal_status = 'submitted';
    record.submitted_at = now;
    record.recheck_count = 0;
    record.last_recheck_at = null;
    record.recheck_note = null;
    // 第一次复查安排在提交后 24 小时
    record.recheck_at = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    return this.complaintRepository.save(record);
  }

  // 取文件绝对路径，同时校验归属
  async resolveFile(organizationId: string, id: string): Promise<{ record: SentimentComplaint; absolutePath: string }> {
    const record = await this.complaintRepository.findOne({ where: { id } });
    if (!record || record.organization_id !== organizationId) {
      throw new NotFoundException('文书不存在');
    }
    const absolutePath = path.join(process.cwd(), record.file_path);
    if (!fs.existsSync(absolutePath)) {
      throw new NotFoundException('文书文件已丢失，请重新生成');
    }
    return { record, absolutePath };
  }

  // 把文书作为附件发给指定邮箱，复用舆情 SMTP 配置
  async sendByEmail(
    organizationId: string,
    id: string,
    emails?: string[],
  ): Promise<{ recipients: string[] }> {
    const { record, absolutePath } = await this.resolveFile(organizationId, id);
    const template = resolveTemplate(record.platform);
    const recipients = await this.mailDeliveryService.sendComplaintMail({
      organizationId,
      subject: `【投诉文书】${record.doc_title} - ${record.target_name || '待确认账号'}`,
      html: this.buildMailHtml(record, template.complaintEntry),
      attachments: [
        {
          filename: record.file_name,
          content: fs.readFileSync(absolutePath),
        },
      ],
      emails,
    });
    return { recipients };
  }

  // 邮件正文：一句话说明 + 平台投诉入口 + 原文链接
  private buildMailHtml(record: SentimentComplaint, complaintEntry: string): string {
    const snapshot = record.snapshot || {};
    const escape = (value: any) =>
      String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const rows = [
      `<p>已生成投诉文书：<strong>${escape(record.doc_title)}</strong></p>`,
      `<p>内容类型：${escape(COMPLAINT_TYPE_LABELS[record.complaint_type as ComplaintType] || '诽谤诋毁型')}</p>`,
      `<p>被举报账号：${escape(record.target_name || '待确认')}</p>`,
      snapshot.url ? `<p>原文链接：<a href="${escape(snapshot.url)}">${escape(snapshot.url)}</a></p>` : '',
      `<p>投诉入口：${escape(complaintEntry)}</p>`,
      `<p>文书已作为附件发送，Word 打开后补充传播数据、加盖公章即可提交。</p>`,
    ];
    return (
      '<div style="font-family:PingFang SC,Microsoft YaHei,Arial,sans-serif;font-size:13px;color:#303030;line-height:1.9;">' +
      rows.filter(Boolean).join('') +
      '</div>'
    );
  }

  // 汇总律所名称：任务上的律所名称优先，其次内容里明确出现的律所名，最后用组织名称
  private async resolveFirmName(content: SentimentContent): Promise<string> {
    // 链接导入时人工填写的被侵权主体优先，多主体组织下组织名不一定是被侵权主体
    const extras = (content.extras || {}) as Record<string, any>;
    if (extras.firm_name) {
      return String(extras.firm_name);
    }
    if (content.run_id) {
      const run = await this.runRepository.findOne({ where: { id: content.run_id } });
      if (run?.task_id) {
        const task = await this.taskRepository.findOne({ where: { id: run.task_id } });
        if (task?.law_firm_name) {
          return task.law_firm_name;
        }
      }
    }
    // 多主体组织下组织名不一定是被侵权主体，内容里写明的律所名更可靠
    const fromText = this.extractFirmName(content);
    if (fromText) {
      return fromText;
    }
    const organization = await this.organizationRepository.findOne({
      where: { id: content.organization_id },
    });
    return organization?.name || DEFAULT_FIRM_NAME;
  }

  // 从内容文本中提取律所名称
  private extractFirmName(content: SentimentContent): string {
    const text = this.contentText(content);
    // 优先匹配全称
    const full = text.match(/[\u4e00-\u9fa5]{2,12}律师事务所/);
    if (full && !this.hasFirmStopWord(full[0])) {
      return full[0];
    }
    // 再匹配简称，紧邻“律所”且不含虚词，正式文书统一补全为全称
    const short = text.match(/[\u4e00-\u9fa5]{2,8}律所/);
    if (short && !this.hasFirmStopWord(short[0])) {
      return short[0].replace(/律所$/, '律师事务所');
    }
    return '';
  }

  // 名称里出现这些字说明是普通描述而不是律所字号，不能当作投诉主体
  private hasFirmStopWord(name: string): boolean {
    const stopWords = ['的', '这', '那', '样', '些', '个', '欺骗', '骗人', '黑心', '无良', '不良'];
    return stopWords.some((word) => name.includes(word));
  }

  // 内容全文：标题、正文、封面识别文字合并
  private contentText(content: SentimentContent): string {
    return `${content.title || ''}${content.body || ''}${content.cover_text || ''}`;
  }

  // 相关性校验：内容必须出现本所名称或任务配置的别名，否则不生成文书
  // confirmRelated=true 表示经办人已在弹窗中人工确认指向性，跳过自动校验
  private async assertRelated(
    content: SentimentContent,
    firmName: string,
    confirmRelated = false,
  ): Promise<void> {
    const text = this.contentText(content);
    const candidates = new Set<string>();
    if (firmName) {
      candidates.add(firmName);
      // 全称与简称都算命中
      if (firmName.includes('律师事务所')) {
        candidates.add(firmName.replace('律师事务所', '律所'));
      }
    }
    if (content.run_id) {
      const run = await this.runRepository.findOne({ where: { id: content.run_id } });
      if (run?.task_id) {
        const task = await this.taskRepository.findOne({ where: { id: run.task_id } });
        if (task?.law_firm_name) {
          candidates.add(task.law_firm_name);
          if (task.law_firm_name.includes('律师事务所')) {
            candidates.add(task.law_firm_name.replace('律师事务所', '律所'));
          }
        }
        for (const alias of task?.aliases || []) {
          if (alias) {
            candidates.add(alias);
          }
        }
      }
    }
    const related = [...candidates].some((name) => !!name && text.includes(name));
    if (!related && !confirmRelated) {
      throw new BadRequestException('内容未提及本所名称，无法判定指向性，暂不生成举报书');
    }
  }

  // 具体侵权定位：优先取内容 extras 中已分析的结果，缺省时从正文提取含负面表述的句子
  private resolveInfringementItems(
    content: SentimentContent,
  ): Array<{ location: string; excerpt: string; analysis: string }> {
    const extras = content.extras;
    if (extras) {
      try {
        const parsed = typeof extras === 'string' ? JSON.parse(extras) : extras;
        const items = (parsed as any)?.infringement;
        if (Array.isArray(items) && items.length) {
          return items
            .filter((item) => item && typeof item.excerpt === 'string' && item.excerpt.trim())
            .slice(0, 8)
            .map((item) => ({
              location: String(item.location || '侵权内容'),
              excerpt: String(item.excerpt).trim(),
              analysis:
                String(item.analysis || '').trim() ||
                '上述内容在无事实依据的情况下对我所作出贬损性表述，足以误导平台用户。',
            }));
        }
      } catch (error) {
        // extras 不是合法 JSON 时走规则提取，不影响文书生成
      }
    }
    const sentences = String(content.body || '')
      .split(/[。！？\n]/)
      .map((sentence) => sentence.trim())
      .filter(
        (sentence) => sentence.length >= 6 && /(骗|虚假|坑|套路|不作为|不理|恶心|转包|投诉|黑心|割韭菜)/.test(sentence),
      );
    return sentences.slice(0, 3).map((sentence) => ({
      location: '正文',
      excerpt: sentence,
      analysis: '上述表述在无事实依据的情况下对我所作贬损性陈述，足以误导平台用户。',
    }));
  }

  // 关键侵权图片：evidence 目录下按 key1、key2 命名的图片，逐张作为侵权证据
  private listKeyShots(contentId: string): Array<{ path: string; caption: string }> {
    const dir = path.join(process.cwd(), 'storage', 'evidence', contentId);
    if (!fs.existsSync(dir)) {
      return [];
    }
    return fs
      .readdirSync(dir)
      .filter((name) => /^key\d+\.(jpg|jpeg|png)$/i.test(name))
      .sort()
      .map((name) => ({
        path: path.join(dir, name),
        caption: '关键侵权内容截图（具体侵权位置见“具体侵权内容定位”）',
      }));
  }

  // 读取本地已保存的证据截图（人工通过浏览器取证后回填，避免重复抓取）
  private resolveLocalEvidenceShots(content: SentimentContent): {
    workShot: string;
    profileShot: string;
    commentShot: string;
    coverShot: string;
  } | null {
    // AI 总结类内容在采集时已截好搜索页证据，直接复用
    const aiShot = String((content.extras as Record<string, any>)?.ai_summary_shot || '');
    if (aiShot && fs.existsSync(aiShot)) {
      return { workShot: aiShot, profileShot: '', commentShot: '', coverShot: '' };
    }
    const dir = path.join(process.cwd(), 'storage', 'evidence', content.id);
    const pick = (name: string) => {
      const file = path.join(dir, name);
      return fs.existsSync(file) ? file : '';
    };
    const shots = {
      workShot: pick('work.png'),
      profileShot: pick('profile.png'),
      commentShot: pick('comment.png'),
      coverShot: pick('cover.jpg'),
    };
    return shots.workShot || shots.profileShot || shots.commentShot || shots.coverShot
      ? shots
      : null;
  }

  // 摘抄：取正文中最具指向性的一段，保留原文标点与错别字
  private buildExcerpt(content: SentimentContent): string {
    const body = String(content.body || '').replace(/\s+/g, ' ').trim();
    if (body) {
      return body.length > 200 ? `${body.slice(0, 200)}……` : body;
    }
    const coverText = String(content.cover_text || '').replace(/\s+/g, ' ').trim();
    if (coverText) {
      return coverText.length > 200 ? `${coverText.slice(0, 200)}……` : coverText;
    }
    return '';
  }

  // 账号 ID：优先取引擎扩展字段，取不到留空由人工补
  private pickAccountId(content: SentimentContent): string {
    const extras = (content.extras || {}) as Record<string, any>;
    const candidate = extras.author_id || extras.uid || extras.user_id || extras.account_id;
    return candidate ? String(candidate) : '';
  }

  // 由大模型补写「捏造的具体不实信息」与「侵权影响」两段描述
  private async composeAiText(
    organizationId: string,
    content: SentimentContent,
    signal?: AbortSignal,
  ): Promise<{ detail: string; impact: string; type: ComplaintType | null }> {
    const text = [
      `标题：${content.title || '无标题'}`,
      `正文：${String(content.body || '').slice(0, 1500)}`,
      content.cover_text ? `封面文字：${content.cover_text}` : '',
      `平台：${content.platform || ''}`,
      `作者：${content.author || ''}`,
    ]
      .filter(Boolean)
      .join('\n');
    const messages = [
      {
        role: 'system',
        content: [
          '你是律所投诉文书助手。根据给定的侵权内容，判定内容类型并补写两段文字，严格输出 JSON，不要输出多余文字。',
          '格式：{"complaint_type":"libel|ranking|doubt","detail":"被举报内容捏造的具体不实信息，20-40字，不带引号","impact":"侵权影响描述，60-120字"}',
          'complaint_type 取值：libel=直接辱骂、造谣、断言骗钱的诽谤诋毁内容；ranking=以排名、榜单、投诉量等形式发布的不实信息；doubt=以提问方式引导负面评价的内容。',
          '要求：只依据原文事实归纳，不得虚构未出现的事实；不得改写原文摘抄；语言客观、书面、可直接用于正式举报书。',
        ].join('\n'),
      },
      { role: 'user', content: text },
    ];
    try {
      // 走舆情模块统一的模型调用，组织自配接入优先，未配置时用系统默认模型
      const raw = await this.aiScreeningService.complete(messages, 0.2, organizationId, signal);
      const parsed = this.parseJson(raw);
      const typeValue = typeof parsed?.complaint_type === 'string' ? parsed.complaint_type : '';
      const type: ComplaintType | null =
        typeValue === 'libel' || typeValue === 'ranking' || typeValue === 'doubt' ? typeValue : null;
      return {
        detail: typeof parsed?.detail === 'string' ? parsed.detail.slice(0, 200) : '',
        impact: typeof parsed?.impact === 'string' ? parsed.impact.slice(0, 400) : '',
        type,
      };
    } catch (error) {
      // 模型不可用时留空，模板会用内置表述，文书仍可产出
      this.logger.warn(`投诉文书 AI 补写失败，使用模板内置表述：${(error as Error).message}`);
      return { detail: '', impact: '', type: null };
    }
  }

  // 从模型返回里提取 JSON
  private parseJson(raw: string): any {
    const text = String(raw || '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return null;
    }
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (error) {
      return null;
    }
  }

  // 读取图片宽高（支持 PNG / JPEG），用于等比缩放嵌入文书
  private getImageSize(buffer: Buffer): { width: number; height: number } | null {
    try {
      // PNG：签名 89 50 4E 47，IHDR 中第 16-24 字节为宽高（大端）
      if (
        buffer.length > 24 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47
      ) {
        return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
      }
      // JPEG：扫描 SOF 标记取宽高（在 FF D8 之后）
      if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
        let offset = 2;
        while (offset < buffer.length - 1) {
          if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
          }
          const marker = buffer[offset + 1];
          // SOF0~SOF3 / SOF5~SOF7 / SOF9~SOF11 / SOF13~SOF15 都含宽高
          const isSof =
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf);
          if (isSof && offset + 9 < buffer.length) {
            return {
              height: buffer.readUInt16BE(offset + 5),
              width: buffer.readUInt16BE(offset + 7),
            };
          }
          // 跳过当前标记段：段长度在 offset+2 起的 2 字节（含长度自身）
          if (offset + 4 > buffer.length) break;
          const segLen = buffer.readUInt16BE(offset + 2);
          offset += 2 + segLen;
        }
      }
    } catch {
      // 解析失败返回空，由调用方降级用默认比例
    }
    return null;
  }

  // 段落数组转 docx
  private async toDocxBuffer(paragraphs: ComplaintParagraph[]): Promise<Buffer> {
    const children = paragraphs.map((item) => {
      // 图片段落：证据截图按正文宽度等比放置
      if (item.imagePath) {
        const imgBuf = fs.readFileSync(item.imagePath);
        const imgSize = this.getImageSize(imgBuf);
        const ext = path.extname(item.imagePath).toLowerCase();
        const imgType = ext === '.jpg' || ext === '.jpeg' ? 'jpg' : 'png';
        // 按原图比例等比缩放，避免竖图被拉变形；最大宽度 600，最大高度 720
        const maxWidth = 600;
        const maxHeight = 720;
        const ratio = imgSize ? imgSize.width / imgSize.height : 1.6;
        let width = maxWidth;
        let height = Math.round(maxWidth / ratio);
        if (height > maxHeight) {
          height = maxHeight;
          width = Math.round(maxHeight * ratio);
        }
        return new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: item.spacingBefore || 0, after: item.spacingAfter || 0 },
          children: [
            new ImageRun({
              data: imgBuf,
              transformation: { width, height },
              type: imgType,
            }),
          ],
        });
      }
      return new Paragraph({
        alignment:
          item.align === 'center'
            ? AlignmentType.CENTER
            : item.align === 'right'
              ? AlignmentType.RIGHT
              : item.align === 'both'
                ? AlignmentType.JUSTIFIED
                : AlignmentType.LEFT,
        indent: item.firstLineIndent ? { firstLine: item.firstLineIndent } : undefined,
        spacing: {
          before: item.spacingBefore || 0,
          after: item.spacingAfter || 0,
          line: 360,
        },
        children: [
          new TextRun({
            text: item.text,
            bold: !!item.bold,
            size: item.fontSize || 24,
            font: '宋体',
          }),
        ],
      });
    });
    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
            },
          },
          children,
        },
      ],
    });
    return this.stripAiLabel(await Packer.toBuffer(doc));
  }

  // 移除文档中自动附加的“含 AI 生成”标识文本框，举报书按正式文书提交
  // 定时守护服务也会复用该方法清理被办公软件再次写入的标识
  async stripAiLabel(buffer: Buffer): Promise<Buffer> {
    // jszip 为 docx 的间接依赖，未单独安装类型声明
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(buffer);
    const entry = zip.file('word/document.xml');
    if (!entry) {
      return buffer;
    }
    const xml = await entry.async('string');
    if (!xml.includes('AILabel')) {
      return buffer;
    }
    // 只移除承载标签的 drawing 块，drawing 内不存在嵌套，避免误删正文
    const cleaned = xml.replace(
      /<w:drawing\b(?:(?!<\/w:drawing>)[\s\S])*?name="AILabel"[\s\S]*?<\/w:drawing>/,
      '',
    );
    if (cleaned === xml) {
      return buffer;
    }
    zip.file('word/document.xml', cleaned);
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  // 文件名去掉系统非法字符
  private buildFileName(docTitle: string, accountName: string): string {
    const safe = (value: string) => String(value || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    const stamp = new Date()
      .toISOString()
      .replace(/[-:T]/g, '')
      .slice(0, 14);
    return `${safe(docTitle)}_${safe(accountName) || '未知账号'}_${stamp}.docx`;
  }

  // 发布时间格式：2026年3月26日22时51分
  private formatPublishTime(value: Date | string | null | undefined): string {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (num: number) => String(num).padStart(2, '0');
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日${pad(date.getHours())}时${pad(date.getMinutes())}分`;
  }

  // 落款日期
  private formatDateText(date: Date): string {
    const pad = (num: number) => String(num).padStart(2, '0');
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }
}
