import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ComplaintDocumentService } from './complaint-document.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 投诉文书接口
 * 支持手动生成、列表查询、下载与邮件外发，自动生成由采集流程命中高风险后触发。
 */
@Controller('sentiment/complaints')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class ComplaintController {
  constructor(private readonly complaintService: ComplaintDocumentService) {}

  // 生成指定内容的举报书，confirm_related=true 表示已人工确认内容指向本所
  @Post('generate')
  async generate(
    @Req() req: any,
    @Body() body: { content_id: string; org_id?: string; confirm_related?: boolean },
  ) {
    return this.complaintService.generate(
      this.resolveOrg(req, body?.org_id),
      body?.content_id,
      { confirmRelated: body?.confirm_related === true },
    );
  }

  // 文书列表
  @Get()
  async list(
    @Req() req: any,
    @Query('content_id') contentId: string,
    @Query('org_id') orgId: string,
    @Query('page') page: string,
    @Query('limit') limit: string,
  ) {
    return this.complaintService.list({
      organizationId: this.resolveOrg(req, orgId),
      contentId,
      page: Number(page),
      limit: Number(limit),
    });
  }

  // 标记已提交平台举报：从提交时间起自动按 24 小时 / 72 小时 / 7 天复查是否下架
  @Post(':id/submit')
  async submit(@Req() req: any, @Param('id') id: string, @Body() body: { org_id?: string }) {
    const record = await this.complaintService.markSubmitted(
      this.resolveOrg(req, body?.org_id),
      id,
    );
    return {
      id: record.id,
      disposal_status: record.disposal_status,
      submitted_at: record.submitted_at,
      recheck_at: record.recheck_at,
    };
  }

  // 下载文书
  @Get(':id/download')
  async download(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    const { record, absolutePath } = await this.complaintService.resolveFile(
      this.resolveOrg(req, req.query?.org_id),
      id,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    // 中文文件名按 RFC 5987 编码，避免浏览器下载出现乱码
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="complaint.docx"; filename*=UTF-8''${encodeURIComponent(record.file_name)}`,
    );
    res.sendFile(absolutePath);
  }

  // 把文书发到指定邮箱，不传邮箱时用组织默认收件人
  @Post(':id/email')
  async sendEmail(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { emails?: string[]; org_id?: string },
  ) {
    const recipients = await this.complaintService.sendByEmail(
      this.resolveOrg(req, body?.org_id),
      id,
      body?.emails,
    );
    return { status: 'success', recipients, message: '文书已发送' };
  }

  // 超管可指定组织，其他角色固定取登录用户的组织
  private resolveOrg(req: any, override?: string): string {
    const organizationId = override && req?.user?.role === UserRole.SUPER_ADMIN ? override : '';
    return organizationId || req?.user?.organization_id || '';
  }
}
