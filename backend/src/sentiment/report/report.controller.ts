import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ReportService } from './report.service';
import { MailDeliveryService } from './mail-delivery.service';
import { SettingService } from './setting.service';
import { toExcelBuffer, toHtml, toMarkdown } from './report.export';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

// 文件名用日期串：YYYY-MM-DD
function toDateText(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 舆情报告接口
 * 生成、列表、详情、三格式下载、邮件外发。
 * 非超管只能访问本组织报告，超管可跨组织查看。
 */
@Controller('sentiment/reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class ReportController {
  constructor(
    private readonly reportService: ReportService,
    private readonly mailDeliveryService: MailDeliveryService,
  ) {}

  // 生成报告
  @Post()
  async generate(
    @Body()
    body: {
      task_id?: string;
      period_start: string;
      period_end: string;
      organization_id?: string;
    },
    @Req() req: any,
  ) {
    const organizationId =
      req.user?.role === 'super_admin'
        ? body.organization_id || req.user?.organization_id
        : req.user?.organization_id;
    if (!body.period_start || !body.period_end) {
      throw new BadRequestException('请选择统计时间范围');
    }
    return this.reportService.generate({
      organizationId,
      taskId: body.task_id || undefined,
      periodStart: new Date(body.period_start),
      periodEnd: new Date(body.period_end),
      user: req.user,
    });
  }

  // 报告列表
  @Get()
  async list(
    @Req() req: any,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
    @Query('task_id') taskId: string,
  ) {
    return this.reportService.list(req.user, {
      page: Number(page),
      pageSize: Number(pageSize),
      task_id: taskId,
    });
  }

  // 报告详情
  @Get(':id')
  async detail(@Param('id') id: string, @Req() req: any) {
    return this.reportService.detail(id, req.user);
  }

  // 下载：excel / md / html
  @Get(':id/download')
  async download(
    @Param('id') id: string,
    @Query('format') format: string,
    @Req() req: any,
    @Res() res: any,
  ) {
    const report = await this.reportService.getForExport(id, req.user);
    const periodSuffix = `${toDateText(report.period_start)}_${toDateText(report.period_end)}`;
    const type = (format || 'excel').toLowerCase();

    if (type === 'excel') {
      const buffer = await toExcelBuffer(report);
      const fileName = `舆情报告_${periodSuffix}.xlsx`;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sentiment-report-${periodSuffix}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      res.end(buffer);
      return;
    }

    if (type === 'md') {
      const markdown = toMarkdown(report);
      const fileName = `舆情报告_${periodSuffix}.md`;
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sentiment-report-${periodSuffix}.md"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      res.end(markdown);
      return;
    }

    if (type === 'html') {
      const html = toHtml(report);
      const fileName = `舆情报告_${periodSuffix}.html`;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sentiment-report-${periodSuffix}.html"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      );
      res.end(html);
      return;
    }

    throw new BadRequestException('不支持的导出格式，仅支持 excel / md / html');
  }

  // 邮件外发
  @Post(':id/send')
  async send(
    @Param('id') id: string,
    @Body() body: { emails?: string[] },
    @Req() req: any,
  ) {
    const report = await this.reportService.detail(id, req.user);
    return this.mailDeliveryService.sendReport({ report, emails: body?.emails });
  }
}

/**
 * 舆情邮件设置接口
 * 只对超管与组织管理员开放；SMTP 密码不回传明文。
 */
@Controller('sentiment/settings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class SettingController {
  constructor(
    private readonly settingService: SettingService,
    private readonly mailDeliveryService: MailDeliveryService,
  ) {}

  // 读取当前组织设置
  @Get()
  async get(@Req() req: any) {
    return this.settingService.get(req.user);
  }

  // 保存设置
  @Put()
  async save(@Body() body: Record<string, any>, @Req() req: any) {
    return this.settingService.save(req.user, body);
  }

  // 发送测试邮件
  @Post('test-mail')
  async testMail(@Body() body: { to: string }, @Req() req: any) {
    return this.mailDeliveryService.sendTestMail(req.user?.organization_id, body?.to);
  }
}
