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
import { AiSettingPayload, AiSettingService } from './ai-setting.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 舆情 AI 接入配置接口
 * 组织内可维护多套接入，同组织只有一套默认；超管可指定组织。
 * 密钥只返回掩码。
 */
@Controller('sentiment/ai-setting')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class AiSettingController {
  constructor(private readonly aiSettingService: AiSettingService) {}

  // 解析目标组织：超管可指定，其他角色固定为本组织
  private resolveOrganizationId(req: any, requested?: string): string {
    if (req.user?.role === 'super_admin' && requested) {
      return requested;
    }
    return req.user?.organization_id;
  }

  // 接入列表
  @Get()
  list(@Req() req: any, @Query('organization_id') organizationId?: string) {
    return this.aiSettingService.list(this.resolveOrganizationId(req, organizationId));
  }

  // 新增接入
  @Post()
  create(@Body() body: AiSettingPayload & { organization_id?: string }, @Req() req: any) {
    return this.aiSettingService.create(
      this.resolveOrganizationId(req, body.organization_id),
      body,
    );
  }

  // 修改接入
  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() body: AiSettingPayload & { organization_id?: string },
    @Req() req: any,
  ) {
    return this.aiSettingService.update(id, this.resolveOrganizationId(req, body.organization_id), body);
  }

  // 删除接入
  @Delete(':id')
  remove(
    @Param('id') id: string,
    @Req() req: any,
    @Query('organization_id') organizationId?: string,
  ) {
    return this.aiSettingService.remove(id, this.resolveOrganizationId(req, organizationId));
  }

  // 设为默认接入
  @Post(':id/default')
  setDefault(
    @Param('id') id: string,
    @Req() req: any,
    @Query('organization_id') organizationId?: string,
  ) {
    return this.aiSettingService.setDefault(id, this.resolveOrganizationId(req, organizationId));
  }

  // 测试连接
  @Post(':id/test')
  test(
    @Param('id') id: string,
    @Req() req: any,
    @Query('organization_id') organizationId?: string,
  ) {
    return this.aiSettingService.test(id, this.resolveOrganizationId(req, organizationId));
  }
}
