/**
 * 舆情模块公共常量
 */

// 合规声明：所有线索与报告输出必须携带，不得由前端拼装
export const SENTIMENT_DISCLAIMER = 'AI 仅作疑似负面线索筛查，不代表事实认定，请以人工复核结论为准';

// 支持采集的平台（抖音、小红书、微博、公众号关键词搜索已接入，快手/视频号保留枚举便于扩展）
export const SENTIMENT_PLATFORMS = [
  'douyin',
  'kuaishou',
  'xhs',
  'weibo',
  'wechat_article',
  'wechat_channels',
] as const;

// 平台展示名
export const SENTIMENT_PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  kuaishou: '快手',
  xhs: '小红书',
  weibo: '微博',
  wechat_article: '微信公众号',
  wechat_channels: '微信视频号',
};

// 风控与账号守卫相关常量
export const SENTIMENT_RATE_LIMIT = {
  // 每个 Profile 默认每分钟最多请求次数，可按平台覆盖
  DEFAULT_REQUESTS_PER_MINUTE: 30,
  // 各平台差异化限速：公众号搜索相对宽松，抖音/小红书风控较严
  PLATFORM_OVERRIDES: {
    douyin: 20,
    xhs: 15,
    weibo: 25,
    wechat_article: 40,
    wechat_channels: 20,
  } as Record<string, number>,
  // 滑动窗口时间（毫秒）
  WINDOW_MS: 60_000,
} as const;

export const SENTIMENT_ACCOUNT_GUARD = {
  // 连续触发风控（VERIFICATION_REQUIRED / ACCOUNT_RESTRICTED / LOGIN_EXPIRED）达到该次数后自动降权
  RESTRICTED_THRESHOLD: 3,
  // 降权后冷却起始时长（分钟）
  COOLDOWN_MINUTES_BASE: 15,
  // 指数退避倍率
  COOLDOWN_BACKOFF_FACTOR: 2,
  // 冷却时长上限（分钟）
  COOLDOWN_MAX_MINUTES: 360,
} as const;

// 运行状态
export const SENTIMENT_RUN_STATUS = {
  PENDING: 'pending',
  RUNNING: 'running',
  SUCCESS: 'success',
  PARTIAL_FAILED: 'partial_failed',
  FAILED: 'failed',
  STOPPED: 'stopped',
} as const;

// 风险等级
export const SENTIMENT_RISK_LEVELS = ['none', 'low', 'medium', 'high'] as const;

// 复核状态
export const SENTIMENT_REVIEW_STATUS = {
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  DISMISSED: 'dismissed',
} as const;

// 账号登录态
export const SENTIMENT_ACCOUNT_STATUS = {
  UNBOUND: 'unbound',
  VALID: 'valid',
  EXPIRED: 'expired',
  RESTRICTED: 'restricted',
  CHECKING: 'checking',
} as const;
