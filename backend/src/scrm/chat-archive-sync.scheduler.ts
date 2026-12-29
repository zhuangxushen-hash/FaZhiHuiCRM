import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChatArchiveConfig } from './chat-archive-config.entity';
import { ChatArchiveSyncService } from './chat-archive-sync.service';

/**
 * 会话存档定时同步
 * 与旧项目一致：每分钟对每个启用的组织拉一次；同一组织上一轮未结束就跳过本轮，
 * 避免两路同时从同一个 seq 拉取造成重复或游标回退。
 */
@Injectable()
export class ChatArchiveSyncScheduler {
  private readonly logger = new Logger(ChatArchiveSyncScheduler.name);
  // 运行中的组织标记，用于防重入
  private readonly running = new Set<string>();

  constructor(
    @InjectRepository(ChatArchiveConfig)
    private readonly configRepository: Repository<ChatArchiveConfig>,
    private readonly syncService: ChatArchiveSyncService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    const configs = await this.configRepository.find({ where: { enabled: true } });
    for (const config of configs) {
      // 两种同步模式：配置了 QWProject 接口走时间增量，否则走原有 sync_url 拉取
      const useQwProject = !!config.qw_base_url;
      if (!useQwProject && !config.sync_url) {
        continue;
      }
      if (this.running.has(config.organization_id)) {
        continue;
      }
      this.running.add(config.organization_id);
      try {
        if (useQwProject) {
          const result = await this.syncService.syncFromQwProject(config.organization_id);
          if (result.created > 0) {
            this.logger.log(
              `组织 ${config.organization_id} 从 QWProject 同步新增 ${result.created} 条，跳过单聊 ${result.skipped_direct} 条`,
            );
          }
        } else {
          const result = await this.syncService.sync(config.organization_id);
          if (result.created > 0) {
            this.logger.log(
              `组织 ${config.organization_id} 同步新增 ${result.created} 条，游标 ${result.last_seq}`,
            );
          }
        }
      } catch (error) {
        this.logger.warn(
          `组织 ${config.organization_id} 同步失败：${(error as Error).message}`,
        );
      } finally {
        this.running.delete(config.organization_id);
      }
    }
  }
}
