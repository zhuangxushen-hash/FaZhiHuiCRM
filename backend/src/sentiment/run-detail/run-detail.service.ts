import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SentimentRun } from '../entities/sentiment-run.entity';
import { SentimentRunLog } from '../entities/sentiment-run-log.entity';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { SentimentRunnerService } from '../crawler-scheduler/sentiment-runner.service';

/**
 * 运行中心
 * 提供运行列表、运行详情、日志增量拉取与停止操作，数据按组织隔离。
 */
@Injectable()
export class RunDetailService {
  constructor(
    @InjectRepository(SentimentRun)
    private readonly runRepository: Repository<SentimentRun>,
    @InjectRepository(SentimentRunLog)
    private readonly runLogRepository: Repository<SentimentRunLog>,
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    private readonly runnerService: SentimentRunnerService,
  ) {}

  // 是否为超管（超管可跨组织查看）
  private isSuperAdmin(user: any): boolean {
    return user?.role === 'super_admin';
  }

  // 运行列表，带任务名称
  async list(
    user: any,
    params: { task_id?: string; status?: string; page?: number; pageSize?: number } = {},
  ): Promise<{ items: any[]; total: number }> {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 20));
    const query = this.runRepository.createQueryBuilder('run');
    if (this.isSuperAdmin(user)) {
      if (params.task_id) {
        query.andWhere('run.task_id = :taskId', { taskId: params.task_id });
      }
    } else {
      query.andWhere('run.organization_id = :organizationId', {
        organizationId: user?.organization_id,
      });
      if (params.task_id) {
        query.andWhere('run.task_id = :taskId', { taskId: params.task_id });
      }
    }
    if (params.status) {
      query.andWhere('run.status = :status', { status: params.status });
    }
    query.orderBy('run.created_at', 'DESC');
    query.skip((page - 1) * pageSize).take(pageSize);
    const [rows, total] = await query.getManyAndCount();

    const taskIds = [...new Set(rows.map((item) => item.task_id))];
    const tasks = taskIds.length
      ? await this.taskRepository.findBy({ id: In(taskIds) })
      : ([] as SentimentTask[]);
    const taskNameMap = new Map(tasks.map((item) => [item.id, item.name]));
    return {
      items: rows.map((item) => ({
        ...item,
        task_name: taskNameMap.get(item.task_id) || '任务已删除',
      })),
      total,
    };
  }

  // 运行详情
  async detail(id: string, user: any): Promise<SentimentRun> {
    const run = await this.runRepository.findOne({ where: { id } });
    if (!run) {
      throw new NotFoundException('运行记录不存在');
    }
    if (!this.isSuperAdmin(user) && run.organization_id !== user?.organization_id) {
      throw new NotFoundException('运行记录不存在');
    }
    return run;
  }

  // 日志增量拉取：传入 after 只返回该时间之后的新日志
  async logs(id: string, user: any, after?: string): Promise<SentimentRunLog[]> {
    await this.detail(id, user);
    const query = this.runLogRepository.createQueryBuilder('log');
    query.andWhere('log.run_id = :runId', { runId: id });
    if (after) {
      const afterDate = new Date(after);
      if (!Number.isNaN(afterDate.getTime())) {
        query.andWhere('log.created_at > :after', { after: afterDate });
      }
    }
    query.orderBy('log.created_at', 'ASC');
    return query.getMany();
  }

  // 停止运行
  async stop(id: string, user: any) {
    const run = await this.detail(id, user);
    return this.runnerService.stop(run.id, run.organization_id);
  }
}
