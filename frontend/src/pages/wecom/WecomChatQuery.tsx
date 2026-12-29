import { useState, useEffect, useCallback } from 'react'
import {
  Button, Input, DatePicker, Table, Card, Tag, Segmented,
  Statistic, message, Tooltip,
} from 'antd'
import {
  SearchOutlined, ReloadOutlined, TeamOutlined, MessageOutlined,
  UserOutlined, ArrowLeftOutlined,
} from '@ant-design/icons'
import axios from '../../api/axios'
import type { Dayjs } from 'dayjs'

/**
 * 企业微信会话查询（B 端新模块 · 端到端链路验证页）。
 *
 * 数据来自法智汇后端代理 /api/wecom-proxy/archive/*，再转发到 QwProject 8866。
 * 「明细 / 按群汇总」两视图口径与 QwProject 后台完全一致。
 */

interface MessageItem {
  id: number
  msg_time: string
  tenant_name: string
  group_name: string
  sender_name: string
  owner_dept_path: string
  sender_role: string
  content: string
  msgid: string
}

interface GroupStat {
  corpid: string
  tenantName: string
  roomId: string
  groupName: string
  ownerDeptPath: string
  teamBasis: string
  messageCount: number
  customerMessageCount: number
  staffMessageCount: number
  customerCount: number
  firstMessageTime: string
  lastMessageTime: string
}

type ViewMode = 'detail' | 'group'

const { RangePicker } = DatePicker

export default function WecomChatQuery() {
  const [view, setView] = useState<ViewMode>('detail')
  const [loading, setLoading] = useState(false)
  const [corpidKey, setCorpidKey] = useState('')
  const [groupName, setGroupName] = useState('')
  const [keyword, setKeyword] = useState('')
  const [dateRange, setDateRange] = useState<[Dayjs | null, Dayjs | null] | null>(null)

  const [messages, setMessages] = useState<MessageItem[]>([])
  const [msgTotal, setMsgTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  const [groupStats, setGroupStats] = useState<GroupStat[]>([])
  const [stats, setStats] = useState({ groupCount: 0, messageTotal: 0, customerTotal: 0 })

  // 下钻：点击群名看该群明细
  const [drillRoom, setDrillRoom] = useState<string | null>(null)

  const buildQuery = useCallback((extra: Record<string, any> = {}) => {
    const q: Record<string, any> = { ...extra }
    if (corpidKey.trim()) q.corpidKey = corpidKey.trim()
    if (groupName.trim()) q.groupName = groupName.trim()
    if (keyword.trim()) q.keyword = keyword.trim()
    if (dateRange && dateRange[0] && dateRange[1]) {
      q.startDate = dateRange[0].format('YYYY-MM-DD')
      q.endDate = dateRange[1].format('YYYY-MM-DD')
    }
    return q
  }, [corpidKey, groupName, keyword, dateRange])

  const loadDetail = useCallback(async () => {
    setLoading(true)
    try {
      const q = buildQuery({ page, pageSize })
      if (drillRoom) q.roomid = drillRoom
      const res: any = await axios.get('/wecom-proxy/archive/messages', { params: q })
      const data = res?.data || {}
      setMessages(data.items || [])
      setMsgTotal(data.total || 0)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '查询会话明细失败')
    } finally {
      setLoading(false)
    }
  }, [buildQuery, page, pageSize, drillRoom])

  const loadGroupStats = useCallback(async () => {
    setLoading(true)
    try {
      const q = buildQuery()
      const res: any = await axios.get('/wecom-proxy/archive/group-stats', { params: q })
      const data = res?.data || {}
      setGroupStats(data.items || [])
      setStats({
        groupCount: data.groupCount || 0,
        messageTotal: data.messageTotal || 0,
        customerTotal: data.customerTotal || 0,
      })
    } catch (e: any) {
      message.error(e?.response?.data?.message || '查询按群汇总失败')
    } finally {
      setLoading(false)
    }
  }, [buildQuery])

  const onSearch = () => {
    setPage(1)
    setDrillRoom(null)
    if (view === 'detail') loadDetail()
    else loadGroupStats()
  }

  const onViewChange = (v: ViewMode) => {
    setView(v)
    setDrillRoom(null)
    setPage(1)
  }

  useEffect(() => {
    if (view === 'detail') loadDetail()
    else loadGroupStats()
    // 初次进入加载一次；后续由搜索/分页触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const detailColumns = [
    { title: '发送时间', dataIndex: 'msg_time', key: 'msg_time', width: 150,
      render: (v: string) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span> },
    { title: '企业', dataIndex: 'tenant_name', key: 'tenant_name', width: 130, ellipsis: true },
    { title: '群名', dataIndex: 'group_name', key: 'group_name', width: 160, ellipsis: true },
    { title: '发送人', dataIndex: 'sender_name', key: 'sender_name', width: 100 },
    { title: '所属团队', dataIndex: 'owner_dept_path', key: 'owner_dept_path', width: 160, ellipsis: true,
      render: (v: string) => v ? <Tag color="blue">{v}</Tag> : <span style={{ color: '#c1c6d6' }}>—</span> },
    { title: '类型', dataIndex: 'sender_role', key: 'sender_role', width: 80,
      render: (v: string) => v === 'EXTERNAL'
        ? <Tag color="orange">客户</Tag>
        : <Tag color="green">员工</Tag> },
    { title: '内容', dataIndex: 'content', key: 'content', ellipsis: true,
      render: (v: string) => <Tooltip title={v}><span>{v}</span></Tooltip> },
  ]

  const groupColumns = [
    { title: '群名', dataIndex: 'groupName', key: 'groupName', width: 180,
      render: (v: string, r: GroupStat) => (
        <Button type="link" style={{ padding: 0 }} onClick={() => {
          setDrillRoom(r.roomId)
          setView('detail')
          setPage(1)
          setTimeout(() => loadDetail(), 0)
        }}>{v || '（未命名群）'}</Button>
      ) },
    { title: '企业', dataIndex: 'tenantName', key: 'tenantName', width: 130, ellipsis: true },
    { title: '所属团队', dataIndex: 'ownerDeptPath', key: 'ownerDeptPath', width: 160, ellipsis: true,
      render: (v: string, r: GroupStat) => v
        ? <Tooltip title={r.teamBasis}><Tag color="blue">{v}</Tag></Tooltip>
        : <span style={{ color: '#c1c6d6' }}>—</span> },
    { title: '消息总数', dataIndex: 'messageCount', key: 'messageCount', width: 100, align: 'right' as const,
      sorter: (a: GroupStat, b: GroupStat) => a.messageCount - b.messageCount },
    { title: '客户消息', dataIndex: 'customerMessageCount', key: 'customerMessageCount', width: 100, align: 'right' as const },
    { title: '员工消息', dataIndex: 'staffMessageCount', key: 'staffMessageCount', width: 100, align: 'right' as const },
    { title: '参与客户', dataIndex: 'customerCount', key: 'customerCount', width: 100, align: 'right' as const },
    { title: '首次消息', dataIndex: 'firstMessageTime', key: 'firstMessageTime', width: 150 },
    { title: '末次消息', dataIndex: 'lastMessageTime', key: 'lastMessageTime', width: 150 },
  ]

  return (
    <div style={{ padding: 24, background: '#f8f9fb', minHeight: '100vh' }}>
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, color: '#191c1e', margin: 0 }}>会话查询</h1>
        <span style={{ color: '#737687', fontSize: 13 }}>企业微信会话存档 · 明细与按群汇总</span>
      </div>

      <Card style={{ borderRadius: 12, marginBottom: 16 }} styles={{ body: { padding: 20 } }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input
            allowClear placeholder="企业ID / 名称"
            prefix={<SearchOutlined />} value={corpidKey}
            onChange={e => setCorpidKey(e.target.value)} style={{ width: 180 }}
            onPressEnter={onSearch}
          />
          <Input
            allowClear placeholder="群名"
            value={groupName} onChange={e => setGroupName(e.target.value)}
            style={{ width: 180 }} onPressEnter={onSearch}
          />
          <Input
            allowClear placeholder="消息关键词"
            value={keyword} onChange={e => setKeyword(e.target.value)}
            style={{ width: 200 }} onPressEnter={onSearch}
          />
          <RangePicker
            value={dateRange} onChange={v => setDateRange(v as any)}
            placeholder={['开始日期', '结束日期']}
            style={{ width: 240 }}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={onSearch}>查询</Button>
          <Button icon={<ReloadOutlined />} onClick={() => {
            setCorpidKey(''); setGroupName(''); setKeyword(''); setDateRange(null)
            setDrillRoom(null); setPage(1)
            setTimeout(() => { view === 'detail' ? loadDetail() : loadGroupStats() }, 0)
          }}>重置</Button>
        </div>
      </Card>

      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Segmented
          value={view}
          onChange={v => onViewChange(v as ViewMode)}
          options={[
            { label: <span><MessageOutlined /> 明细</span>, value: 'detail' },
            { label: <span><TeamOutlined /> 按群汇总</span>, value: 'group' },
          ]}
        />
        {drillRoom && (
          <Button icon={<ArrowLeftOutlined />} onClick={() => { setDrillRoom(null); setView('group'); setTimeout(() => loadGroupStats(), 0) }}>
            返回按群汇总
          </Button>
        )}
      </div>

      {view === 'group' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, marginBottom: 16 }}>
          <Card style={{ borderRadius: 12 }}><Statistic title="命中群数" value={stats.groupCount} suffix="个" prefix={<TeamOutlined style={{ color: '#0050d6' }} />} /></Card>
          <Card style={{ borderRadius: 12 }}><Statistic title="消息总数" value={stats.messageTotal} suffix="条" prefix={<MessageOutlined style={{ color: '#0050d6' }} />} /></Card>
          <Card style={{ borderRadius: 12 }}><Statistic title="涉及客户" value={stats.customerTotal} suffix="人" prefix={<UserOutlined style={{ color: '#0050d6' }} />} /></Card>
        </div>
      )}

      <Card style={{ borderRadius: 12 }} styles={{ body: { padding: 0 } }}>
        {drillRoom && (
          <div style={{ padding: '12px 20px', background: '#f2f4f6', color: '#737687', fontSize: 13 }}>
            正在查看群 <b>{drillRoom}</b> 的明细消息
          </div>
        )}
        <Table
          rowKey={view === 'detail' ? 'id' : 'roomId'}
          columns={(view === 'detail' ? detailColumns : groupColumns) as any}
          dataSource={(view === 'detail' ? messages : groupStats) as any}
          loading={loading}
          size="middle"
          scroll={{ x: 1200 }}
          pagination={view === 'detail' ? {
            current: page, pageSize, total: msgTotal,
            showSizeChanger: true, showTotal: t => `共 ${t} 条`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); setTimeout(() => loadDetail(), 0) },
          } : { pageSize: 50, showSizeChanger: false, showTotal: t => `共 ${t} 个群` }}
        />
      </Card>
    </div>
  )
}
