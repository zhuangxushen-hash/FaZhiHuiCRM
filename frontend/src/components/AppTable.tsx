import { Children, Fragment, cloneElement, isValidElement, useMemo } from 'react'
import type { ReactNode } from 'react'
import { Button, Dropdown, Modal, Popconfirm, Table } from 'antd'
import type { TableProps } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { DownOutlined } from '@ant-design/icons'

/**
 * 统一表格组件：在 antd Table 之上补两条列表页通用规则。
 *
 * ① 操作列固定：识别「操作」列后加 fixed: 'right'，横向滚动时只滚动左侧数据列。
 *    仅当表格本身开了横向滚动（scroll.x）时才生效——列少不滚动的表格不加，避免多出无谓阴影。
 *
 * ② 操作折叠：该列每行渲染出的按钮数 ≤4 时原样平铺；>4 时前 3 个平铺，其余收进「更多」下拉。
 *    数量按行计算（同一列不同行可以一行折叠、一行不折叠）。
 *
 * 使用方式与 Table 完全一致，只换引入：
 *   import AppTable from '../components/AppTable'
 *   <AppTable columns={columns} scroll={{ x: 1200 }} />
 */

/** 超过该数量才折叠 */
const FOLD_THRESHOLD = 4
/** 折叠时保留在外的操作个数 */
const INLINE_COUNT = 3
/** 「更多」触发器在 children 里的占位 key（避免与业务 key 冲突） */
const MORE_KEY = '__apptable_more__'

/** 是否为表格的「操作」列 */
function isActionColumn(col: any): boolean {
  if (!col || typeof col !== 'object') return false
  if (col.key === 'action') return true
  return typeof col.title === 'string' && col.title.trim() === '操作'
}

/**
 * 拍平操作列渲染出的 children：
 * - 过滤 false / null / undefined（即条件不满足的操作，与 React 渲染行为一致）
 * - 展开 Fragment，使 <>{a}{b}</> 与 {a}{b} 等价
 * 注意：React.Children.forEach 本身会拍平数组，但不会展开 Fragment，故此处手动处理。
 */
function flattenActions(children: ReactNode): ReactNode[] {
  const out: ReactNode[] = []
  Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === 'boolean') return
    if (isValidElement(child) && child.type === Fragment) {
      out.push(...flattenActions((child.props as any).children))
      return
    }
    out.push(child)
  })
  return out
}

/** 取节点上的稳定 key，缺失时回退到位置索引 */
function resolveKey(props: any, fallback: string): string {
  return typeof props?.key === 'string' && props.key ? props.key : fallback
}

/** 把一个操作节点转成 Dropdown 菜单项 */
function toMenuItem(node: ReactNode, index: number) {
  const fallbackKey = `more-${index}`

  if (!isValidElement(node)) {
    // 纯文本等非元素节点：直接作为文案
    return { key: fallbackKey, label: node }
  }

  const p = node.props as any

  // 普通按钮
  if (node.type === Button) {
    return {
      key: resolveKey(p, fallbackKey),
      label: p.children,
      icon: p.icon,
      danger: p.danger,
      onClick: p.onClick,
    }
  }

  // Popconfirm 包裹的按钮：下拉项挂不了 Popconfirm，改用弹窗承接二次确认
  if (node.type === Popconfirm) {
    const inner: any = Children.toArray(p.children).find((c) => isValidElement(c))
    const innerProps: any = inner?.props ?? {}
    return {
      key: resolveKey(innerProps, fallbackKey),
      label: innerProps.children ?? p.title,
      icon: innerProps.icon,
      danger: innerProps.danger,
      onClick: () => {
        Modal.confirm({
          title: p.title,
          content: p.description,
          okText: p.okText ?? '确定',
          cancelText: p.cancelText ?? '取消',
          okButtonProps: innerProps.danger ? { danger: true } : undefined,
          onOk: () => p.onConfirm?.(),
        })
      },
    }
  }

  // 其它写法（自定义组件、Tooltip 包裹等）：原样渲染，点击行为仍由节点自身处理
  return { key: fallbackKey, label: node }
}

/** 「更多」下拉 */
function MoreActions({ items }: { items: ReactNode[] }) {
  const menuItems = useMemo(() => items.map((node, i) => toMenuItem(node, i)), [items]) as any
  return (
    <Dropdown menu={{ items: menuItems }} trigger={['click']} placement="bottomRight">
      <Button type="link" size="small">
        更多
        <DownOutlined style={{ fontSize: 10, marginInlineStart: 2 }} />
      </Button>
    </Dropdown>
  )
}

/** 包裹操作列的 render：按数量决定平铺还是折叠 */
function wrapActionRender(original: (...args: any[]) => ReactNode) {
  return (...args: any[]) => {
    const node = original(...args)
    // 只处理「单个容器元素包着多个操作」的常见写法；其它形态原样返回
    if (!isValidElement(node)) return node
    const nodeProps = node.props as any
    if (!nodeProps || nodeProps.children === undefined || nodeProps.children === null) return node

    const actions = flattenActions(nodeProps.children)
    if (actions.length <= FOLD_THRESHOLD) return node

    const inline = actions.slice(0, INLINE_COUNT)
    const rest = actions.slice(INLINE_COUNT)
    // 保留原容器（Space / div / Fragment）的样式与 props，只替换 children
    return cloneElement(node as any, undefined, ...inline, <MoreActions key={MORE_KEY} items={rest} />)
  }
}

/**
 * 估算操作列该给多宽，避免固定后按钮被压窄、需要横向滑动才能看全。
 * - 优先用首行数据真实渲染一次，数出按钮个数（兼容条件渲染）
 * - 已显式设了 width 的页面保持不动，这里只补「没设宽度」的缺口
 * - 折叠态（>4）按「前 3 + 更多」估算；平铺态按实际个数估算，并封顶避免过宽
 */
function measureActionWidth(origRender: (...args: any[]) => any, sampleRow: any): number {
  const FALLBACK = 360
  let count = 0
  if (sampleRow === undefined) return FALLBACK
  try {
    const node = origRender({}, sampleRow, 0)
    if (isValidElement(node)) {
      count = flattenActions((node.props as any)?.children).length
    }
  } catch {
    count = 0
  }
  const n = count > 0 ? count : 4
  if (n > FOLD_THRESHOLD) return Math.max(180, INLINE_COUNT * 92 + 70)
  return Math.max(160, Math.min(460, n * 96 + 16))
}

/** 增强列定义：递归处理（兼容分组列） */
function enhanceColumns<RecordType>(
  columns: ColumnsType<RecordType> | undefined,
  canFix: boolean,
  sampleRow: any,
): ColumnsType<RecordType> | undefined {
  if (!Array.isArray(columns)) return columns
  return columns.map((col: any) => {
    if (!isActionColumn(col)) {
      if (Array.isArray(col?.children)) {
        return { ...col, children: enhanceColumns(col.children, canFix, sampleRow) }
      }
      return col
    }
    const origRender = typeof col.render === 'function' ? col.render : undefined
    const next: any = { ...col }
    if (canFix && !next.fixed) next.fixed = 'right'
    if (origRender) {
      next.render = wrapActionRender(origRender)
      // 固定列必须有明确宽度，否则 antd 会按默认/分配算法给极窄宽度，按钮溢出需横滑
      if (next.width == null) next.width = measureActionWidth(origRender, sampleRow)
    }
    return next
  }) as ColumnsType<RecordType>
}

export default function AppTable<RecordType extends object = any>(props: TableProps<RecordType>) {
  const { columns, scroll, dataSource } = props
  // 只有开了横向滚动的表格才需要固定操作列
  const canFix = !!(scroll && (scroll as any).x)
  // 抽首行数据用于估算操作列宽度（条件渲染下更接近真实按钮数）
  const sampleRow = Array.isArray(dataSource as any) ? (dataSource as any[])[0] : undefined
  const enhanced = useMemo(
    () => enhanceColumns(columns as ColumnsType<RecordType>, canFix, sampleRow),
    [columns, canFix, sampleRow],
  )
  return <Table<RecordType> {...props} columns={enhanced} />
}
