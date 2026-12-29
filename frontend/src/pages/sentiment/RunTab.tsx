import { useEffect, useRef, useState } from 'react'
import { Button, Card, Drawer, Input, Progress, Select, Space, Tag, message } from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import {
  SentimentRun,
  SentimentRunLog,
  getSentimentRunLogs,
  getSentimentRuns,
  stopSentimentRun,
} from '../../api/sentiment'

// 运行状态展示
const STATUS_MAP: Record<string, { text: string; color: string }> = {
  pending: { text: '排队中', color: 'default' },
  running: { text: '运行中', color: 'processing' },
  success: { text: '成功', color: 'success' },
  partial_failed: { text: '部分失败', color: 'warning' },
  failed: { text: '失败', color: 'error' },
  stopped: { text: '已停止', color: 'default' },
}

// 触发方式展示
const TRIGGER_MAP: Record<string, string> = {
  manual: '手动',
  scheduled: '定时',
}

/**
 * 运行中心页签
 * 展示运行状态、采集统计与日志；运行中每 5 秒刷新列表，日志悬浮窗按增量拉取。
 */
export default function RunTab() {
  const [runs, setRuns] = useState<SentimentRun[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<string>()
  const [taskId, setTaskId] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [logRun, setLogRun] = useState<SentimentRun | null>(null)
  const [logs, setLogs] = useState<SentimentRunLog[]>([])
  const lastLogTime = useRef<string>('')
  const logTimer = useRef<number | null>(null)

  // 拉取运行列表
  const fetchRuns = async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true)
    try {
      const result = await getSentimentRuns({
        status,
        task_id: taskId || undefined,
        page: nextPage,
        pageSize: nextPageSize,
      })
      setRuns(result?.items || [])
      setTotal(result?.total || 0)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchRuns(1, pageSize)
  }, [status])

  // 有运行中的任务时自动刷新
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (runs.some((item) => item.status === 'running' || item.status === 'pending')) {
        void fetchRuns(page, pageSize)
      }
    }, 5000)
    return () => window.clearInterval(timer)
  }, [runs, page, pageSize])

  // 打开日志悬浮窗并开始增量轮询
  const openLogs = (run: SentimentRun) => {
    setLogRun(run)
    setLogs([])
    lastLogTime.current = ''
    void loadLogs(run.id, true)
    logTimer.current = window.setInterval(() => {
      void loadLogs(run.id, false)
    }, 2000)
  }

  // 关闭日志悬浮窗
  const closeLogs = () => {
    setLogRun(null)
    if (logTimer.current) {
      window.clearInterval(logTimer.current)
      logTimer.current = null
    }
  }

  // 增量拉取日志
  const loadLogs = async (runId: string, reset: boolean) => {
    const rows = await getSentimentRunLogs(runId, reset ? undefined : lastLogTime.current || undefined)
    if (!rows || rows.length === 0) {
      return
    }
    lastLogTime.current = rows[rows.length - 1].created_at
    setLogs((prev) => (reset ? rows : [...prev, ...rows]))
  }

  // 停止运行
  const handleStop = async (run: SentimentRun) => {
    await stopSentimentRun(run.id)
    message.success('已发送停止指令')
    void fetchRuns()
  }

  useEffect(() => () => {
    if (logTimer.current) {
      window.clearInterval(logTimer.current)
    }
  }, [])

  const columns = [
    {
      title: '任务',
      dataIndex: 'task_name',
      key: 'task_name',
      width: 200,
      render: (value: string) => value || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (value: string) => {
        const info = STATUS_MAP[value] || STATUS_MAP.pending
        return <Tag color={info.color}>{info.text}</Tag>
      },
    },
    {
      title: '触发',
      dataIndex: 'trigger_type',
      key: 'trigger_type',
      width: 80,
      render: (value: string) => TRIGGER_MAP[value] || value,
    },
    {
      title: '进度',
      dataIndex: 'progress',
      key: 'progress',
      width: 140,
      render: (value: number) => <Progress percent={value || 0} size="small" />,
    },
    {
      title: '采集 / 新增',
      key: 'count',
      width: 120,
      render: (_: unknown, record: SentimentRun) => `${record.item_count} / ${record.new_count}`,
    },
    {
      title: '疑似负面',
      dataIndex: 'negative_count',
      key: 'negative_count',
      width: 100,
    },
    {
      title: '高风险',
      dataIndex: 'high_risk_count',
      key: 'high_risk_count',
      width: 90,
    },
    {
      title: '耗时',
      dataIndex: 'duration_ms',
      key: 'duration_ms',
      width: 100,
      render: (value: number) => (value ? `${Math.round(value / 1000)} 秒` : '-'),
    },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      key: 'started_at',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '失败原因',
      dataIndex: 'fail_reason',
      key: 'fail_reason',
      width: 200,
      render: (value: string) => value || '-',
    },
    {
      title: '操作',
      key: 'action',
      width: 140,
      render: (_: unknown, record: SentimentRun) => (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => openLogs(record)}>
            日志
          </Button>
          {(record.status === 'running' || record.status === 'pending') && (
            <Button type="link" size="small" danger onClick={() => handleStop(record)}>
              停止
            </Button>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="stitch-filter-bar">
        <Input
          placeholder="任务ID"
          style={{ width: 240 }}
          value={taskId}
          onChange={(e) => setTaskId(e.target.value)}
          onPressEnter={() => fetchRuns(1)}
        />
        <Select
          placeholder="运行状态"
          allowClear
          style={{ width: 130 }}
          value={status}
          onChange={(value) => setStatus(value)}
          options={Object.entries(STATUS_MAP).map(([value, info]) => ({
            value,
            label: info.text,
          }))}
        />
        <Space>
          <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchRuns(1)}>
            查询
          </Button>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              setTaskId('')
              setStatus(undefined)
              void fetchRuns(1)
            }}
          >
            重置
          </Button>
        </Space>
      </div>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <AppTable
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={runs}
          scroll={{ x: 1500 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage)
              setPageSize(nextPageSize)
              void fetchRuns(nextPage, nextPageSize)
            },
          }}
        />
      </Card>

      <Drawer
        title={logRun ? `运行日志 · ${logRun.task_name || ''}` : '运行日志'}
        width={620}
        open={!!logRun}
        onClose={closeLogs}
      >
        <div
          style={{
            background: '#1a1c1d',
            color: '#f0f0f2',
            borderRadius: 12,
            padding: 16,
            fontFamily: 'Menlo, monospace',
            fontSize: 12,
            minHeight: 320,
            maxHeight: '70vh',
            overflow: 'auto',
          }}
        >
          {logs.length === 0 && <div style={{ color: '#717785' }}>暂无日志</div>}
          {logs.map((log) => (
            <div key={log.id} style={{ marginBottom: 4 }}>
              <span style={{ color: '#717785' }}>[{formatDateTime(log.created_at)}] </span>
              <span style={{ color: log.level === 'error' ? '#ff8a80' : log.level === 'warn' ? '#ffd180' : '#f0f0f2' }}>
                {log.message}
              </span>
            </div>
          ))}
        </div>
      </Drawer>
    </div>
  )
}
