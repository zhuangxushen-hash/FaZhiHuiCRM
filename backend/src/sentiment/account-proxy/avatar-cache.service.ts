import { Injectable, Logger } from '@nestjs/common';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { extname, join } from 'path';

// 头像大小上限：2MB，超过视为异常响应
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

// 支持的图片类型与扩展名
const CONTENT_TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

const EXT_CONTENT_TYPE: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

/**
 * 账号头像本地缓存
 * 平台头像地址是带签名的临时链接，过期后无法访问，所以登录成功或检测时落一份本地文件。
 * 缓存文件按账号ID命名，接口读取时直接回传字节，前端不接触平台链接。
 */
@Injectable()
export class AvatarCacheService {
  private readonly logger = new Logger(AvatarCacheService.name);

  // 缓存目录：可由环境变量指定，默认放在后端进程工作目录下
  private cacheDir(): string {
    return process.env.SENTIMENT_AVATAR_DIR || join(process.cwd(), 'sentiment-avatars');
  }

  // 下载并缓存头像，成功返回 true
  async cache(accountId: string, url: string): Promise<boolean> {
    if (!url) {
      return false;
    }
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.1 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        throw new Error(`头像地址返回 HTTP ${response.status}`);
      }
      const contentType = (response.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const ext = CONTENT_TYPE_EXT[contentType];
      if (!ext) {
        throw new Error(`不支持的头像类型：${contentType || '未知'}`);
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_AVATAR_BYTES) {
        throw new Error('头像文件为空或超过 2MB');
      }
      if (!this.looksLikeImage(buffer)) {
        throw new Error('头像内容不是有效图片');
      }
      const dir = this.cacheDir();
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `${accountId}.${ext}`);
      this.removeStale(accountId, target);
      writeFileSync(target, buffer);
      return true;
    } catch (error) {
      this.logger.warn(`头像缓存失败：${(error as Error).message}`);
      return false;
    }
  }

  // 读取已缓存头像，未缓存返回 null
  read(accountId: string): { buffer: Buffer; contentType: string } | null {
    const dir = this.cacheDir();
    if (!existsSync(dir)) {
      return null;
    }
    const file = readdirSync(dir).find((name) => name.startsWith(`${accountId}.`));
    if (!file) {
      return null;
    }
    const ext = extname(file).replace('.', '').toLowerCase();
    const contentType = EXT_CONTENT_TYPE[ext];
    if (!contentType) {
      return null;
    }
    try {
      return { buffer: readFileSync(join(dir, file)), contentType };
    } catch {
      return null;
    }
  }

  // 删除该账号其他格式的旧头像，避免格式变更后读到过期文件
  private removeStale(accountId: string, keep: string): void {
    const dir = this.cacheDir();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${accountId}.`)) continue;
      const target = join(dir, name);
      if (target === keep) continue;
      try {
        unlinkSync(target);
      } catch {
        // 删除失败不影响本次缓存
      }
    }
  }

  // 图片文件头校验，防止把 HTML 错误页当图片缓存
  private looksLikeImage(buffer: Buffer): boolean {
    const hex = buffer.subarray(0, 12);
    if (hex[0] === 0xff && hex[1] === 0xd8 && hex[2] === 0xff) return true;
    if (hex.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return true;
    }
    const head = buffer.subarray(0, 16).toString('utf8').trim().toLowerCase();
    if (head.startsWith('gif87a') || head.startsWith('gif89a')) return true;
    if (head.startsWith('<svg') || head.startsWith('<?xml')) return true;
    // WEBP 与 AVIF 的文件头不是常见魔数，按容器格式判断
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF') return true;
    if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return true;
    return false;
  }
}
