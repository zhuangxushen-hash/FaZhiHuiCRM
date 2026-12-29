import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentProxy } from '../entities/sentiment-proxy.entity';
import { SentimentAccount } from '../entities/sentiment-account.entity';
import { decryptSecret, encryptSecret, maskSecret } from '../utils/sentiment-crypto.util';

// 代理档案入参
export interface ProxyPayload {
  name?: string;
  provider?: string;
  proxy_url?: string;
  status?: string;
  max_concurrency?: number;
  notes?: string;
}

/**
 * 采集代理服务
 * 1. 代理地址含账号密码，只存密文，列表与详情返回掩码；
 * 2. 提供连通性检测，检测成功才置为可用；
 * 3. 采集执行时按任务绑定的代理启动浏览器，用于分散出口 IP。
 */
@Injectable()
export class ProxyService {
  private readonly logger = new Logger(ProxyService.name);

  constructor(
    @InjectRepository(SentimentProxy)
    private readonly proxyRepository: Repository<SentimentProxy>,
    @InjectRepository(SentimentAccount)
    private readonly accountRepository: Repository<SentimentAccount>,
  ) {}

  // 代理列表，返回掩码视图
  async list(): Promise<Record<string, any>[]> {
    const rows = await this.proxyRepository.find({ order: { created_at: 'DESC' } });
    return rows.map((row) => this.toSafeView(row));
  }

  // 新增代理
  async create(payload: ProxyPayload): Promise<Record<string, any>> {
    const name = String(payload.name || '').trim();
    const proxyUrl = String(payload.proxy_url || '').trim();
    if (!name) {
      throw new BadRequestException('请填写代理名称');
    }
    if (!/^(http|https|socks5):\/\//i.test(proxyUrl)) {
      throw new BadRequestException('代理地址需以 http://、https:// 或 socks5:// 开头');
    }
    const saved = await this.proxyRepository.save(
      this.proxyRepository.create({
        name,
        provider: payload.provider || 'manual',
        proxy_url_encrypted: encryptSecret(proxyUrl),
        proxy_hint: maskSecret(proxyUrl),
        status: payload.status || 'standby',
        max_concurrency: payload.max_concurrency ?? 1,
        notes: payload.notes || null,
      }),
    );
    return this.toSafeView(saved);
  }

  // 修改代理：地址留空表示不修改
  async update(id: string, payload: ProxyPayload): Promise<Record<string, any>> {
    const proxy = await this.getById(id);
    if (payload.name !== undefined && payload.name.trim()) {
      proxy.name = payload.name.trim();
    }
    if (payload.provider !== undefined) {
      proxy.provider = payload.provider;
    }
    if (payload.proxy_url !== undefined && payload.proxy_url.trim()) {
      const proxyUrl = payload.proxy_url.trim();
      if (!/^(http|https|socks5):\/\//i.test(proxyUrl)) {
        throw new BadRequestException('代理地址需以 http://、https:// 或 socks5:// 开头');
      }
      proxy.proxy_url_encrypted = encryptSecret(proxyUrl);
      proxy.proxy_hint = maskSecret(proxyUrl);
      // 地址变更后需要重新检测
      proxy.status = 'standby';
      proxy.last_error = null;
    }
    if (payload.status !== undefined) {
      proxy.status = payload.status;
    }
    if (payload.max_concurrency !== undefined) {
      proxy.max_concurrency = payload.max_concurrency;
    }
    if (payload.notes !== undefined) {
      proxy.notes = payload.notes || null;
    }
    const saved = await this.proxyRepository.save(proxy);
    return this.toSafeView(saved);
  }

  // 删除代理
  async remove(id: string): Promise<{ success: boolean }> {
    const proxy = await this.getById(id);
    await this.proxyRepository.delete(proxy.id);
    return { success: true };
  }

  // 检测代理连通性：通过代理访问抖音首页，能拿到响应即视为可用
  async check(id: string): Promise<Record<string, any>> {
    const proxy = await this.getById(id);
    const proxyUrl = decryptSecret(proxy.proxy_url_encrypted);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      // Node 原生 fetch 不支持代理，这里用 http 请求的 CONNECT 方式做轻量探测
      await this.probe(proxyUrl, controller.signal);
      clearTimeout(timer);
      proxy.status = 'active';
      proxy.last_checked_at = new Date();
      proxy.last_error = null;
      const saved = await this.proxyRepository.save(proxy);
      return this.toSafeView(saved);
    } catch (error) {
      proxy.status = 'standby';
      proxy.last_checked_at = new Date();
      proxy.last_error = (error as Error).message;
      const saved = await this.proxyRepository.save(proxy);
      return this.toSafeView(saved);
    }
  }

  // 通过 HTTP 代理发起一次 HEAD 请求，验证代理是否可用
  private async probe(proxyUrl: string, signal: AbortSignal): Promise<void> {
    const target = new URL('https://www.douyin.com/');
    const proxy = new URL(proxyUrl);
    const isHttpProxy = proxy.protocol === 'http:' || proxy.protocol === 'https:';
    if (!isHttpProxy) {
      throw new Error('暂只支持 HTTP/HTTPS 代理检测，SOCKS5 请用采集任务实测');
    }
    const { request } = await import('http');
    await new Promise<void>((resolve, reject) => {
      const req = request(
        {
          host: proxy.hostname,
          port: Number(proxy.port || 80),
          method: 'CONNECT',
          path: `${target.hostname}:443`,
          headers: proxy.username
            ? {
                'Proxy-Authorization': `Basic ${Buffer.from(
                  `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password || '')}`,
                ).toString('base64')}`,
              }
            : {},
        },
        (res) => {
          req.destroy();
          if (res.statusCode && res.statusCode < 400) {
            resolve();
            return;
          }
          reject(new Error(`代理返回状态码 ${res.statusCode}`));
        },
      );
      req.on('connect', (res) => {
        req.destroy();
        if (res.statusCode && res.statusCode < 400) {
          resolve();
          return;
        }
        reject(new Error(`代理隧道建立失败，状态码 ${res.statusCode}`));
      });
      req.on('error', (error) => reject(new Error(`代理连接失败：${error.message}`)));
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error('代理连接超时'));
      });
      signal.addEventListener('abort', () => {
        req.destroy();
        reject(new Error('代理检测超时'));
      });
      req.end();
    });
  }

  // 按任务绑定的代理取可用于 Playwright 的配置
  async resolveForPlaywright(
    proxyId?: string,
  ): Promise<{ server: string; username?: string; password?: string } | null> {
    if (!proxyId) {
      return null;
    }
    const proxy = await this.proxyRepository.findOne({ where: { id: proxyId } });
    if (!proxy || proxy.status === 'disabled') {
      return null;
    }
    const proxyUrl = decryptSecret(proxy.proxy_url_encrypted);
    return this.toPlaywrightProxy(proxyUrl);
  }

  // 按账号的 Profile 取固定出口代理：账号未绑定或代理已停用时返回 null
  async resolveForProfileKey(
    profileKey?: string,
  ): Promise<{ server: string; username?: string; password?: string } | null> {
    if (!profileKey) {
      return null;
    }
    const account = await this.accountRepository.findOne({
      where: { profile_key: profileKey },
    });
    if (!account?.proxy_id) {
      return null;
    }
    return this.resolveForPlaywright(account.proxy_id);
  }

  // 读取代理配置的并发上限：未配置或代理不存在时按 1 处理，保证同一出口不被并发抢占
  async getMaxConcurrency(proxyId?: string): Promise<number> {
    if (!proxyId) {
      return 1;
    }
    const proxy = await this.proxyRepository.findOne({ where: { id: proxyId } });
    return Math.max(1, proxy?.max_concurrency || 1);
  }

  // 把代理 URL 拆成 Playwright 需要的 server/username/password
  toPlaywrightProxy(
    proxyUrl: string,
  ): { server: string; username?: string; password?: string } | null {
    try {
      const url = new URL(proxyUrl);
      if (!url.hostname) {
        return null;
      }
      const port = url.port ? `:${url.port}` : '';
      const result: { server: string; username?: string; password?: string } = {
        server: `${url.protocol}//${url.hostname}${port}`,
      };
      if (url.username) {
        result.username = decodeURIComponent(url.username);
      }
      if (url.password) {
        result.password = decodeURIComponent(url.password);
      }
      return result;
    } catch (error) {
      this.logger.warn(`代理地址解析失败：${(error as Error).message}`);
      return null;
    }
  }

  // 代理详情
  private async getById(id: string): Promise<SentimentProxy> {
    const proxy = await this.proxyRepository.findOne({ where: { id } });
    if (!proxy) {
      throw new NotFoundException('代理不存在');
    }
    return proxy;
  }

  // 安全视图：永不返回明文地址
  private toSafeView(proxy: SentimentProxy): Record<string, any> {
    return {
      id: proxy.id,
      name: proxy.name,
      provider: proxy.provider,
      proxy_hint: proxy.proxy_hint,
      status: proxy.status,
      max_concurrency: proxy.max_concurrency,
      notes: proxy.notes,
      last_checked_at: proxy.last_checked_at,
      last_error: proxy.last_error,
      created_at: proxy.created_at,
      updated_at: proxy.updated_at,
    };
  }
}
