import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { Organization } from '../user/organization.entity';
import { PublicOpinion } from '../public-opinion/public-opinion.entity';
import { SentimentTask } from './entities/sentiment-task.entity';
import { SentimentAccount } from './entities/sentiment-account.entity';
import { SentimentProxy } from './entities/sentiment-proxy.entity';
import { SentimentRun } from './entities/sentiment-run.entity';
import { SentimentRunLog } from './entities/sentiment-run-log.entity';
import { SentimentContent } from './entities/sentiment-content.entity';
import { SentimentLead } from './entities/sentiment-lead.entity';
import { SentimentAiRule } from './entities/sentiment-ai-rule.entity';
import { SentimentAiSetting } from './entities/sentiment-ai-setting.entity';
import { SentimentComplaint } from './entities/sentiment-complaint.entity';
import { ProviderRegistry } from './crawler-provider/provider.registry';
import { BrowserManager } from './crawler-provider/browser-manager';
import { PlaywrightProvider } from './crawler-provider/playwright.provider';
import { XhsProvider } from './crawler-provider/xhs.provider';
import { WeiboProvider } from './crawler-provider/weibo.provider';
import { SogouWxProvider } from './crawler-provider/sogou-wx.provider';
import { ProviderController } from './crawler-provider/provider.controller';
import { DouyinApiSourceService } from './crawler-provider/douyin-api-source.service';
import { MonitorTaskService } from './monitor-task/monitor-task.service';
import { MonitorTaskController } from './monitor-task/monitor-task.controller';
import { AccountService } from './account-proxy/account.service';
import { AvatarCacheService } from './account-proxy/avatar-cache.service';
import { OcrService } from './utils/ocr.util';
import { AccountController } from './account-proxy/account.controller';
import { ProxyService } from './account-proxy/proxy.service';
import { ProxyController } from './account-proxy/proxy.controller';
import { AiScreeningService } from './ai-screening/ai-screening.service';
import { AiRuleService } from './ai-screening/ai-rule.service';
import { AiRuleController } from './ai-screening/ai-rule.controller';
import { AiSettingService } from './ai-screening/ai-setting.service';
import { AiSettingController } from './ai-screening/ai-setting.controller';
import { SentimentRunnerService } from './crawler-scheduler/sentiment-runner.service';
import { SentimentSchedulerService } from './crawler-scheduler/sentiment-scheduler.service';
import { CrawlConcurrencyService } from './crawler-scheduler/crawl-concurrency.service';
import { ProviderRateLimitService } from './crawler-scheduler/provider-rate-limit.service';
import { AccountGuardService } from './crawler-scheduler/account-guard.service';
import { RunDetailService } from './run-detail/run-detail.service';
import { RunDetailController } from './run-detail/run-detail.controller';
import { ContentService } from './content/content.service';
import { WechatArticleService } from './content/wechat-article.service';
import { ChannelsCaptureService } from './content/channels-capture.service';
import { ContentController } from './content/content.controller';
import { LeadService } from './lead/lead.service';
import { LeadController } from './lead/lead.controller';
import { SentimentReport } from './entities/sentiment-report.entity';
import { SentimentSetting } from './entities/sentiment-setting.entity';
import { SentimentMailLog } from './entities/sentiment-mail-log.entity';
import { SentimentMailTemplate } from './entities/sentiment-mail-template.entity';
import { User } from '../user/user.entity';
import { ReportService } from './report/report.service';
import { ReportController, SettingController } from './report/report.controller';
import { OverviewController } from './overview/overview.controller';
import { OverviewService } from './overview/overview.service';
import { MailDeliveryService } from './report/mail-delivery.service';
import { MailTemplateService } from './report/mail-template.service';
import { MailTemplateController } from './report/mail-template.controller';
import { SettingService } from './report/setting.service';
import { DiagnosticsService } from './diagnostics/diagnostics.service';
import { DiagnosticsController } from './diagnostics/diagnostics.controller';
import { ComplaintDocumentService } from './complaint/complaint-document.service';
import { ComplaintController } from './complaint/complaint.controller';
import { EvidenceFetcherService } from './complaint/evidence-fetcher.service';
import { ComplaintRecheckService } from './complaint/complaint-recheck.service';
import { XhsEvidenceFetcherService } from './complaint/xhs-evidence-fetcher.service';
import { WeiboEvidenceFetcherService } from './complaint/weibo-evidence-fetcher.service';
import { AiLabelGuardService } from './complaint/ai-label-guard.service';

/**
 * 舆情监控模块
 * P0 范围：任务管理、抖音关键词采集、账号登录态、运行中心、内容库、AI 初筛、线索复核。
 * P1 范围：报告生成、三格式导出、机构级 SMTP 邮件外发。
 * 快手/小红书、代理资源后续补齐。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      SentimentTask,
      SentimentAccount,
      SentimentProxy,
      SentimentRun,
      SentimentRunLog,
      SentimentContent,
      SentimentLead,
      SentimentAiRule,
      SentimentAiSetting,
      // 投诉文书
      SentimentComplaint,
      // P1 报告与邮件外发
      SentimentReport,
      SentimentSetting,
      SentimentMailLog,
      SentimentMailTemplate,
      // 仅用于取报告生成人姓名
      User,
      // 仅用于取组织名称与旧舆情历史记录，不修改原模块代码
      Organization,
      PublicOpinion,
    ]),
    AiModule,
  ],
  controllers: [
    MonitorTaskController,
    AccountController,
    ProxyController,
    ProviderController,
    AiRuleController,
    AiSettingController,
    RunDetailController,
    ContentController,
    LeadController,
    ReportController,
    SettingController,
    MailTemplateController,
    DiagnosticsController,
    OverviewController,
    ComplaintController,
  ],
  providers: [
    ProviderRegistry,
    BrowserManager,
    // 抖音 API 备源：浏览器主源被风控时接管采集
    DouyinApiSourceService,
    PlaywrightProvider,
    XhsProvider,
    WeiboProvider,
    // 搜狗微信公众号关键词搜索 Provider
    SogouWxProvider,
    AccountService,
    AvatarCacheService,
    ProxyService,
    MonitorTaskService,
    AiScreeningService,
    AiRuleService,
    AiSettingService,
    SentimentRunnerService,
    SentimentSchedulerService,
    // 账号串行与代理并发闸门
    CrawlConcurrencyService,
    // 风控：Profile 级滑动窗口限流
    ProviderRateLimitService,
    // 风控：连续触发风控自动冷却 + 指数退避
    AccountGuardService,
    RunDetailService,
    ContentService,
    // 公众号文章链接导入
    WechatArticleService,
    // 视频号截屏识别录入
    ChannelsCaptureService,
    LeadService,
    ReportService,
    MailDeliveryService,
    MailTemplateService,
    DiagnosticsService,
    OverviewService,
    SettingService,
    OcrService,
    ComplaintDocumentService,
    EvidenceFetcherService,
    // 举报提交后的定时复查闭环
    ComplaintRecheckService,
    XhsEvidenceFetcherService,
    WeiboEvidenceFetcherService,
    // 定时清理被办公软件写入的「含 AI 生成」标识
    AiLabelGuardService,
  ],
  exports: [ProviderRegistry],
})
export class SentimentModule implements OnModuleInit {
  constructor(
    private readonly browserManager: BrowserManager,
    private readonly proxyService: ProxyService,
  ) {}

  // 账号固定代理在浏览器管理层统一生效：登录、登录态检测、采集与证据抓取都从同一出口发出
  onModuleInit(): void {
    this.browserManager.setProfileProxyResolver((profileKey) =>
      this.proxyService.resolveForProfileKey(profileKey),
    );
  }
}
