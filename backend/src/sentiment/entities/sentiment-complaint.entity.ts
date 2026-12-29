import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 投诉文书
 * 一条舆情内容按平台模板生成一份举报书，生成结果落库，
 * 文件本体存服务器本地目录，库里只保留相对路径，便于迁移与备份。
 */
@Entity('sentiment_complaint')
@Index(['organization_id', 'content_id'])
@Index(['organization_id', 'platform'])
export class SentimentComplaint {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属组织ID
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 关联的舆情内容ID
  @Column({ type: 'varchar', nullable: false, comment: '舆情内容ID' })
  content_id: string;

  // 平台标识：douyin / kuaishou / xhs / weibo / wechat
  @Column({ type: 'varchar', nullable: false, comment: '平台标识' })
  platform: string;

  // 使用的模板标识
  @Column({ type: 'varchar', nullable: false, comment: '模板标识' })
  template_key: string;

  // 使用的内容类型：libel=诽谤诋毁型 / ranking=不实榜单型 / doubt=咨询质疑型
  @Column({ type: 'varchar', default: 'libel', comment: '内容类型' })
  complaint_type: string;

  // 文书标题，例如「抖音平台侵权举报书」
  @Column({ type: 'varchar', nullable: true, comment: '文书标题' })
  doc_title: string;

  // 被举报对象名称，便于列表展示
  @Column({ type: 'varchar', nullable: true, comment: '被举报账号名称' })
  target_name: string;

  // 文件名
  @Column({ type: 'varchar', nullable: false, comment: '文件名' })
  file_name: string;

  // 文件相对路径（相对后端工作目录）
  @Column({ type: 'varchar', nullable: false, comment: '文件相对路径' })
  file_path: string;

  // 生成状态：generated=已生成 / failed=生成失败
  @Column({ type: 'varchar', default: 'generated', comment: '生成状态' })
  status: string;

  // 失败原因
  @Column({ type: 'text', nullable: true, comment: '失败原因' })
  error_msg: string;

  // 处置状态：pending 未提交 / submitted 已提交待复查 / removed 已下架 / online 仍在线 / unknown 复查无法判定 / closed 复查结束
  @Column({ type: 'varchar', default: 'pending', comment: '处置状态' })
  disposal_status: string;

  // 提交平台举报的时间：复查节奏从这一刻起算
  @Column({ type: 'datetime', nullable: true, comment: '提交时间' })
  submitted_at: Date;

  // 下次复查时间，为空表示不再自动复查
  @Column({ type: 'datetime', nullable: true, comment: '下次复查时间' })
  recheck_at: Date;

  // 已复查次数：24 小时、72 小时、7 天共三次
  @Column({ type: 'int', default: 0, comment: '已复查次数' })
  recheck_count: number;

  @Column({ type: 'datetime', nullable: true, comment: '最近复查时间' })
  last_recheck_at: Date;

  // 复查结论说明，给运营看「第几次复查、链接当前状态」
  @Column({ type: 'varchar', nullable: true, comment: '复查说明' })
  recheck_note: string;

  // 生成时的关键字段快照，便于追溯当时引用的原文
  @Column({ type: 'simple-json', nullable: true, comment: '内容快照' })
  snapshot: Record<string, any>;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;
}
