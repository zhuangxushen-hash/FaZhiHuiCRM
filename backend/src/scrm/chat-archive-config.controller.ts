import { Controller, Get, Put, Post, Body, Query, UseGuards, Request } from '@nestjs/common';
import { ChatArchiveConfigService, ChatArchiveConfigInput } from './chat-archive-config.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';

// 企微会话存档接入配置：仅超管与组织管理员可操作
@Controller('scrm/chat-archive-config')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class ChatArchiveConfigController {
  constructor(private chatArchiveConfigService: ChatArchiveConfigService) {}

  @Get()
  getConfig(@Query('org_id') orgId: string, @Request() req) {
    return this.chatArchiveConfigService.getConfig(req.user, orgId);
  }

  @Put()
  saveConfig(@Body() body: ChatArchiveConfigInput, @Request() req) {
    return this.chatArchiveConfigService.saveConfig(req.user, body);
  }

  // 立即触发一次同步
  @Post('test-sync')
  testSync(@Body() body: { org_id?: string }, @Request() req) {
    return this.chatArchiveConfigService.testSync(req.user, body?.org_id);
  }
}
