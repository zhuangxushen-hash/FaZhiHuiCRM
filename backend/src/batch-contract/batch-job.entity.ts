import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/** 批量发合同批次状态 */
export enum BatchContractJobStatus {
  PROCESSING = 'processing',
  DONE = 'done',
}

/**
 * 批量发合同批次：整批锁定在同一个组织（团队）下，
 * 所有行只能使用该组织旗下的签署模板，客户档案也建在该组织下。
 */
@Entity('batch_contract_jobs')
export class BatchContractJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** 上传的原始文件名 */
  @Column({ type: 'varchar' })
  fileName: string;

  /** 发起人（B端业务员/超管） */
  @Column({ type: 'varchar' })
  uploaderId: string;

  /** 批次锁定的归属组织（团队） */
  @Index()
  @Column({ type: 'varchar' })
  organizationId: string;

  @Column({ type: 'varchar', default: BatchContractJobStatus.PROCESSING })
  status: BatchContractJobStatus;

  /** 数据总行数 */
  @Column({ type: 'int', default: 0 })
  total: number;

  /** 已处理行数（成功+失败+跳过） */
  @Column({ type: 'int', default: 0 })
  processed: number;

  @Column({ type: 'int', default: 0 })
  success: number;

  @Column({ type: 'int', default: 0 })
  failed: number;

  @Column({ type: 'int', default: 0 })
  skipped: number;

  /** 原始表头顺序（JSON 数组），用于结果导出还原列顺序 */
  @Column({ type: 'text', nullable: true })
  columns: string;

  @CreateDateColumn()
  createdAt: Date;

  @Column({ type: 'datetime', nullable: true })
  finishedAt: Date;
}
