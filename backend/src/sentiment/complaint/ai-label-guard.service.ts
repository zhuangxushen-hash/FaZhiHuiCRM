import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ComplaintDocumentService } from './complaint-document.service';

/**
 * 举报书 AI 标识守护
 * WPS 等办公软件打开文档时，可能自动写入「含 AI 生成」标识并保存，
 * 导致之后任何工具打开都能看到该标识。这里定时扫描投诉书目录，
 * 发现标识后立即清理，保证对外提交的文书始终干净。
 */
@Injectable()
export class AiLabelGuardService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiLabelGuardService.name);
  private timer: NodeJS.Timeout | null = null;
  // 记录各文件上次处理时的修改时间，文件未变动时跳过读取，全量守护也不会频繁读盘
  private readonly seen = new Map<string, number>();
  // 扫描间隔：15 秒
  private static readonly INTERVAL_MS = 15 * 1000;

  constructor(private readonly complaintDocumentService: ComplaintDocumentService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.scanAndClean();
    }, AiLabelGuardService.INTERVAL_MS);
    this.logger.log('举报书 AI 标识守护已启动');
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // 扫描投诉书目录，清理被办公软件重新写入的标识
  private async scanAndClean(): Promise<void> {
    const root = path.join(process.cwd(), 'storage', 'complaints');
    if (!fs.existsSync(root)) {
      return;
    }
    for (const file of this.listDocx(root)) {      try {
        const stat = fs.statSync(file);
        // 文件自上次处理以来没有变动，直接跳过
        if (this.seen.get(file) === stat.mtimeMs) {
          continue;
        }
        const buffer = fs.readFileSync(file);
        // 无标识时 stripAiLabel 原样返回同一引用，有标识时返回新 Buffer
        const cleaned = await this.complaintDocumentService.stripAiLabel(buffer);
        if (cleaned === buffer) {
          this.seen.set(file, stat.mtimeMs);
          continue;
        }
        // 先写临时文件再替换，避免写入过程中被其他程序读到半截文件
        const temp = `${file}.tmp`;
        fs.writeFileSync(temp, cleaned);
        fs.renameSync(temp, file);
        this.seen.set(file, fs.statSync(file).mtimeMs);
        this.logger.warn(`已清理文档中的「含 AI 生成」标识：${path.basename(file)}`);
      } catch (error) {
        this.logger.warn(`清理文档标识失败：${file} ${(error as Error).message}`);
      }
    }
  }

  // 递归列出目录下的 docx 文件
  private listDocx(dir: string): string[] {
    const result: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        result.push(...this.listDocx(full));
      } else if (entry.name.toLowerCase().endsWith('.docx')) {
        result.push(full);
      }
    }
    return result;
  }
}
