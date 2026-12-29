import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { Organization } from '../../user/organization.entity';
import { SentimentRunnerService } from '../crawler-scheduler/sentiment-runner.service';
import { SentimentSchedulerService } from '../crawler-scheduler/sentiment-scheduler.service';
import { SENTIMENT_PLATFORMS } from '../sentiment.constants';

// 任务入参
export interface TaskPayload {
  name?: string;
  law_firm_name?: string;
  aliases?: string[];
  keywords?: string[];
  exclude_words?: string[];
  platforms?: string[];
  crawl_days?: number;
  max_pages?: number;
  max_items?: number;
  // 搜索排序：0=综合，2=最新发布
  search_sort?: number;
  collect_comments?: boolean;
  // 仅保留命中关键词的内容
  strict_match?: boolean;
  // 是否识别封面文字
  cover_ocr?: boolean;
  account_id?: string;
  // 指定采集代理ID，为空表示直连
  proxy_id?: string;
  // 指定 AI 接入ID，为空表示用组织默认接入
  ai_setting_id?: string;
  // 指定邮件模板ID，为空表示用组织启用模板
  mail_template_id?: string;
  cron?: string;
  enabled?: boolean;
  organization_id?: string;
}

/**
 * 舆情监控任务服务
 * 数据按组织隔离：非超管只能操作自己组织的任务，超管可跨组织查看与维护。
 */
@Injectable()
export class MonitorTaskService {
  constructor(
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
    private readonly runnerService: SentimentRunnerService,
    private readonly schedulerService: SentimentSchedulerService,
  ) {}

  // 是否正确跨越组织访问
  private isSuperAdmin(user: any): boolean {
    return user?.role === 'super_admin';
  }

  // 校验组织访问权限
  private assertOrgAccess(task: SentimentTask, user: any): void {
    if (this.isSuperAdmin(user)) {
      return;
    }
    if (task.organization_id !== user?.organization_id) {
      throw new ForbiddenException('无权访问该舆情任务');
    }
  }

  // 任务列表
  async list(
    user: any,
    params: { keyword?: string; enabled?: string; organization_id?: string } = {},
  ): Promise<SentimentTask[]> {
    const query = this.taskRepository.createQueryBuilder('task');
    if (this.isSuperAdmin(user)) {
      if (params.organization_id) {
        query.andWhere('task.organization_id = :organizationId', {
          organizationId: params.organization_id,
        });
      }
    } else {
      query.andWhere('task.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
    }
    if (params.keyword) {
      query.andWhere('task.name LIKE :keyword', { keyword: `%${params.keyword}%` });
    }
    if (params.enabled === 'true' || params.enabled === 'false') {
      query.andWhere('task.enabled = :enabled', { enabled: params.enabled === 'true' });
    }
    query.orderBy('task.updated_at', 'DESC');
    return query.getMany();
  }

  // 任务详情
  async getById(id: string, user: any): Promise<SentimentTask> {
    const task = await this.taskRepository.findOne({ where: { id } });
    if (!task) {
      throw new NotFoundException('舆情任务不存在');
    }
    this.assertOrgAccess(task, user);
    return task;
  }

  // 新建任务
  async create(user: any, payload: TaskPayload): Promise<SentimentTask> {
    const keywords = (payload.keywords || []).filter((item) => item && item.trim());
    if (keywords.length === 0) {
      throw new BadRequestException('请至少填写一个搜索关键词');
    }
    const platforms = (payload.platforms || []).filter((item) => item);
    if (platforms.length === 0) {
      throw new BadRequestException('请选择采集平台');
    }
    const unsupported = platforms.filter(
      (item) => !SENTIMENT_PLATFORMS.includes(item as (typeof SENTIMENT_PLATFORMS)[number]),
    );
    if (unsupported.length > 0) {
      throw new BadRequestException(`暂不支持的平台：${unsupported.join('、')}`);
    }
    const organizationId = this.isSuperAdmin(user)
      ? payload.organization_id || user?.organization_id
      : user?.organization_id;
    if (!organizationId) {
      throw new BadRequestException('无法确定任务所属组织');
    }

    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
    });
    const lawFirmName = payload.law_firm_name || organization?.name || '';
    if (!lawFirmName) {
      throw new BadRequestException('请填写律所名称');
    }

    const task = this.taskRepository.create({
      organization_id: organizationId,
      name: payload.name || `${lawFirmName} ${keywords[0]}`,
      law_firm_name: lawFirmName,
      aliases: (payload.aliases || []).filter((item) => item && item.trim()),
      keywords,
      exclude_words: (payload.exclude_words || []).filter((item) => item && item.trim()),
      platforms,
      crawl_days: payload.crawl_days ?? 7,
      max_pages: payload.max_pages ?? 10,
      max_items: payload.max_items ?? 200,
      collect_comments: payload.collect_comments ?? false,
      search_sort: payload.search_sort ?? 2,
      strict_match: payload.strict_match ?? false,
      cover_ocr: payload.cover_ocr ?? true,
      account_id: payload.account_id || null,
      proxy_id: payload.proxy_id || null,
      ai_setting_id: payload.ai_setting_id || null,
      mail_template_id: payload.mail_template_id || null,
      cron: payload.cron || null,
      enabled: payload.enabled !== false,
      created_by: user?.id,
    });
    const saved = await this.taskRepository.save(task);
    await this.schedulerService.refreshTask(saved);
    return saved;
  }

  // 修改任务
  async update(id: string, user: any, payload: TaskPayload): Promise<SentimentTask> {
    const task = await this.getById(id, user);
    if (payload.keywords !== undefined) {
      const keywords = payload.keywords.filter((item) => item && item.trim());
      if (keywords.length === 0) {
        throw new BadRequestException('请至少填写一个搜索关键词');
      }
      task.keywords = keywords;
    }
    if (payload.platforms !== undefined) {
      if (payload.platforms.length === 0) {
        throw new BadRequestException('请选择采集平台');
      }
      task.platforms = payload.platforms;
    }
    if (payload.name !== undefined) {
      task.name = payload.name;
    }
    if (payload.law_firm_name !== undefined) {
      task.law_firm_name = payload.law_firm_name;
    }
    if (payload.aliases !== undefined) {
      task.aliases = payload.aliases.filter((item) => item && item.trim());
    }
    if (payload.exclude_words !== undefined) {
      task.exclude_words = payload.exclude_words.filter((item) => item && item.trim());
    }
    if (payload.crawl_days !== undefined) {
      task.crawl_days = payload.crawl_days;
    }
    if (payload.max_pages !== undefined) {
      task.max_pages = payload.max_pages;
    }
    if (payload.max_items !== undefined) {
      task.max_items = payload.max_items;
    }
    if (payload.collect_comments !== undefined) {
      task.collect_comments = payload.collect_comments;
    }
    if (payload.search_sort !== undefined) {
      task.search_sort = payload.search_sort;
    }
    if (payload.strict_match !== undefined) {
      task.strict_match = payload.strict_match;
    }
    if (payload.cover_ocr !== undefined) {
      task.cover_ocr = payload.cover_ocr;
    }
    if (payload.account_id !== undefined) {
      task.account_id = payload.account_id || null;
    }
    if (payload.proxy_id !== undefined) {
      task.proxy_id = payload.proxy_id || null;
    }
    if (payload.ai_setting_id !== undefined) {
      task.ai_setting_id = payload.ai_setting_id || null;
    }
    if (payload.mail_template_id !== undefined) {
      task.mail_template_id = payload.mail_template_id || null;
    }
    if (payload.cron !== undefined) {
      task.cron = payload.cron || null;
    }
    if (payload.enabled !== undefined) {
      task.enabled = payload.enabled;
    }
    const saved = await this.taskRepository.save(task);
    await this.schedulerService.refreshTask(saved);
    return saved;
  }

  // 删除任务（历史运行与采集内容保留）
  async remove(id: string, user: any): Promise<void> {
    const task = await this.getById(id, user);
    this.schedulerService.removeTask(task.id);
    await this.taskRepository.delete(id);
  }

  // 立即运行
  async runNow(id: string, user: any) {
    const task = await this.getById(id, user);
    const run = await this.runnerService.start(task, 'manual');
    await this.taskRepository.update(task.id, { last_run_at: new Date() });
    return run;
  }
}
