import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Drawer,
  Input,
  Select,
  Space,
  Tag,
  message,
} from 'antd'
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import {
  SentimentLead,
  getLegacyOpinions,
  getSentimentLeads,
  reviewSentimentLead,
} from '../../api/sentiment'

// 平台展示名
const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  kuaishou: '快手',
  xhs: '小红书',
  weibo: '微博',
  wechat: '微信',
  baidu: '百度',
  other: '其他',
}

// 风险等级展示
const RISK_MAP: Record<string, { text: string; color: string }> = {
  high: { text: '高', color: 'red' },
  medium: { text: '中', color: 'orange' },
  low: { text: '低', color: 'gold' },
  none: { text: '无', color: 'default' },
}

// 复核状态展示
const REVIEW_MAP: Record<string, { text: string; color: string }> = {
  pending: { text: '待复核', color: 'warning' },
  confirmed: { text: '确认负面', color: 'error' },
  dismissed: { text: '已排除', color: 'default' },
}

// AI 结论展示
const VERDICT_MAP: Record<string, { text: string; color: string }> = {
  negative: { text: '疑似负面', color: 'error' },
  neutral: { text: '中性', color: 'default' },
  positive: { text: '正面', color: 'success' },
  uncertain: { text: '无法判断', color: 'warning' },
}

// 维度标注展示顺序与名称，前端只做展示，口径由后端 AI 初筛统一
const DIMENSION_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'subject', label: '主体指向' },
  { key: 'content_type', label: '内容类型' },
  { key: 'tort_type', label: '侵权类型' },
  { key: 'spread_level', label: '传播量级' },
  { key: 'emotion_level', label: '情绪强度' },
  { key: 'action_advice', label: '处置建议' },
]

/**
 * 疑似负面线索页签
 * 新版采集线索与旧舆情模块历史记录合并展示，历史记录只读。
 * 页面固定展示合规声明，任何线索都不得作为事实认定依据。
 */
export default function LeadTab() {
  const [items, setItems] = useState<SentimentLead[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [disclaimer, setDisclaimer] = useState('AI 仅作疑似负面线索筛查，不代表事实认定')
  const [reviewStatus, setReviewStatus] = useState<string>()
  const [riskLevel, setRiskLevel] = useState<string>()
  const [keyword, setKeyword] = useState('')
  const [includeLegacy, setIncludeLegacy] = useState(true)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [detail, setDetail] = useState<SentimentLead | null>(null)

  // 拉取线索列表，必要时并入旧模块历史记录
  const fetchLeads = async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true)
    try {
      const result = await getSentimentLeads({
        review_status: reviewStatus,
        risk_level: riskLevel,
        keyword: keyword || undefined,
        page: nextPage,
        pageSize: nextPageSize,
      })
      let rows = result?.items || []
      let count = result?.total || 0
      if (result?.disclaimer) {
        setDisclaimer(result.disclaimer)
      }
      if (includeLegacy) {
        const legacy = await getLegacyOpinions({ page: nextPage, pageSize: nextPageSize })
        rows = [...rows, ...(legacy?.items || [])]
        count += legacy?.total || 0
      }
      setItems(rows)
      setTotal(count)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchLeads(1, pageSize)
  }, [reviewStatus, riskLevel, includeLegacy])

  // 人工复核
  const handleReview = async (record: SentimentLead, status: string) => {
    if (record.source === 'legacy') {
      message.warning('历史记录为只读，不支持复核')
      return
    }
    await reviewSentimentLead(record.id, { review_status: status })
    message.success('复核结果已保存')
    void fetchLeads()
  }

  const columns = [
    {
      title: '内容摘要',
      key: 'summary',
      width: 380,
      render: (_: unknown, record: SentimentLead) => (
        <div>
          <div style={{ fontWeight: 500 }}>{record.content?.title || '（无标题）'}</div>
          <div style={{ fontSize: 12, color: '#717785' }}>
            {(record.content?.body || '').slice(0, 80)}
            {(record.content?.body || '').length > 80 ? '...' : ''}
          </div>
        </div>
      ),
    },
    {
      title: '平台',
      key: 'platform',
      width: 90,
      render: (_: unknown, record: SentimentLead) =>
        PLATFORM_LABELS[record.content?.platform] || record.content?.platform || '-',
    },
    {
      title: 'AI 结论',
      dataIndex: 'ai_verdict',
      key: 'ai_verdict',
      width: 110,
      render: (value: string) => {
        const info = VERDICT_MAP[value] || VERDICT_MAP.uncertain
        return <Tag color={info.color}>{info.text}</Tag>
      },
    },
    {
      title: '风险等级',
      dataIndex: 'risk_level',
      key: 'risk_level',
      width: 100,
      render: (value: string) => {
        const info = RISK_MAP[value] || RISK_MAP.none
        return <Tag color={info.color}>{info.text}</Tag>
      },
    },
    {
      title: '维度标注',
      key: 'dimensions',
      width: 240,
      render: (_: unknown, record: SentimentLead) => {
        const dims = record.dimensions || {}
        if (!dims.content_type && !dims.tort_type && !dims.action_advice) {
          return <span style={{ color: '#a3a8b3' }}>未标注</span>
        }
        return (
          <Space size={4} wrap>
            {dims.content_type && <Tag color="blue">{dims.content_type}</Tag>}
            {dims.tort_type && dims.tort_type !== '无' && (
              <Tag color="volcano">{dims.tort_type}</Tag>
            )}
            {dims.action_advice && <Tag color="magenta">{dims.action_advice}</Tag>}
          </Space>
        )
      },
    },
    {
      title: '复核状态',
      dataIndex: 'review_status',
      key: 'review_status',
      width: 110,
      render: (value: string) => {
        const info = REVIEW_MAP[value] || REVIEW_MAP.pending
        return <Tag color={info.color}>{info.text}</Tag>
      },
    },
    {
      title: '来源',
      dataIndex: 'source',
      key: 'source',
      width: 90,
      render: (value: string) =>
        value === 'legacy' ? <Tag>历史记录</Tag> : <Tag color="blue">AI 初筛</Tag>,
    },
    {
      title: '发布时间',
      key: 'publish_time',
      width: 170,
      render: (_: unknown, record: SentimentLead) =>
        formatDateTime(record.content?.publish_time || record.created_at),
    },
    {
      title: '操作',
      key: 'action',
      width: 220,
      render: (_: unknown, record: SentimentLead) => (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => setDetail(record)}>
            详情
          </Button>
          {record.source !== 'legacy' && record.review_status === 'pending' && (
            <>
              <Button type="link" size="small" onClick={() => handleReview(record, 'confirmed')}>
                确认负面
              </Button>
              <Button type="link" size="small" onClick={() => handleReview(record, 'dismissed')}>
                排除
              </Button>
            </>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Alert type="warning" showIcon message={disclaimer} />

      <div className="stitch-filter-bar">
        <Input
          placeholder="内容关键词"
          prefix={<SearchOutlined />}
          style={{ width: 200 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={() => fetchLeads(1)}
        />
        <Select
          placeholder="复核状态"
          allowClear
          style={{ width: 130 }}
          value={reviewStatus}
          onChange={(value) => setReviewStatus(value)}
          options={[
            { label: '待复核', value: 'pending' },
            { label: '确认负面', value: 'confirmed' },
            { label: '已排除', value: 'dismissed' },
          ]}
        />
        <Select
          placeholder="风险等级"
          allowClear
          style={{ width: 130 }}
          value={riskLevel}
          onChange={(value) => setRiskLevel(value)}
          options={[
            { label: '高', value: 'high' },
            { label: '中', value: 'medium' },
            { label: '低', value: 'low' },
            { label: '无', value: 'none' },
          ]}
        />
        <Select
          style={{ width: 170 }}
          value={includeLegacy ? 'yes' : 'no'}
          onChange={(value) => setIncludeLegacy(value === 'yes')}
          options={[
            { label: '含历史舆情记录', value: 'yes' },
            { label: '仅新采集线索', value: 'no' },
          ]}
        />
        <Space>
          <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchLeads(1)}>
            查询
          </Button>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              setKeyword('')
              setReviewStatus(undefined)
              setRiskLevel(undefined)
              void fetchLeads(1)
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
          dataSource={items}
          scroll={{ x: 1540 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage)
              setPageSize(nextPageSize)
              void fetchLeads(nextPage, nextPageSize)
            },
          }}
        />
      </Card>

      <Drawer
        title="线索详情"
        width={560}
        open={!!detail}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>{detail.content?.title || '（无标题）'}</div>
              <div style={{ whiteSpace: 'pre-wrap', color: '#414753' }}>{detail.content?.body}</div>
            </div>
            <div style={{ fontSize: 13, color: '#717785' }}>
              平台：{PLATFORM_LABELS[detail.content?.platform] || detail.content?.platform}
              <br />
              作者：{detail.content?.author || '-'}
              <br />
              发布时间：{formatDateTime(detail.content?.publish_time)}
              <br />
              命中关键词：{detail.content?.source_keyword || '-'}
            </div>
            <div>
              <div style={{ fontWeight: 500, marginBottom: 4 }}>AI 判定依据</div>
              <div style={{ color: '#414753' }}>{detail.evidence || '-'}</div>
            </div>
            <div>
              <div style={{ fontWeight: 500, marginBottom: 6 }}>维度标注</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {DIMENSION_FIELDS.map((field) => (
                  <div key={field.key} style={{ fontSize: 13, color: '#414753' }}>
                    <span style={{ color: '#717785' }}>{field.label}：</span>
                    {detail.dimensions?.[field.key as keyof NonNullable<SentimentLead['dimensions']>] ||
                      '未标注'}
                  </div>
                ))}
              </div>
            </div>
            <Alert type="warning" showIcon message={detail.disclaimer || disclaimer} />
            {detail.content?.url && (
              <Button type="primary" href={detail.content.url} target="_blank">
                打开原文链接
              </Button>
            )}
          </div>
        )}
      </Drawer>
    </div>
  )
}
