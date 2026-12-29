import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情采集运行记录
 * 每次手动/定时运行产生一条记录，用于运行中心展示进度、统计与失败原因。
 */
@Entity('sentiment_run')
@Index(['organization_id', 'created_at'])
@Index(['task_id', 'created_at'])
export class SentimentRun {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属任务
  @Column({ type: 'varchar', nullable: false, comment: '任务ID' })
  task_id: string;

  // 所属组织ID（冗余存储，便于按组织直接筛选运行记录）
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 状态：pending 排队 / running 运行中 / success 成功 / partial_failed 部分失败 / failed 失败 / stopped 已停止
  @Column({ type: 'varchar', default: 'pending', comment: '运行状态' })
  status: string;

  // 触发方式：manual 手动 / scheduled 定时
  @Column({ type: 'varchar', default: 'manual', comment: '触发方式' })
  trigger_type: string;

  // 本次使用的采集账号
  @Column({ type: 'varchar', nullable: true, comment: '采集账号ID' })
  account_id: string;

  // 采集引擎标识
  @Column({ type: 'varchar', nullable: true, comment: '采集引擎标识' })
  provider_id: string;

  @Column({ type: 'datetime', nullable: true, comment: '开始时间' })
  started_at: Date;

  @Column({ type: 'datetime', nullable: true, comment: '结束时间' })
  finished_at: Date;

  // 耗时（毫秒）
  @Column({ type: 'int', default: 0, comment: '耗时毫秒' })
  duration_ms: number;

  // 采集到的条目数
  @Column({ type: 'int', default: 0, comment: '采集条数' })
  item_count: number;

  // 去重后新增条目数
  @Column({ type: 'int', default: 0, comment: '新增条数' })
  new_count: number;

  // 疑似负面条数
  @Column({ type: 'int', default: 0, comment: '疑似负面条数' })
  negative_count: number;

  // 高风险条数
  @Column({ type: 'int', default: 0, comment: '高风险条数' })
  high_risk_count: number;

  // 进度百分比（0-100）
  @Column({ type: 'int', default: 0, comment: '进度百分比' })
  progress: number;

  // 失败原因（面向运营的安全描述，不含内部堆栈）
  @Column({ type: 'text', nullable: true, comment: '失败原因' })
  fail_reason: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;
}
