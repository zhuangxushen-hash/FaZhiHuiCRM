import * as ExcelJS from 'exceljs';
import { SENTIMENT_DISCLAIMER } from '../sentiment.constants';

/**
 * 舆情报告导出
 * Excel / Markdown / HTML 三种格式共用同一份 summary_json，保证多渠道内容一致。
 * 统一由后端产出，前端只负责下载，避免各端文案漂移。
 */

// 导出所需的报告字段
export interface ReportExportSource {
  title: string;
  period_start: Date | string;
  period_end: Date | string;
  summary_json: Record<string, any>;
}

// 报告五段结构
export interface ReportSummary {
  overview: {
    total: number;
    newCount: number;
    negativeCount: number;
    midHighRiskCount: number;
    taskCount: number;
    platformDistribution: Array<{ key: string; label: string; count: number }>;
  };
  riskItems: Array<{
    contentId: string;
    platform: string;
    platformLabel: string;
    publishTime: string;
    title: string;
    author: string;
    url: string;
    verdictLabel: string;
    riskLevel: string;
    riskLabel: string;
  }>;
  clusters: {
    duplicates: Array<{
      type: string;
      key: string;
      platform: string;
      platformLabel: string;
      count: number;
      title: string;
      url: string;
    }>;
    authors: Array<{
      author: string;
      platforms: string;
      count: number;
      firstTime: string;
      lastTime: string;
    }>;
  };
  aiSummary: string;
  disclaimer: string;
}

// 时间统一按 YYYY-MM-DD HH:mm 展示
export function formatDateTimeText(value: Date | string | null | undefined): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

// 统计区间文案
function periodText(report: ReportExportSource): string {
  return `${formatDateTimeText(report.period_start)} 至 ${formatDateTimeText(report.period_end)}`;
}

// 取五段结构，缺字段时给出空结构，保证导出不会抛错
function readSummary(report: ReportExportSource): ReportSummary {
  const summary = (report.summary_json || {}) as Partial<ReportSummary>;
  return {
    overview: {
      total: summary.overview?.total ?? 0,
      newCount: summary.overview?.newCount ?? 0,
      negativeCount: summary.overview?.negativeCount ?? 0,
      midHighRiskCount: summary.overview?.midHighRiskCount ?? 0,
      taskCount: summary.overview?.taskCount ?? 0,
      platformDistribution: summary.overview?.platformDistribution || [],
    },
    riskItems: summary.riskItems || [],
    clusters: {
      duplicates: summary.clusters?.duplicates || [],
      authors: summary.clusters?.authors || [],
    },
    aiSummary: summary.aiSummary || '',
    disclaimer: summary.disclaimer || SENTIMENT_DISCLAIMER,
  };
}

// 表头样式：浅灰底 + 加粗 + 细边框
function applyHeaderStyle(row: ExcelJS.Row): void {
  row.font = { bold: true, size: 11, color: { argb: 'FF303030' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
  row.alignment = { vertical: 'middle' };
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
      left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
      bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
      right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    };
  });
}

// 正文单元格加细边框与自动换行
function applyBodyStyle(sheet: ExcelJS.Worksheet, fromRow: number): void {
  for (let index = fromRow; index <= sheet.rowCount; index += 1) {
    const row = sheet.getRow(index);
    row.alignment = { vertical: 'top', wrapText: true };
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
      };
    });
  }
}

/**
 * 导出 Excel
 * 三个工作表：概览 / 中高风险管理 / 重复与聚集
 */
export async function toExcelBuffer(report: ReportExportSource): Promise<Buffer> {
  const summary = readSummary(report);
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();

  // 概览：指标 - 数值两列
  const overviewSheet = workbook.addWorksheet('概览');
  overviewSheet.columns = [
    { header: '指标', key: 'name', width: 26 },
    { header: '数值', key: 'value', width: 78 },
  ];
  applyHeaderStyle(overviewSheet.getRow(1));
  const platformText = summary.overview.platformDistribution.length
    ? summary.overview.platformDistribution
        .map((item) => `${item.label} ${item.count} 条`)
        .join('；')
    : '无';
  const overviewRows: Array<[string, string | number]> = [
    ['报告标题', report.title],
    ['统计区间', periodText(report)],
    ['采集内容总数', summary.overview.total],
    ['本期新增入库', summary.overview.newCount],
    ['疑似负面数', summary.overview.negativeCount],
    ['中高风险数', summary.overview.midHighRiskCount],
    ['涉及任务数', summary.overview.taskCount],
    ['平台分布', platformText],
    ['AI 研判摘要', summary.aiSummary],
    ['合规声明', summary.disclaimer],
  ];
  overviewRows.forEach(([name, value]) => {
    overviewSheet.addRow({ name, value });
  });
  applyBodyStyle(overviewSheet, 2);

  // 中高风险管理明细
  const riskSheet = workbook.addWorksheet('中高风险管理');
  riskSheet.columns = [
    { header: '序号', key: 'index', width: 8 },
    { header: '平台', key: 'platform', width: 12 },
    { header: '发布时间', key: 'publishTime', width: 20 },
    { header: '标题', key: 'title', width: 46 },
    { header: '作者', key: 'author', width: 18 },
    { header: 'AI 结论', key: 'verdict', width: 14 },
    { header: '风险等级', key: 'risk', width: 12 },
    { header: '原文链接', key: 'url', width: 52 },
  ];
  applyHeaderStyle(riskSheet.getRow(1));
  summary.riskItems.forEach((item, index) => {
    riskSheet.addRow({
      index: index + 1,
      platform: item.platformLabel,
      publishTime: item.publishTime,
      title: item.title || '（无标题）',
      author: item.author || '-',
      verdict: item.verdictLabel,
      risk: item.riskLabel,
      url: item.url || '-',
    });
  });
  if (summary.riskItems.length === 0) {
    riskSheet.addRow({ index: '-', platform: '-', publishTime: '-', title: '本期无中高风险内容', author: '-', verdict: '-', risk: '-', url: '-' });
  }
  applyBodyStyle(riskSheet, 2);

  // 重复与聚集
  const clusterSheet = workbook.addWorksheet('重复与聚集');
  clusterSheet.columns = [
    { header: '类型', key: 'type', width: 16 },
    { header: '识别标识', key: 'key', width: 34 },
    { header: '平台', key: 'platform', width: 12 },
    { header: '出现次数', key: 'count', width: 12 },
    { header: '代表标题 / 时间范围', key: 'title', width: 50 },
    { header: '原文链接', key: 'url', width: 48 },
  ];
  applyHeaderStyle(clusterSheet.getRow(1));
  summary.clusters.duplicates.forEach((item) => {
    clusterSheet.addRow({
      type: item.type,
      key: item.key,
      platform: item.platformLabel,
      count: item.count,
      title: item.title || '（无标题）',
      url: item.url || '-',
    });
  });
  summary.clusters.authors.forEach((item) => {
    clusterSheet.addRow({
      type: '同作者多次发布',
      key: item.author,
      platform: item.platforms,
      count: item.count,
      title: `${item.firstTime} 至 ${item.lastTime}`,
      url: '-',
    });
  });
  if (summary.clusters.duplicates.length === 0 && summary.clusters.authors.length === 0) {
    clusterSheet.addRow({ type: '-', key: '-', platform: '-', count: 0, title: '本期无重复与聚集内容', url: '-' });
  }
  applyBodyStyle(clusterSheet, 2);

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// 五段式 Markdown
export function toMarkdown(report: ReportExportSource): string {
  const summary = readSummary(report);
  const lines: string[] = [];
  lines.push(`# ${report.title}`);
  lines.push('');
  lines.push(`统计区间：${periodText(report)}`);
  lines.push('');

  lines.push('## 一、概览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('| --- | --- |');
  lines.push(`| 采集内容总数 | ${summary.overview.total} |`);
  lines.push(`| 本期新增入库 | ${summary.overview.newCount} |`);
  lines.push(`| 疑似负面数 | ${summary.overview.negativeCount} |`);
  lines.push(`| 中高风险数 | ${summary.overview.midHighRiskCount} |`);
  lines.push(`| 涉及任务数 | ${summary.overview.taskCount} |`);
  lines.push('');
  lines.push('平台分布：');
  if (summary.overview.platformDistribution.length === 0) {
    lines.push('- 无');
  } else {
    summary.overview.platformDistribution.forEach((item) => {
      lines.push(`- ${item.label}：${item.count} 条`);
    });
  }
  lines.push('');

  lines.push('## 二、中高风险管理');
  lines.push('');
  if (summary.riskItems.length === 0) {
    lines.push('本期无中高风险内容。');
  } else {
    summary.riskItems.forEach((item, index) => {
      lines.push(`${index + 1}. 【${item.riskLabel}】${item.title || '（无标题）'}`);
      lines.push(`   - 平台：${item.platformLabel}`);
      lines.push(`   - 发布时间：${item.publishTime}`);
      lines.push(`   - 作者：${item.author || '-'}`);
      lines.push(`   - AI 结论：${item.verdictLabel}`);
      lines.push(`   - 链接：${item.url || '-'}`);
    });
  }
  lines.push('');

  lines.push('## 三、重复与聚集');
  lines.push('');
  lines.push('重复内容：');
  if (summary.clusters.duplicates.length === 0) {
    lines.push('- 无');
  } else {
    summary.clusters.duplicates.forEach((item) => {
      lines.push(
        `- ${item.type} ${item.key}（${item.platformLabel}）：出现 ${item.count} 次，代表内容「${item.title || '（无标题）'}」${item.url ? ` ${item.url}` : ''}`,
      );
    });
  }
  lines.push('');
  lines.push('同作者聚集（7 天内 3 条及以上）：');
  if (summary.clusters.authors.length === 0) {
    lines.push('- 无');
  } else {
    summary.clusters.authors.forEach((item) => {
      lines.push(
        `- ${item.author}（${item.platforms}）：${item.firstTime} 至 ${item.lastTime} 共 ${item.count} 条`,
      );
    });
  }
  lines.push('');

  lines.push('## 四、AI 研判摘要');
  lines.push('');
  lines.push(summary.aiSummary || '无');
  lines.push('');

  lines.push('## 五、合规声明');
  lines.push('');
  lines.push(summary.disclaimer || SENTIMENT_DISCLAIMER);
  lines.push('');

  return lines.join('\n');
}

// HTML 转义，避免采集内容里的尖括号破坏邮件正文结构
function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 风险等级标签（中性灰阶 + 橙/红）
function riskBadge(level: string, label: string): string {
  const color = level === 'high' ? '#c0392b' : '#d68910';
  const background = level === 'high' ? '#fdecea' : '#fdf3e3';
  return `<span class="badge" style="color:${color};background:${background};">${escapeHtml(label)}</span>`;
}

/**
 * 导出 HTML
 * 内嵌 CSS，可直接作为邮件正文；配色为中性灰阶，仅风险标签使用橙/红。
 */
export function toHtml(report: ReportExportSource): string {
  const summary = readSummary(report);
  const platformRows = summary.overview.platformDistribution.length
    ? summary.overview.platformDistribution
        .map(
          (item) =>
            `<tr><td>${escapeHtml(item.label)}</td><td class="num">${item.count}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="2" class="muted">本期无采集内容</td></tr>';

  const riskRows = summary.riskItems.length
    ? summary.riskItems
        .map(
          (item, index) => `<tr>
  <td class="num">${index + 1}</td>
  <td>${escapeHtml(item.platformLabel)}</td>
  <td>${escapeHtml(item.publishTime)}</td>
  <td>${escapeHtml(item.title || '（无标题）')}</td>
  <td>${escapeHtml(item.author || '-')}</td>
  <td>${escapeHtml(item.verdictLabel)}</td>
  <td>${riskBadge(item.riskLevel, item.riskLabel)}</td>
  <td><a href="${escapeHtml(item.url || '#')}" target="_blank">查看原文</a></td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="8" class="muted">本期无中高风险内容</td></tr>';

  const duplicateRows = summary.clusters.duplicates.length
    ? summary.clusters.duplicates
        .map(
          (item) => `<tr>
  <td>${escapeHtml(item.type)}</td>
  <td>${escapeHtml(item.key)}</td>
  <td>${escapeHtml(item.platformLabel)}</td>
  <td class="num">${item.count}</td>
  <td>${escapeHtml(item.title || '（无标题）')}</td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">本期无重复内容</td></tr>';

  const authorRows = summary.clusters.authors.length
    ? summary.clusters.authors
        .map(
          (item) => `<tr>
  <td>${escapeHtml(item.author)}</td>
  <td>${escapeHtml(item.platforms)}</td>
  <td class="num">${item.count}</td>
  <td>${escapeHtml(item.firstTime)} 至 ${escapeHtml(item.lastTime)}</td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">本期无同作者聚集</td></tr>';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(report.title)}</title>
<style>
  body { margin: 0; padding: 24px; background: #f5f5f5; font-family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif; color: #303030; }
  .wrapper { max-width: 860px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e2e2; border-radius: 8px; padding: 28px 32px; }
  h1 { font-size: 20px; margin: 0 0 6px; letter-spacing: 0.02em; }
  .period { font-size: 13px; color: #71717a; margin-bottom: 20px; }
  h2 { font-size: 15px; margin: 26px 0 10px; padding-left: 8px; border-left: 3px solid #909090; color: #303030; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #e2e2e2; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; font-weight: 600; }
  td.num, th.num { text-align: right; }
  .muted { color: #9a9a9a; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 12px; }
  .summary { font-size: 13px; line-height: 1.8; color: #4a4a4a; white-space: pre-wrap; }
  .disclaimer { margin-top: 26px; padding: 12px 14px; background: #f7f7f7; border: 1px dashed #d0d0d0; border-radius: 6px; font-size: 12px; color: #5f5f5f; line-height: 1.7; }
  a { color: #4a4a4a; }
</style>
</head>
<body>
<div class="wrapper">
  <h1>${escapeHtml(report.title)}</h1>
  <div class="period">统计区间：${escapeHtml(periodText(report))}</div>

  <h2>一、概览</h2>
  <table>
    <tr><th style="width:60%;">指标</th><th class="num">数值</th></tr>
    <tr><td>采集内容总数</td><td class="num">${summary.overview.total}</td></tr>
    <tr><td>本期新增入库</td><td class="num">${summary.overview.newCount}</td></tr>
    <tr><td>疑似负面数</td><td class="num">${summary.overview.negativeCount}</td></tr>
    <tr><td>中高风险数</td><td class="num">${summary.overview.midHighRiskCount}</td></tr>
    <tr><td>涉及任务数</td><td class="num">${summary.overview.taskCount}</td></tr>
    ${platformRows}
  </table>

  <h2>二、中高风险管理</h2>
  <table>
    <tr><th class="num">序号</th><th>平台</th><th>发布时间</th><th>标题</th><th>作者</th><th>AI 结论</th><th>风险等级</th><th>链接</th></tr>
    ${riskRows}
  </table>

  <h2>三、重复与聚集</h2>
  <table>
    <tr><th>类型</th><th>识别标识</th><th>平台</th><th class="num">次数</th><th>代表标题</th></tr>
    ${duplicateRows}
  </table>
  <table style="margin-top:10px;">
    <tr><th>作者</th><th>平台</th><th class="num">7 天内条数</th><th>时间范围</th></tr>
    ${authorRows}
  </table>

  <h2>四、AI 研判摘要</h2>
  <div class="summary">${escapeHtml(summary.aiSummary || '无')}</div>

  <h2>五、合规声明</h2>
  <div class="disclaimer">${escapeHtml(summary.disclaimer || SENTIMENT_DISCLAIMER)}</div>
</div>
</body>
</html>`;
}

// 邮件模板占位符使用的正文样式（不带 body 规则，避免覆盖模板自身版式）
const MAIL_FRAGMENT_STYLES = `
  .wrapper { background: #ffffff; border: 1px solid #e2e2e2; border-radius: 8px; padding: 20px 24px; }
  h1 { font-size: 20px; margin: 0 0 6px; letter-spacing: 0.02em; }
  .period { font-size: 13px; color: #71717a; margin-bottom: 20px; }
  h2 { font-size: 15px; margin: 26px 0 10px; padding-left: 8px; border-left: 3px solid #909090; color: #303030; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #e2e2e2; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; font-weight: 600; }
  td.num, th.num { text-align: right; }
  .muted { color: #9a9a9a; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 12px; }
  .summary { font-size: 13px; line-height: 1.8; color: #4a4a4a; white-space: pre-wrap; }
  .disclaimer { margin-top: 26px; padding: 12px 14px; background: #f7f7f7; border: 1px dashed #d0d0d0; border-radius: 6px; font-size: 12px; color: #5f5f5f; line-height: 1.7; }
  a { color: #4a4a4a; }
`;

/**
 * 导出 HTML 正文片段
 * 邮件模板通过 {report_html} 插入报告正文，这里只取 body 内容并带上局部样式，
 * 避免把整份 HTML 文档嵌进模板造成版式错乱。
 */
export function toHtmlFragment(report: ReportExportSource): string {
  const html = toHtml(report);
  const matched = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = (matched ? matched[1] : html).trim();
  return `<style>${MAIL_FRAGMENT_STYLES}</style>\n${body}`;
}
