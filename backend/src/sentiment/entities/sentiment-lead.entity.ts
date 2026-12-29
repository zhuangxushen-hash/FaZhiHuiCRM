import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

/**
 * 疑似负面线索
 * 由 AI 初筛产生，必须带「非事实认定」声明字段；人工复核结果回写 review_status。
 */
@Entity('sentiment_lead')
@Index(['organization_id', 'review_status'])
@Index(['organization_id', 'risk_level'])
@Index(['content_id'], { unique: true })
export class SentimentLead {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: true, comment: '运行ID' })
  run_id: string;

  // 关联采集内容（一条内容只产生一条线索，重复评估覆盖更新）
  @Column({ type: 'varchar', nullable: false, comment: '内容ID' })
  content_id: string;

  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 风险等级：none 无 / low 低 / medium 中 / high 高
  @Column({ type: 'varchar', default: 'none', comment: '风险等级' })
  risk_level: string;

  // AI 判定：negative 疑似负面 / neutral 中性 / positive 正面 / uncertain 无法判断
  @Column({ type: 'varchar', default: 'uncertain', comment: 'AI 判定结论' })
  ai_verdict: string;

  // 相关性判断：true 与律所相关
  @Column({ type: 'boolean', default: false, comment: '是否与律所相关' })
  relevant: boolean;

  // 判定依据（AI 给出的原文摘录/理由）
  @Column({ type: 'text', nullable: true, comment: '判定依据' })
  evidence: string;

  // 维度化标注：主体指向、内容类型、侵权类型、传播量级、情绪强度、处置建议
  @Column({ type: 'simple-json', nullable: true, comment: '维度化标注' })
  dimensions: Record<string, string> | null;

  // 复核状态：pending 待复核 / confirmed 确认负面 / dismissed 已排除
  @Column({ type: 'varchar', default: 'pending', comment: '复核状态' })
  review_status: string;

  // 合规声明（固定文案，随记录落库，避免前端漏展示）
  @Column({ type: 'varchar', nullable: false, comment: '合规声明' })
  disclaimer: string;

  // 评估使用的模型标识
  @Column({ type: 'varchar', nullable: true, comment: '模型标识' })
  model: string;

  @Column({ type: 'varchar', nullable: true, comment: '复核人ID' })
  reviewed_by: string;

  @Column({ type: 'datetime', nullable: true, comment: '复核时间' })
  reviewed_at: Date;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;
}
