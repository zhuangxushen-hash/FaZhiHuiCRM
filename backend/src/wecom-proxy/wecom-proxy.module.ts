import { Module } from '@nestjs/common';
import { WecomProxyController } from './wecom-proxy.controller';
import { WecomProxyClient } from './wecom-proxy.client';

/**
 * 企微监控 B 端新前端的代理模块。
 * 只依赖 ConfigService（全局 ConfigModule），无需额外导入。
 */
@Module({
  controllers: [WecomProxyController],
  providers: [WecomProxyClient],
  exports: [WecomProxyClient],
})
export class WecomProxyModule {}
