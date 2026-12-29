import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情邮件外发设置（按组织隔离，一个组织一条）
 * smtp_password 只存密文（AES-256-GCM），接口一律不回传明文。
 */
@Entity('sentiment_setting')
@Index(['organization_id'], { unique: true })
export class SentimentSetting {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属组织ID，一个组织只允许一条设置
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // SMTP 服务器地址
  @Column({ type: 'varchar', nullable: true, comment: 'SMTP主机' })
  smtp_host: string;

  // SMTP 端口
  @Column({ type: 'int', nullable: true, comment: 'SMTP端口' })
  smtp_port: number;

  // 是否启用 SSL/TLS 直连（465 端口通常为 true）
  @Column({ type: 'boolean', default: true, comment: '是否启用SSL' })
  smtp_secure: boolean;

  // SMTP 登录账号
  @Column({ type: 'varchar', nullable: true, comment: 'SMTP账号' })
  smtp_user: string;

  // SMTP 密码密文，不存明文
  @Column({ type: 'text', nullable: true, comment: 'SMTP密码密文' })
  smtp_password_encrypted: string;

  // 发件人显示名称
  @Column({ type: 'varchar', nullable: true, comment: '发件人名称' })
  sender_name: string;

  // 默认收件邮箱列表
  @Column({ type: 'simple-json', nullable: true, comment: '默认收件邮箱列表' })
  report_emails: string[];

  // 是否启用邮件外发
  @Column({ type: 'boolean', default: false, comment: '是否启用' })
  enabled: boolean;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
