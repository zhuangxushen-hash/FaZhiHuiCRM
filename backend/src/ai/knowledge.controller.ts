import { Controller, Post, Get, Body, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';
import { KnowledgeService } from './knowledge.service';

@Controller('ai/knowledge')
@UseGuards(JwtAuthGuard)
@Roles(
  UserRole.SUPER_ADMIN,
  UserRole.ORG_ADMIN,
  UserRole.LAWYER,
  UserRole.ASSISTANT,
)
export class KnowledgeController {
  constructor(private readonly svc: KnowledgeService) {}

  /** 上传知识文档（文本入库并向量化） */
  @Post('upload')
  upload(@Body() body: { title: string; content: string; type?: string; source?: string }) {
    return this.svc.uploadDoc(body);
  }

  /** 知识文档列表 */
  @Get('list')
  list() {
    return this.svc.listDocs();
  }

  /** 基于知识库的 RAG 问答 */
  @Post('ask')
  ask(@Body() body: { question: string; topK?: number }) {
    return this.svc.ask(body.question, body.topK);
  }
}
