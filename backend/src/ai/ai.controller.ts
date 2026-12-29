import { Controller, Post, Get, Body, Query, UseGuards } from '@nestjs/common';
import { AiService } from './ai.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../types';
import { listDocumentTypes } from './legal-document-types';

@Controller('ai')
@UseGuards(JwtAuthGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE)
export class AiController {
  constructor(private aiService: AiService) {}

  @Post('marketing/copy')
  async generateCopy(@Body() body: { prompt: string; case_type?: string; platform?: string }) {
    const content = await this.aiService.generateMarketingCopy(body.prompt, body.case_type, body.platform);
    return { content };
  }

  @Post('marketing/script')
  async generateScript(@Body() body: { prompt: string; case_type?: string }) {
    const script = await this.aiService.generateVideoScript(body.prompt, body.case_type);
    return { script };
  }

  /**
   * 法律文书类型清单（含每类结构化字段），供前端动态渲染生成表单
   */
  @Get('legal/document-types')
  getDocumentTypes() {
    return { types: listDocumentTypes() };
  }

  @Post('legal/document')
  async generateDocument(@Body() body: { type: string; data: any }) {
    const document = await this.aiService.generateLegalDocument(body.type, body.data);
    return { document };
  }

  @Post('legal/risk-analysis')
  async analyzeRisk(@Body() body: { case_type?: string; description?: string; case_data?: any }) {
    const caseData = body.case_data || {
      case_type: body.case_type,
      description: body.description,
    };
    return this.aiService.analyzeCaseRisk(caseData);
  }

  // ========== AI 工具导航与通用接口 ==========

  /**
   * AI 工具导航列表
   * 返回静态分类数据，包含合同审查/法律研究/文书生成/案例分析/智能问答等分类
   */
  @Get('nav')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  getNav() {
    return {
      categories: [
        {
          key: 'contract_review',
          name: '合同审查',
          description: '智能识别合同风险条款，提供修改建议',
          icon: 'contract',
          path: '/ai/contract-review',
        },
        {
          key: 'legal_research',
          name: '法律研究',
          description: '基于法律知识库的深度研究与分析',
          icon: 'research',
          path: '/ai/legal-research',
        },
        {
          key: 'document_generation',
          name: '文书生成',
          description: '自动生成起诉状、答辩状等法律文书',
          icon: 'document',
          path: '/ai/legal/document',
        },
        {
          key: 'case_analysis',
          name: '案例分析',
          description: '案件风险分析与类案检索',
          icon: 'case',
          path: '/ai/legal/risk-analysis',
        },
        {
          key: 'smart_qa',
          name: '智能问答',
          description: '法律问题智能问答，快速获取专业解答',
          icon: 'chat',
          path: '/ai/chat',
        },
        {
          key: 'similar_cases',
          name: '类案检索',
          description: '检索相似历史案件，辅助案件评估',
          icon: 'search',
          path: '/ai/similar-cases',
        },
        {
          key: 'laws_query',
          name: '法律法规查询',
          description: '查询相关法律法规条文',
          icon: 'law',
          path: '/ai/laws',
        },
        {
          key: 'marketing_copy',
          name: '营销文案',
          description: '生成法律营销推广文案',
          icon: 'marketing',
          path: '/ai/marketing/copy',
        },
      ],
    };
  }

  /**
   * 智能问答（真 LLM）
   * 接入 LlmService，支持可选业务上下文注入（context 由前端传入案件/客户等资料）。
   */
  @Post('chat')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  async chat(@Body() body: { question: string; case_type?: string; context?: string }) {
    const answer = await this.aiService.chat(body.question || '', body.case_type, body.context);
    return {
      answer,
      suggestions: [
        '请描述您的具体案情',
        '您希望获得哪方面的法律帮助？',
        '是否有相关证据材料？',
      ],
    };
  }

  /**
   * 合同审查（真 LLM）
   */
  @Post('contract-review')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  async contractReview(@Body() body: { contract_text: string; contract_type?: string }) {
    return this.aiService.contractReview(body.contract_text || '', body.contract_type);
  }

  /**
   * 法律研究（真 LLM）
   */
  @Post('legal-research')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  async legalResearch(@Body() body: { topic: string; keywords?: string[] }) {
    return this.aiService.legalResearch(body.topic || '', body.keywords);
  }

  /**
   * 类案检索（基于 RAG 知识库的 LLM 检索增强）
   */
  @Get('similar-cases')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  async similarCases(
    @Query('case_type') caseType: string,
    @Query('keyword') keyword: string,
    @Query('year') year: string,
  ) {
    return this.aiService.similarCases(caseType, keyword, year);
  }

  /**
   * 法律法规查询（基于 RAG 知识库的 LLM 检索增强）
   */
  @Get('laws')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ORG_ADMIN, UserRole.LAWYER, UserRole.ASSISTANT, UserRole.SALES, UserRole.MARKETING, UserRole.FINANCE, UserRole.CLIENT)
  async laws(
    @Query('keyword') keyword: string,
    @Query('category') category: string,
  ) {
    return this.aiService.lawsQuery(keyword, category);
  }
}
