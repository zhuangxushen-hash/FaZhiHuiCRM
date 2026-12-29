import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * 舆情模块敏感字段加解密
 * 约定：
 * 1. 密钥只从环境变量 SENTIMENT_SECRET_KEY 读取，不落盘、不写日志、不提供默认值；
 * 2. 密文格式为 v1:iv:tag:cipher（各段 base64），版本号便于后续更换算法；
 * 3. 加解密失败一律抛错，不做静默降级，避免把明文凭据写入数据库。
 */

// 由环境变量派生 32 字节密钥（AES-256 要求密钥长度固定）
function deriveKey(): Buffer {
  const secret = process.env.SENTIMENT_SECRET_KEY;
  if (!secret) {
    throw new Error('未配置 SENTIMENT_SECRET_KEY，无法加密存储采集账号凭据');
  }
  return createHash('sha256').update(secret, 'utf8').digest();
}

// 加密明文，返回带版本号的密文串
export function encryptSecret(plain: string): string {
  if (plain === undefined || plain === null || plain === '') {
    return '';
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

// 解密密文串，格式不符或密钥错误时抛错
export function decryptSecret(payload: string): string {
  if (!payload) {
    return '';
  }
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('密文格式不正确，无法解密');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const encrypted = Buffer.from(parts[3], 'base64');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

// 生成 Cookie 掩码提示：只暴露保存时间长度与末 4 位，前端不得拿到明文
export function maskCookie(cookie: string): string {
  if (!cookie) {
    return '';
  }
  const tail = cookie.slice(-4);
  return `已保存 ${cookie.length} 字符，末 4 位 ${tail}`;
}

// 代理地址掩码：保留协议与主机端口，隐藏账号密码
export function maskSecret(proxyUrl: string): string {
  if (!proxyUrl) {
    return '';
  }
  try {
    const url = new URL(proxyUrl);
    const auth = url.username ? '***:***@' : '';
    const port = url.port ? `:${url.port}` : '';
    return `${url.protocol}//${auth}${url.hostname}${port}`;
  } catch {
    return '***';
  }
}
