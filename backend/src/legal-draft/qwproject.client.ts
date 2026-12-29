import { Injectable, Logger, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';

/**
 * QwProject 服务间客户端。
 *
 * <p>业务数据在 QwProject（业务员侧），法智汇只做律师审核界面，
 * 所有读写都通过 `/api/integration/doc/**` 转发，凭据走 `X-Integration-Key`。</p>
 *
 * <p>环境变量：`QWPROJECT_BASE_URL`（默认 http://127.0.0.1:8866）、
 * `WEWORK_DOC_INTEGRATION_KEY`（必填，与 QwProject 侧一致）。</p>
 */
@Injectable()
export class QwProjectClient {
  private readonly logger = new Logger(QwProjectClient.name);
  private readonly http: AxiosInstance;
  private readonly key: string;

  constructor(config: ConfigService) {
    const baseURL = config.get<string>('QWPROJECT_BASE_URL') || 'http://127.0.0.1:8866';
    this.key = config.get<string>('WEWORK_DOC_INTEGRATION_KEY') || '';
    this.http = axios.create({
      baseURL,
      timeout: 20000,
      // 必须关闭代理：服务间是内网/直连调用，若走 HTTP_PROXY 会被拦成 502
      proxy: false,
      headers: { 'Content-Type': 'application/json' },
    });
    if (!this.key) {
      this.logger.warn('未配置 WEWORK_DOC_INTEGRATION_KEY，文书相关接口将全部失败');
    }
  }

  private get authHeaders() {
    return { 'X-Integration-Key': this.key };
  }

  /** 统一处理 QwProject 的 {code,message} 约定。 */
  private unwrap<T = any>(data: any): T {
    if (data && typeof data === 'object' && 'code' in data && data.code !== 0) {
      throw new BadRequestException(data.message || 'QwProject 返回失败');
    }
    return data as T;
  }

  private async request<T = any>(fn: () => Promise<any>): Promise<T> {
    try {
      const res = await fn();
      return this.unwrap<T>(res.data);
    } catch (e: any) {
      if (e instanceof BadRequestException) {
        throw e;
      }
      const status = e?.response?.status;
      const msg = e?.response?.data?.message || e?.message;
      this.logger.error(`调用 QwProject 失败 status=${status} msg=${msg}`);
      if (status === 401) {
        throw new ServiceUnavailableException('QwProject 集成凭据无效，请联系管理员');
      }
      throw new ServiceUnavailableException(`QwProject 不可用：${msg || '连接失败'}`);
    }
  }

  tenants() {
    return this.request(() => this.http.get('/api/integration/doc/tenants', { headers: this.authHeaders }));
  }

  pending(corpid: string, status?: string) {
    return this.request(() =>
      this.http.get('/api/integration/doc/pending', {
        headers: this.authHeaders,
        params: { corpid, status },
      }),
    );
  }

  detail(id: string | number) {
    return this.request(() => this.http.get(`/api/integration/doc/${id}`, { headers: this.authHeaders }));
  }

  saveDraft(id: string | number, content: string, operator: string) {
    return this.request(() =>
      this.http.put(
        `/api/integration/doc/${id}/draft`,
        { content, operator },
        { headers: this.authHeaders },
      ),
    );
  }

  approve(id: string | number, operator: string) {
    return this.request(() =>
      this.http.post(`/api/integration/doc/${id}/approve`, { operator }, { headers: this.authHeaders }),
    );
  }

  reject(id: string | number, reason: string, operator: string) {
    return this.request(() =>
      this.http.post(
        `/api/integration/doc/${id}/reject`,
        { reason, operator },
        { headers: this.authHeaders },
      ),
    );
  }

  /** PDF 二进制流（用于归档或前端下载）。 */
  async pdf(id: string | number, operator: string): Promise<{ buffer: Buffer; filename: string }> {
    try {
      const res = await this.http.get(`/api/integration/doc/${id}/pdf`, {
        headers: this.authHeaders,
        params: { operator },
        responseType: 'arraybuffer',
      });
      const disposition = String(res.headers['content-disposition'] || '');
      const m = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const filename = m ? decodeURIComponent(m[1]) : `doc-${id}.pdf`;
      return { buffer: Buffer.from(res.data), filename };
    } catch (e: any) {
      this.logger.error(`取 PDF 失败 id=${id} msg=${e?.message}`);
      throw new BadRequestException('PDF 不存在或案件未通过审核');
    }
  }
}
