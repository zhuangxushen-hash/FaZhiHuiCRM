import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Request,
  Res,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { BatchContractService } from './batch-contract.service';

@Controller('batch-contracts')
@UseGuards(JwtAuthGuard, RolesGuard)
export class BatchContractController {
  constructor(private readonly svc: BatchContractService) {}

  /** 上传 Excel 批量发合同（超管可带 organizationId 指定归属组织/团队） */
  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  async upload(
    @UploadedFile() file: any,
    @Body() body: any,
    @Request() req: any,
  ) {
    if (!file || !file.buffer) throw new BadRequestException('请上传 Excel 文件');
    const job = await this.svc.upload(file, req.user, body?.organizationId);
    return { batchId: job.id, total: job.total };
  }

  /** 批次列表 */
  @Get()
  async list(@Request() req: any) {
    return this.svc.list(req.user);
  }

  /** 下载样例模板 */
  @Get('sample')
  async sample(@Res() res: Response) {
    const buf = await this.svc.sample();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="batch-contract-sample.xlsx"');
    res.send(buf);
  }

  /** 批次详情 + 每行结果 */
  @Get(':id')
  async detail(@Param('id') id: string, @Request() req: any) {
    return this.svc.getJob(id, req.user);
  }

  /** 导出批次结果 Excel */
  @Get(':id/export')
  async export(@Param('id') id: string, @Request() req: any, @Res() res: Response) {
    const buf = await this.svc.export(id, req.user);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="batch-contract-result.xlsx"');
    res.send(buf);
  }
}
