import { Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { LeadService } from './lead.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 疑似负面线索接口
 */
@Controller('sentiment/leads')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class LeadController {
  constructor(private readonly leadService: LeadService) {}

  // 线索列表（含旧模块历史记录合并展示所需字段）
  @Get()
  async list(
    @Req() req: any,
    @Query('review_status') reviewStatus: string,
    @Query('risk_level') riskLevel: string,
    @Query('ai_verdict') aiVerdict: string,
    @Query('platform') platform: string,
    @Query('keyword') keyword: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
  ) {
    return this.leadService.list(req.user, {
      review_status: reviewStatus,
      risk_level: riskLevel,
      ai_verdict: aiVerdict,
      platform,
      keyword,
      page: Number(page),
      pageSize: Number(pageSize),
    });
  }

  // 旧舆情模块历史记录（只读）
  @Get('legacy')
  async legacy(
    @Req() req: any,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
  ) {
    return this.leadService.listLegacy(req.user, {
      page: Number(page),
      pageSize: Number(pageSize),
    });
  }

  // 人工复核
  @Put(':id/review')
  async review(
    @Param('id') id: string,
    @Body() body: { review_status: string; remark?: string },
    @Req() req: any,
  ) {
    return this.leadService.review(id, req.user, body);
  }
}
