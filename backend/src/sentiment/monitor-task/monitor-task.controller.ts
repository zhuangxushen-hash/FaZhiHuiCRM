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
import { MonitorTaskService, TaskPayload } from './monitor-task.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 舆情监控任务接口
 * 组织管理员维护本组织任务，超管可跨组织维护。
 */
@Controller('sentiment/tasks')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class MonitorTaskController {
  constructor(private readonly taskService: MonitorTaskService) {}

  // 任务列表
  @Get()
  async list(
    @Req() req: any,
    @Query('keyword') keyword: string,
    @Query('enabled') enabled: string,
    @Query('organization_id') organizationId: string,
  ) {
    return this.taskService.list(req.user, { keyword, enabled, organization_id: organizationId });
  }

  // 任务详情
  @Get(':id')
  async detail(@Param('id') id: string, @Req() req: any) {
    return this.taskService.getById(id, req.user);
  }

  // 新建任务
  @Post()
  async create(@Body() body: TaskPayload, @Req() req: any) {
    return this.taskService.create(req.user, body);
  }

  // 修改任务
  @Put(':id')
  async update(@Param('id') id: string, @Body() body: TaskPayload, @Req() req: any) {
    return this.taskService.update(id, req.user, body);
  }

  // 删除任务
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    await this.taskService.remove(id, req.user);
    return { success: true };
  }

  // 立即运行
  @Post(':id/run')
  async run(@Param('id') id: string, @Req() req: any) {
    return this.taskService.runNow(id, req.user);
  }
}
