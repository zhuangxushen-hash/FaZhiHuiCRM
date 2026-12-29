import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * 大模型配置（系统设置可配置/启停，替代硬编码）
 * 注意：apiKey 明文存储仅作 M1 占位，生产应加密或改用环境变量，不入库明文。
 */
@Entity('llm_config')
export class LlmConfig {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ default: 'deepseek' })
  provider: string;

  @Column({ nullable: true })
  baseUrl: string;

  @Column({ type: 'text', nullable: true })
  apiKey: string;

  @Column({ nullable: true })
  chatModel: string;

  @Column({ nullable: true })
  embeddingModel: string;

  @Column({ default: true })
  enabled: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
