import { useEffect, useState } from 'react'
import { Button, Card, DatePicker, Form, Input, Modal, Select, Space, Tag, Tooltip, message } from 'antd'
import {
  CameraOutlined,
  FileTextOutlined,
  LinkOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import type { Dayjs } from 'dayjs'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import { getErrorMessage } from '../../utils/error'
import {
  SentimentComplaint,
  SentimentContent,
  captureChannelsScreen,
  downloadSentimentComplaint,
  emailSentimentComplaint,
  generateSentimentComplaint,
  getSentimentComplaints,
  getSentimentContents,
  importSentimentContentLink,
  saveChannelsContent,
  submitSentimentComplaint,
} from '../../api/sentiment'

// 平台展示名
const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  kuaishou: '快手',
  xhs: '小红书',
  weibo: '微博',
  wechat: '微信公众号',
  channels: '微信视频号',
}

// AI 结论展示
const VERDICT_MAP: Record<string, { text: string; color: string }> = {
  negative: { text: '疑似负面', color: 'error' },
  neutral: { text: '中性', color: 'default' },
  positive: { text: '正面', color: 'success' },
  uncertain: { text: '无法判断', color: 'warning' },
}

// 风险等级展示
const RISK_MAP: Record<string, { text: string; color: string }> = {
  high: { text: '高', color: 'red' },
  medium: { text: '中', color: 'orange' },
  low: { text: '低', color: 'gold' },
  none: { text: '无', color: 'default' },
}

// 投诉文书内容类型
const COMPLAINT_TYPE_MAP: Record<string, { text: string; color: string }> = {
  libel: { text: '诽谤诋毁型', color: 'red' },
  ranking: { text: '不实榜单型', color: 'orange' },
  doubt: { text: '咨询质疑型', color: 'gold' },
}

// 举报处置状态：提交后由定时复查自动推进
const DISPOSAL_MAP: Record<string, { text: string; color: string }> = {
  pending: { text: '未提交', color: 'default' },
  submitted: { text: '已提交待复查', color: 'processing' },
  removed: { text: '已下架', color: 'success' },
  online: { text: '仍在线', color: 'error' },
  unknown: { text: '待人工核查', color: 'warning' },
}

/**
 * 内容库页签
 * 展示采集到的全部内容，附 AI 初筛结论，可按关键词、平台、发布时间筛选。
 */
export default function ContentTab({ isSuperAdmin = false }: { isSuperAdmin?: boolean }) {
  const [items, setItems] = useState<SentimentContent[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [platform, setPlatform] = useState<string>()
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  // 投诉文书状态
  const [complaintVisible, setComplaintVisible] = useState(false)
  const [complaints, setComplaints] = useState<SentimentComplaint[]>([])
  const [complaintLoading, setComplaintLoading] = useState(false)
  const [generatingId, setGeneratingId] = useState('')
  // 链接导入
  const [importOpen, setImportOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importForm] = Form.useForm()
  // 视频号截屏录入
  const [channelsOpen, setChannelsOpen] = useState(false)
  const [channelsLoading, setChannelsLoading] = useState(false)
  const [channelsSaving, setChannelsSaving] = useState(false)
  const [channelsShot, setChannelsShot] = useState<{ path: string; dataUrl: string } | null>(null)
  const [channelsForm] = Form.useForm()

  // 拉取内容列表
  const fetchContents = async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true)
    try {
      const result = await getSentimentContents({
        keyword: keyword || undefined,
        platform,
        from: range?.[0]?.startOf('day').toISOString(),
        to: range?.[1]?.endOf('day').toISOString(),
        page: nextPage,
        pageSize: nextPageSize,
      })
      setItems(result?.items || [])
      setTotal(result?.total || 0)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchContents(1, pageSize)
  }, [platform])

  // 保存文件到本地
  const saveComplaintFile = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  // 拉取文书列表
  const loadComplaints = async () => {
    setComplaintLoading(true)
    try {
      const result = await getSentimentComplaints({ page: 1, limit: 50 })
      setComplaints(result.data || [])
    } finally {
      setComplaintLoading(false)
    }
  }

  // 生成举报书并直接下载；内容未提及本所时由经办人确认指向性后再生成
  const handleGenerateComplaint = async (record: SentimentContent, confirmed = false) => {
    setGeneratingId(record.id)
    try {
      const result = await generateSentimentComplaint(record.id, confirmed)
      message.success(`已生成：${result.doc_title}`)
      const blob = await downloadSentimentComplaint(result.id)
      saveComplaintFile(blob, result.file_name)
      await loadComplaints()
    } catch (error) {
      const text = getErrorMessage(error as Error, '')
      if (!confirmed && text.includes('未提及本所名称')) {
        Modal.confirm({
          title: '确认内容指向本所',
          content:
            '系统检测到内容未明确提及本所名称。确认该内容确实指向本所后，将按当前被侵权主体生成举报书。',
          okText: '确认生成',
          cancelText: '取消',
          onOk: () => handleGenerateComplaint(record, true),
        })
      }
    } finally {
      setGeneratingId('')
    }
  }

  // 导入小红书链接并刷新内容列表
  const handleImportLink = async () => {
    const values = await importForm.validateFields()
    setImporting(true)
    try {
      const content = await importSentimentContentLink({
        url: String(values.url || '').trim(),
        firm_name: String(values.firm_name || '').trim() || undefined,
      })
      message.success(
        content.imported === false ? '该链接已存在，已更新抓取信息' : '链接已抓取入库，可生成举报书',
      )
      setImportOpen(false)
      await fetchContents(1, pageSize)
    } finally {
      setImporting(false)
    }
  }

  // 截取微信窗口并识别视频号文字，打开校对弹窗
  const handleCaptureChannels = async () => {
    setChannelsLoading(true)
    try {
      const result = await captureChannelsScreen()
      setChannelsShot({ path: result.shotPath, dataUrl: result.shotDataUrl })
      channelsForm.setFieldsValue({ title: '', author: '', body: result.text, firm_name: '' })
      setChannelsOpen(true)
    } catch (error) {
      message.error(getErrorMessage(error))
    } finally {
      setChannelsLoading(false)
    }
  }

  // 保存视频号截屏录入内容
  const handleSaveChannels = async () => {
    if (!channelsShot) {
      return
    }
    const values = await channelsForm.validateFields()
    setChannelsSaving(true)
    try {
      const content = await saveChannelsContent({
        shot_path: channelsShot.path,
        title: String(values.title || '').trim() || undefined,
        author: String(values.author || '').trim() || undefined,
        body: String(values.body || '').trim() || undefined,
        firm_name: String(values.firm_name || '').trim() || undefined,
      })
      message.success(
        content.imported === false ? '该内容已存在，已更新截图' : '视频号内容已录入，可生成举报书',
      )
      setChannelsOpen(false)
      await fetchContents(1, pageSize)
    } catch (error) {
      message.error(getErrorMessage(error))
    } finally {
      setChannelsSaving(false)
    }
  }

  // 打开文书列表
  const handleOpenComplaints = () => {
    setComplaintVisible(true)
    void loadComplaints()
  }

  // 下载已有文书
  const handleDownloadComplaint = async (record: SentimentComplaint) => {
    const blob = await downloadSentimentComplaint(record.id)
    saveComplaintFile(blob, record.file_name)
  }

  // 邮件外发，收件人取舆情设置里的默认收件人
  const handleEmailComplaint = async (record: SentimentComplaint) => {
    const result = await emailSentimentComplaint(record.id)
    message.success(`已发送至：${(result.recipients || []).join('、')}`)
  }

  // 标记已提交：系统从提交时间起按 24 小时 / 72 小时 / 7 天自动复查是否下架
  const handleSubmitComplaint = (record: SentimentComplaint) => {
    Modal.confirm({
      title: '标记为已提交举报',
      content:
        '标记后系统会在提交后 24 小时、72 小时、7 天自动重抓原链接，判断内容是否已下架；仍在线会提示运营跟进。',
      okText: '确认已提交',
      cancelText: '取消',
      onOk: async () => {
        await submitSentimentComplaint(record.id)
        message.success('已标记提交，系统将自动复查')
        await loadComplaints()
      },
    })
  }

  const columns = [
    {
      title: '标题 / 内容',
      dataIndex: 'title',
      key: 'title',
      width: 380,
      render: (title: string, record: SentimentContent) => (
        <div>
          <div style={{ fontWeight: 500 }}>{title || '（无标题）'}</div>
          <div style={{ fontSize: 12, color: '#717785' }}>
            {(record.body || '').slice(0, 80)}
            {(record.body || '').length > 80 ? '...' : ''}
          </div>
          {record.cover_text ? (
            <div style={{ fontSize: 12, color: '#a15c00', marginTop: 2 }}>
              封面文字：{record.cover_text.slice(0, 60)}
              {record.cover_text.length > 60 ? '...' : ''}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      title: '平台',
      dataIndex: 'platform',
      key: 'platform',
      width: 90,
      render: (value: string) => PLATFORM_LABELS[value] || value,
    },
    {
      title: '命中关键词',
      dataIndex: 'source_keyword',
      key: 'source_keyword',
      width: 130,
      render: (value: string) => (value ? <Tag>{value}</Tag> : '-'),
    },
    {
      title: '作者',
      dataIndex: 'author',
      key: 'author',
      width: 130,
      render: (value: string) => value || '-',
    },
    {
      title: '发布时间',
      dataIndex: 'publish_time',
      key: 'publish_time',
      width: 170,
      render: (value: string) => formatDateTime(value),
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
      title: '操作',
      key: 'action',
      width: 220,
      render: (_: unknown, record: SentimentContent) => (
        <Space size={0}>
          {record.url ? (
            <Button type="link" size="small" href={record.url} target="_blank">
              查看原文
            </Button>
          ) : null}
          {/* 生成举报书入口仅超级管理员可见 */}
          {isSuperAdmin && (
            <Button
              type="link"
              size="small"
              loading={generatingId === record.id}
              onClick={() => handleGenerateComplaint(record)}
            >
              生成举报书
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
          placeholder="标题/正文关键词"
          prefix={<SearchOutlined />}
          style={{ width: 220 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={() => fetchContents(1)}
        />
        <Select
          placeholder="平台"
          allowClear
          style={{ width: 130 }}
          value={platform}
          onChange={(value) => setPlatform(value)}
          options={Object.entries(PLATFORM_LABELS).map(([value, label]) => ({ value, label }))}
        />
        <DatePicker.RangePicker value={range as any} onChange={(value) => setRange(value as any)} />
        <Space>
          <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchContents(1)}>
            查询
          </Button>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => {
              setKeyword('')
              setPlatform(undefined)
              setRange(null)
              void fetchContents(1)
            }}
          >
            重置
          </Button>
          {/* 投诉文书入口仅超级管理员可见 */}
          {isSuperAdmin && (
            <Button icon={<FileTextOutlined />} onClick={handleOpenComplaints}>
              投诉文书
            </Button>
          )}
          <Button
            icon={<LinkOutlined />}
            onClick={() => {
              importForm.resetFields()
              setImportOpen(true)
            }}
          >
            导入内容链接
          </Button>
          <Button
            icon={<CameraOutlined />}
            loading={channelsLoading}
            onClick={handleCaptureChannels}
          >
            截屏录入视频号
          </Button>
        </Space>
      </div>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <AppTable
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={items}
          scroll={{ x: 1300 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage)
              setPageSize(nextPageSize)
              void fetchContents(nextPage, nextPageSize)
            },
          }}
        />
      </Card>

      <Modal
        title="导入内容链接"
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onOk={handleImportLink}
        confirmLoading={importing}
        width={560}
        destroyOnClose
      >
        <div style={{ fontSize: 12, color: '#717785', marginBottom: 12 }}>
          支持小红书笔记链接、微博博文链接与微信公众号文章链接。粘贴后系统自动抓取标题、正文、作者与发布时间并保存内容页截图作为证据。
        </div>
        <Form form={importForm} layout="vertical">
          <Form.Item
            name="url"
            label="内容链接"
            rules={[{ required: true, message: '请粘贴内容链接' }]}
          >
            <Input.TextArea
              rows={3}
              placeholder="小红书：https://www.xiaohongshu.com/explore/... ；微博：https://weibo.com/.../... ；公众号：https://mp.weixin.qq.com/s/..."
            />
          </Form.Item>
          <Form.Item
            name="firm_name"
            label="被侵权主体（律所全称）"
            extra="用于举报书抬头与指向性判定；留空时取任务或组织名称"
          >
            <Input placeholder="如：湖南炳坤律师事务所" maxLength={80} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="截屏录入微信视频号"
        open={channelsOpen}
        onCancel={() => setChannelsOpen(false)}
        onOk={handleSaveChannels}
        confirmLoading={channelsSaving}
        width={860}
        forceRender
      >
        <div style={{ fontSize: 12, color: '#717785', marginBottom: 12 }}>
          请先在微信里打开要取证的视频号内容，再点保存。截图会作为举报书证据，识别出的文字请校对后再保存。
        </div>
        {channelsShot && (
          <img
            src={channelsShot.dataUrl}
            alt="微信窗口截图"
            style={{ width: '100%', border: '1px solid #eee', borderRadius: 8, marginBottom: 12 }}
          />
        )}
        <Form form={channelsForm} layout="vertical">
          <Form.Item name="title" label="视频标题或描述">
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="author" label="视频号名称">
            <Input maxLength={60} />
          </Form.Item>
          <Form.Item name="body" label="正文 / 视频文案（识别结果，可修改）">
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item name="firm_name" label="被侵权主体（律所全称）">
            <Input maxLength={80} placeholder="如：湖南炳坤律师事务所" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="投诉文书"
        open={complaintVisible}
        onCancel={() => setComplaintVisible(false)}
        footer={null}
        width={760}
      >
        <AppTable
          rowKey="id"
          loading={complaintLoading}
          dataSource={complaints}
          pagination={false}
          columns={[
            { title: '文书标题', dataIndex: 'doc_title', key: 'doc_title' },
            {
              title: '类型',
              dataIndex: 'complaint_type',
              key: 'complaint_type',
              width: 110,
              render: (value: string) => {
                const info = COMPLAINT_TYPE_MAP[value] || COMPLAINT_TYPE_MAP.libel
                return <Tag color={info.color}>{info.text}</Tag>
              },
            },
            {
              title: '被举报账号',
              dataIndex: 'target_name',
              key: 'target_name',
              width: 140,
              render: (value: string) => value || '-',
            },
            {
              title: '处置状态',
              key: 'disposal_status',
              width: 150,
              render: (_: unknown, record: SentimentComplaint) => {
                const info = DISPOSAL_MAP[record.disposal_status || 'pending'] || DISPOSAL_MAP.pending
                return (
                  <Tooltip title={record.recheck_note || '尚未复查'}>
                    <Tag color={info.color}>{info.text}</Tag>
                  </Tooltip>
                )
              },
            },
            {
              title: '生成时间',
              dataIndex: 'created_at',
              key: 'created_at',
              width: 170,
              render: (value: string) => formatDateTime(value),
            },
            {
              title: '操作',
              key: 'action',
              width: 230,
              render: (_: unknown, record: SentimentComplaint) => (
                <Space size={0}>
                  <Button type="link" size="small" onClick={() => handleDownloadComplaint(record)}>
                    下载
                  </Button>
                  <Button type="link" size="small" onClick={() => handleEmailComplaint(record)}>
                    发邮件
                  </Button>
                  {(record.disposal_status || 'pending') === 'pending' && (
                    <Button type="link" size="small" onClick={() => handleSubmitComplaint(record)}>
                      标记已提交
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Modal>
    </div>
  )
}
