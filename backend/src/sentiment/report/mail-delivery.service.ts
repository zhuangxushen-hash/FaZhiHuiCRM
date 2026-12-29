import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import nodemailer = require('nodemailer');
import { SentimentSetting } from '../entities/sentiment-setting.entity';
import { SentimentMailLog } from '../entities/sentiment-mail-log.entity';
import { SentimentReport } from '../entities/sentiment-report.entity';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { SentimentLead } from '../entities/sentiment-lead.entity';
import { Organization } from '../../user/organization.entity';
import { decryptSecret } from '../utils/sentiment-crypto.util';
import { MailTemplateService } from './mail-template.service';
import { ReportSummary, toExcelBuffer, toHtml, toHtmlFragment } from './report.export';

// 邮件发送结果
export interface MailSendResult {
  status: 'success';
  recipients: string[];
  message: string;
}

// 邮件主题与附件名使用的日期展示
function toDateText(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 邮箱格式校验（只做基本格式校验，不做可达性判断）
function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * 舆情报告邮件外发
 * 依赖组织级 SMTP 设置；收件人优先级为：请求参数 > 任务级收件人 > 组织默认收件人。
 * 每次发送都会写邮件日志，失败也要留痕，便于排查配置问题。
 */
@Injectable()
export class MailDeliveryService {
  private readonly logger = new Logger(MailDeliveryService.name);

  constructor(
    @InjectRepository(SentimentSetting)
    private readonly settingRepository: Repository<SentimentSetting>,
    @InjectRepository(SentimentMailLog)
    private readonly mailLogRepository: Repository<SentimentMailLog>,
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    @InjectRepository(SentimentLead)
    private readonly leadRepository: Repository<SentimentLead>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly mailTemplateService: MailTemplateService,
  ) {}

  // 读取组织邮件设置（未配置或未启用时给出明确提示）
  async requireSetting(organizationId: string): Promise<SentimentSetting> {
    if (!organizationId) {
      throw new BadRequestException('无法确定当前组织，请重新登录后重试');
    }
    const setting = await this.settingRepository.findOne({
      where: { organization_id: organizationId },
    });
    if (!setting || !setting.smtp_host || !setting.smtp_user || !setting.smtp_password_encrypted) {
      throw new BadRequestException('请先在舆情设置中配置发件邮箱');
    }
    if (!setting.enabled) {
      throw new BadRequestException('请先在舆情设置中配置发件邮箱');
    }
    return setting;
  }

  // 创建 SMTP 连接，超时上限控制在 20 秒内，避免接口长时间挂起
  private createTransport(setting: SentimentSetting) {
    return nodemailer.createTransport({
      host: setting.smtp_host,
      port: Number(setting.smtp_port) || 465,
      secure: !!setting.smtp_secure,
      auth: {
        user: setting.smtp_user,
        pass: decryptSecret(setting.smtp_password_encrypted),
      },
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });
  }

  // 发件人展示
  private resolveFrom(setting: SentimentSetting): string {
    const name = setting.sender_name || '舆情中心';
    return `"${name}" <${setting.smtp_user}>`;
  }

  // 规范化收件人列表
  private normalizeEmails(input: string[] | null | undefined): string[] {
    if (!Array.isArray(input)) return [];
    return Array.from(
      new Set(
        input
          .map((item) => String(item || '').trim())
          .filter((item) => !!item && isValidEmail(item)),
      ),
    );
  }

  // 计算收件人：请求参数 > 任务级收件人 > 组织默认收件人
  private async resolveRecipients(params: {
    setting: SentimentSetting;
    emails?: string[];
    taskId?: string | null;
  }): Promise<string[]> {
    const fromRequest = this.normalizeEmails(params.emails);
    if (fromRequest.length > 0) {
      return fromRequest;
    }
    if (params.taskId) {
      const task = await this.taskRepository.findOne({ where: { id: params.taskId } });
      const fromTask = this.normalizeEmails(task?.notify_emails);
      if (fromTask.length > 0) {
        return fromTask;
      }
    }
    const fromSetting = this.normalizeEmails(params.setting.report_emails);
    if (fromSetting.length > 0) {
      return fromSetting;
    }
    throw new BadRequestException('未配置收件人，请填写收件邮箱或在舆情设置中配置默认收件人');
  }

  // 发送报告邮件（HTML 正文 + Excel 附件）
  async sendReport(params: { report: SentimentReport; emails?: string[] }): Promise<MailSendResult> {
    const { report, emails } = params;
    const setting = await this.requireSetting(report.organization_id);
    const recipients = await this.resolveRecipients({
      setting,
      emails,
      taskId: report.task_id,
    });
    const organization = await this.organizationRepository.findOne({
      where: { id: report.organization_id },
    });
    const organizationName = organization?.name || '本组织';
    const periodText = `${toDateText(report.period_start)}~${toDateText(report.period_end)}`;
    const fileName = `舆情报告_${toDateText(report.period_start)}_${toDateText(report.period_end)}.xlsx`;
    // 主题先取内置文案，组织配置了模板时在下方用模板渲染覆盖
    let subject = `【舆情报告】${organizationName} ${periodText}`;

    try {
      // 模板优先级：任务绑定模板 > 组织启用模板 > 系统内置版式
      const task = report.task_id
        ? await this.taskRepository.findOne({ where: { id: report.task_id } })
        : null;
      const boundTemplate = task?.mail_template_id
        ? await this.mailTemplateService.findById(task.mail_template_id, report.organization_id)
        : null;
      const template =
        boundTemplate || (await this.mailTemplateService.getActive(report.organization_id));
      const values = await this.buildTemplateValues(report, organizationName, task);
      subject = template
        ? this.mailTemplateService.renderTemplate(template.subject_template, values)
        : subject;
      const html = template
        ? this.renderTemplateHtml(template.html_template, values, report)
        : toHtml(report);
      const excelBuffer = await toExcelBuffer(report);
      const transport = this.createTransport(setting);
      await transport.sendMail({
        from: this.resolveFrom(setting),
        to: recipients.join(','),
        subject,
        html,
        attachments: [{ filename: fileName, content: excelBuffer }],
      });
      await this.writeLog({
        organizationId: report.organization_id,
        reportId: report.id,
        recipients,
        subject,
        status: 'success',
        errorMsg: null,
      });
      return { status: 'success', recipients, message: '邮件已发送' };
    } catch (error) {
      const message = (error as Error)?.message || '邮件发送失败';
      await this.writeLog({
        organizationId: report.organization_id,
        reportId: report.id,
        recipients,
        subject,
        status: 'failed',
        errorMsg: message,
      });
      this.logger.error(`舆情报告邮件发送失败：${message}`);
      throw new BadRequestException(`邮件发送失败：${message}`);
    }
  }

  // 组装邮件模板占位符取值：统计口径与报告概览一致，待复核数按报告内线索实时统计
  private async buildTemplateValues(
    report: SentimentReport,
    organizationName: string,
    task?: SentimentTask | null,
  ): Promise<Record<string, any>> {
    const summary = (report.summary_json || {}) as Partial<ReportSummary>;
    const overview = summary.overview;
    const riskItems = summary.riskItems || [];
    const contentIds = report.content_ids || [];
    // 分片统计待复核数：报告内容较多时避免单条 SQL 绑定变量超限
    let pendingReviewCount = 0;
    for (let index = 0; index < contentIds.length; index += 500) {
      const chunk = contentIds.slice(index, index + 500);
      pendingReviewCount += await this.leadRepository.count({
        where: { content_id: In(chunk), review_status: 'pending' },
      });
    }
    const today = new Date();
    const pad = (num: number) => String(num).padStart(2, '0');
    const platforms = (overview?.platformDistribution || []).map((item) => item.label).join(' / ');
    const reportHtml = toHtmlFragment(report);
    return {
      law_firm_name: task?.law_firm_name || organizationName,
      date: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
      new_contents: overview?.newCount ?? 0,
      negative_count: overview?.negativeCount ?? 0,
      high_count: riskItems.filter((item) => item.riskLevel === 'high').length,
      pending_review_count: pendingReviewCount,
      platforms: platforms || '无',
      report_html: reportHtml,
      report_body: reportHtml,
    };
  }

  // 模板正文为空时回落内置报告版式；缺少正文占位符时补在末尾，保证真实邮件有报告正文
  private renderTemplateHtml(
    htmlTemplate: string,
    values: Record<string, any>,
    report: SentimentReport,
  ): string {
    const raw = String(htmlTemplate || '');
    if (!raw.trim()) {
      return toHtml(report);
    }
    const normalized = this.mailTemplateService.hasReportBodyPlaceholder(raw)
      ? raw
      : `${raw}\n{report_html}`;
    return this.mailTemplateService.renderTemplate(normalized, values);
  }

  // 发送投诉文书邮件（正文 HTML + Word 附件），收件人优先取请求参数，其次组织默认收件人
  async sendComplaintMail(params: {
    organizationId: string;
    subject: string;
    html: string;
    attachments: Array<{ filename: string; content: Buffer }>;
    emails?: string[];
  }): Promise<string[]> {
    const setting = await this.requireSetting(params.organizationId);
    const recipients = await this.resolveRecipients({
      setting,
      emails: params.emails,
      taskId: null,
    });
    try {
      const transport = this.createTransport(setting);
      await transport.sendMail({
        from: this.resolveFrom(setting),
        to: recipients.join(','),
        subject: params.subject,
        html: params.html,
        attachments: params.attachments,
      });
      await this.writeLog({
        organizationId: params.organizationId,
        reportId: null,
        recipients,
        subject: params.subject,
        status: 'success',
        errorMsg: null,
      });
      return recipients;
    } catch (error) {
      const message = (error as Error)?.message || '邮件发送失败';
      await this.writeLog({
        organizationId: params.organizationId,
        reportId: null,
        recipients,
        subject: params.subject,
        status: 'failed',
        errorMsg: message,
      });
      this.logger.error(`投诉文书邮件发送失败：${message}`);
      throw new BadRequestException(`邮件发送失败：${message}`);
    }
  }

  // 发送测试邮件，用于验证 SMTP 配置
  async sendTestMail(organizationId: string, to: string): Promise<MailSendResult> {
    const setting = await this.requireSetting(organizationId);
    const recipients = this.normalizeEmails([to]);
    if (recipients.length === 0) {
      throw new BadRequestException('请填写有效的测试收件邮箱');
    }
    try {
      const transport = this.createTransport(setting);
      await transport.sendMail({
        from: this.resolveFrom(setting),
        to: recipients.join(','),
        subject: '【舆情报告】SMTP 配置测试',
        html:
          '<div style="font-family:PingFang SC,Microsoft YaHei,Arial,sans-serif;font-size:13px;color:#303030;line-height:1.8;">' +
          '<p>这是一封舆情中心 SMTP 配置测试邮件。</p>' +
          '<p>能收到本邮件说明发件配置可用，后续报告可正常外发。</p>' +
          '</div>',
      });
      return { status: 'success', recipients, message: '测试邮件已发送' };
    } catch (error) {
      const message = (error as Error)?.message || '邮件发送失败';
      this.logger.error(`舆情设置测试邮件发送失败：${message}`);
      throw new BadRequestException(`测试邮件发送失败：${message}`);
    }
  }

  // 写邮件日志
  private async writeLog(params: {
    organizationId: string;
    reportId: string | null;
    recipients: string[];
    subject: string;
    status: 'success' | 'failed';
    errorMsg: string | null;
  }): Promise<void> {
    const log = this.mailLogRepository.create({
      organization_id: params.organizationId,
      report_id: params.reportId,
      recipients: params.recipients,
      subject: params.subject,
      status: params.status,
      error_msg: params.errorMsg,
    });
    await this.mailLogRepository.save(log);
  }
}
