import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn,
  UpdateDateColumn, Index,
} from 'typeorm';

// 会话维度：同一组织下同一员工与同一客户的一段对话
@Entity('scrm_chat_conversations')
@Index('uq_scrm_chat_conversations_org_emp_client', ['organization_id', 'employee_id', 'client_id'], { unique: true })
export class ChatConversation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: true })
  organization_id: string;

  @Column({ nullable: false })
  client_id: string;

  @Column({ type: 'varchar', nullable: true })
  client_name: string;

  @Column({ nullable: false })
  employee_id: string;

  @Column({ type: 'varchar', nullable: true })
  employee_name: string;

  // 企微外部联系人 ID
  @Column({ type: 'varchar', nullable: true })
  external_userid: string;

  // 群聊房间 ID，单聊为空
  @Column({ type: 'varchar', nullable: true })
  room_id: string;

  // 会话类型：single=单聊 / group=群聊
  @Column({ type: 'varchar', default: 'single' })
  session_type: string;

  // 最后一条消息时间
  @Column({ type: 'datetime', nullable: true })
  last_message_at: Date;

  // 消息条数
  @Column({ type: 'int', default: 0 })
  message_count: number;

  // 合规结果非 pass 的消息条数
  @Column({ type: 'int', default: 0 })
  risk_count: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
