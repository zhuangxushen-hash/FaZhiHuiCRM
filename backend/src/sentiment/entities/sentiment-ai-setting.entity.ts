import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 舆情 AI 接入配置（组织内可多套，任务可指定）
 * 允许运营在后台自行填写 base_url、模型、密钥，不必改环境变量重启服务。
 * 未指定接入或未配置时回落到环境变量里的默认模型。
 */
@Entity('sentiment_ai_setting')
@Index(['organization_id', 'is_default'])
export class SentimentAiSetting {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  @Column({ type: 'varchar', default: '默认接入', comment: '接入名称' })
  name: string;

  // 接入协议：openai=OpenAI 兼容协议
  @Column({ type: 'varchar', default: 'openai', comment: '接入协议' })
  provider: string;

  // 是否作为本组织默认接入：任务未指定时使用
  @Column({ type: 'boolean', default: false, comment: '是否默认接入' })
  is_default: boolean;

  @Column({ type: 'varchar', nullable: true, comment: '接口地址' })
  base_url: string;

  @Column({ type: 'varchar', nullable: true, comment: '模型名称' })
  model: string;

  // 密钥密文，接口只返回掩码
  @Column({ type: 'text', nullable: true, comment: '密钥密文' })
  api_key_encrypted: string;

  @Column({ type: 'float', default: 0.1, comment: '温度' })
  temperature: number;

  // 关闭后本组织回流到系统默认模型
  @Column({ type: 'boolean', default: true, comment: '是否启用' })
  enabled: boolean;

  // untested / success / failed
  @Column({ type: 'varchar', default: 'untested', comment: '最近测试状态' })
  last_test_status: string;

  @Column({ type: 'datetime', nullable: true, comment: '最近测试时间' })
  last_test_at: Date;

  @Column({ type: 'text', nullable: true, comment: '最近测试错误' })
  last_test_error: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
