import { useEffect, useState } from 'react'
import { Card, Select, Space, Tag, message } from 'antd'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import { getSentimentOverview, SentimentOverview } from '../../api/sentiment'

// 运行状态展示
const RUN_STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: '待运行', color: 'default' },
  running: { text: '运行中', color: 'processing' },
  success: { text: '成功', color: 'success' },
  failed: { text: '失败', color: 'error' },
  partial_failed: { text: '部分失败', color: 'warning' },
  stopped: { text: '已停止', color: 'default' },
}

// 指标卡：标题 + 主数值 + 补充说明
function MetricCard(props: { title: string; value: number | string; hint?: string }) {
  return (
    <Card size="small" styles={{ body: { padding: 16 } }}>
      <div style={{ fontSize: 12, color: '#717785' }}>{props.title}</div>
      <div style={{ fontSize: 26, fontWeight: 600, color: '#1f2329', lineHeight: '34px' }}>
        {props.value}
      </div>
      <div style={{ fontSize: 12, color: '#8a909c' }}>{props.hint || ''}</div>
    </Card>
  )
}

/**
 * 舆情总览页签
 * 汇总任务、运行、内容与线索的关键指标，展示平台分布与最近运行情况。
 */
export default function OverviewTab() {
  const [days, setDays] = useState(7)
  const [data, setData] = useState<SentimentOverview | null>(null)
  const [loading, setLoading] = useState(false)

  // 拉取总览数据
  const fetchOverview = async () => {
    setLoading(true)
    try {
      const result = await getSentimentOverview(days)
      setData(result)
    } catch (error) {
      message.error((error as Error).message || '总览数据加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchOverview()
  }, [days])

  const maxPlatform = Math.max(1, ...(data?.platform_distribution || []).map((item) => item.count))
  const maxTrend = Math.max(1, ...(data?.trend || []).map((item) => item.count))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="stitch-filter-bar">
        <Space>
          <span style={{ fontSize: 13, color: '#717785' }}>统计范围</span>
          <Select
            value={days}
            style={{ width: 120 }}
            onChange={setDays}
            options={[
              { label: '近 7 天', value: 7 },
              { label: '近 30 天', value: 30 },
              { label: '近 90 天', value: 90 },
            ]}
          />
        </Space>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
        <MetricCard
          title="监控任务"
          value={data?.tasks.total ?? 0}
          hint={`启用 ${data?.tasks.enabled ?? 0} 个`}
        />
        <MetricCard
          title="采集运行"
          value={data?.runs.total ?? 0}
          hint={`近 ${data?.days ?? days} 天 ${data?.runs.in_range ?? 0} 次，失败 ${data?.runs.failed ?? 0} 次`}
        />
        <MetricCard
          title="入库内容"
          value={data?.contents.total ?? 0}
          hint={`区间新增 ${data?.contents.new_in_range ?? 0} 条`}
        />
        <MetricCard
          title="疑似负面线索"
          value={data?.leads.total ?? 0}
          hint={`待复核 ${data?.leads.pending ?? 0} 条，已确认 ${data?.leads.confirmed ?? 0} 条`}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
        <MetricCard
          title="采集账号"
          value={data?.resources.accounts.total ?? 0}
          hint={`登录有效 ${data?.resources.accounts.valid ?? 0} 个`}
        />
        <MetricCard
          title="采集代理"
          value={data?.resources.proxies.total ?? 0}
          hint={`可用 ${data?.resources.proxies.active ?? 0} 个`}
        />
        <MetricCard
          title="AI 接入"
          value={data?.resources.ai.enabled ?? 0}
          hint={
            (data?.resources.ai.enabled ?? 0) > 0
              ? '已启用自配模型，初筛按配置执行'
              : '未启用自配模型，使用系统默认模型'
          }
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <Card size="small" title="风险内容" styles={{ body: { padding: 16 } }}>
          <div style={{ display: 'flex', gap: 24 }}>
            <div>
              <div style={{ fontSize: 12, color: '#717785' }}>AI 判为负面</div>
              <div style={{ fontSize: 22, fontWeight: 600 }}>{data?.leads.negative ?? 0}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: '#717785' }}>中高风险</div>
              <div style={{ fontSize: 22, fontWeight: 600 }}>{data?.leads.high_or_medium ?? 0}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: '#717785' }}>运行中</div>
              <div style={{ fontSize: 22, fontWeight: 600 }}>{data?.runs.running ?? 0}</div>
            </div>
          </div>
        </Card>

        <Card size="small" title="平台分布" styles={{ body: { padding: 16 } }}>
          {(data?.platform_distribution || []).length === 0 && (
            <div style={{ fontSize: 12, color: '#8a909c' }}>暂无数据</div>
          )}
          {(data?.platform_distribution || []).map((item) => (
            <div key={item.platform} style={{ marginBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span>{item.platform}</span>
                <span>{item.count}</span>
              </div>
              <div style={{ height: 6, background: '#f2f3f5', borderRadius: 3 }}>
                <div
                  style={{
                    width: `${Math.round((item.count / maxPlatform) * 100)}%`,
                    height: 6,
                    background: '#2f6fed',
                    borderRadius: 3,
                  }}
                />
              </div>
            </div>
          ))}
        </Card>
      </div>

      <Card size="small" title={`近 ${data?.days ?? days} 天入库趋势`} styles={{ body: { padding: 16 } }}>
        {(data?.trend || []).length === 0 && (
          <div style={{ fontSize: 12, color: '#8a909c' }}>暂无数据</div>
        )}
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, height: 120 }}>
          {(data?.trend || []).map((item) => (
            <div key={item.date} style={{ flex: 1, textAlign: 'center' }}>
              <div
                style={{
                  height: Math.max(4, Math.round((item.count / maxTrend) * 90)),
                  background: '#2f6fed',
                  borderRadius: 4,
                  marginBottom: 6,
                }}
              />
              <div style={{ fontSize: 11, color: '#8a909c' }}>{item.date.slice(5)}</div>
              <div style={{ fontSize: 11, color: '#4e5969' }}>{item.count}</div>
            </div>
          ))}
        </div>
      </Card>

      <AppTable
        rowKey="id"
        loading={loading}
        dataSource={data?.recent_runs || []}
        pagination={false}
        columns={[
          { title: '任务', dataIndex: 'task_name', render: (value: string) => value || '-' },
          {
            title: '状态',
            dataIndex: 'status',
            width: 110,
            render: (value: string) => {
              const meta = RUN_STATUS[value] || { text: value, color: 'default' }
              return <Tag color={meta.color}>{meta.text}</Tag>
            },
          },
          { title: '采集', dataIndex: 'item_count', width: 80 },
          { title: '新增', dataIndex: 'new_count', width: 80 },
          { title: '疑似负面', dataIndex: 'negative_count', width: 100 },
          {
            title: '开始时间',
            dataIndex: 'started_at',
            width: 180,
            render: (value: string) => (value ? formatDateTime(value) : '-'),
          },
        ]}
      />
    </div>
  )
}
