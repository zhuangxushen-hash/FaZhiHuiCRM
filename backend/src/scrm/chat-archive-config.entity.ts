import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn,
  UpdateDateColumn, Index,
} from 'typeorm';

// 企业微信会话存档接入配置（按组织唯一）
@Entity('scrm_chat_archive_config')
export class ChatArchiveConfig {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false })
  @Index('uq_scrm_chat_archive_config_org', { unique: true })
  organization_id: string;

  // 企微企业 ID
  @Column({ type: 'varchar', nullable: true })
  corp_id: string;

  // 会话存档 Secret（AES-256-GCM 加密存储）
  @Column({ type: 'text', nullable: true })
  secret_encrypted: string;

  // 会话存档 RSA 私钥（AES-256-GCM 加密存储）
  @Column({ type: 'text', nullable: true })
  private_key_encrypted: string;

  // 同步拉取地址
  @Column({ type: 'varchar', nullable: true })
  sync_url: string;

  // 是否启用自动同步
  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  // 增量拉取游标：与企微 chatdata 的 seq 对齐，下次从该值之后继续拉
  @Column({ type: 'bigint', default: 0, comment: '增量拉取游标' })
  last_seq: number;

  // QWProject 查询接口地址（时间增量模式使用）
  @Column({ type: 'varchar', nullable: true, comment: 'QWProject接口地址' })
  qw_base_url: string;

  // QWProject 后台账号
  @Column({ type: 'varchar', nullable: true, comment: 'QWProject账号' })
  qw_username: string;

  // QWProject 后台密码（AES-256-GCM 加密存储）
  @Column({ type: 'text', nullable: true, comment: 'QWProject密码密文' })
  qw_password_encrypted: string;

  // 时间增量游标：最后一条已同步消息的时间
  @Column({ type: 'datetime', nullable: true, comment: '最后同步消息时间' })
  last_sync_time: Date;

  // 时间增量游标：最后一条已同步消息的企微ID（同一时间多条时区分）
  @Column({ type: 'varchar', nullable: true, comment: '最后同步消息ID' })
  last_msg_id: string;

  @Column({ type: 'datetime', nullable: true })
  last_sync_at: Date;

  // 最近一次同步状态: success / failed
  @Column({ type: 'varchar', nullable: true })
  last_sync_status: string;

  @Column({ type: 'text', nullable: true })
  last_sync_error: string;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
