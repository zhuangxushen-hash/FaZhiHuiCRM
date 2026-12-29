import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn,
  UpdateDateColumn, Index,
} from 'typeorm';

@Entity('scrm_chat_archives')
export class ChatArchive {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: false })
  client_id: string;

  @Column({ nullable: false })
  employee_id: string;

  // 消息类型: text / image / voice / video / file
  @Column({ type: 'varchar', default: 'text' })
  message_type: string;

  @Column({ type: 'text', nullable: true })
  content: string;

  @Column({ nullable: true })
  file_path: string;

  // 消息发送时间
  @Column({ type: 'datetime', nullable: true })
  sent_at: Date;

  // 归档时间
  @CreateDateColumn()
  archived_at: Date;

  @UpdateDateColumn()
  updated_at: Date;

  @Column({ nullable: true })
  organization_id: string;

  // 是否已同步至合规质检
  @Column({ type: 'boolean', default: false })
  compliance_synced: boolean;

  // 合规质检结果: pass / warning / reject
  @Column({ type: 'varchar', nullable: true })
  compliance_result: string;

  // 所属会话 ID（会话维度聚合，可空以兼容历史数据）
  @Column({ type: 'varchar', nullable: true })
  @Index('idx_scrm_chat_archives_conversation')
  conversation_id: string;

  // 群聊房间 ID，单聊为空
  @Column({ type: 'varchar', nullable: true })
  @Index('idx_scrm_chat_archives_room')
  room_id: string;

  // 会话类型：single=单聊 / group=群聊
  @Column({ type: 'varchar', default: 'single' })
  session_type: string;

  // 群名称（同步或导入时带过来，缺失时前端显示群ID）
  @Column({ type: 'varchar', nullable: true })
  group_name: string;

  // 发送人在企微的 ID（内部 userid 或外部 external_userid）
  @Column({ type: 'varchar', nullable: true })
  sender_id: string;

  // 消息方向: send=员工发出 / receive=客户发来
  @Column({ type: 'varchar', default: 'receive' })
  direction: string;

  // 发送人名称
  @Column({ type: 'varchar', nullable: true })
  sender_name: string;

  // 企微消息序号
  @Column({ type: 'varchar', nullable: true })
  seq: string;

  // 企微消息唯一 ID（唯一索引，允许为空）
  @Column({ type: 'varchar', nullable: true })
  @Index('idx_scrm_chat_archives_msg_id', { unique: true })
  msg_id: string;

  // 是否已撤回
  @Column({ type: 'boolean', default: false })
  revoked: boolean;

  // 软删除时间（为空表示未删除）
  @Column({ type: 'datetime', nullable: true })
  deleted_at: Date;

  // 软删除操作人
  @Column({ type: 'varchar', nullable: true })
  deleted_by: string;
}
