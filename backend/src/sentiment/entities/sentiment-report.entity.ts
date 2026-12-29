import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情报告
 * 一条报告 = 某组织在某个时间段内的舆情汇总结果。
 * summary_json 保存报告五段结构（概览 / 中高风险管理 / 重复与聚集 / AI 摘要 / 合规声明），
 * 导出 Excel、Markdown、HTML 三种格式都以该结构为唯一数据源。
 */
@Entity('sentiment_report')
@Index(['organization_id', 'created_at'])
export class SentimentReport {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属组织ID（多租户隔离键）
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 生成时选择的任务，为空表示覆盖组织全部任务
  @Column({ type: 'varchar', nullable: true, comment: '任务ID' })
  task_id: string;

  // 统计区间开始时间
  @Column({ type: 'datetime', nullable: false, comment: '统计开始时间' })
  period_start: Date;

  // 统计区间结束时间
  @Column({ type: 'datetime', nullable: false, comment: '统计结束时间' })
  period_end: Date;

  // 报告标题
  @Column({ type: 'varchar', nullable: false, comment: '报告标题' })
  title: string;

  // 报告五段内容的结构化数据
  @Column({ type: 'simple-json', nullable: true, comment: '报告内容' })
  summary_json: Record<string, any>;

  // 参与本报告的内容ID列表
  @Column({ type: 'simple-json', nullable: true, comment: '内容ID列表' })
  content_ids: string[];

  @Column({ type: 'varchar', nullable: true, comment: '生成人ID' })
  created_by: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
