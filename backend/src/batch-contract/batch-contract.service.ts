import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { FadadaService } from '../fadada/fadada.service';
import { ClientProfileService } from '../client/client-profile.service';
import { SignTemplate } from '../fadada/sign-template.entity';
import { SignTemplateField } from '../fadada/sign-template-field.entity';
import { SigningCompliance, SigningStatus } from '../compliance/signing-compliance.entity';
import { UserRole } from '../types';
import {
  BatchContractJob,
  BatchContractJobStatus,
} from './batch-job.entity';
import {
  BatchContractItem,
  BatchContractItemStatus,
} from './batch-item.entity';

/** 表头别名（用于识别固定列，大小写/空格不敏感） */
const NAME_ALIASES = ['姓名', '客户姓名', '名称', 'name'];
const PHONE_ALIASES = ['手机号', '手机', '电话', '联系电话', 'phone', 'mobile'];
const TEMPLATE_ALIASES = ['模板id', '模板编号', 'templateid', 'template_id', 'templateid', '模板'];
const REMARK_ALIASES = ['备注', 'remark', '备注说明'];
const SPECIAL_ALIASES = new Set<string>([
  ...NAME_ALIASES,
  ...PHONE_ALIASES,
  ...TEMPLATE_ALIASES,
  ...REMARK_ALIASES,
].map(normalize));

const PHONE_REGEX = /^1\d{10}$/;
/** 法大大有 QPS 限制，逐行串行易超时，这里限制并发数 */
const CONCURRENCY = 5;

function normalize(s: string): string {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '');
}

function cellToString(v: any): string {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v.text === 'string') return v.text;
    if ('result' in v) return String(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => t.text || '').join('');
    return JSON.stringify(v);
  }
  return String(v);
}

function statusText(status: BatchContractItemStatus): string {
  switch (status) {
    case BatchContractItemStatus.SUCCESS:
      return '成功';
    case BatchContractItemStatus.SKIPPED:
      return '跳过(重复)';
    case BatchContractItemStatus.FAILED:
      return '失败';
    default:
      return '待处理';
  }
}

/** 简易并发池：限制同时进行的异步任务数量 */
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
}

@Injectable()
export class BatchContractService {
  private readonly logger = new Logger(BatchContractService.name);

  constructor(
    @InjectRepository(BatchContractJob)
    private jobRepo: Repository<BatchContractJob>,
    @InjectRepository(BatchContractItem)
    private itemRepo: Repository<BatchContractItem>,
    @InjectRepository(SignTemplate)
    private templateRepo: Repository<SignTemplate>,
    @InjectRepository(SignTemplateField)
    private fieldRepo: Repository<SignTemplateField>,
    @InjectRepository(SigningCompliance)
    private signingRepo: Repository<SigningCompliance>,
    private fadadaService: FadadaService,
    private clientProfileService: ClientProfileService,
  ) {}

  /**
   * 上传 Excel 发起批量发合同。整批锁定在一个组织（团队）下：
   * 超管可指定 organizationId，其余角色固定为自身组织。
   * 解析后立即返回批次号，后续处理异步进行（前端轮询进度）。
   */
  async upload(
    file: { buffer: Buffer; originalname?: string },
    user: any,
    organizationId?: string,
  ): Promise<BatchContractJob> {
    const isSuper = user?.role === UserRole.SUPER_ADMIN;
    const orgId = isSuper ? organizationId : user?.organization_id;
    if (!orgId) {
      throw new BadRequestException('无法确定批次归属组织（团队），超管请指定 organizationId');
    }

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as any);
    const ws = wb.worksheets.find((w) => w.rowCount > 1) || wb.worksheets[0];
    if (!ws) throw new BadRequestException('Excel 无工作表数据');

    // 解析表头
    const headerRow = ws.getRow(1);
    const headers: { original: string; normalized: string; col: number }[] = [];
    headerRow.eachCell((cell, col) => {
      const original = String(cell.value ?? '').trim();
      if (original) headers.push({ original, normalized: normalize(original), col });
    });
    if (headers.length === 0) throw new BadRequestException('Excel 表头为空');

    const byNorm = new Map(headers.map((h) => [h.normalized, h]));
    const pick = (aliases: string[]): { original: string; normalized: string; col: number } | undefined =>
      aliases.map(normalize).map((n) => byNorm.get(n)).find(Boolean);

    const nameCol = pick(NAME_ALIASES);
    const phoneCol = pick(PHONE_ALIASES);
    const tplCol = pick(TEMPLATE_ALIASES);
    if (!phoneCol) throw new BadRequestException('Excel 缺少「手机号」列');
    if (!tplCol) throw new BadRequestException('Excel 缺少「模板ID」列（每行指定使用的签署模板）');

    const columns = headers.map((h) => h.original);

    // 建批次
    const job = this.jobRepo.create({
      fileName: file.originalname || 'batch.xlsx',
      uploaderId: user?.id,
      organizationId: orgId,
      status: BatchContractJobStatus.PROCESSING,
      total: 0,
      columns: JSON.stringify(columns),
    });
    await this.jobRepo.save(job);

    // 解析数据行
    const items: BatchContractItem[] = [];
    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Record<string, any> = {};
      let allEmpty = true;
      for (const h of headers) {
        const val = row.getCell(h.col).value;
        const s = cellToString(val);
        cells[h.original] = s;
        if (s) allEmpty = false;
      }
      if (allEmpty) continue; // 跳过整行空白

      items.push(
        this.itemRepo.create({
          jobId: job.id,
          rowIndex: r,
          name: cells[nameCol.original] || '',
          phone: cells[phoneCol.original] || '',
          templateId: cells[tplCol.original] || '',
          status: BatchContractItemStatus.QUEUED,
          rawData: JSON.stringify(cells),
        }),
      );
    }

    if (items.length === 0) {
      job.status = BatchContractJobStatus.DONE;
      job.total = 0;
      await this.jobRepo.save(job);
      return job;
    }

    job.total = items.length;
    await this.jobRepo.save(job);
    await this.itemRepo.save(items);

    // 异步处理，不阻塞上传响应
    void this.run(job.id, orgId, user).catch((e) =>
      this.logger.error(`批量发合同批次 ${job.id} 处理异常: ${(e as Error)?.message || e}`),
    );

    return job;
  }

  /** 异步执行批次：逐行校验/建档/去重/发起签署，并实时更新进度 */
  private async run(jobId: string, orgId: string, user: any): Promise<void> {
    const job = await this.jobRepo.findOne({ where: { id: jobId } });
    if (!job) return;

    const items = await this.itemRepo.find({
      where: { jobId, status: BatchContractItemStatus.QUEUED },
      order: { rowIndex: 'ASC' },
    });

    let processed = 0;
    let success = 0;
    let failed = 0;
    let skipped = 0;

    await mapWithConcurrency(items, CONCURRENCY, async (item) => {
      const updated = await this.processRow(item, orgId, user);
      if (updated.status === BatchContractItemStatus.SUCCESS) success++;
      else if (updated.status === BatchContractItemStatus.SKIPPED) skipped++;
      else failed++;
      processed++;

      await this.itemRepo.save(updated);
      job.processed = processed;
      job.success = success;
      job.failed = failed;
      job.skipped = skipped;
      await this.jobRepo.save(job);
    });

    job.status = BatchContractJobStatus.DONE;
    job.finishedAt = new Date();
    await this.jobRepo.save(job);
    this.logger.log(`批量发合同批次 ${jobId} 完成：成功=${success} 跳过=${skipped} 失败=${failed}`);
  }

  /** 处理单行：返回更新后的 item（含 clientId/signingId/状态/原因） */
  private async processRow(
    item: BatchContractItem,
    orgId: string,
    user: any,
  ): Promise<BatchContractItem> {
    try {
      const phone = (item.phone || '').trim();
      if (!PHONE_REGEX.test(phone)) {
        item.status = BatchContractItemStatus.FAILED;
        item.message = `手机号格式不正确：${phone || '(空)'}`;
        return item;
      }

      const tplId = (item.templateId || '').trim();
      if (!tplId) {
        item.status = BatchContractItemStatus.FAILED;
        item.message = '模板ID为空';
        return item;
      }

      const tpl = await this.templateRepo.findOne({ where: { sign_template_id: tplId } });
      if (!tpl) {
        item.status = BatchContractItemStatus.FAILED;
        item.message = `模板不存在：${tplId}`;
        return item;
      }
      if (tpl.organization_id !== orgId) {
        item.status = BatchContractItemStatus.FAILED;
        item.message = '模板不属于本批次组织（团队）';
        return item;
      }
      if (!tpl.enabled) {
        item.status = BatchContractItemStatus.FAILED;
        item.message = '模板未启用';
        return item;
      }

      // 查/建客户档案（按 phone+org 复用；组织须已完成法大大授权）
      const client = await this.clientProfileService.create(
        { phone, name: (item.name || '').trim(), organization_id: orgId },
        { organizationId: orgId, role: user?.role },
      );
      item.clientId = client.id;

      // 去重：同客户 + 同模板已有待签合同 → 跳过
      const dup = await this.signingRepo.findOne({
        where: {
          client_id: client.id,
          contract_template_id: tplId,
          status: In([SigningStatus.PENDING, SigningStatus.REVIEWING]),
        },
      });
      if (dup) {
        item.status = BatchContractItemStatus.SKIPPED;
        item.message = '重复-已存在同模板待签合同';
        return item;
      }

      // 预填字段映射：Excel 其余列按 field_name 匹配该模板控件
      const cells = item.rawData ? JSON.parse(item.rawData) : {};
      const fields = await this.fieldRepo.find({ where: { template_id: tpl.id } });
      const fieldByName = new Map<string, SignTemplateField>();
      for (const f of fields) {
        const k = normalize(f.field_name || '');
        if (k) fieldByName.set(k, f);
      }
      const fillValues: Array<{ fieldId?: string; fieldName?: string; fieldValue: string }> = [];
      for (const [header, val] of Object.entries(cells)) {
        if (SPECIAL_ALIASES.has(normalize(header))) continue;
        const v = cellToString(val);
        if (!v) continue;
        const f = fieldByName.get(normalize(header));
        if (f) fillValues.push({ fieldId: f.field_id, fieldName: f.field_name, fieldValue: v });
      }

      const res: any = await this.fadadaService.launchSignFromClient({
        clientId: client.id,
        lawyerId: user?.id,
        organizationId: orgId,
        subject: (item.name || '').trim() || tpl.name,
        signTemplateId: tpl.sign_template_id,
        signTemplateLocalId: tpl.id,
        subjectType: 'person',
        client: { clientUserId: phone, userName: (item.name || '').trim() || '', mobile: phone },
        fillValues: fillValues.length ? fillValues : undefined,
      });

      item.status = BatchContractItemStatus.SUCCESS;
      item.signingId = res?.signingId;
      item.signUrl = res?.signUrl;
      item.message = '';
      return item;
    } catch (e) {
      item.status = BatchContractItemStatus.FAILED;
      item.message = (e as Error)?.message || '处理失败';
      return item;
    }
  }

  /** 批次列表（超管看全部，其余看本组织） */
  async list(user: any): Promise<BatchContractJob[]> {
    const qb = this.jobRepo.createQueryBuilder('j');
    if (user?.role !== UserRole.SUPER_ADMIN) {
      qb.where('j.organization_id = :org', { org: user?.organization_id });
    }
    return qb.orderBy('j.createdAt', 'DESC').getMany();
  }

  /** 批次详情 + 每行结果 */
  async getJob(id: string, user: any): Promise<{ job: BatchContractJob; items: BatchContractItem[] }> {
    const job = await this.jobRepo.findOne({ where: { id } });
    if (!job) throw new NotFoundException('批次不存在');
    if (user?.role !== UserRole.SUPER_ADMIN && job.organizationId !== user?.organization_id) {
      throw new NotFoundException('批次不存在');
    }
    const items = await this.itemRepo.find({ where: { jobId: id }, order: { rowIndex: 'ASC' } });
    return { job, items };
  }

  /** 导出结果 Excel：原表列 + 状态 + 签署链接/失败原因 */
  async export(id: string, user: any): Promise<Buffer> {
    const { job, items } = await this.getJob(id, user);
    const baseCols: string[] = job.columns ? JSON.parse(job.columns) : ['姓名', '手机号', '模板ID'];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('结果');
    ws.addRow([...baseCols, '状态', '签署链接/失败原因']);
    for (const it of items) {
      const cells = it.rawData ? JSON.parse(it.rawData) : {};
      const row = baseCols.map((c) => cells[c] ?? '');
      row.push(statusText(it.status), it.status === BatchContractItemStatus.SUCCESS ? it.signUrl || '' : it.message || '');
      ws.addRow(row);
    }
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  /** 下载样例模板 */
  async sample(): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('批量发合同样例');
    ws.addRow(['姓名', '手机号', '模板ID', '备注']);
    ws.addRow(['张三', '13800138000', '1787714911360690', '其余列填合同字段，列名需与模板控件名称一致']);
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }
}
