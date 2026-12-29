import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情监控任务
 * 一条任务 = 一个律所（主体）+ 一组关键词 + 平台 + 采集范围 + 运行频率。
 * 数据按组织隔离，organization_id 必填。
 */
@Entity('sentiment_task')
@Index(['organization_id', 'enabled'])
@Index(['organization_id', 'created_at'])
export class SentimentTask {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属组织ID（多租户隔离键）
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 任务名称（展示用，默认取「律所名 + 首关键词」）
  @Column({ type: 'varchar', nullable: false, comment: '任务名称' })
  name: string;

  // 被监控主体名称，通常是本律所全称
  @Column({ type: 'varchar', nullable: false, comment: '律所名称' })
  law_firm_name: string;

  // 律所别名（如简称、品牌名），用于扩大召回
  @Column({ type: 'simple-json', nullable: true, comment: '律所别名列表' })
  aliases: string[];

  // 搜索关键词
  @Column({ type: 'simple-json', nullable: true, comment: '搜索关键词列表' })
  keywords: string[];

  // 排除词，命中即丢弃
  @Column({ type: 'simple-json', nullable: true, comment: '排除词列表' })
  exclude_words: string[];

  // 采集平台，P0 仅 douyin
  @Column({ type: 'simple-json', nullable: true, comment: '采集平台列表' })
  platforms: string[];

  // 采集时间范围（天），默认近 7 天
  @Column({ type: 'int', default: 7, comment: '采集时间范围（天）' })
  crawl_days: number;

  // 单关键词最大翻页数
  @Column({ type: 'int', default: 10, comment: '最大页数' })
  max_pages: number;

  // 单次运行最大采集条数
  @Column({ type: 'int', default: 200, comment: '最大条数' })
  max_items: number;

  // 搜索排序：0=综合，2=最新发布；最新排序结果稳定，适合需要重复巡检的品牌监测
  @Column({ type: 'int', default: 2, comment: '搜索排序：0综合 2最新' })
  search_sort: number;

  // 是否采集评论（P0 关闭）
  @Column({ type: 'boolean', default: false, comment: '是否采集评论' })
  collect_comments: boolean;

  // 严格匹配：开启后只保留标题、正文或封面文字命中关键词/别名的内容
  @Column({ type: 'boolean', default: false, comment: '仅保留命中关键词的内容' })
  strict_match: boolean;

  // 是否对封面图做文字识别
  @Column({ type: 'boolean', default: true, comment: '是否识别封面文字' })
  cover_ocr: boolean;

  // 指定账号ID：仅超管可指定；为空表示运行时自动挑选可用账号
  @Column({ type: 'varchar', nullable: true, comment: '指定采集账号ID' })
  account_id: string;

  // 指定代理ID：为空表示直连
  @Column({ type: 'varchar', nullable: true, comment: '指定采集代理ID' })
  proxy_id: string;

  // 指定 AI 接入ID：为空表示用组织默认接入
  @Column({ type: 'varchar', nullable: true, comment: '指定AI接入ID' })
  ai_setting_id: string;

  // 指定邮件模板ID：为空表示用组织启用模板
  @Column({ type: 'varchar', nullable: true, comment: '指定邮件模板ID' })
  mail_template_id: string;

  // 采集引擎标识
  @Column({ type: 'varchar', default: 'playwright', comment: '采集引擎标识' })
  provider_id: string;

  // 定时表达式（为空表示仅手动运行）
  @Column({ type: 'varchar', nullable: true, comment: '定时表达式' })
  cron: string;

  // 是否启用（启用且配置了 cron 才会被调度）
  @Column({ type: 'boolean', default: true, comment: '是否启用' })
  enabled: boolean;

  // 报告外发收件人（覆盖组织级设置，为空表示沿用组织默认收件人）
  @Column({ type: 'simple-json', nullable: true, comment: '任务级报告收件人列表' })
  notify_emails: string[];

  // 最近一次运行时间
  @Column({ type: 'datetime', nullable: true, comment: '最近运行时间' })
  last_run_at: Date;

  // 创建人
  @Column({ type: 'varchar', nullable: true, comment: '创建人ID' })
  created_by: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
