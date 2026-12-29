import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { LlmService } from './llm.service';
import { LlmConfig } from './llm-config.entity';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeDoc } from './knowledge-doc.entity';
import { KnowledgeChunk } from './knowledge-chunk.entity';
// AI 合同审查与法律研究模块
import { AiReviewController } from './ai-review.controller';
import { AiReviewService } from './ai-review.service';
import { ContractReview } from './contract-review.entity';
import { LegalResearch } from './legal-research.entity';

@Module({
  imports: [
    // 注册合同审查与法律研究实体、大模型配置、RAG 知识库实体
    TypeOrmModule.forFeature([
      ContractReview,
      LegalResearch,
      LlmConfig,
      KnowledgeDoc,
      KnowledgeChunk,
    ]),
  ],
  controllers: [AiController, AiReviewController, KnowledgeController],
  providers: [AiService, AiReviewService, LlmService, KnowledgeService],
  // 对外暴露大模型统一封装，供舆情初筛等模块复用，避免重复实现模型调用
  exports: [LlmService],
})
export class AiModule {}
