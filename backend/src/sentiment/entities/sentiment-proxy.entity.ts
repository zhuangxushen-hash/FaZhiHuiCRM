import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 采集代理资源
 * 与账号一样属于平台共享资源池，不按组织隔离，仅平台运营可见。
 * 代理地址含账号密码，只存密文，接口一律返回掩码。
 */
@Entity('sentiment_proxy')
@Index(['status'])
export class SentimentProxy {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: false, comment: '代理名称' })
  name: string;

  // 来源：manual=手工录入，kuaidl=快代理，wandou=豌豆，jishu=极速
  @Column({ type: 'varchar', default: 'manual', comment: '代理来源' })
  provider: string;

  // 代理地址密文，格式 http://user:pass@host:port 或 socks5://host:port
  @Column({ type: 'text', nullable: false, comment: '代理地址密文' })
  proxy_url_encrypted: string;

  // 掩码展示用，不泄露账号密码
  @Column({ type: 'varchar', nullable: true, comment: '代理地址掩码' })
  proxy_hint: string;

  // 状态：active=可用，standby=待检测，disabled=停用
  @Column({ type: 'varchar', default: 'standby', comment: '状态' })
  status: string;

  // 同一代理允许的并发数，防止账号被风控
  @Column({ type: 'int', default: 1, comment: '最大并发' })
  max_concurrency: number;

  @Column({ type: 'text', nullable: true, comment: '备注' })
  notes: string;

  @Column({ type: 'datetime', nullable: true, comment: '最近检测时间' })
  last_checked_at: Date;

  @Column({ type: 'text', nullable: true, comment: '最近检测错误' })
  last_error: string;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
