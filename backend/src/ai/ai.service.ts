import { Injectable, Logger } from '@nestjs/common';
import { LlmService, ChatMessage } from './llm.service';
import { KnowledgeService } from './knowledge.service';
import { getDocumentTypeDef, LegalDocumentTypeDef } from './legal-document-types';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly llmService: LlmService,
    private readonly knowledgeService: KnowledgeService,
  ) {}

  /** 从 LLM 文本中安全提取 JSON 对象 */
  private parseJson<T>(text: string, fallback: T): T {
    if (!text) return fallback;
    try {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(text.slice(start, end + 1));
      }
    } catch {
      /* 解析失败时返回兜底结构 */
    }
    return fallback;
  }

  /**
   * AI 智能问答（真 LLM）
   * 可选 context：注入业务参考资料（案件/客户/任务等），实现"基于业务数据的 AI 助手"。
   */
  async chat(question: string, caseType?: string, context?: string): Promise<string> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是「法智汇」AI 助手，一名严谨、专业的律师助理。请基于以下业务参考资料与你的法律知识，用简体中文回答用户的法律问题。' +
          '若资料不足以回答，可基于通用法律知识作答，并说明「仅供参考，不构成正式法律意见」。回答应条理清晰、专业、不过度承诺结果。',
      },
      {
        role: 'user',
        content: context
          ? `【业务参考资料】\n${context}\n\n【用户问题】${question}`
          : question,
      },
    ];
    try {
      return await this.llmService.chat(messages);
    } catch (e) {
      this.logger.error('AiService.chat failed', e);
      return '抱歉，AI 服务暂时不可用，请确认大模型密钥已配置或稍后重试。';
    }
  }

  /**
   * 营销文案生成（真 LLM）
   */
  async generateMarketingCopy(
    prompt: string,
    caseType?: string,
    platform?: string,
  ): Promise<string> {
    const plat = platform || '抖音';
    const type = caseType || '通用';
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名擅长法律行业新媒体营销的资深文案专家。请基于用户提供的核心信息，撰写一篇面向' +
          plat +
          '平台的法律服务推广文案。要求：语言生动、有专业信任感、突出用户痛点与律师价值，适当使用emoji与话题标签，结尾引导咨询。只输出文案正文。',
      },
      {
        role: 'user',
        content: `案件/业务类型：${type}\n目标平台：${plat}\n核心信息/卖点：${prompt}\n请直接生成文案。`,
      },
    ];
    try {
      return await this.llmService.chat(messages, { temperature: 0.9 });
    } catch (e) {
      this.logger.error('generateMarketingCopy failed', e);
      return `法律科普内容\n\n${prompt}\n\n专业律师在线解答，免费法律咨询，保护您的合法权益！\n\n#法律咨询 #律师服务`;
    }
  }

  /**
   * 短视频脚本生成（真 LLM）
   */
  async generateVideoScript(prompt: string, caseType?: string): Promise<string> {
    const type = caseType || '通用';
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名法律短视频内容策划专家。请基于用户提供的主题，输出一份短视频口播脚本，包含【开头】【主体】【结尾】三个部分，语言口语化、有吸引力，并附上合适的话题标签。只输出脚本正文。',
      },
      {
        role: 'user',
        content: `业务类型：${type}\n视频主题：${prompt}\n请生成短视频脚本。`,
      },
    ];
    try {
      return await this.llmService.chat(messages, { temperature: 0.9 });
    } catch (e) {
      this.logger.error('generateVideoScript failed', e);
      return `【开头】\n大家好，我是XX律师。今天给大家讲解关于${prompt}的法律知识。\n\n【主体】\n1. 问题分析\n2. 法律规定\n3. 解决建议\n\n【结尾】\n欢迎咨询专业律师，获取一对一法律帮助！\n\n#法律咨询 #律师服务`;
    }
  }

  /**
   * 法律文书生成（真 LLM，失败时回退到类型专属模板）
   * 支持：立案书 / 八大文书 / 调查令 / 证据清单 / 其他（历史 type 自动映射兼容）
   */
  async generateLegalDocument(type: string, data: any): Promise<string> {
    const def = getDocumentTypeDef(type);
    const label = def?.label || type || '法律文书';
    const payload = this.normalizeDocumentData(data);
    const typePrompt = def?.prompt || '根据文书类型生成规范、完整的法律文书。';

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名经验丰富的中国执业律师助理。请根据提供的文书类型与信息，生成规范、正式、可直接使用的中文法律文书。' +
          '严格使用简体中文，格式清晰，符合中国现行法律规定；只输出文书正文，不要附加解释说明、思考过程或 markdown 代码块标记。' +
          `\n【本类型写作要求】\n${typePrompt}`,
      },
      {
        role: 'user',
        content: `文书类型：${label}\n填写信息：\n${this.formatDocumentInput(def, payload)}\n请生成该法律文书。`,
      },
    ];

    try {
      const text = await this.llmService.chat(messages, { temperature: 0.3 });
      return text && text.trim() ? text.trim() : this.fallbackLegalDocument(type, payload);
    } catch (e) {
      this.logger.error('generateLegalDocument failed', e);
      return this.fallbackLegalDocument(type, payload);
    }
  }

  /** 兼容调用方把字段包在 data 里的情况 */
  private normalizeDocumentData(data: any): Record<string, any> {
    if (!data || typeof data !== 'object') return {};
    if (data.data && typeof data.data === 'object' && !data.type) return data.data;
    return data;
  }

  /** 按字段中文标签组织 LLM 输入，比裸 JSON 更能提升生成质量 */
  private formatDocumentInput(def: LegalDocumentTypeDef | undefined, data: Record<string, any>): string {
    const lines: string[] = [];
    const known = new Set<string>();
    if (def) {
      for (const field of def.fields) {
        known.add(field.key);
        const val = data[field.key];
        if (val === undefined || val === null) continue;
        const text = Array.isArray(val) ? val.join('；') : String(val);
        if (text.trim()) lines.push(`${field.label}：${text}`);
      }
    }
    for (const [key, val] of Object.entries(data)) {
      if (known.has(key) || val === undefined || val === null) continue;
      const text = Array.isArray(val) ? val.join('；') : String(val);
      if (text.trim()) lines.push(`${key}：${text}`);
    }
    return lines.length ? lines.join('\n') : '（未填写具体信息，请生成带下划线留空项的通用范本）';
  }

  /** 法律文书兜底模板（LLM 不可用或返回空时使用，全类型可用） */
  private fallbackLegalDocument(type: string, d: any): string {
    const def = getDocumentTypeDef(type);
    const data = this.normalizeDocumentData(d);
    const date = new Date().toISOString().split('T')[0];
    const v = (key: string, fallback = '________') => {
      const val = data[key];
      if (val === undefined || val === null || String(val).trim() === '') return fallback;
      return Array.isArray(val) ? val.join('；') : String(val);
    };
    const numbered = (value: string, fallback: string) =>
      String(value || fallback)
        .split(/\n+/)
        .map((line, i) => `  ${i + 1}. ${line}`)
        .join('\n');
    const label = def?.label || '法律文书';

    // 起诉状 / 立案书
    if (def?.key === 'filing_complaint' || def?.key === 'complaint') {
      const plaintiff = [v('plaintiff_name'), v('plaintiff_id', ''), v('plaintiff_address', '')].filter(Boolean).join('，');
      const defendant = [v('defendant_name'), v('defendant_address', '')].filter(Boolean).join('，');
      const evidence = data.evidence_list
        ? '\n\n证据清单：\n' + numbered(String(data.evidence_list), '')
        : '';
      return [
        '民事起诉状', '',
        `原告：${plaintiff}`,
        `被告：${defendant}`, '',
        '诉讼请求：', numbered(String(data.claims || ''), '判令被告承担相应法律责任'), '',
        '事实与理由：', v('facts', '原被告双方产生纠纷，协商未果，特向贵院提起诉讼。'), '',
        '此致', v('court', '________人民法院'), '',
        `起诉人：${v('plaintiff_name')}`, date,
      ].join('\n') + evidence;
    }

    // 律师函
    if (def?.key === 'lawyer_letter') {
      return [
        '律师函', '',
        `致：${v('recipient')}`, '',
        `事由：${v('subject')}`, '',
        '一、事实陈述', v('facts'), '',
        '二、法律依据', v('legal_basis', '根据相关法律法规之规定。'), '',
        '三、我方要求', numbered(String(data.demands || ''), '请立即停止侵害并承担相应法律责任'), '',
        `请于${v('deadline', '收到本函之日起七日内')}予以书面答复。`, '',
        v('law_firm', '________律师事务所'), `律师：${v('lawyer_name', '________')}`, date,
      ].join('\n');
    }

    // 调查令
    if (def?.key === 'investigation_order') {
      return [
        '律师调查令', '',
        `案号：${v('case_no')}`, '',
        `持令人：${v('applicant')}${String(v('applicant')).endsWith('律师') ? '' : ' 律师'}（${v('law_firm')}）`,
        `被调查单位：${v('investigate_target')}`, '',
        '因办理上述案件需要，依据《中华人民共和国民事诉讼法》及相关规定，特发此令，准许持令人向被调查单位调取下列证据材料：',
        numbered(String(data.matters || ''), '与本案相关的全部材料'), '',
        `本调查令有效期至：${v('valid_until', '________')}`, '',
        `出具法院：${v('court', '________人民法院')}`, date,
      ].join('\n');
    }

    // 通用兜底：标题 + 字段清单 + 落款，保证任何类型都有完整输出
    const body = (def?.fields || []).map((f) => `${f.label}：${v(f.key, '________')}`).join('\n');
    return [label, '', body || `类型：${type}`, '', `日期：${date}`].join('\n');
  }

  /**
   * 案件风险分析（真 LLM，结构化返回；失败时回退规则）
   */
  async analyzeCaseRisk(
    caseData: any,
  ): Promise<{ risk_level: string; risk_factors: string[]; suggestions: string[]; analysis: string }> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名资深诉讼律师，擅长案件风险评估。请基于提供的案件信息，输出 JSON：' +
          '{"risk_level":"low|medium|high","risk_factors":["风险因素1",...],"suggestions":["建议1",...],"analysis":"简要分析"}。' +
          'risk_level 根据风险严重程度判定。只输出 JSON，不要多余文字。',
      },
      {
        role: 'user',
        content: `案件信息（JSON）：${JSON.stringify(caseData || {})}`,
      },
    ];
    try {
      const text = await this.llmService.chat(messages, { temperature: 0.3 });
      const parsed = this.parseJson(text, null);
      if (parsed && parsed.risk_level) {
        return {
          risk_level: parsed.risk_level,
          risk_factors: Array.isArray(parsed.risk_factors) ? parsed.risk_factors : [],
          suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
          analysis: parsed.analysis || '',
        };
      }
    } catch (e) {
      this.logger.error('analyzeCaseRisk failed', e);
    }
    return this.fallbackCaseRisk(caseData);
  }

  /** 案件风险规则兜底 */
  private fallbackCaseRisk(caseData: any): {
    risk_level: string;
    risk_factors: string[];
    suggestions: string[];
    analysis: string;
  } {
    const c = caseData || {};
    const riskFactors: string[] = [];
    const suggestions: string[] = [];
    if (!c.evidence_count || c.evidence_count < 3) {
      riskFactors.push('证据材料不足');
      suggestions.push('建议补充收集相关证据材料');
    }
    if (c.amount && c.amount > 500000) {
      riskFactors.push('涉案金额较大');
      suggestions.push('建议做好财产保全措施');
    }
    if (c.complexity === 'high' || (c.description && c.description.length > 100)) {
      riskFactors.push('案情复杂');
      suggestions.push('建议资深律师承办，制定详细办案策略');
    }
    const riskLevel = riskFactors.length >= 3 ? 'high' : riskFactors.length >= 1 ? 'medium' : 'low';
    const analysis = `根据案件信息分析：\n案由：${c.case_type || '未指定'}\n描述：${c.description || '未提供'}\n风险等级：${riskLevel}\n风险因素：${riskFactors.length ? riskFactors.join('、') : '无'}\n建议措施：${suggestions.length ? suggestions.join('；') : '暂无'}`;
    return { risk_level: riskLevel, risk_factors: riskFactors, suggestions, analysis };
  }

  /**
   * 合同审查（真 LLM，结构化返回风险点）
   */
  async contractReview(
    contractText: string,
    contractType?: string,
  ): Promise<{ risk_level: string; risk_items: string[]; suggestions: string[]; summary: string }> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名专业的合同审查律师。请审查合同文本，识别风险条款并给出修改建议。' +
          '输出 JSON：{"risk_level":"low|medium|high","risk_items":["风险点描述1",...],"suggestions":["修改建议1",...],"summary":"整体审查结论"}。' +
          '只输出 JSON，不要多余文字。',
      },
      {
        role: 'user',
        content: `合同类型：${contractType || '未指定'}\n合同文本：\n${contractText}`,
      },
    ];
    try {
      const text = await this.llmService.chat(messages, { temperature: 0.3 });
      const parsed = this.parseJson(text, null);
      if (parsed && parsed.risk_items) {
        return {
          risk_level: parsed.risk_level || 'low',
          risk_items: Array.isArray(parsed.risk_items) ? parsed.risk_items : [],
          suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : [],
          summary: parsed.summary || '',
        };
      }
    } catch (e) {
      this.logger.error('contractReview failed', e);
    }
    return {
      risk_level: 'low',
      risk_items: [],
      suggestions: [],
      summary: 'AI 审查暂不可用，请稍后重试或人工审查。',
    };
  }

  /**
   * 法律研究（真 LLM，结构化返回研究要点）
   */
  async legalResearch(
    topic: string,
    keywords?: string[],
  ): Promise<{ topic: string; summary: string; key_points: string[]; references: string[] }> {
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content:
          '你是一名法律研究员。请围绕研究主题，输出 JSON：' +
          '{"summary":"研究摘要","key_points":["研究要点1",...],"references":["参考资料1",...]}。' +
          '内容需专业、有法律依据，只输出 JSON。',
      },
      {
        role: 'user',
        content: `研究主题：${topic}\n关键词：${(keywords || []).join('、') || '无'}`,
      },
    ];
    try {
      const text = await this.llmService.chat(messages, { temperature: 0.5 });
      const parsed = this.parseJson(text, null);
      if (parsed && parsed.summary) {
        return {
          topic,
          summary: parsed.summary,
          key_points: Array.isArray(parsed.key_points) ? parsed.key_points : [],
          references: Array.isArray(parsed.references) ? parsed.references : [],
        };
      }
    } catch (e) {
      this.logger.error('legalResearch failed', e);
    }
    return {
      topic,
      summary: `针对"${topic}"的法律研究暂不可用，请稍后重试。`,
      key_points: [],
      references: [],
    };
  }

  /**
   * 类案检索（基于 RAG 知识库的 LLM 检索增强）
   */
  async similarCases(
    caseType?: string,
    keyword?: string,
    year?: string,
  ): Promise<{ data: any[]; total: number; message?: string; query: any }> {
    const query = [caseType, keyword, year].filter(Boolean).join(' ') || '类案';
    const res = await this.knowledgeService.ask(`请检索与以下条件相关的相似案例：${query}`, 5);
    const data = res.sources.map((s, i) => ({
      id: s.docId + '_' + i,
      case_name: s.title,
      case_type: caseType || '',
      similarity: undefined,
      snippet: s.snippet,
      source: s.title,
    }));
    return {
      data,
      total: data.length,
      message: data.length ? '基于知识库检索完成' : '知识库暂无相关案例，请先上传案例资料',
      query: { case_type: caseType, keyword, year },
    };
  }

  /**
   * 法律法规查询（基于 RAG 知识库的 LLM 检索增强）
   */
  async lawsQuery(
    keyword?: string,
    category?: string,
  ): Promise<{ data: any[]; total: number; message?: string; query: any }> {
    const query = [keyword, category].filter(Boolean).join(' ') || '法律法规';
    const res = await this.knowledgeService.ask(`请查询与以下关键词相关的法律法规条文：${query}`, 5);
    const data = res.sources.map((s, i) => ({
      id: s.docId + '_' + i,
      title: s.title,
      content: s.snippet,
      category: category || '',
      source: s.title,
    }));
    return {
      data,
      total: data.length,
      message: data.length ? '基于知识库检索完成' : '知识库暂无相关法规，请先上传法规资料',
      query: { keyword, category },
    };
  }
}
