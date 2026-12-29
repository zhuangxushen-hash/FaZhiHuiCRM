import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 采集内容
 * 去重键为「组织 + 平台 + 平台原始ID」，同一组织重复采到同一条内容不会重复入库。
 * comments 为评论快照，P0 不采集，字段预留。
 */
@Entity('sentiment_content')
@Index(['organization_id', 'publish_time'])
@Index(['organization_id', 'platform'])
@Index(['organization_id', 'platform', 'raw_id'], { unique: true })
// 运行详情按 run_id 回查内容，单列索引避免全表扫描
@Index(['run_id'])
export class SentimentContent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 产生该内容的运行ID
  @Column({ type: 'varchar', nullable: true, comment: '运行ID' })
  run_id: string;

  // 所属组织ID
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 平台标识：douyin / kuaishou / xhs
  @Column({ type: 'varchar', nullable: false, comment: '平台标识' })
  platform: string;

  // 命中的搜索关键词
  @Column({ type: 'varchar', nullable: true, comment: '来源关键词' })
  source_keyword: string;

  @Column({ type: 'varchar', nullable: true, comment: '标题' })
  title: string;

  @Column({ type: 'text', nullable: true, comment: '正文/描述' })
  body: string;

  @Column({ type: 'varchar', nullable: true, comment: '作者' })
  author: string;

  // 内容发布时间
  @Column({ type: 'datetime', nullable: true, comment: '发布时间' })
  publish_time: Date;

  @Column({ type: 'varchar', nullable: true, comment: '原文链接' })
  url: string;

  @Column({ type: 'varchar', nullable: true, comment: '封面图链接' })
  cover_url: string;

  // 封面图文字识别结果，用于发现标题里没写、但画面里出现品牌名的内容
  @Column({ type: 'text', nullable: true, comment: '封面图OCR文字' })
  cover_text: string;

  // 评论快照：[{ author, content, time }]
  @Column({ type: 'simple-json', nullable: true, comment: '评论快照' })
  comments: Array<{ author: string; content: string; time: Date }>;

  // 辅助去重键（平台+原始ID 归一化后的哈希）
  @Column({ type: 'varchar', nullable: true, comment: '去重键' })
  dedupe_key: string;

  // 平台内原始内容ID
  @Column({ type: 'varchar', nullable: false, comment: '平台原始ID' })
  raw_id: string;

  // 采集时间
  @Column({ type: 'datetime', nullable: true, comment: '采集时间' })
  collected_at: Date;

  // 采集引擎标识
  @Column({ type: 'varchar', nullable: true, comment: '采集引擎标识' })
  provider_id: string;

  // 采集引擎私有字段，上层不得依赖
  @Column({ type: 'simple-json', nullable: true, comment: '引擎私有扩展字段' })
  extras: Record<string, unknown>;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;
}
