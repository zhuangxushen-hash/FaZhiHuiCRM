import { useEffect, useState } from 'react'
import {
  Button,
  Card,
  DatePicker,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Spin,
  Table,
  Tag,
} from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import axios from '../api/axios'
import { formatDateTime } from '../utils/format'

// 消息查询结果行
interface MessageRow {
  id: string
  conversation_id?: string | null
  session_type?: string | null
  room_id?: string | null
  group_name?: string | null
  client_id?: string | null
  client_name?: string | null
  employee_id?: string | null
  employee_name?: string | null
  sender_name?: string | null
  direction?: string | null
  message_type: string
  content?: string | null
  sent_at?: string | null
  has_file?: boolean
  revoked?: boolean
}

interface ChatMessageQueryProps {
  orgId?: string
}

const MESSAGE_TYPE_OPTIONS = [
  { value: 'text', label: '文本' },
  { value: 'image', label: '图片' },
  { value: 'voice', label: '语音' },
  { value: 'video', label: '视频' },
  { value: 'file', label: '文件' },
]

const MESSAGE_TYPE_LABELS: Record<string, string> = {
  text: '文本',
  image: '图片',
  voice: '语音',
  video: '视频',
  file: '文件',
}

// 把 blob 保存到本地
const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * 聊天记录查询
 * 按时间范围、内容、员工、客户/群、消息类型跨会话检索，点结果查看上下文。
 * 权限由后端按组织与销售范围强制过滤，前端不做额外放行。
 */
export default function ChatMessageQuery({ orgId }: ChatMessageQueryProps) {
  const [range, setRange] = useState<[Dayjs, Dayjs]>([
    dayjs().subtract(6, 'day').startOf('day'),
    dayjs().endOf('day'),
  ])
  const [keyword, setKeyword] = useState('')
  const [employeeName, setEmployeeName] = useState('')
  const [clientName, setClientName] = useState('')
  const [messageType, setMessageType] = useState('')
  const [sessionType, setSessionType] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [total, setTotal] = useState(0)
  const [rows, setRows] = useState<MessageRow[]>([])
  const [loading, setLoading] = useState(false)

  // 上下文抽屉
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [contextLoading, setContextLoading] = useState(false)
  const [contextTarget, setContextTarget] = useState<MessageRow | null>(null)
  const [contextRows, setContextRows] = useState<MessageRow[]>([])

  // 查询消息
  const fetchRows = async (p = page, size = pageSize) => {
    setLoading(true)
    try {
      const params: any = {
        page: p,
        limit: size,
        start_time: range[0].startOf('day').toISOString(),
        end_time: range[1].endOf('day').toISOString(),
      }
      if (orgId) params.org_id = orgId
      if (keyword.trim()) params.keyword = keyword.trim()
      if (employeeName.trim()) params.employee_name = employeeName.trim()
      if (clientName.trim()) params.client_name = clientName.trim()
      if (messageType) params.message_type = messageType
      if (sessionType) params.session_type = sessionType
      const res: any = await axios.get('/scrm/chat-archives/search', { params })
      setRows(res?.data || [])
      setTotal(res?.total || 0)
      setPage(p)
      setPageSize(size)
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchRows(1, pageSize)
  }, [])

  // 重置筛选条件
  const handleReset = () => {
    setRange([dayjs().subtract(6, 'day').startOf('day'), dayjs().endOf('day')])
    setKeyword('')
    setEmployeeName('')
    setClientName('')
    setMessageType('')
    setSessionType('')
    void fetchRows(1, pageSize)
  }

  // 查看上下文
  const handleContext = async (row: MessageRow) => {
    setDrawerOpen(true)
    setContextLoading(true)
    setContextTarget(row)
    setContextRows([])
    try {
      const res: any = await axios.get(`/scrm/chat-archives/${row.id}/context`, {
        params: { before: 10, after: 10 },
      })
      setContextTarget(res?.target || row)
      setContextRows(res?.messages || [])
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setContextLoading(false)
    }
  }

  // 下载附件
  const handleDownloadFile = async (row: MessageRow) => {
    try {
      const res: any = await axios.get(`/scrm/chat-archives/${row.id}/file`, {
        responseType: 'blob',
      })
      saveBlob(res as unknown as Blob, `${row.message_type}-${row.id}`)
    } catch (error) {
      // 错误已由拦截器统一处理
    }
  }

  const columns = [
    {
      title: '时间',
      dataIndex: 'sent_at',
      key: 'sent_at',
      width: 150,
      render: (value: string) => (value ? formatDateTime(value) : '-'),
    },
    {
      title: '方向',
      dataIndex: 'direction',
      key: 'direction',
      width: 70,
      render: (value: string) => (value === 'send' ? '员工发' : '客户发'),
    },
    {
      title: '员工',
      key: 'employee',
      width: 100,
      render: (_: unknown, row: MessageRow) => row.employee_name || row.employee_id || '-',
    },
    {
      title: '客户 / 群',
      key: 'client',
      width: 160,
      render: (_: unknown, row: MessageRow) => {
        if (row.session_type === 'group') {
          return (
            <Space size={4}>
              <Tag color="blue">群</Tag>
              <span>{row.group_name || row.client_name || row.room_id || row.client_id || '-'}</span>
            </Space>
          )
        }
        return row.client_name || row.client_id || '-'
      },
    },
    {
      title: '类型',
      dataIndex: 'message_type',
      key: 'message_type',
      width: 70,
      render: (value: string) => MESSAGE_TYPE_LABELS[value] || value,
    },
    {
      title: '内容',
      dataIndex: 'content',
      key: 'content',
      render: (value: string, row: MessageRow) => {
        if (row.revoked) return <span style={{ color: '#86868b' }}>已撤回</span>
        const text = (value || '').replace(/\s+/g, ' ').trim()
        if (!text) return '-'
        return text.length > 60 ? `${text.slice(0, 60)}...` : text
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 130,
      render: (_: unknown, row: MessageRow) => (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => handleContext(row)}>
            查看上下文
          </Button>
          {row.has_file && (
            <Button type="link" size="small" onClick={() => handleDownloadFile(row)}>
              附件
            </Button>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 16 } }}>
        <Space wrap size={12}>
          <DatePicker.RangePicker
            value={range}
            allowClear={false}
            onChange={(value) => {
              if (value && value[0] && value[1]) {
                setRange([value[0], value[1]])
              }
            }}
          />
          <Input
            allowClear
            placeholder="内容关键词"
            prefix={<SearchOutlined style={{ color: '#86868b' }} />}
            style={{ width: 180 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onPressEnter={() => fetchRows(1, pageSize)}
          />
          <Input
            allowClear
            placeholder="员工姓名或ID"
            style={{ width: 150 }}
            value={employeeName}
            onChange={(event) => setEmployeeName(event.target.value)}
            onPressEnter={() => fetchRows(1, pageSize)}
          />
          <Input
            allowClear
            placeholder="客户姓名或群名"
            style={{ width: 160 }}
            value={clientName}
            onChange={(event) => setClientName(event.target.value)}
            onPressEnter={() => fetchRows(1, pageSize)}
          />
          <Select
            allowClear
            placeholder="消息类型"
            style={{ width: 120 }}
            value={messageType || undefined}
            onChange={(value) => setMessageType(value || '')}
            options={MESSAGE_TYPE_OPTIONS}
          />
          <Select
            allowClear
            placeholder="会话类型"
            style={{ width: 120 }}
            value={sessionType || undefined}
            onChange={(value) => setSessionType(value || '')}
            options={[
              { value: 'single', label: '单聊' },
              { value: 'group', label: '群聊' },
            ]}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchRows(1, pageSize)}>
            查询
          </Button>
          <Button icon={<ReloadOutlined />} onClick={handleReset}>
            重置
          </Button>
        </Space>
      </Card>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <Table
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1040 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage, nextSize) => {
              void fetchRows(nextPage, nextSize)
            },
          }}
        />
      </Card>

      <Drawer
        title="消息上下文"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        size="large"
      >
        {contextLoading ? (
          <div style={{ textAlign: 'center', padding: 40 }}>
            <Spin />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {contextTarget && (
              <Card size="small" style={{ borderRadius: 12 }}>
                <div style={{ fontSize: 13, color: '#1d1d1f' }}>
                  {contextTarget.session_type === 'group'
                    ? `群聊：${contextTarget.group_name || contextTarget.client_name || contextTarget.room_id || '-'}`
                    : `${contextTarget.client_name || contextTarget.client_id || '-'} × ${contextTarget.employee_name || contextTarget.employee_id || '-'}`}
                </div>
                <div style={{ fontSize: 12, color: '#86868b', marginTop: 4 }}>
                  当前消息时间：{contextTarget.sent_at ? formatDateTime(contextTarget.sent_at) : '-'}
                </div>
              </Card>
            )}
            {!contextRows.length && <Empty description="暂无上下文" />}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {contextRows.map((item) => {
                const active = item.id === contextTarget?.id
                return (
                  <div
                    key={item.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: active ? '#f0f5ff' : '#f5f5f7',
                      border: active ? '1px solid #2f6fed' : '1px solid transparent',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#86868b' }}>
                      <span>{item.sender_name || (item.direction === 'send' ? '员工' : '客户')}</span>
                      <span>{item.sent_at ? formatDateTime(item.sent_at) : '-'}</span>
                    </div>
                    <div style={{ fontSize: 13, color: '#1d1d1f', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                      {item.revoked
                        ? '已撤回'
                        : item.content || `[${MESSAGE_TYPE_LABELS[item.message_type] || item.message_type}]`}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  )
}
