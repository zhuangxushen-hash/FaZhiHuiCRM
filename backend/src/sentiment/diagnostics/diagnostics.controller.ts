import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { DiagnosticsService } from './diagnostics.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 舆情运行环境诊断接口
 * 平台超管使用，返回运行时、密钥、数据库、浏览器、OCR 与配置状态。
 */
@Controller('sentiment/diagnostics')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class DiagnosticsController {
  constructor(private readonly diagnosticsService: DiagnosticsService) {}

  @Get()
  run(@Req() req: any) {
    return this.diagnosticsService.run(req.user?.organization_id);
  }
}
