import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { RunDetailService } from './run-detail.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 运行中心接口
 */
@Controller('sentiment/runs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class RunDetailController {
  constructor(private readonly runDetailService: RunDetailService) {}

  // 运行列表
  @Get()
  async list(
    @Req() req: any,
    @Query('task_id') taskId: string,
    @Query('status') status: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
  ) {
    return this.runDetailService.list(req.user, {
      task_id: taskId,
      status,
      page: Number(page),
      pageSize: Number(pageSize),
    });
  }

  // 运行详情
  @Get(':id')
  async detail(@Param('id') id: string, @Req() req: any) {
    return this.runDetailService.detail(id, req.user);
  }

  // 运行日志（支持 after 增量）
  @Get(':id/logs')
  async logs(@Param('id') id: string, @Req() req: any, @Query('after') after: string) {
    return this.runDetailService.logs(id, req.user, after);
  }

  // 停止运行
  @Post(':id/stop')
  async stop(@Param('id') id: string, @Req() req: any) {
    return this.runDetailService.stop(id, req.user);
  }
}
