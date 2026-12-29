import { Injectable } from '@nestjs/common';
import {
  CrawlerProvider,
  ProviderDeclaration,
} from './crawler-provider.interface';

/**
 * 采集引擎注册表
 * 各 Provider 在模块初始化时注册自己；任务层只按 provider_id 取实例，不感知具体实现。
 */
@Injectable()
export class ProviderRegistry {
  private readonly providers = new Map<string, CrawlerProvider>();

  // 注册采集引擎，重复注册同一 id 直接报错，避免静默覆盖
  register(provider: CrawlerProvider): void {
    const id = provider.declaration.id;
    if (this.providers.has(id)) {
      throw new Error(`采集引擎 ${id} 重复注册`);
    }
    this.providers.set(id, provider);
  }

  // 按 id 获取引擎
  get(id: string): CrawlerProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`采集引擎 ${id} 未注册`);
    }
    return provider;
  }

  // 列出全部引擎声明，供前端渲染可选引擎
  list(): ProviderDeclaration[] {
    return [...this.providers.values()].map((item) => item.declaration);
  }

  // 按平台查找可用引擎
  findForPlatform(platform: string): CrawlerProvider[] {
    return [...this.providers.values()].filter((item) =>
      item.declaration.supportedPlatforms.includes(platform),
    );
  }
}
