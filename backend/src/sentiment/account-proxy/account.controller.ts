import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AccountService } from './account.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 采集账号资源接口
 * 账号为平台共享资源池，仅平台超管可见，客户侧不暴露该页面。
 */
@Controller('sentiment/accounts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
export class AccountController {
  constructor(private readonly accountService: AccountService) {}

  // 账号列表
  @Get()
  async list(@Query('platform') platform: string, @Query('status') status: string) {
    return this.accountService.list({ platform, status });
  }

  // 账号头像：返回本地缓存图片，未缓存时按平台地址补一次
  @Get(':id/avatar')
  async avatar(@Param('id') id: string, @Res() res: any) {
    const file = await this.accountService.readAvatar(id);
    if (!file) {
      throw new NotFoundException('账号头像尚未缓存');
    }
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.end(file.buffer);
  }

  // 新增账号
  @Post()
  async create(
    @Body()
    body: { name: string; platform: string; login_type?: string; proxy_id?: string | null },
  ) {
    return this.accountService.create(body);
  }

  // 修改账号
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() body: { name?: string; login_type?: string; proxy_id?: string | null },
  ) {
    return this.accountService.update(id, body);
  }

  // 删除账号
  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.accountService.remove(id);
    return { success: true };
  }

  // 发起扫码登录，force=true 时丢弃旧会话并重新获取二维码
  @Post(':id/qrcode-login')
  async startQrcodeLogin(@Param('id') id: string, @Query('force') force?: string) {
    return this.accountService.startQrcodeLogin(id, force === 'true');
  }

  // 发送手机验证码
  @Post(':id/sms-code')
  async sendSmsCode(@Param('id') id: string, @Body('phone') phone: string) {
    return this.accountService.sendSmsCode(id, phone);
  }

  // 提交手机验证码完成登录
  @Post(':id/sms-verify')
  async verifySmsCode(@Param('id') id: string, @Body('code') code: string) {
    return this.accountService.verifySmsCode(id, code);
  }

  // 查询扫码登录进度
  @Get(':id/qrcode-login')
  async getQrcodeLogin(@Param('id') id: string) {
    return this.accountService.getQrcodeSession(id);
  }

  // 导入 Cookie
  @Post(':id/cookie')
  async importCookie(@Param('id') id: string, @Body() body: { cookie: string }) {
    return this.accountService.importCookie(id, body.cookie);
  }

  // 检测登录态
  @Post(':id/check')
  async check(@Param('id') id: string) {
    return this.accountService.checkLogin(id);
  }
}
