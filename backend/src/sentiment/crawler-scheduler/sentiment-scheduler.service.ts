import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { SentimentTask } from '../entities/sentiment-task.entity';
import { SentimentRunnerService } from './sentiment-runner.service';

/**
 * 舆情采集调度
 * 每个启用的任务按自己的 cron 表达式注册一个定时任务，键名为 sentiment-task-{id}。
 * 任务新增/修改/删除时实时刷新调度，服务重启后按库中配置重建。
 */
@Injectable()
export class SentimentSchedulerService implements OnModuleInit {
  private readonly logger = new Logger(SentimentSchedulerService.name);
  private static readonly PREFIX = 'sentiment-task-';

  constructor(
    @InjectRepository(SentimentTask)
    private readonly taskRepository: Repository<SentimentTask>,
    private readonly runnerService: SentimentRunnerService,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  // 服务启动后根据库中任务重建调度
  async onModuleInit(): Promise<void> {
    const tasks = await this.taskRepository.find({ where: { enabled: true } });
    for (const task of tasks) {
      await this.refreshTask(task);
    }
    this.logger.log(`舆情调度已加载 ${tasks.filter((item) => item.cron).length} 个定时任务`);
  }

  // 刷新单个任务的调度
  async refreshTask(task: SentimentTask): Promise<void> {
    this.removeTask(task.id);
    if (!task.enabled || !task.cron) {
      return;
    }
    const key = `${SentimentSchedulerService.PREFIX}${task.id}`;
    let job: CronJob;
    try {
      job = new CronJob(task.cron, () => {
        void this.execute(task.id);
      });
    } catch (error) {
      this.logger.error(`任务 ${task.id} 的定时表达式无效：${(error as Error).message}`);
      return;
    }
    this.schedulerRegistry.addCronJob(key, job as any);
    job.start();
  }

  // 移除任务的调度
  removeTask(taskId: string): void {
    const key = `${SentimentSchedulerService.PREFIX}${taskId}`;
    try {
      const job = this.schedulerRegistry.getCronJob(key);
      if (job) {
        void job.stop();
        this.schedulerRegistry.deleteCronJob(key);
      }
    } catch {
      // 未注册过该任务的调度时无需处理
    }
  }

  // 定时触发运行
  private async execute(taskId: string): Promise<void> {
    const task = await this.taskRepository.findOne({ where: { id: taskId } });
    if (!task || !task.enabled) {
      return;
    }
    try {
      const run = await this.runnerService.start(task, 'scheduled');
      await this.taskRepository.update(task.id, { last_run_at: new Date() });
      this.logger.log(`定时任务已触发：${task.name}，运行ID ${run.id}`);
    } catch (error) {
      this.logger.warn(`定时任务触发失败：${task.name}，${(error as Error).message}`);
    }
  }
}
