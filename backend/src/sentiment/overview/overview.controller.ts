import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { OverviewService } from './overview.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 舆情总览统计接口
 */
@Controller('sentiment/overview')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class OverviewController {
  constructor(private readonly overviewService: OverviewService) {}

  // 看板汇总数据，默认统计近 7 天
  @Get()
  async summary(@Req() req: any, @Query('days') days: string) {
    return this.overviewService.summary(req.user, Number(days) || 7);
  }
}
