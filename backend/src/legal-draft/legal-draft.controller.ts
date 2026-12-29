import {
  Controller,
  Get,
  Put,
  Post,
  Param,
  Query,
  Body,
  Request,
  Res,
  UseGuards,
  HttpException,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';
import { QwProjectClient } from './qwproject.client';

/**
 * 律师审核台（文书）。
 *
 * <p>业务员在企微侧边栏提交的文书工单存在 QwProject，本模块只做律师端转发：
 * 待审列表、详情、保存改稿、通过、退回、取 PDF。</p>
 *
 * <p>权限：需要登录（JWT），角色限 LAWYER / ORG_ADMIN / SUPER_ADMIN。
 * 数据范围由 QwProject 按 corpid 返回，律师选哪个企业就看哪个企业的。</p>
 */
@Controller('legal-draft')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.LAWYER, UserRole.ORG_ADMIN, UserRole.SUPER_ADMIN, UserRole.ASSISTANT)
export class LegalDraftController {
  constructor(private readonly client: QwProjectClient) {}

  /** 操作人（用于审批记录留痕）。 */
  private operator(req: any): string {
    const u = req?.user || {};
    return u.display_name || u.name || u.username || u.email || `lawyer-${u.id || 'unknown'}`;
  }

  /** 可选企业（业务员所在的企微企业）。 */
  @Get('tenants')
  tenants() {
    return this.client.tenants();
  }

  /** 待审列表，默认 PENDING。 */
  @Get('pending')
  pending(@Query('corpid') corpid: string, @Query('status') status?: string) {
    if (!corpid) {
      throw new HttpException('缺少 corpid', 400);
    }
    // ALL 表示不过滤状态；空值仍默认待审
    return this.client.pending(corpid, status === 'ALL' ? 'ALL' : status || 'PENDING');
  }

  /** 案件详情：事实卡 + 最新正文 + 版本 + 时间线。 */
  @Get(':id')
  detail(@Param('id') id: string) {
    return this.client.detail(id);
  }

  /** 保存律师改稿。 */
  @Put(':id/draft')
  saveDraft(@Param('id') id: string, @Body() body: { content: string }, @Request() req: any) {
    if (!body?.content || !body.content.trim()) {
      throw new HttpException('正文不能为空', 400);
    }
    return this.client.saveDraft(id, body.content, this.operator(req));
  }

  /** 通过并生成 PDF。 */
  @Post(':id/approve')
  approve(@Param('id') id: string, @Request() req: any) {
    return this.client.approve(id, this.operator(req));
  }

  /** 退回，必须写原因。 */
  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() body: { reason: string }, @Request() req: any) {
    if (!body?.reason || !body.reason.trim()) {
      throw new HttpException('退回原因必填', 400);
    }
    return this.client.reject(id, body.reason.trim(), this.operator(req));
  }

  /** 下载已审定 PDF（律师也可归档到案件附件）。 */
  @Get(':id/pdf')
  async pdf(@Param('id') id: string, @Request() req: any, @Res() res: Response) {
    const { buffer, filename } = await this.client.pdf(id, this.operator(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }
}
