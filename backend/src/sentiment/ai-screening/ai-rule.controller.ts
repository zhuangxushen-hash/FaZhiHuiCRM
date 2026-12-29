import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { AiRuleService } from './ai-rule.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * AI 评估规则接口（按组织维护）
 */
@Controller('sentiment/ai-rules')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class AiRuleController {
  constructor(private readonly aiRuleService: AiRuleService) {}

  // 查询本组织规则
  @Get()
  async get(@Req() req: any) {
    return this.aiRuleService.get(req.user?.organization_id);
  }

  // 保存本组织规则
  @Put()
  async save(
    @Req() req: any,
    @Body()
    body: {
      relevance_prompt?: string;
      negative_prompt?: string;
      risk_prompt?: string;
      enabled?: boolean;
    },
  ) {
    return this.aiRuleService.save(req.user?.organization_id, body);
  }
}
