import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ContentService } from './content.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import { UserRole } from '../../types';

/**
 * 内容库接口
 */
@Controller('sentiment/contents')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN)
export class ContentController {
  constructor(private readonly contentService: ContentService) {}

  // 内容列表
  @Get()
  async list(
    @Req() req: any,
    @Query('platform') platform: string,
    @Query('keyword') keyword: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('run_id') runId: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
  ) {
    return this.contentService.list(req.user, {
      platform,
      keyword,
      from,
      to,
      run_id: runId,
      page: Number(page),
      pageSize: Number(pageSize),
    });
  }

  // 导入内容链接（小红书笔记或公众号文章），抓取入库后可直接生成举报书
  @Post('import-link')
  async importLink(
    @Req() req: any,
    @Body() body: { url?: string; firm_name?: string; organization_id?: string },
  ) {
    return this.contentService.importLink(req.user, body);
  }

  // 截取微信窗口并识别视频号文字，返回截图与文本供经办人校对
  @Post('capture-channels')
  async captureChannels() {
    return this.contentService.captureChannels();
  }

  // 保存视频号截屏录入内容
  @Post('capture-channels/save')
  async saveChannelsCapture(@Req() req: any, @Body() body: any) {
    return this.contentService.saveChannelsCapture(req.user, body);
  }

  // 内容详情
  @Get(':id')
  async detail(@Param('id') id: string, @Req() req: any) {
    return this.contentService.detail(id, req.user);
  }
}
