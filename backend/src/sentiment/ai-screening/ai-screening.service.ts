import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LlmService } from '../../ai/llm.service';
import { AiSettingService } from './ai-setting.service';
import { SentimentAiRule } from '../entities/sentiment-ai-rule.entity';

// 维度化标注：把「是否负面」拆成六个可筛选、可统计的维度
export interface ScreeningDimensions {
  // 便于整体序列化落库与逐项展示
  [key: string]: string;
  // 主体指向：内容指向谁
  subject: string;
  // 内容类型：投诉曝光 / 维权求助 / 媒体通报 等
  content_type: string;
  // 侵权类型：名誉侵权 / 商业诋毁 / 虚假信息 等
  tort_type: string;
  // 传播量级：按点赞评论转发量级判断
  spread_level: string;
  // 情绪强度：激烈 / 明显 / 轻微 / 中性
  emotion_level: string;
  // 处置建议：立即处置 / 尽快处置 / 持续观察 / 无需处置
  action_advice: string;
}

// 初筛结果：degraded 为 true 表示 AI 不可用，需要人工复核
export interface ScreeningResult {
  relevant: boolean;
  ai_verdict: 'negative' | 'neutral' | 'positive' | 'uncertain';
  risk_level: 'none' | 'low' | 'medium' | 'high';
  evidence: string;
  dimensions: ScreeningDimensions;
  degraded: boolean;
  // 降级原因：disabled 规则关闭 / parse_failed 返回无法解析 / service_unavailable 模型不可用 / aborted 任务停止
  degradedReason?: 'disabled' | 'parse_failed' | 'service_unavailable' | 'aborted';
}

// 大模型调用参数：支持传入停止信号，用户点击停止时立即中断请求
export interface ScreenOptions {
  signal?: AbortSignal;
}

/**
 * 舆情 AI 初筛
 * 只做线索筛查：判断是否与律所相关、是否疑似负面、风险等级。
 * 未配置规则或模型不可用时降级为「待人工复核」，不阻断采集流程。
 */
@Injectable()
export class AiScreeningService {
  private readonly logger = new Logger(AiScreeningService.name);

  // 默认规则：业务方未配置时按此提示词执行
  private static readonly DEFAULT_RELEVANCE_PROMPT =
    '判断内容是否与目标律所直接相关（提及律所名称、简称、品牌、律师、办公地点、代理案件等）。只有明确指向该律所才算相关。';
  private static readonly DEFAULT_NEGATIVE_PROMPT =
    '判断内容是否疑似负面：包括投诉、维权、退费纠纷、服务态度差、虚假宣传、收费争议、败诉指责、刑事/行政处罚等。仅客观中立陈述不算负面。' +
    '协会、司法行政机关、监管机构或媒体发布的投诉量、处罚、被查、违规等榜单与通报，只要目标律所出现在榜单中，一律视为负面，即使文案本身没有评价性措辞。';
  private static readonly DEFAULT_RISK_PROMPT =
    '评定风险等级：high=涉及违法行为指控、群体投诉、媒体曝光、监管介入；medium=明确负面体验但传播有限；low=轻微抱怨或个别质疑；none=中性或正面。' +
    '榜单类内容定级口径：目标律所在榜且投诉量或处罚次数排名第一、或处于榜单前列，判 high；在榜但排名靠后，判 medium；榜单中未点名目标律所，判 none。' +
    '判定时必须同时看标题、正文和封面文字，封面榜单里出现目标律所名称即算点名。';
  // 维度化标注口径：每个维度只取给定取值，方便后续按维度筛选与统计
  private static readonly DEFAULT_DIMENSION_PROMPT =
    '同时对内容按六个维度打标，每个维度只能取给定取值之一：' +
    '主体指向（内容指向谁）：律所 / 律师个人 / 案件 / 行业泛化内容 / 其他；' +
    '内容类型：投诉曝光 / 维权求助 / 媒体通报 / 榜单通报 / 咨询提问 / 观点评论 / 其他；' +
    '侵权类型（不涉及侵权填「无」）：名誉侵权 / 商业诋毁 / 虚假信息 / 泄露隐私 / 不正当竞争 / 无；' +
    '传播量级（按点赞、评论、转发量级判断）：高 / 中 / 低；' +
    '情绪强度：激烈 / 明显 / 轻微 / 中性；' +
    '处置建议：立即处置 / 尽快处置 / 持续观察 / 无需处置。';

  constructor(
    private readonly llmService: LlmService,
    private readonly aiSettingService: AiSettingService,
    @InjectRepository(SentimentAiRule)
    private readonly ruleRepository: Repository<SentimentAiRule>,
  ) {}

  // 读取组织规则，没有则返回 null
  async findRule(organizationId: string): Promise<SentimentAiRule | null> {
    return this.ruleRepository.findOne({ where: { organization_id: organizationId } });
  }

  // 对单条内容做初筛
  // coverText 为封面图识别出的文字，品牌名、投诉榜单这类关键信息经常只出现在画面里
  // aiSettingId 为任务指定的模型接入，未指定时用组织默认接入
  async screen(
    organizationId: string,
    content: { title?: string; body?: string; platform?: string; author?: string },
    coverText?: string,
    aiSettingId?: string,
    options?: ScreenOptions,
  ): Promise<ScreeningResult> {
    const signal = options?.signal;
    const rule = await this.findRule(organizationId);
    if (rule && rule.enabled === false) {
      return this.degradedResult('AI 初筛已关闭，待人工复核', 'disabled');
    }

    const relevancePrompt = rule?.relevance_prompt || AiScreeningService.DEFAULT_RELEVANCE_PROMPT;
    const negativePrompt = rule?.negative_prompt || AiScreeningService.DEFAULT_NEGATIVE_PROMPT;
    const riskPrompt = rule?.risk_prompt || AiScreeningService.DEFAULT_RISK_PROMPT;
    const dimensionPrompt = AiScreeningService.DEFAULT_DIMENSION_PROMPT;

    const text = [
      content.title || '',
      content.body || '',
      coverText ? `封面文字：${coverText}` : '',
    ]
      .join('\n')
      .slice(0, 3000);
    const systemPrompt = [
      '你是律所舆情筛查助手，只做线索初筛，不做事实认定。',
      relevancePrompt,
      negativePrompt,
      riskPrompt,
      dimensionPrompt,
      '封面文字是视频画面识别结果，和标题正文一样属于内容依据，判断相关性时必须一并考虑。',
      '严格输出 JSON，不要输出多余文字，格式：',
      '{"relevant":true,"ai_verdict":"negative","risk_level":"medium","evidence":"原文摘录或判断理由",' +
        '"dimensions":{"subject":"律所","content_type":"投诉曝光","tort_type":"名誉侵权","spread_level":"中","emotion_level":"明显","action_advice":"尽快处置"}}',
      'ai_verdict 取值：negative/neutral/positive/uncertain；risk_level 取值：none/low/medium/high。',
      'dimensions 六个维度都必须给出，取值只用上面规定的口径词。',
    ].join('\n');

    try {
      if (signal?.aborted) {
        return this.degradedResult('任务已停止，待人工复核', 'aborted');
      }
      // 组织配置了自己的模型接入就优先用，未配置时回落到系统默认模型
      const customSetting = await this.aiSettingService.resolveForScreening(
        organizationId,
        aiSettingId,
      );
      const raw = await this.chatWithRetry(
        [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `平台：${content.platform || '抖音'}\n作者：${content.author || '未知'}\n内容：${text}`,
          },
        ],
        customSetting ? customSetting.temperature : 0.1,
        customSetting,
        signal,
      );
      const parsed = this.parseJson(raw);
      if (!parsed) {
        return this.degradedResult('AI 返回格式无法解析，待人工复核', 'parse_failed');
      }
      return {
        relevant: parsed.relevant === true,
        ai_verdict: this.normalizeVerdict(parsed.ai_verdict),
        risk_level: this.normalizeRisk(parsed.risk_level),
        evidence: typeof parsed.evidence === 'string' ? parsed.evidence.slice(0, 2000) : '',
        dimensions: this.normalizeDimensions(parsed.dimensions),
        degraded: false,
      };
    } catch (error) {
      this.logger.warn(`AI 初筛失败，转人工复核：${(error as Error).message}`);
      if (signal?.aborted) {
        return this.degradedResult('任务已停止，待人工复核', 'aborted');
      }
      return this.degradedResult('AI 服务暂不可用，待人工复核', 'service_unavailable');
    }
  }

  // 供其他业务复用：按组织配置调用大模型，组织自配接入优先
  async complete(
    messages: Array<{ role: string; content: string }>,
    temperature = 0.2,
    organizationId?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const setting = organizationId
      ? await this.aiSettingService.resolveForScreening(organizationId)
      : null;
    return this.chatWithRetry(messages, temperature, setting, signal);
  }

  // 模型熔断后复用：不调用模型，直接返回待人工复核结果
  unavailableResult(reason = 'AI 服务暂不可用，待人工复核'): ScreeningResult {
    return this.degradedResult(reason, 'service_unavailable');
  }

  // 调用大模型，连接被重置时重试一次（本地模型服务偶发 socket hang up）
  private async chatWithRetry(
    messages: Array<{ role: string; content: string }>,
    temperature: number,
    setting?: { baseUrl: string; apiKey: string; model: string } | null,
    signal?: AbortSignal,
  ): Promise<string> {
    const call = () =>
      setting
        ? this.callOpenAiCompatible(messages, temperature, setting, signal)
        : this.llmService.chat(messages as any, { temperature, signal });
    try {
      return await call();
    } catch (error) {
      // 用户已点击停止时不再重试，避免继续空耗
      if (signal?.aborted) {
        throw error;
      }
      this.logger.warn(`大模型调用失败，准备重试：${(error as Error).message}`);
      return call();
    }
  }

  // 按组织自配的 OpenAI 兼容接口调用
  private async callOpenAiCompatible(
    messages: Array<{ role: string; content: string }>,
    temperature: number,
    setting: { baseUrl: string; apiKey: string; model: string },
    signal?: AbortSignal,
  ): Promise<string> {
    const timeoutSignal = AbortSignal.timeout(60000);
    // 单次超时与停止信号任一触发都中断请求
    const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    const response = await fetch(`${setting.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${setting.apiKey}`,
      },
      body: JSON.stringify({ model: setting.model, messages, temperature }),
      signal: requestSignal,
    });
    const payload: any = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `模型接口返回 HTTP ${response.status}`);
    }
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('模型返回内容为空');
    }
    return content;
  }

  // 从模型输出中提取 JSON，容忍代码块包裹与前后缀文本
  private parseJson(raw: string): Record<string, any> | null {
    if (!raw) {
      return null;
    }
    const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      return null;
    }
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  // 归一化判定结论
  private normalizeVerdict(value: any): ScreeningResult['ai_verdict'] {
    const allowed = ['negative', 'neutral', 'positive', 'uncertain'];
    return allowed.includes(value) ? value : 'uncertain';
  }

  // 归一化风险等级
  private normalizeRisk(value: any): ScreeningResult['risk_level'] {
    const allowed = ['none', 'low', 'medium', 'high'];
    return allowed.includes(value) ? value : 'none';
  }

  // 降级结果：不算负面，但进入待复核
  private degradedResult(
    evidence: string,
    degradedReason: ScreeningResult['degradedReason'] = 'service_unavailable',
  ): ScreeningResult {
    return {
      relevant: false,
      ai_verdict: 'uncertain',
      risk_level: 'none',
      evidence,
      dimensions: this.emptyDimensions(),
      degraded: true,
      degradedReason,
    };
  }

  // 空维度：AI 不可用或未按口径返回时占位，前端展示为未标注
  private emptyDimensions(): ScreeningDimensions {
    return {
      subject: '',
      content_type: '',
      tort_type: '',
      spread_level: '',
      emotion_level: '',
      action_advice: '',
    };
  }

  // 归一化维度标注：命中口径词就用口径词，未命中保留模型原文并裁剪长度，避免脏数据进库
  private normalizeDimensions(value: any): ScreeningDimensions {
    const source = value && typeof value === 'object' ? value : {};
    const pick = (raw: any, allowed: string[]): string => {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (!text) {
        return '';
      }
      const hit = allowed.find((item) => text.includes(item));
      return hit || text.slice(0, 20);
    };
    return {
      subject: pick(source.subject, ['律师个人', '律所', '案件', '行业泛化内容', '其他']),
      content_type: pick(source.content_type, [
        '投诉曝光',
        '维权求助',
        '媒体通报',
        '榜单通报',
        '咨询提问',
        '观点评论',
        '其他',
      ]),
      tort_type: pick(source.tort_type, [
        '名誉侵权',
        '商业诋毁',
        '虚假信息',
        '泄露隐私',
        '不正当竞争',
        '无',
      ]),
      spread_level: pick(source.spread_level, ['高', '中', '低']),
      emotion_level: pick(source.emotion_level, ['激烈', '明显', '轻微', '中性']),
      action_advice: pick(source.action_advice, [
        '立即处置',
        '尽快处置',
        '持续观察',
        '无需处置',
      ]),
    };
  }
}
