import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
  Res,
  BadRequestException,
} from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs';
import { ChatArchiveService } from './chat-archive.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';
import { resolveChatArchiveScope } from './chat-archive-access.util';

@Controller('scrm/chat-archives')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.SALES)
export class ChatArchiveController {
  constructor(private chatArchiveService: ChatArchiveService) {}

  // 单条归档：组织归属由登录用户决定
  @Post()
  create(@Body() body: any, @Request() req) {
    return this.chatArchiveService.create(req.user, body);
  }

  // 批量导入消息（过渡期使用，逐条聚合入库）
  @Post('import')
  importMessages(@Body() body: { messages?: any[]; org_id?: string }, @Request() req) {
    const scope = resolveChatArchiveScope(req.user, body?.org_id);
    if (!scope.organizationId) {
      throw new BadRequestException('请指定组织');
    }
    return this.chatArchiveService.importMessages(scope.organizationId, body?.messages || []);
  }

  @Get()
  findAll(
    @Query('org_id') orgId: string,
    @Query('client_id') client_id: string,
    @Query('employee_id') employee_id: string,
    @Query('message_type') message_type: string,
    @Request() req,
  ) {
    return this.chatArchiveService.findAll(req.user, orgId, { client_id, employee_id, message_type });
  }

  @Get('search')
  search(
    @Query('org_id') org_id: string,
    @Query('client_id') client_id: string,
    @Query('employee_id') employee_id: string,
    @Query('client_name') client_name: string,
    @Query('employee_name') employee_name: string,
    @Query('message_type') message_type: string,
    @Query('session_type') session_type: string,
    @Query('keyword') keyword: string,
    @Query('start_time') start_time: string,
    @Query('end_time') end_time: string,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Request() req,
  ) {
    return this.chatArchiveService.search(req.user, {
      org_id, client_id, employee_id, client_name, employee_name,
      message_type, session_type, keyword, start_time, end_time, page, limit,
    });
  }

  // 消息上下文：查询页抽屉展示同会话前后各若干条
  @Get(':id/context')
  context(
    @Param('id') id: string,
    @Query('before') before: number,
    @Query('after') after: number,
    @Request() req,
  ) {
    return this.chatArchiveService.context(req.user, id, { before, after });
  }

  @Get(':id')
  findById(@Param('id') id: string, @Request() req) {
    return this.chatArchiveService.findById(req.user, id);
  }

  // 附件下载：校验归属后返回文件流，不暴露真实路径
  @Get(':id/file')
  async downloadFile(@Param('id') id: string, @Request() req, @Res() res: Response) {
    const file = await this.chatArchiveService.getFileForDownload(req.user, id);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.filename)}"`);
    const stream = fs.createReadStream(file.absolutePath);
    stream.pipe(res);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: any, @Request() req) {
    return this.chatArchiveService.update(req.user, id, body);
  }

  // 软删除：仅写 deleted_at / deleted_by
  @Delete(':id')
  delete(@Param('id') id: string, @Request() req) {
    return this.chatArchiveService.delete(req.user, id);
  }

  @Post(':id/sync-compliance')
  syncToCompliance(@Param('id') id: string, @Request() req) {
    const operatorId = req.user?.id;
    return this.chatArchiveService.syncToCompliance(req.user, id, operatorId);
  }

  @Post('batch-sync-compliance')
  batchSyncToCompliance(
    @Body() body: { org_id?: string; limit?: number },
    @Request() req,
  ) {
    const operatorId = req.user?.id;
    return this.chatArchiveService.batchSyncToCompliance(req.user, body?.org_id, operatorId, body?.limit);
  }
}
