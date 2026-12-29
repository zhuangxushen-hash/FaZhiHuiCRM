import { Injectable, Logger } from '@nestjs/common';

// QWProject 会话存档查询返回的消息结构（只取同步需要的字段）
export interface QwArchiveMessage {
  id?: number;
  corpid?: string;
  msgid?: string;
  seq?: number;
  roomid?: string;
  msgtype?: string;
  senderRole?: string;
  senderId?: string;
  senderName?: string;
  groupName?: string;
  content?: string;
  msgTime?: string;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

/**
 * QWProject 接口客户端
 * 用途：从生产 QWProject 的会话存档查询接口按日期分页拉取消息。
 * 鉴权：用 QWProject 后台账号登录换 Bearer token，token 在内存缓存，过期或 401 时自动重登。
 * 密码只从加密配置解密后使用，不写日志。
 */
@Injectable()
export class QwProjectClient {
  private readonly logger = new Logger(QwProjectClient.name);
  private readonly tokens = new Map<string, CachedToken>();
  // 企微 token 有效期 8 小时，这里按 6 小时提前刷新
  private static readonly TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
  private static readonly REQUEST_TIMEOUT_MS = 30000;

  // 拉取一页消息，401 时自动重登一次
  async fetchMessages(params: {
    baseUrl: string;
    username: string;
    password: string;
    startDate: string;
    endDate: string;
    page: number;
    pageSize: number;
  }): Promise<{ items: QwArchiveMessage[]; total: number }> {
    const baseUrl = params.baseUrl.replace(/\/$/, '');
    let token = await this.getToken(baseUrl, params.username, params.password);
    let response = await this.request(baseUrl, token, params);
    if (response.status === 401) {
      this.tokens.delete(this.cacheKey(baseUrl, params.username));
      token = await this.getToken(baseUrl, params.username, params.password);
      response = await this.request(baseUrl, token, params);
    }
    const payload: any = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.message || `QWProject 查询失败：HTTP ${response.status}`);
    }
    if (payload?.code !== 0) {
      throw new Error(payload?.message || 'QWProject 查询返回异常');
    }
    const data = payload?.data || {};
    const items = Array.isArray(data.items) ? data.items : [];
    return { items, total: Number(data.total || 0) };
  }

  // 登录换 token（同组织同账号复用缓存）
  private async getToken(baseUrl: string, username: string, password: string): Promise<string> {
    const key = this.cacheKey(baseUrl, username);
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.token;
    }
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(QwProjectClient.REQUEST_TIMEOUT_MS),
    });
    const payload: any = await response.json().catch(() => null);
    if (!response.ok || payload?.code !== 0) {
      throw new Error(payload?.message || `QWProject 登录失败：HTTP ${response.status}`);
    }
    const token = payload?.data?.token;
    if (!token) {
      throw new Error('QWProject 登录未返回 token');
    }
    this.tokens.set(key, {
      token,
      expiresAt: Date.now() + QwProjectClient.TOKEN_TTL_MS,
    });
    return token;
  }

  // 发起一次查询请求
  private async request(
    baseUrl: string,
    token: string,
    params: { startDate: string; endDate: string; page: number; pageSize: number },
  ): Promise<Response> {
    const url = new URL(`${baseUrl}/api/archive/messages`);
    url.searchParams.set('startDate', params.startDate);
    url.searchParams.set('endDate', params.endDate);
    url.searchParams.set('page', String(params.page));
    url.searchParams.set('pageSize', String(params.pageSize));
    return fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(QwProjectClient.REQUEST_TIMEOUT_MS),
    });
  }

  private cacheKey(baseUrl: string, username: string): string {
    return `${baseUrl}|${username}`;
  }
}
