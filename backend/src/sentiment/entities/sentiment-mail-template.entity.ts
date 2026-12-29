import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情报告邮件模板（按组织隔离）
 * 运营可自定义主题与 HTML 正文，正文必须保留 {report_html} 或 {report_body} 占位符，
 * 否则真实邮件会缺少系统生成的报告正文。
 */
@Entity('sentiment_mail_template')
@Index(['organization_id', 'is_active'])
export class SentimentMailTemplate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  @Column({ type: 'varchar', nullable: false, comment: '模板名称' })
  name: string;

  // 邮件主题模板，支持 {law_firm_name} {date} 等占位符
  @Column({
    type: 'varchar',
    default: '【律所舆情日报】{law_firm_name} - {date}',
    comment: '主题模板',
  })
  subject_template: string;

  // HTML 正文模板，必须包含 {report_html} 或 {report_body}
  @Column({ type: 'text', nullable: true, comment: 'HTML 正文模板' })
  html_template: string;

  // 同一组织只允许一个启用模板，启用时会把其他模板置为停用
  @Column({ type: 'boolean', default: false, comment: '是否启用' })
  is_active: boolean;

  @Column({ type: 'varchar', nullable: true, comment: '创建人ID' })
  created_by: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
