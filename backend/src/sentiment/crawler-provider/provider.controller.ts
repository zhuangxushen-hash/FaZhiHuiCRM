import { Controller, Get, UseGuards } from '@nestjs/common';
import { ProviderRegistry } from './provider.registry';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 采集引擎能力声明接口
 * 前端据此渲染任务表单（支持平台、是否支持评论、是否支持时间过滤等）。
 */
@Controller('sentiment/providers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class ProviderController {
  constructor(private readonly providerRegistry: ProviderRegistry) {}

  @Get()
  list() {
    return this.providerRegistry.list();
  }
}
