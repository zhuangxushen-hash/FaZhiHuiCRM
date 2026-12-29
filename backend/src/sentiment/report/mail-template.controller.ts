import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  DEFAULT_HTML_TEMPLATE,
  DEFAULT_SUBJECT_TEMPLATE,
  MailTemplatePayload,
  MailTemplateService,
} from './mail-template.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 舆情报告邮件模板接口
 * 按登录用户所属组织隔离，仅超管与组织管理员可维护。
 * 主题与正文均支持占位符，正文必须保留 {report_html} 或 {report_body}。
 */
@Controller('sentiment/mail-templates')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class MailTemplateController {
  constructor(private readonly mailTemplateService: MailTemplateService) {}

  // 解析目标组织：超管可指定，其他角色固定为本组织
  private resolveOrganizationId(req: any, requested?: string): string {
    if (req.user?.role === 'super_admin' && requested) {
      return requested;
    }
    return req.user?.organization_id;
  }

  // 模板列表
  @Get()
  list(@Req() req: any, @Query('organization_id') organizationId?: string) {
    return this.mailTemplateService.list(this.resolveOrganizationId(req, organizationId));
  }

  // 新建模板时使用的默认内容
  @Get('default')
  defaultTemplate() {
    return {
      name: '默认日报模板',
      subject_template: DEFAULT_SUBJECT_TEMPLATE,
      html_template: DEFAULT_HTML_TEMPLATE,
      is_active: false,
    };
  }

  // 样例预览：不落库
  @Post('preview')
  preview(@Body() body: MailTemplatePayload) {
    return this.mailTemplateService.preview(body);
  }

  // 新增模板
  @Post()
  create(@Body() body: MailTemplatePayload, @Req() req: any) {
    return this.mailTemplateService.create(req.user?.organization_id, body, req.user?.id);
  }

  // 修改模板
  @Put(':id')
  update(@Param('id') id: string, @Body() body: MailTemplatePayload, @Req() req: any) {
    return this.mailTemplateService.update(id, req.user?.organization_id, body);
  }

  // 删除模板
  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: any) {
    return this.mailTemplateService.remove(id, req.user?.organization_id);
  }
}
