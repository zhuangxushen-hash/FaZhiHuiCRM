import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 企微身份映射
 * 企微会话存档只回传 userid / external_userid，不返回姓名，这里建立「企微ID → 姓名」的对照。
 * 员工可关联到 users 表，客户可关联到 client_profiles 表，未建档时先只存姓名。
 */
@Entity('scrm_contacts')
@Index(['organization_id', 'contact_type', 'wecom_id'], { unique: true })
export class ScrmContact {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 所属组织，沿用会话存档的组织隔离口径
  @Column({ type: 'varchar', nullable: false, comment: '所属组织ID' })
  organization_id: string;

  // 联系人类型：employee=员工，client=外部客户
  @Column({ type: 'varchar', nullable: false, comment: '联系人类型：employee/client' })
  contact_type: string;

  // 企微标识：员工为 userid，客户为 external_userid
  @Column({ type: 'varchar', nullable: false, comment: '企微ID' })
  wecom_id: string;

  // 展示姓名
  @Column({ type: 'varchar', nullable: false, comment: '姓名' })
  name: string;

  // 数据来源：manual=手工绑定，import=批量导入，wecom=通讯录同步
  @Column({ type: 'varchar', default: 'manual', comment: '来源' })
  source: string;

  // 关联本系统员工账号
  @Column({ type: 'varchar', nullable: true, comment: '关联用户ID' })
  linked_user_id: string;

  // 关联本系统客户档案
  @Column({ type: 'varchar', nullable: true, comment: '关联客户档案ID' })
  linked_client_id: string;

  @Column({ type: 'varchar', nullable: true, comment: '备注' })
  remark: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
