import { BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';

// 会话存档密钥加密算法：AES-256-GCM
const ALGORITHM = 'aes-256-gcm';
// 环境变量名：必须由部署环境显式配置，禁止使用内置默认密钥
export const ARCHIVE_SECRET_KEY_ENV = 'SCRM_ARCHIVE_SECRET_KEY';

export const ARCHIVE_SECRET_KEY_MESSAGE = `请先在环境变量配置 ${ARCHIVE_SECRET_KEY_ENV}`;

// 是否已配置环境变量密钥
export function isArchiveSecretKeyConfigured(): boolean {
  return !!process.env[ARCHIVE_SECRET_KEY_ENV];
}

// 由环境变量派生 32 字节密钥（sha256 归一化长度）
function getKey(): Buffer {
  const raw = process.env[ARCHIVE_SECRET_KEY_ENV];
  if (!raw) {
    throw new BadRequestException(ARCHIVE_SECRET_KEY_MESSAGE);
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

/**
 * 加密敏感字段（corp secret / 私钥）
 * 密文格式：v1:iv(hex):authTag(hex):cipher(hex)
 */
export function encryptArchiveSecret(plain: string): string {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * 解密敏感字段，密钥缺失或密文损坏均直接抛错
 */
export function decryptArchiveSecret(payload: string): string {
  const key = getKey();
  const parts = (payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new BadRequestException('会话存档密文格式不正确，请重新保存配置');
  }
  const iv = Buffer.from(parts[1], 'hex');
  const authTag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * 企微会话存档消息解密：先用 RSA 私钥解出随机 AES key，再用该 key 做 AES-256-CBC 解出明文
 * encrypt_random_key / encrypt_chat_msg 均为 base64 字符串
 */
export function decryptWecomChatMessage(
  privateKeyPem: string,
  encryptRandomKey: string,
  encryptChatMsg: string,
): string {
  const randomKey = crypto.privateDecrypt(
    { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(encryptRandomKey, 'base64'),
  );
  // 随机 key 前 16 字节为 IV，其余为 AES-256-CBC 密钥
  const iv = randomKey.subarray(0, 16);
  const cipherText = Buffer.from(encryptChatMsg, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-cbc', randomKey, iv);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8');
}
