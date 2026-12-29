/**
 * AI 法律文书类型定义
 *
 * 文书目录按业务分组：
 * - 立案文书：立案书（立案用民事起诉状）
 * - 八大文书：起诉状 / 答辩状 / 上诉状 / 代理词 / 授权委托书 / 法律意见书 / 律师函 / 委托代理合同
 * - 专项文书：调查令
 * - 其他：证据清单 / 调解书 / 合同 / 其他（兼容历史模板数据）
 *
 * 该定义同时供：
 * 1. GET /ai/legal/document-types 返回给前端动态渲染表单
 * 2. AiService.generateLegalDocument 生成类型专属提示词与兜底模板
 */

export type DocumentFieldType = 'text' | 'textarea' | 'select';

export interface DocumentField {
  key: string;
  label: string;
  type: DocumentFieldType;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  /** 前端栅格宽度占几列（总 2 列），默认 1 */
  span?: 1 | 2;
}

export type DocumentGroup = '立案文书' | '八大文书' | '专项文书' | '其他';

export interface LegalDocumentTypeDef {
  key: string;
  label: string;
  group: DocumentGroup;
  description: string;
  fields: DocumentField[];
  /** 该类型文书的写作要求，注入 LLM system prompt */
  prompt: string;
}

/** 八大文书的 key 列表（供前端高亮 / 统计） */
export const EIGHT_DOCUMENT_KEYS = [
  'complaint',
  'answer',
  'appeal',
  'agency_opinion',
  'authorization',
  'legal_opinion',
  'lawyer_letter',
  'retainer_contract',
] as const;

const t = (
  key: string,
  label: string,
  type: DocumentFieldType,
  requiredOrExtra: boolean | Partial<DocumentField> = false,
  extra: Partial<DocumentField> = {},
): DocumentField => ({
  key,
  label,
  type,
  required: typeof requiredOrExtra === 'boolean' ? requiredOrExtra : false,
  ...(typeof requiredOrExtra === 'object' ? requiredOrExtra : {}),
  ...extra,
});

export const LEGAL_DOCUMENT_TYPES: LegalDocumentTypeDef[] = [
  {
    key: 'filing_complaint',
    label: '立案书（立案用民事起诉状）',
    group: '立案文书',
    description: '向法院立案窗口提交，重点写清当事人信息、诉讼请求与管辖依据',
    fields: [
      t('plaintiff_name', '原告姓名/名称', 'text', true),
      t('plaintiff_id', '原告身份证号/统一社会信用代码', 'text'),
      t('plaintiff_address', '原告住所地', 'text'),
      t('defendant_name', '被告姓名/名称', 'text', true),
      t('defendant_address', '被告住所地', 'text'),
      t('court', '管辖法院', 'text', true),
      t('claims', '诉讼请求', 'textarea', true, { span: 2, placeholder: '逐项列明，如：1. 判令被告支付欠款 XX 元；2. 本案诉讼费由被告承担' }),
      t('facts', '事实与理由', 'textarea', true, { span: 2 }),
      t('evidence_list', '证据清单', 'textarea', { span: 2, placeholder: '每行一项，如：借条原件 1 份，证明借贷关系成立' }),
    ],
    prompt:
      '生成用于法院立案的民事起诉状。必须包含：原告与被告完整身份信息、明确的诉讼请求（逐项编号）、事实与理由、管辖法院、"此致"落款、起诉人签名与日期。' +
      '诉讼请求须具体、可执行；事实与理由按时间顺序陈述；不得虚构法律依据或案号。',
  },
  {
    key: 'complaint',
    label: '民事起诉状',
    group: '八大文书',
    description: '通用民事起诉状，适用于诉讼各阶段',
    fields: [
      t('plaintiff_name', '原告姓名/名称', 'text', true),
      t('plaintiff_id', '原告身份证号/统一社会信用代码', 'text'),
      t('defendant_name', '被告姓名/名称', 'text', true),
      t('defendant_address', '被告住所地', 'text'),
      t('court', '管辖法院', 'text', true),
      t('claims', '诉讼请求', 'textarea', true, { span: 2 }),
      t('facts', '事实与理由', 'textarea', true, { span: 2 }),
    ],
    prompt:
      '生成规范民事起诉状，包含当事人身份信息、诉讼请求、事实与理由、管辖法院落款。诉讼请求逐项编号且具体可执行。',
  },
  {
    key: 'answer',
    label: '民事答辩状',
    group: '八大文书',
    description: '针对原告起诉状提出答辩意见',
    fields: [
      t('defendant_name', '答辩人（被告）', 'text', true),
      t('plaintiff_name', '被答辩人（原告）', 'text'),
      t('case_no', '案号', 'text'),
      t('court', '受理法院', 'text', true),
      t('defense_claims', '答辩请求', 'textarea', { span: 2 }),
      t('facts', '答辩事实与理由', 'textarea', true, { span: 2 }),
    ],
    prompt:
      '生成民事答辩状，包含答辩人信息、针对原告诉请的逐项答辩意见、事实与理由、受理法院落款。答辩意见须逐条对应诉讼请求。',
  },
  {
    key: 'appeal',
    label: '民事上诉状',
    group: '八大文书',
    description: '不服一审判决提起上诉',
    fields: [
      t('appellant_name', '上诉人', 'text', true),
      t('respondent_name', '被上诉人', 'text'),
      t('original_court', '原审法院', 'text', true),
      t('original_case_no', '原审案号', 'text', true),
      t('appeal_claims', '上诉请求', 'textarea', true, { span: 2 }),
      t('facts', '上诉事实与理由', 'textarea', true, { span: 2 }),
      t('appeal_court', '二审法院', 'text'),
    ],
    prompt:
      '生成民事上诉状，包含上诉人/被上诉人信息、原审法院与案号、明确的上诉请求、针对原审判决认定事实与适用法律的上诉理由、二审法院落款。',
  },
  {
    key: 'agency_opinion',
    label: '民事代理词',
    group: '八大文书',
    description: '庭审代理意见，围绕争议焦点展开',
    fields: [
      t('client_name', '委托人', 'text', true),
      t('opponent_name', '对方当事人', 'text'),
      t('case_no', '案号', 'text'),
      t('court', '审理法院', 'text'),
      t('disputes', '争议焦点', 'textarea', { span: 2 }),
      t('opinions', '代理意见', 'textarea', true, { span: 2 }),
      t('legal_basis', '法律依据', 'textarea', { span: 2 }),
    ],
    prompt:
      '生成法庭代理词，包含审判长称呼、委托人信息、案件基本情况、围绕争议焦点逐项展开的代理意见、法律依据与结论性请求。意见须逻辑严密、引用法条准确。',
  },
  {
    key: 'authorization',
    label: '授权委托书',
    group: '八大文书',
    description: '委托律师代理案件的授权凭证',
    fields: [
      t('client_name', '委托人', 'text', true),
      t('client_id', '委托人身份证号/统一社会信用代码', 'text'),
      t('lawyer_name', '受托律师', 'text', true),
      t('law_firm', '律师事务所', 'text', true),
      t('case_name', '案件名称', 'text'),
      t('authority', '委托权限', 'select', true, {
        options: ['一般授权', '特别授权', '代为承认、放弃、变更诉讼请求，进行和解，提起反诉或上诉'],
        placeholder: '请选择委托权限',
      }),
      t('valid_until', '委托期限', 'text'),
    ],
    prompt:
      '生成授权委托书，包含委托人信息、受托律师与律所、委托案件、委托权限（明确区分一般授权与特别授权具体事项）、委托期限及双方签章日期。',
  },
  {
    key: 'legal_opinion',
    label: '法律意见书',
    group: '八大文书',
    description: '就特定事项出具专业法律分析与结论',
    fields: [
      t('client_name', '委托方', 'text', true),
      t('subject', '出具事项', 'text', true, { span: 2 }),
      t('background', '事实背景', 'textarea', { span: 2 }),
      t('questions', '需解答的法律问题', 'textarea', { span: 2 }),
      t('analysis', '法律分析', 'textarea', { span: 2 }),
      t('conclusion', '结论与建议', 'textarea', true, { span: 2 }),
      t('law_firm', '出具律所/律师', 'text'),
    ],
    prompt:
      '生成正式法律意见书，包含致送方、出具事项、事实背景、法律问题、法律分析（引用现行有效法律依据）、结论与建议、出具律所/律师与日期。分析须客观，并注明仅供参考。',
  },
  {
    key: 'lawyer_letter',
    label: '律师函',
    group: '八大文书',
    description: '向对方当事人催告、交涉的正式函件',
    fields: [
      t('recipient', '致送方', 'text', true),
      t('client_name', '委托人', 'text', true),
      t('subject', '事由', 'text', true, { span: 2 }),
      t('facts', '事实陈述', 'textarea', true, { span: 2 }),
      t('legal_basis', '法律依据', 'textarea', { span: 2 }),
      t('demands', '要求/催告事项', 'textarea', true, { span: 2 }),
      t('deadline', '回复期限', 'text'),
      t('law_firm', '出具律所/律师', 'text'),
    ],
    prompt:
      '生成正式律师函，包含致送方、委托人、事由、事实陈述、法律依据、明确的催告/要求事项、回复期限、律所名称与律师签名日期。语气严肃克制，不得使用威胁性措辞。',
  },
  {
    key: 'retainer_contract',
    label: '委托代理合同',
    group: '八大文书',
    description: '律所与委托人约定代理事项与费用',
    fields: [
      t('client_name', '甲方（委托人）', 'text', true),
      t('client_id', '甲方身份证号/统一社会信用代码', 'text'),
      t('law_firm', '乙方（律师事务所）', 'text', true),
      t('case_name', '委托事项/案件名称', 'text', true, { span: 2 }),
      t('services', '服务内容', 'textarea', { span: 2 }),
      t('authority', '代理权限', 'select', true, { options: ['一般授权', '特别授权'] }),
      t('fee', '律师费用', 'text', true),
      t('payment', '付款方式', 'text'),
    ],
    prompt:
      '生成委托代理合同，包含甲乙双方信息、委托事项、代理权限、服务内容、律师费及支付方式、双方权利义务、合同变更解除、争议解决、签章日期。条款须完整、权责对等。',
  },
  {
    key: 'investigation_order',
    label: '调查令',
    group: '专项文书',
    description: '律师持法院调查令向第三方调取证据',
    fields: [
      t('court', '出具法院', 'text', true),
      t('case_no', '案件案号', 'text', true),
      t('applicant', '申请人（律师）', 'text', true),
      t('law_firm', '所在律所', 'text', true),
      t('investigate_target', '被调查单位/个人', 'text', true, { span: 2 }),
      t('matters', '调查事项', 'textarea', true, { span: 2 }),
      t('legal_basis', '法律依据', 'textarea', { span: 2 }),
      t('valid_until', '有效期限', 'text'),
    ],
    prompt:
      '生成律师调查令申请文书/调查令文本，包含出具法院、案号、持令人（律师及律所）、被调查单位、具体调查事项、法律依据、有效期限与法院落款。调查事项须具体明确、与案件直接相关。',
  },
  {
    key: 'evidence_list',
    label: '证据清单',
    group: '其他',
    description: '随案提交证据的目录（兼容旧类型）',
    fields: [
      t('case_no', '案件编号', 'text'),
      t('evidences', '证据列表（每行一项：证据名称，证明目的）', 'textarea', true, { span: 2 }),
      t('submitter', '提交人', 'text'),
    ],
    prompt: '生成证据清单，按序号列明证据名称、证据来源、证明目的，并附提交人与日期。',
  },
  {
    key: 'other',
    label: '其他文书',
    group: '其他',
    description: '上述类型之外的法律文书，自由描述生成',
    fields: [
      t('subject', '文书主题', 'text', true, { span: 2 }),
      t('facts', '关键信息/事实背景', 'textarea', true, { span: 2 }),
      t('requirements', '特殊要求', 'textarea', { span: 2 }),
    ],
    prompt: '根据用户描述生成规范的法律文书，格式清晰、用词专业。',
  },
];

/** 历史 type 值 → 新 key 的兼容映射（老模板 / 老接口调用不会失效） */
export const DOCUMENT_TYPE_ALIASES: Record<string, string> = {
  response: 'answer',
  defense: 'answer',
  appearance: 'agency_opinion',
  notice: 'lawyer_letter',
  retainer: 'retainer_contract',
  contract: 'retainer_contract',
  evidence: 'evidence_list',
  mediation: 'other',
  settlement: 'other',
};

export function getDocumentTypeDef(type: string): LegalDocumentTypeDef | undefined {
  const key = DOCUMENT_TYPE_ALIASES[type] || type;
  return LEGAL_DOCUMENT_TYPES.find((d) => d.key === key);
}

/** 供 GET /ai/legal/document-types 使用，去掉 prompt 内部实现细节 */
export function listDocumentTypes() {
  return LEGAL_DOCUMENT_TYPES.map(({ key, label, group, description, fields }) => ({
    key,
    label,
    group,
    description,
    fields,
  }));
}
