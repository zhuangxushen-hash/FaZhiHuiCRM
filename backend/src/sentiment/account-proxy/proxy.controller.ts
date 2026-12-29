import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ProxyService, ProxyPayload } from './proxy.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 采集代理资源接口
 * 代理属于平台共享资源池，仅超管可维护，地址一律掩码返回。
 */
@Controller('sentiment/proxies')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class ProxyController {
  constructor(private readonly proxyService: ProxyService) {}

  @Get()
  list() {
    return this.proxyService.list();
  }

  @Post()
  create(@Body() body: ProxyPayload) {
    return this.proxyService.create(body);
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() body: ProxyPayload) {
    return this.proxyService.update(id, body);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.proxyService.remove(id);
  }

  // 检测代理连通性，成功后状态置为可用
  @Post(':id/check')
  check(@Param('id') id: string) {
    return this.proxyService.check(id);
  }
}
