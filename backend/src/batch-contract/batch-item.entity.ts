import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/** 批量发合同单行处理结果 */
export enum BatchContractItemStatus {
  QUEUED = 'queued',
  SUCCESS = 'success',
  SKIPPED = 'skipped',
  FAILED = 'failed',
}

/**
 * 批量发合同单行：每行 Excel 对应一条记录，
 * 记录解析后的客户信息、使用的模板、处理状态与结果（签约ID/链接或失败原因）。
 */
@Entity('batch_contract_items')
export class BatchContractItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar' })
  jobId: string;

  /** Excel 中的行号（从 1 开始的数据行） */
  @Column({ type: 'int' })
  rowIndex: number;

  @Column({ type: 'varchar', nullable: true })
  name: string;

  @Column({ type: 'varchar', nullable: true })
  phone: string;

  /** 该行使用的法大大签署模板 ID（sign_template_id） */
  @Column({ type: 'varchar', nullable: true })
  templateId: string;

  /** 解析/创建出的客户档案 ID */
  @Column({ type: 'varchar', nullable: true })
  clientId: string;

  /** 发起成功后的签约合规记录 ID */
  @Column({ type: 'varchar', nullable: true })
  signingId: string;

  @Column({ type: 'varchar', default: BatchContractItemStatus.QUEUED })
  status: BatchContractItemStatus;

  /** 失败/跳过原因；成功时为空 */
  @Column({ type: 'text', nullable: true })
  message: string;

  /** 发起成功后的 C 端签署链接 */
  @Column({ type: 'text', nullable: true })
  signUrl: string;

  /** 原始行所有单元格（JSON 对象，按表头键存值），用于结果导出还原 */
  @Column({ type: 'text', nullable: true })
  rawData: string;

  @CreateDateColumn()
  createdAt: Date;
}
