import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentMailTemplate } from '../entities/sentiment-mail-template.entity';

// 默认主题与正文，未配置模板或前端新建时使用
export const DEFAULT_SUBJECT_TEMPLATE = '【律所舆情日报】{law_firm_name} - {date}';

export const DEFAULT_HTML_TEMPLATE = [
  '<div style="font-family:PingFang SC,Microsoft YaHei,Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.8;">',
  '  <h2 style="margin:0 0 12px;">【律所舆情日报】{law_firm_name} - {date}</h2>',
  '  <p style="margin:0 0 8px;">新增 {new_contents} 条，疑似负面 {negative_count} 条，高风险 {high_count} 条，待复核 {pending_review_count} 条。</p>',
  '  <p style="margin:0 0 16px;">覆盖平台：{platforms}</p>',
  '  {report_html}',
  '  <p style="color:#64748b;font-size:12px;margin-top:16px;">AI 仅作线索筛查，不代表事实认定，对外沟通前必须人工复核。</p>',
  '</div>',
].join('\n');

// 正文占位符：模板必须包含其中一个
export const REPORT_BODY_PLACEHOLDERS = ['{report_html}', '{report_body}'];

// 模板入参
export interface MailTemplatePayload {
  name?: string;
  subject_template?: string;
  html_template?: string;
  is_active?: boolean;
}

/**
 * 舆情报告邮件模板服务
 * 1. 一个组织可维护多套模板，同时只有一套启用；
 * 2. 正文模板必须保留 {report_html} 或 {report_body}，否则保存会被拒绝；
 * 3. 提供样例数据预览，便于运营在发信前确认版式。
 */
@Injectable()
export class MailTemplateService {
  constructor(
    @InjectRepository(SentimentMailTemplate)
    private readonly templateRepository: Repository<SentimentMailTemplate>,
  ) {}

  // 模板列表：启用优先，其次按更新时间倒序
  async list(organizationId: string): Promise<Record<string, any>[]> {
    const rows = await this.templateRepository.find({
      where: { organization_id: organizationId },
      order: { is_active: 'DESC', updated_at: 'DESC' },
    });
    return rows.map((row) => this.toView(row));
  }

  // 新增模板
  async create(
    organizationId: string,
    payload: MailTemplatePayload,
    userId?: string,
  ): Promise<Record<string, any>> {
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    const name = String(payload.name || '').trim();
    if (!name) {
      throw new BadRequestException('请填写模板名称');
    }
    const htmlTemplate = payload.html_template ?? '';
    this.validateReportBody(htmlTemplate);
    const isActive = payload.is_active === true;
    if (isActive) {
      await this.deactivateOthers(organizationId);
    }
    const saved = await this.templateRepository.save(
      this.templateRepository.create({
        organization_id: organizationId,
        name,
        subject_template: String(payload.subject_template || '').trim() || DEFAULT_SUBJECT_TEMPLATE,
        html_template: htmlTemplate,
        is_active: isActive,
        created_by: userId || null,
      }),
    );
    return this.toView(saved);
  }

  // 修改模板
  async update(
    id: string,
    organizationId: string,
    payload: MailTemplatePayload,
  ): Promise<Record<string, any>> {
    const template = await this.getById(id, organizationId);
    if (payload.name !== undefined) {
      const name = String(payload.name || '').trim();
      if (!name) {
        throw new BadRequestException('请填写模板名称');
      }
      template.name = name;
    }
    if (payload.subject_template !== undefined) {
      template.subject_template =
        String(payload.subject_template || '').trim() || DEFAULT_SUBJECT_TEMPLATE;
    }
    if (payload.html_template !== undefined) {
      this.validateReportBody(payload.html_template);
      template.html_template = payload.html_template;
    }
    if (payload.is_active !== undefined) {
      if (payload.is_active) {
        await this.deactivateOthers(organizationId);
      }
      template.is_active = payload.is_active === true;
    }
    const saved = await this.templateRepository.save(template);
    return this.toView(saved);
  }

  // 删除模板
  async remove(id: string, organizationId: string): Promise<{ success: boolean }> {
    const template = await this.getById(id, organizationId);
    await this.templateRepository.delete(template.id);
    return { success: true };
  }

  // 取当前组织启用的模板，未配置返回 null（邮件回落系统内置版式）
  async getActive(organizationId: string): Promise<SentimentMailTemplate | null> {
    if (!organizationId) {
      return null;
    }
    return this.templateRepository.findOne({
      where: { organization_id: organizationId, is_active: true },
      order: { updated_at: 'DESC' },
    });
  }

  // 按任务绑定的模板ID取模板，不属于本组织时返回 null
  async findById(id: string, organizationId: string): Promise<SentimentMailTemplate | null> {
    if (!id || !organizationId) {
      return null;
    }
    const template = await this.templateRepository.findOne({ where: { id } });
    if (!template || template.organization_id !== organizationId) {
      return null;
    }
    return template;
  }

  // 样例数据预览：不落库，仅用于前端弹窗
  preview(payload: MailTemplatePayload): Record<string, any> {
    const subject = String(payload.subject_template || '').trim() || DEFAULT_SUBJECT_TEMPLATE;
    const htmlTemplate = payload.html_template ?? '';
    const hasPlaceholder = this.hasReportBodyPlaceholder(htmlTemplate);
    const values = this.buildSampleValues();
    let previewHtml = htmlTemplate.trim() ? htmlTemplate : DEFAULT_HTML_TEMPLATE;
    // 缺少正文占位符时临时补上样例报告，保证预览能看到完整版式
    if (htmlTemplate.trim() && !hasPlaceholder) {
      previewHtml = `${htmlTemplate}\n{report_html}`;
    }
    return {
      subject: this.renderTemplate(subject, values),
      html: this.renderTemplate(previewHtml, values),
      has_report_body_placeholder: hasPlaceholder || !htmlTemplate.trim(),
      body_guardrail: hasPlaceholder || !htmlTemplate.trim()
        ? '正文占位符已存在，真实发送会插入系统生成的报告正文'
        : 'HTML 模板缺少 {report_html} 或 {report_body}，保存会被拒绝；当前预览已临时追加样例报告正文',
      sample_data_note: '预览使用样例数据，真实发送会使用对应报告的实际统计与内容',
    };
  }

  // 占位符替换：未知占位符原样保留，避免运营写错变量导致空白
  renderTemplate(template: string, values: Record<string, any>): string {
    return String(template || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        const value = values[key];
        return value === undefined || value === null ? '' : String(value);
      }
      return match;
    });
  }

  // 模板是否包含报告正文占位符
  hasReportBodyPlaceholder(htmlTemplate: string): boolean {
    const value = String(htmlTemplate || '');
    return REPORT_BODY_PLACEHOLDERS.some((placeholder) => value.includes(placeholder));
  }

  // 正文守卫：非空模板必须保留报告正文占位符
  private validateReportBody(htmlTemplate: string): void {
    const value = String(htmlTemplate || '');
    if (value.trim() && !this.hasReportBodyPlaceholder(value)) {
      throw new BadRequestException('HTML 模板必须包含 {report_html} 或 {report_body}，否则真实邮件会缺少报告正文');
    }
  }

  // 启用某套模板前，先把同组织其他模板置为停用
  private async deactivateOthers(organizationId: string): Promise<void> {
    await this.templateRepository.update(
      { organization_id: organizationId, is_active: true },
      { is_active: false },
    );
  }

  // 模板详情（含组织校验）
  private async getById(id: string, organizationId: string): Promise<SentimentMailTemplate> {
    const template = await this.templateRepository.findOne({ where: { id } });
    if (!template || template.organization_id !== organizationId) {
      throw new NotFoundException('邮件模板不存在');
    }
    return template;
  }

  // 预览用样例数据，口径与真实发送保持一致
  private buildSampleValues(): Record<string, any> {
    const today = new Date();
    const pad = (num: number) => String(num).padStart(2, '0');
    const sampleReport = [
      '<section style="border-top:1px solid #e5e7eb;padding-top:14px;">',
      '<h3 style="font-size:16px;margin:0 0 10px;">中高风险管理</h3>',
      '<table style="width:100%;border-collapse:collapse;font-size:13px;">',
      '<tr>',
      '<th style="text-align:left;border-bottom:1px solid #e5e7eb;padding:8px;">平台</th>',
      '<th style="text-align:left;border-bottom:1px solid #e5e7eb;padding:8px;">标题</th>',
      '<th style="text-align:left;border-bottom:1px solid #e5e7eb;padding:8px;">AI 理由</th>',
      '</tr>',
      '<tr>',
      '<td style="border-bottom:1px solid #e5e7eb;padding:8px;">抖音</td>',
      '<td style="border-bottom:1px solid #e5e7eb;padding:8px;">示例律所退费投诉</td>',
      '<td style="border-bottom:1px solid #e5e7eb;padding:8px;">包含退费、投诉等风险表达，建议人工复核。</td>',
      '</tr>',
      '</table>',
      '</section>',
    ].join('');
    return {
      law_firm_name: '示例律所',
      date: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
      new_contents: 12,
      negative_count: 3,
      high_count: 1,
      pending_review_count: 4,
      platforms: '抖音',
      report_html: sampleReport,
      report_body: sampleReport,
    };
  }

  // 安全视图：附带正文占位符校验结果，前端用于提示
  private toView(template: SentimentMailTemplate): Record<string, any> {
    return {
      id: template.id,
      organization_id: template.organization_id,
      name: template.name,
      subject_template: template.subject_template,
      html_template: template.html_template || '',
      is_active: !!template.is_active,
      has_report_body_placeholder: this.hasReportBodyPlaceholder(template.html_template),
      created_by: template.created_by,
      created_at: template.created_at,
      updated_at: template.updated_at,
    };
  }
}
