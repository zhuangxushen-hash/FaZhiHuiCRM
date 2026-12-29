import request from './axios'

// ==================== 通用类型 ====================

// 采集引擎能力声明
export interface CrawlerProviderInfo {
  id: string
  name: string
  supportedPlatforms: string[]
  supportedLoginTypes: string[]
  capabilities: {
    comments: boolean
    secondaryComments: boolean
    timeFilter: boolean
    proxyBinding: boolean
    serverMode: boolean
  }
}

// 监控任务
export interface SentimentTask {
  id: string
  organization_id: string
  name: string
  law_firm_name: string
  aliases: string[]
  keywords: string[]
  exclude_words: string[]
  platforms: string[]
  crawl_days: number
  max_pages: number
  max_items: number
  // 搜索排序：0=综合，2=最新发布
  search_sort?: number
  collect_comments: boolean
  // 仅保留命中关键词的内容
  strict_match?: boolean
  // 是否识别封面文字
  cover_ocr?: boolean
  account_id: string | null
  // 指定采集代理，为空表示直连
  proxy_id?: string | null
  // 指定 AI 接入，为空表示用组织默认接入
  ai_setting_id?: string | null
  // 指定邮件模板，为空表示用组织启用模板
  mail_template_id?: string | null
  provider_id: string
  cron: string | null
  enabled: boolean
  last_run_at: string | null
  created_at: string
  updated_at: string
}

// 运行记录
export interface SentimentRun {
  id: string
  task_id: string
  task_name?: string
  organization_id: string
  status: string
  trigger_type: string
  account_id: string | null
  started_at: string | null
  finished_at: string | null
  duration_ms: number
  item_count: number
  new_count: number
  negative_count: number
  high_risk_count: number
  progress: number
  fail_reason: string | null
  created_at: string
}

// 运行日志
export interface SentimentRunLog {
  id: string
  run_id: string
  level: string
  message: string
  created_at: string
}

// 采集内容
export interface SentimentContent {
  id: string
  platform: string
  source_keyword: string
  title: string
  body: string
  author: string
  publish_time: string
  url: string
  cover_url: string
  // 封面图识别出的文字
  cover_text?: string
  risk_level?: string
  ai_verdict?: string
  review_status?: string | null
  lead_id?: string | null
  collected_at: string
}

// 线索
export interface SentimentLead {
  id: string
  source: 'ai' | 'legacy'
  review_status: string
  risk_level: string
  ai_verdict: string
  relevant: boolean
  evidence: string
  // 维度化标注：主体指向、内容类型、侵权类型、传播量级、情绪强度、处置建议；历史记录为空
  dimensions?: {
    subject?: string
    content_type?: string
    tort_type?: string
    spread_level?: string
    emotion_level?: string
    action_advice?: string
  } | null
  disclaimer: string
  reviewed_at: string | null
  created_at: string
  content: {
    id: string
    platform: string
    title: string
    body: string
    author: string
    url: string
    cover_url: string
    publish_time: string
    source_keyword: string
  }
}

// 采集账号
export interface SentimentAccount {
  id: string
  name: string
  platform: string
  login_type: string
  status: string
  cookie_hint: string
  // 是否已缓存平台头像
  has_avatar?: boolean
  // 固定出口代理，为空表示跟随任务代理或直连
  proxy_id?: string | null
  last_checked_at: string | null
  error_msg: string | null
  created_at: string
  updated_at: string
}

// 扫码登录会话
export interface QrcodeSession {
  accountId: string
  qrcode: string
  // verification：平台要求二次验证（身份验证/安全验证等），等待人工处理
  status: 'waiting' | 'verification' | 'success' | 'expired' | 'failed'
  message: string
  verification_type?: string
  updatedAt: string
}

// 采集代理（地址只返回掩码）
export interface SentimentProxy {
  id: string
  name: string
  provider: string
  proxy_hint: string
  status: string
  max_concurrency: number
  notes: string | null
  last_checked_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

// AI 接入配置（密钥只返回掩码）
export interface SentimentAiSetting {
  id: string
  organization_id: string
  name: string
  provider: string
  base_url: string
  model: string
  has_api_key: boolean
  api_key_hint: string
  temperature: number
  enabled: boolean
  is_default: boolean
  last_test_status: string
  last_test_at: string | null
  last_test_error: string | null
}

// 邮件模板
export interface SentimentMailTemplate {
  id: string
  organization_id: string
  name: string
  subject_template: string
  html_template: string
  is_active: boolean
  has_report_body_placeholder: boolean
  created_at: string
  updated_at: string
}

// 邮件模板预览结果
export interface MailTemplatePreview {
  subject: string
  html: string
  has_report_body_placeholder: boolean
  body_guardrail: string
  sample_data_note: string
}

// ==================== 任务 ====================

export const getSentimentTasks = (params?: {
  keyword?: string
  enabled?: string
  organization_id?: string
}): Promise<SentimentTask[]> => request.get('/sentiment/tasks', { params })

export const createSentimentTask = (data: Partial<SentimentTask>): Promise<SentimentTask> =>
  request.post('/sentiment/tasks', data)

export const updateSentimentTask = (
  id: string,
  data: Partial<SentimentTask>,
): Promise<SentimentTask> => request.put(`/sentiment/tasks/${id}`, data)

export const deleteSentimentTask = (id: string): Promise<{ success: boolean }> =>
  request.delete(`/sentiment/tasks/${id}`)

export const runSentimentTask = (id: string): Promise<SentimentRun> =>
  request.post(`/sentiment/tasks/${id}/run`)

// ==================== 运行中心 ====================

export const getSentimentRuns = (params?: {
  task_id?: string
  status?: string
  page?: number
  pageSize?: number
}): Promise<{ items: SentimentRun[]; total: number }> =>
  request.get('/sentiment/runs', { params })

export const getSentimentRun = (id: string): Promise<SentimentRun> =>
  request.get(`/sentiment/runs/${id}`)

export const getSentimentRunLogs = (id: string, after?: string): Promise<SentimentRunLog[]> =>
  request.get(`/sentiment/runs/${id}/logs`, { params: { after } })

export const stopSentimentRun = (id: string): Promise<SentimentRun> =>
  request.post(`/sentiment/runs/${id}/stop`)

// ==================== 内容库 ====================

export const getSentimentContents = (params?: {
  platform?: string
  keyword?: string
  from?: string
  to?: string
  run_id?: string
  page?: number
  pageSize?: number
}): Promise<{ items: SentimentContent[]; total: number }> =>
  request.get('/sentiment/contents', { params })

export const getSentimentContent = (id: string): Promise<SentimentContent> =>
  request.get(`/sentiment/contents/${id}`)

// 导入内容链接（小红书笔记或公众号文章），抓取入库后可直接生成举报书
export const importSentimentContentLink = (data: {
  url: string
  firm_name?: string
  organization_id?: string
}): Promise<SentimentContent & { imported?: boolean }> =>
  request.post('/sentiment/contents/import-link', data)

// 截取微信窗口并识别视频号文字，返回截图与 OCR 文本供经办人校对
export const captureChannelsScreen = (): Promise<{
  shotPath: string
  shotDataUrl: string
  text: string
}> => request.post('/sentiment/contents/capture-channels')

// 保存视频号截屏录入内容
export const saveChannelsContent = (data: {
  shot_path: string
  title?: string
  author?: string
  publish_time?: string
  body?: string
  firm_name?: string
  organization_id?: string
}): Promise<SentimentContent & { imported?: boolean }> =>
  request.post('/sentiment/contents/capture-channels/save', data)

// ==================== 线索 ====================

export const getSentimentLeads = (params?: {
  review_status?: string
  risk_level?: string
  ai_verdict?: string
  platform?: string
  keyword?: string
  page?: number
  pageSize?: number
}): Promise<{ items: SentimentLead[]; total: number; disclaimer: string }> =>
  request.get('/sentiment/leads', { params })

export const getLegacyOpinions = (params?: {
  page?: number
  pageSize?: number
}): Promise<{ items: SentimentLead[]; total: number }> =>
  request.get('/sentiment/leads/legacy', { params })

export const reviewSentimentLead = (
  id: string,
  data: { review_status: string; remark?: string },
): Promise<SentimentLead> => request.put(`/sentiment/leads/${id}/review`, data)

// ==================== 账号资源 ====================

export const getSentimentAccounts = (params?: {
  platform?: string
  status?: string
}): Promise<SentimentAccount[]> => request.get('/sentiment/accounts', { params })

export const createSentimentAccount = (data: {
  name: string
  platform: string
  login_type?: string
  proxy_id?: string | null
}): Promise<SentimentAccount> => request.post('/sentiment/accounts', data)

export const updateSentimentAccount = (
  id: string,
  data: { name?: string; login_type?: string; proxy_id?: string | null },
): Promise<SentimentAccount> => request.put(`/sentiment/accounts/${id}`, data)

export const deleteSentimentAccount = (id: string): Promise<{ success: boolean }> =>
  request.delete(`/sentiment/accounts/${id}`)

// 发起扫码登录，force=true 时丢弃旧会话并重新获取二维码
export const startAccountQrcodeLogin = (id: string, force = false): Promise<QrcodeSession> =>
  request.post(`/sentiment/accounts/${id}/qrcode-login${force ? '?force=true' : ''}`)

export const getAccountQrcodeLogin = (id: string): Promise<QrcodeSession> =>
  request.get(`/sentiment/accounts/${id}/qrcode-login`)

export const importAccountCookie = (
  id: string,
  cookie: string,
): Promise<SentimentAccount> => request.post(`/sentiment/accounts/${id}/cookie`, { cookie })

// 发送手机验证码，用于免扫码登录
export const sendAccountSmsCode = (
  id: string,
  phone: string,
): Promise<{ sent: boolean; message: string }> =>
  request.post(`/sentiment/accounts/${id}/sms-code`, { phone })

// 提交手机验证码完成登录
export const verifyAccountSmsCode = (
  id: string,
  code: string,
): Promise<{ status: string; message: string }> =>
  request.post(`/sentiment/accounts/${id}/sms-verify`, { code })

export const checkAccountLogin = (id: string): Promise<SentimentAccount> =>
  request.post(`/sentiment/accounts/${id}/check`)

// 账号头像：返回本地缓存的图片二进制
export const getSentimentAccountAvatar = async (id: string): Promise<Blob> => {
  const res = await request.get(`/sentiment/accounts/${id}/avatar`, { responseType: 'blob' })
  return res as unknown as Blob
}

// ==================== 环境诊断 ====================

export interface SentimentDiagnosticCheck {
  key: string
  label: string
  status: 'ok' | 'warn' | 'fail'
  message: string
}

export interface SentimentDiagnostics {
  ok: boolean
  checked_at: string
  checks: SentimentDiagnosticCheck[]
}

export const getSentimentDiagnostics = (): Promise<SentimentDiagnostics> =>
  request.get('/sentiment/diagnostics')

// ==================== 采集代理 ====================

export const getSentimentProxies = (): Promise<SentimentProxy[]> =>
  request.get('/sentiment/proxies')

export const createSentimentProxy = (data: {
  name: string
  provider?: string
  proxy_url: string
  max_concurrency?: number
  notes?: string
}): Promise<SentimentProxy> => request.post('/sentiment/proxies', data)

export const updateSentimentProxy = (
  id: string,
  data: {
    name?: string
    provider?: string
    // 留空表示不修改代理地址
    proxy_url?: string
    status?: string
    max_concurrency?: number
    notes?: string
  },
): Promise<SentimentProxy> => request.put(`/sentiment/proxies/${id}`, data)

export const deleteSentimentProxy = (id: string): Promise<{ success: boolean }> =>
  request.delete(`/sentiment/proxies/${id}`)

export const checkSentimentProxy = (id: string): Promise<SentimentProxy> =>
  request.post(`/sentiment/proxies/${id}/check`)

// ==================== 引擎与 AI 规则 ====================

export const getSentimentProviders = (): Promise<CrawlerProviderInfo[]> =>
  request.get('/sentiment/providers')

export const getSentimentAiRule = (): Promise<{
  relevance_prompt: string
  negative_prompt: string
  risk_prompt: string
  enabled: boolean
  is_default?: boolean
}> => request.get('/sentiment/ai-rules')

export const saveSentimentAiRule = (data: {
  relevance_prompt?: string
  negative_prompt?: string
  risk_prompt?: string
  enabled?: boolean
}): Promise<unknown> => request.put('/sentiment/ai-rules', data)

// ==================== AI 模型接入 ====================

export const getSentimentAiSettings = (organizationId?: string): Promise<SentimentAiSetting[]> =>
  request.get('/sentiment/ai-setting', { params: { organization_id: organizationId } })

export const createSentimentAiSetting = (data: {
  name: string
  provider?: string
  base_url?: string
  model?: string
  api_key?: string
  temperature?: number
  enabled?: boolean
  is_default?: boolean
  organization_id?: string
}): Promise<SentimentAiSetting> => request.post('/sentiment/ai-setting', data)

export const updateSentimentAiSetting = (
  id: string,
  data: {
    name?: string
    provider?: string
    base_url?: string
    model?: string
    // 留空表示不修改密钥
    api_key?: string
    temperature?: number
    enabled?: boolean
    is_default?: boolean
    organization_id?: string
  },
): Promise<SentimentAiSetting> => request.put(`/sentiment/ai-setting/${id}`, data)

export const deleteSentimentAiSetting = (
  id: string,
  organizationId?: string,
): Promise<{ success: boolean }> =>
  request.delete(`/sentiment/ai-setting/${id}`, { params: { organization_id: organizationId } })

export const setDefaultSentimentAiSetting = (id: string): Promise<SentimentAiSetting> =>
  request.post(`/sentiment/ai-setting/${id}/default`)

export const testSentimentAiSetting = (id: string): Promise<{ status: string; reply?: string; message?: string }> =>
  request.post(`/sentiment/ai-setting/${id}/test`)

// ==================== 报告与邮件外发 ====================

// 报告概览（报告五段结构的第一段）
export interface SentimentReportOverview {
  total: number
  newCount: number
  negativeCount: number
  midHighRiskCount: number
  taskCount: number
  platformDistribution: Array<{ key: string; label: string; count: number }>
}

// 报告列表项
export interface SentimentReportItem {
  id: string
  organization_id: string
  task_id: string | null
  title: string
  period_start: string
  period_end: string
  created_by: string | null
  created_by_name?: string
  created_at: string
  overview?: SentimentReportOverview | null
}

// 报告详情：summary_json 为五段结构
export interface SentimentReportDetail extends SentimentReportItem {
  summary_json: {
    overview: SentimentReportOverview
    riskItems: Array<Record<string, any>>
    clusters: { duplicates: Array<Record<string, any>>; authors: Array<Record<string, any>> }
    aiSummary: string
    disclaimer: string
  }
  content_ids: string[]
}

// 邮件设置（密码只返回是否已配置）
export interface SentimentSetting {
  organization_id: string
  smtp_host: string
  smtp_port: number
  smtp_secure: boolean
  smtp_user: string
  sender_name: string
  report_emails: string[]
  enabled: boolean
  smtp_password_set: boolean
  updated_at?: string
}

// 邮件发送结果
export interface SentimentMailResult {
  status: string
  recipients: string[]
  message: string
}

// 生成报告
export const generateSentimentReport = (data: {
  task_id?: string
  period_start: string
  period_end: string
  organization_id?: string
}): Promise<SentimentReportDetail> => request.post('/sentiment/reports', data)

// 报告列表
export const getSentimentReports = (params?: {
  page?: number
  pageSize?: number
  task_id?: string
}): Promise<{ items: SentimentReportItem[]; total: number }> =>
  request.get('/sentiment/reports', { params })

// 报告详情
export const getSentimentReport = (id: string): Promise<SentimentReportDetail> =>
  request.get(`/sentiment/reports/${id}`)

// 报告下载地址（excel / md / html）
export const getSentimentReportDownloadUrl = (id: string, format: 'excel' | 'md' | 'html'): string =>
  `/sentiment/reports/${id}/download?format=${format}`

// 下载报告文件：使用 axios 实例注入 Authorization 头，避免 token 暴露在 URL 中
export const downloadSentimentReport = async (
  id: string,
  format: 'excel' | 'md' | 'html',
  filename: string,
): Promise<void> => {
  const res = await request.get(getSentimentReportDownloadUrl(id, format), {
    responseType: 'blob',
  })
  const blob = res as unknown as Blob
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

// 发送报告邮件
export const sendSentimentReport = (
  id: string,
  emails?: string[],
): Promise<SentimentMailResult> => request.post(`/sentiment/reports/${id}/send`, { emails })

// 读取当前组织邮件设置
export const getSentimentSetting = (): Promise<SentimentSetting> =>
  request.get('/sentiment/settings')

// 保存邮件设置
export const saveSentimentSetting = (
  data: Partial<SentimentSetting> & { smtp_password?: string },
): Promise<SentimentSetting> => request.put('/sentiment/settings', data)

// 发送测试邮件
export const testSentimentMail = (to: string): Promise<SentimentMailResult> =>
  request.post('/sentiment/settings/test-mail', { to })

// ==================== 邮件模板 ====================

export const getSentimentMailTemplates = (organizationId?: string): Promise<SentimentMailTemplate[]> =>
  request.get('/sentiment/mail-templates', { params: { organization_id: organizationId } })

// 新建模板时使用的默认主题与正文
export const getSentimentMailTemplateDefault = (): Promise<{
  name: string
  subject_template: string
  html_template: string
  is_active: boolean
}> => request.get('/sentiment/mail-templates/default')

export const createSentimentMailTemplate = (data: {
  name: string
  subject_template?: string
  html_template?: string
  is_active?: boolean
}): Promise<SentimentMailTemplate> => request.post('/sentiment/mail-templates', data)

export const updateSentimentMailTemplate = (
  id: string,
  data: {
    name?: string
    subject_template?: string
    html_template?: string
    is_active?: boolean
  },
): Promise<SentimentMailTemplate> => request.put(`/sentiment/mail-templates/${id}`, data)

export const deleteSentimentMailTemplate = (id: string): Promise<{ success: boolean }> =>
  request.delete(`/sentiment/mail-templates/${id}`)

export const previewSentimentMailTemplate = (data: {
  subject_template?: string
  html_template?: string
}): Promise<MailTemplatePreview> => request.post('/sentiment/mail-templates/preview', data)

// ==================== 总览统计 ====================

export interface SentimentOverview {
  days: number
  tasks: { total: number; enabled: number }
  // 资源概览：账号与代理为平台共享资源，AI 接入按当前组织统计
  resources: {
    accounts: { total: number; valid: number }
    proxies: { total: number; active: number }
    ai: { enabled: number }
  }
  runs: { total: number; running: number; success: number; failed: number; in_range: number }
  contents: { total: number; new_in_range: number }
  leads: { total: number; pending: number; confirmed: number; negative: number; high_or_medium: number }
  platform_distribution: Array<{ platform: string; count: number }>
  trend: Array<{ date: string; count: number }>
  recent_runs: Array<{
    id: string
    task_name: string
    status: string
    item_count: number
    new_count: number
    negative_count: number
    started_at: string
    fail_reason: string
  }>
}

export const getSentimentOverview = (days = 7): Promise<SentimentOverview> =>
  request.get('/sentiment/overview', { params: { days } })

// ==================== 投诉文书 ====================

// 投诉文书
export interface SentimentComplaint {
  id: string
  content_id: string
  platform: string
  template_key: string
  // 内容类型：libel=诽谤诋毁型 / ranking=不实榜单型 / doubt=咨询质疑型
  complaint_type?: string
  doc_title: string
  target_name?: string | null
  file_name: string
  status: string
  error_msg?: string | null
  // 处置状态：pending 未提交 / submitted 已提交待复查 / removed 已下架 / online 仍在线 / unknown 无法判定
  disposal_status?: string
  submitted_at?: string | null
  // 下次自动复查时间，为空表示不再复查
  recheck_at?: string | null
  recheck_count?: number
  last_recheck_at?: string | null
  // 复查结论说明
  recheck_note?: string | null
  created_at: string
}

// 标记已提交平台举报，后端按 24 小时 / 72 小时 / 7 天自动复查是否下架
export const submitSentimentComplaint = (
  id: string,
): Promise<{ id: string; disposal_status: string; submitted_at: string; recheck_at: string }> =>
  request.post(`/sentiment/complaints/${id}/submit`, {})

// 生成举报书，confirmRelated=true 表示已人工确认内容指向本所
export const generateSentimentComplaint = (
  contentId: string,
  confirmRelated = false,
): Promise<SentimentComplaint> =>
  request.post('/sentiment/complaints/generate', {
    content_id: contentId,
    confirm_related: confirmRelated,
  })

// 文书列表
export const getSentimentComplaints = (params?: {
  content_id?: string
  page?: number
  limit?: number
}): Promise<{ data: SentimentComplaint[]; total: number }> =>
  request.get('/sentiment/complaints', { params })

// 下载文书（Word 文件流）
export const downloadSentimentComplaint = (id: string): Promise<Blob> =>
  request.get(`/sentiment/complaints/${id}/download`, { responseType: 'blob' })

// 文书邮件外发
export const emailSentimentComplaint = (
  id: string,
  emails?: string[],
): Promise<{ recipients: string[] }> =>
  request.post(`/sentiment/complaints/${id}/email`, { emails })
