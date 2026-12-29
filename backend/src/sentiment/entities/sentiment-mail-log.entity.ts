import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/**
 * 舆情报告邮件发送日志
 * 成功与失败都落库，失败记录错误原因，便于排查 SMTP 配置问题。
 */
@Entity('sentiment_mail_log')
@Index(['organization_id', 'sent_at'])
export class SentimentMailLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  @Column({ type: 'varchar', nullable: false, comment: '报告ID' })
  report_id: string;

  // 收件人列表（发送时的实际取值）
  @Column({ type: 'simple-json', nullable: true, comment: '收件人列表' })
  recipients: string[];

  @Column({ type: 'varchar', nullable: true, comment: '邮件主题' })
  subject: string;

  // success 成功 / failed 失败
  @Column({ type: 'varchar', nullable: false, comment: '发送状态' })
  status: string;

  @Column({ type: 'text', nullable: true, comment: '错误信息' })
  error_msg: string;

  @CreateDateColumn({ type: 'datetime' })
  sent_at: Date;
}
