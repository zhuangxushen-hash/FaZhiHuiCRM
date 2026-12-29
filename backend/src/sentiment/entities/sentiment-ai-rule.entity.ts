import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * AI 评估规则（按组织维护）
 * 三类 Prompt 分别对应：相关性判断、疑似负面判断、风险等级评定。
 * 未配置规则或未配置模型时，初筛降级为「待人工复核」。
 */
@Entity('sentiment_ai_rule')
@Index(['organization_id'], { unique: true })
export class SentimentAiRule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 相关性判断 Prompt
  @Column({ type: 'text', nullable: true, comment: '相关性判断Prompt' })
  relevance_prompt: string;

  // 疑似负面判断 Prompt
  @Column({ type: 'text', nullable: true, comment: '疑似负面判断Prompt' })
  negative_prompt: string;

  // 风险等级评定 Prompt
  @Column({ type: 'text', nullable: true, comment: '风险等级评定Prompt' })
  risk_prompt: string;

  // 是否启用 AI 初筛
  @Column({ type: 'boolean', default: true, comment: '是否启用' })
  enabled: boolean;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
