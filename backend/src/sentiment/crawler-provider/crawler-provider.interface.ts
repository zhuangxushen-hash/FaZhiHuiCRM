/**
 * 采集引擎 Provider 契约
 * 硬边界：
 * 1. 引擎私有字段只能放 extras，上层（任务/内容/线索/报告）不得依赖；
 * 2. 不向普通用户暴露 Cookie、代理凭证、Profile 路径、浏览器调试端点；
 * 3. 换采集引擎只替换 Provider 实现，不改任务层、AI 层、报告层；
 * 4. 遇到验证码不做绕过，只返回 VERIFICATION_REQUIRED 状态。
 */

// 引擎能力声明，前端按此渲染任务表单
export interface CrawlerCapability {
  comments: boolean;
  secondaryComments: boolean;
  timeFilter: boolean;
  proxyBinding: boolean;
  serverMode: boolean;
}

export interface ProviderDeclaration {
  id: string;
  name: string;
  // 支持平台：douyin | kuaishou | xhs
  supportedPlatforms: string[];
  // 支持登录方式：qrcode | cookie
  supportedLoginTypes: string[];
  capabilities: CrawlerCapability;
}

// 一次采集的输入，全部来自任务与运行记录
export interface TaskInput {
  runId: string;
  organizationId: string;
  lawFirmName: string;
  aliases: string[];
  keywords: string[];
  excludeWords: string[];
  platforms: string[];
  crawlDays: number;
  collectComments: boolean;
  maxPages: number;
  maxItems: number;
  // 增量采集起点：只关心该时间之后发布的内容，缺省时按 crawlDays 计算
  since?: Date;
  // 搜索排序：0=综合，2=最新发布；最新排序结果稳定，适合需要重复巡检的品牌监测
  searchSort?: number;
  // 账号的业务身份标识
  profileKey?: string;
  // 任务绑定的代理，为空表示直连
  proxy?: { server: string; username?: string; password?: string } | null;
  // 运行日志回写，供运行中心实时展示
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  // 停止信号：用户点击停止时触发，采集器据此尽快中断翻页等待与页面操作
  signal?: AbortSignal;
}

// 归一化后的内容，上层只认这个结构
export interface NormalizedContent {
  platform: string;
  sourceKeyword: string;
  title: string;
  body: string;
  author?: string;
  publishTime: Date;
  url: string;
  coverUrl?: string;
  comments?: Array<{ author: string; content: string; time: Date }>;
  dedupeKey: string;
  rawId: string;
  collectedAt: Date;
  providerId: string;
  extras?: Record<string, unknown>;
}

export type ProviderErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'LAUNCH_FAILED'
  | 'LOGIN_EXPIRED'
  | 'ACCOUNT_RESTRICTED'
  | 'VERIFICATION_REQUIRED'
  | 'PROXY_FAILED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'UNKNOWN';

export interface ProviderError {
  code: ProviderErrorCode;
  // 面向运营的安全描述，不含内部细节
  message: string;
  retryable: boolean;
  // 仅写日志，不返回前端
  raw?: unknown;
}

// 登录态检测结果
export type LoginState = 'valid' | 'expired' | 'restricted';

// 带错误码的业务异常：由采集引擎或调度层抛出，便于统一归一化与落库
export class CrawlError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'CrawlError';
  }
}

export interface CrawlerProvider {
  readonly declaration: ProviderDeclaration;
  // 执行采集，按条产出归一化内容；调用方负责去重与入库
  run(input: TaskInput): AsyncGenerator<NormalizedContent>;
  // 检测账号登录态
  checkLogin(profileKey: string): Promise<LoginState>;
  // 用已保存的 Cookie 恢复登录态（进程重启后 Profile 丢失时使用）
  restoreCookies(profileKey: string, cookieString: string): Promise<LoginState>;
  // 将引擎异常归一化为业务可读状态
  normalizeError(error: unknown): ProviderError;
}
