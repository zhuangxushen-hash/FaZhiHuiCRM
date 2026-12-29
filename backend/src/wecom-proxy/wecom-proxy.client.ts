import axios, { AxiosInstance } from 'axios';
import { ConfigService } from '@nestjs/config';
import { Injectable, Logger } from '@nestjs/common';

/**
 * QwProject（企微会话存档监控）通用代理客户端。
 *
 * <p>把法智汇 B 端新前端的请求转发到 QwProject 8866 的 {@code /api/proxy/**}，
 * 用 {@code X-Integration-Key} 做服务间鉴权（与文书模块共用同一把 key）。
 * 权限边界由法智汇侧控制；QwProject 侧以系统超管视角返回数据。</p>
 *
 * <p>环境变量：
 * - QWPROJECT_BASE_URL：默认 http://127.0.0.1:8866
 * - WEWORK_DOC_INTEGRATION_KEY：与 QwProject 的 wework.doc.integration-key 一致</p>
 */
@Injectable()
export class WecomProxyClient {
  private readonly http: AxiosInstance;
  private readonly key: string;
  private readonly logger = new Logger(WecomProxyClient.name);

  constructor(config: ConfigService) {
    const baseURL = config.get<string>('QWPROJECT_BASE_URL') || 'http://127.0.0.1:8866';
    this.key = config.get<string>('WEWORK_DOC_INTEGRATION_KEY') || '';
    this.http = axios.create({
      baseURL,
      timeout: 30000,
      proxy: false, // 服务间调用走内网/直连，禁用 HTTP_PROXY 避免 502
      headers: { 'Content-Type': 'application/json' },
    });
    if (!this.key) {
      this.logger.warn('未配置 WEWORK_DOC_INTEGRATION_KEY，企微代理接口将全部失败');
    }
  }

  /**
   * 透传 GET 请求到 QwProject 的 /api/proxy/**。
   * @param subPath 代理子路径，如 'archive/messages'
   * @param query 查询参数（原样透传）
   * @returns QwProject 的 {code,message,data} 信封
   */
  async get(subPath: string, query: Record<string, any>): Promise<any> {
    const res = await this.http.get(`/api/proxy/${subPath}`, {
      params: query,
      headers: { 'X-Integration-Key': this.key },
    });
    return res.data;
  }
}
