import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * 平台采集账号（共享资源池）
 * 说明：账号由平台运营方统一维护，不按组织隔离，因此没有 organization_id。
 * 登录态以 profile_key 作为业务身份，Cookie 仅存密文，前端只返回掩码。
 */
@Entity('sentiment_account')
@Index(['platform', 'status'])
export class SentimentAccount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // 账号备注名（如「抖音运营号1」）
  @Column({ type: 'varchar', nullable: false, comment: '账号名称' })
  name: string;

  // 所属平台：douyin / kuaishou / xhs
  @Column({ type: 'varchar', nullable: false, comment: '平台标识' })
  platform: string;

  // 登录方式：qrcode 扫码 / cookie 导入
  @Column({ type: 'varchar', default: 'qrcode', comment: '登录方式' })
  login_type: string;

  // 状态：unbound 未登录 / valid 有效 / expired 已失效 / restricted 受限 / checking 检测中
  @Column({ type: 'varchar', default: 'unbound', comment: '登录态状态' })
  status: string;

  // 业务身份标识，对应浏览器 Profile 目录名
  @Column({ type: 'varchar', nullable: false, unique: true, comment: 'Profile 标识' })
  profile_key: string;

  // 加密后的 Cookie（AES-256-GCM），不存明文
  @Column({ type: 'text', nullable: true, comment: '加密Cookie' })
  encrypted_cookie: string;

  // Cookie 掩码提示，供前端展示
  @Column({ type: 'varchar', nullable: true, comment: 'Cookie掩码' })
  cookie_hint: string;

  // 最近一次登录态检测时间
  @Column({ type: 'datetime', nullable: true, comment: '最近检测时间' })
  last_checked_at: Date;

  // 最近一次错误信息（面向运营的安全描述）
  @Column({ type: 'text', nullable: true, comment: '错误信息' })
  error_msg: string;

  // 风控冷却截止时间：命中平台风控后在此时间前不再自动使用该账号，避免持续触发被永久封禁
  @Column({ type: 'datetime', nullable: true, comment: '风控冷却截止时间' })
  restricted_until: Date;

  // 固定出口代理：账号登录、检测、采集与证据抓取都从该代理出口发出，避免 IP 漂移触发风控
  @Column({ type: 'varchar', nullable: true, comment: '固定出口代理ID' })
  proxy_id: string;

  // 平台头像地址（登录后从页面抓取，带签名有时效，仅作缓存来源）
  @Column({ type: 'varchar', nullable: true, comment: '平台头像地址' })
  platform_avatar_url: string;

  // 头像缓存时间：有值表示本地已缓存图片，前端可按需拉取
  @Column({ type: 'datetime', nullable: true, comment: '头像缓存时间' })
  avatar_cached_at: Date;

  @CreateDateColumn({ type: 'datetime' })
  created_at: Date;

  @UpdateDateColumn({ type: 'datetime' })
  updated_at: Date;
}
