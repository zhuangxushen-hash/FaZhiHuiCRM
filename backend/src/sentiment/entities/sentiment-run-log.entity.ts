import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 运行日志
 * 运行中心日志悬浮窗按 run_id 增量轮询本表；日志文本必须脱敏，不得写入 Cookie、代理凭证、Profile 路径。
 */
@Entity('sentiment_run_log')
@Index(['run_id', 'created_at'])
export class SentimentRunLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '运行ID' })
  run_id: string;

  // 日志级别：info / warn / error
  @Column({ type: 'varchar', default: 'info', comment: '日志级别' })
  level: string;

  // 日志内容（面向运营的安全描述）
  @Column({ type: 'text', nullable: false, comment: '日志内容' })
  message: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;
}
