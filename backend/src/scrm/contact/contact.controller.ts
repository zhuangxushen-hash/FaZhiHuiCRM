import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ContactService, ContactImportRow, ContactPayload } from './contact.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 企微身份映射接口
 * 用于把企微 userid / external_userid 映射成真实姓名，供会话存档展示。
 */
@Controller('scrm/contacts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.SALES)
export class ContactController {
  constructor(private readonly contactService: ContactService) {}

  // 映射列表
  @Get()
  list(
    @Query('org_id') orgId: string,
    @Query('contact_type') contactType: string,
    @Query('keyword') keyword: string,
    @Request() req,
  ) {
    return this.contactService.list(req.user, {
      org_id: orgId,
      contact_type: contactType,
      keyword,
    });
  }

  // 手工绑定或更新映射
  @Post()
  upsert(@Body() body: ContactPayload, @Request() req) {
    return this.contactService.upsert(req.user, body);
  }

  // 批量导入映射
  @Post('import')
  importBatch(
    @Body() body: { rows?: ContactImportRow[]; org_id?: string },
    @Request() req,
  ) {
    return this.contactService.importBatch(req.user, body?.rows || [], body?.org_id);
  }

  // 回填历史会话姓名
  @Post('backfill')
  backfill(@Body() body: { org_id?: string }, @Request() req) {
    return this.contactService.backfillConversations(req.user, body?.org_id);
  }

  // 删除映射
  @Delete(':id')
  remove(@Param('id') id: string, @Request() req) {
    return this.contactService.remove(req.user, id);
  }
}
