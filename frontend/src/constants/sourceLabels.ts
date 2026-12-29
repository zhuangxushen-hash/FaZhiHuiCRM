// 客户/线索来源渠道 code → 中文映射
// 取值来自后端 LeadSource 枚举：douyin / baidu / kuaishou / wechat / other
// 客户档案的 source 字段为自由文本，可能还有历史手填的中文/任意值，
// 因此未知 code 一律原样返回（sourceLabel 中通过 ?? value 兜底），不丢数据。

export const SOURCE_LABELS: Record<string, string> = {
  douyin: '抖音',
  baidu: '百度',
  kuaishou: '快手',
  wechat: '微信',
  other: '其他',
};

/** 把来源 code 转成中文；空值返回 '-'，未知值原样返回 */
export function sourceLabel(value?: string | null): string {
  if (!value) return '-';
  return SOURCE_LABELS[value] ?? value;
}
