import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  UseGuards,
  Request,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { ChatConversationService } from './chat-conversation.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';

@Controller('scrm/chat-conversations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.SALES)
export class ChatConversationController {
  constructor(private chatConversationService: ChatConversationService) {}

  // 会话列表：组织隔离 + 销售本人限制 + 模糊搜索 + 分页
  @Get()
  list(
    @Query('org_id') orgId: string,
    @Query('client_name') clientName: string,
    @Query('employee_name') employeeName: string,
    @Query('keyword') keyword: string,
    @Query('session_type') sessionType: string,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Request() req,
  ) {
    return this.chatConversationService.list(req.user, {
      org_id: orgId,
      client_name: clientName,
      employee_name: employeeName,
      keyword,
      session_type: sessionType,
      page,
      limit,
    });
  }

  // 会话详情
  @Get(':id')
  detail(@Param('id') id: string, @Request() req) {
    return this.chatConversationService.detail(req.user, id);
  }

  // 会话时间线（按 sent_at 升序）
  @Get(':id/messages')
  messages(
    @Param('id') id: string,
    @Query('keyword') keyword: string,
    @Query('message_type') messageType: string,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Request() req,
  ) {
    return this.chatConversationService.messages(req.user, id, {
      keyword,
      message_type: messageType,
      page,
      limit,
    });
  }

  // 导出整段会话（md / txt）
  @Get(':id/export')
  async export(
    @Param('id') id: string,
    @Query('format') format: string,
    @Request() req,
    @Res() res: Response,
  ) {
    const file = await this.chatConversationService.exportConversation(req.user, id, format);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.filename)}"`);
    res.send(file.content);
  }

  // 历史存档回填：仅超管可用，把未关联会话的历史消息补聚合
  @Post('rebuild')
  @Roles(UserRole.SUPER_ADMIN)
  rebuild(@Query('org_id') orgId: string) {
    return this.chatConversationService.rebuildFromArchives(orgId);
  }
}
