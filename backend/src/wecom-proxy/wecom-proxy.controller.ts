import { Controller, Get, Query, UseGuards, HttpException } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';
import { WecomProxyClient } from './wecom-proxy.client';

/**
 * 企微监控 B 端新前端的统一网关。
 *
 * <p>法智汇侧需要登录（JWT + 角色），转发到 QwProject 时用 X-Integration-Key 服务间鉴权。
 * 目前只放开核心读接口；写接口（增删改）暂不放行，避免试用时误改生产数据。</p>
 */
@Controller('wecom-proxy')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT)
export class WecomProxyController {
  constructor(private readonly client: WecomProxyClient) {}

  /** 会话消息明细 */
  @Get('archive/messages')
  async messages(@Query() query: Record<string, any>) {
    return this.forward('archive/messages', query);
  }

  /** 会话按群汇总 */
  @Get('archive/group-stats')
  async groupStats(@Query() query: Record<string, any>) {
    return this.forward('archive/group-stats', query);
  }

  private async forward(subPath: string, query: Record<string, any>) {
    try {
      const res = await this.client.get(subPath, query);
      if (res && res.code !== 0) {
        throw new HttpException(res.message || 'QwProject 返回异常', 502);
      }
      return res;
    } catch (e) {
      if (e instanceof HttpException) throw e;
      const msg = (e as any)?.response?.data?.message || (e as any)?.message || '代理请求失败';
      throw new HttpException(msg, 502);
    }
  }
}
