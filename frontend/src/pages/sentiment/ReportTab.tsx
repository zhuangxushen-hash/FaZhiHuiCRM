import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Tag,
  message,
} from 'antd'
import { MailOutlined, PlusOutlined, ReloadOutlined, SettingOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import MailTemplateModal from './MailTemplateModal'
import {
  SentimentReportItem,
  SentimentSetting,
  SentimentTask,
  downloadSentimentReport,
  generateSentimentReport,
  getSentimentReports,
  getSentimentSetting,
  getSentimentTasks,
  saveSentimentSetting,
  sendSentimentReport,
  testSentimentMail,
} from '../../api/sentiment'

// 报告概览摘要文案
function overviewText(record: SentimentReportItem): string {
  const overview = record.overview
  if (!overview) return '-'
  return `内容 ${overview.total} 条 / 中高风险 ${overview.midHighRiskCount} 条 / 疑似负面 ${overview.negativeCount} 条`
}

/**
 * 报告页签
 * 报告由后端统一生成五段结构（概览 / 中高风险管理 / 重复与聚集 / AI 研判摘要 / 合规声明），
 * 前端只负责生成、下载三种格式与邮件外发。
 */
export default function ReportTab() {
  const [items, setItems] = useState<SentimentReportItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(false)
  const [tasks, setTasks] = useState<SentimentTask[]>([])

  const [generateOpen, setGenerateOpen] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [generateForm] = Form.useForm()

  const [settingOpen, setSettingOpen] = useState(false)
  const [setting, setSetting] = useState<SentimentSetting | null>(null)
  const [savingSetting, setSavingSetting] = useState(false)
  const [testEmail, setTestEmail] = useState('')
  const [testing, setTesting] = useState(false)
  const [settingForm] = Form.useForm()

  const [sendTarget, setSendTarget] = useState<SentimentReportItem | null>(null)
  const [sendEmails, setSendEmails] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)

  // 拉取报告列表
  const fetchReports = async (nextPage = page, nextPageSize = pageSize) => {
    setLoading(true)
    try {
      const result = await getSentimentReports({ page: nextPage, pageSize: nextPageSize })
      setItems(result?.items || [])
      setTotal(result?.total || 0)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchReports(1, pageSize)
    void getSentimentTasks().then((rows) => setTasks(rows || []))
  }, [])

  // 打开生成弹窗，默认近 7 天
  const openGenerate = () => {
    generateForm.resetFields()
    generateForm.setFieldsValue({
      range: [dayjs().subtract(6, 'day').startOf('day'), dayjs().endOf('day')],
      task_id: undefined,
    })
    setGenerateOpen(true)
  }

  // 生成报告
  const handleGenerate = async () => {
    const values = await generateForm.validateFields()
    const range = values.range as [Dayjs, Dayjs]
    setGenerating(true)
    try {
      await generateSentimentReport({
        task_id: values.task_id || undefined,
        period_start: range[0].startOf('day').toISOString(),
        period_end: range[1].endOf('day').toISOString(),
      })
      message.success('报告已生成')
      setGenerateOpen(false)
      void fetchReports(1, pageSize)
    } finally {
      setGenerating(false)
    }
  }

  // 下载报告
  const handleDownload = async (
    record: SentimentReportItem,
    format: 'excel' | 'md' | 'html',
  ) => {
    const suffix = dayjs(record.period_start).format('YYYYMMDD')
    const extension = format === 'excel' ? 'xlsx' : format
    await downloadSentimentReport(record.id, format, `舆情报告_${suffix}.${extension}`)
  }

  // 打开邮件设置
  const openSetting = async () => {
    const data = await getSentimentSetting()
    setSetting(data)
    settingForm.setFieldsValue({
      smtp_host: data.smtp_host,
      smtp_port: data.smtp_port || 465,
      smtp_secure: data.smtp_secure,
      smtp_user: data.smtp_user,
      smtp_password: '',
      sender_name: data.sender_name,
      report_emails: data.report_emails || [],
      enabled: data.enabled,
    })
    setTestEmail((data.report_emails || [])[0] || '')
    setSettingOpen(true)
  }

  // 保存邮件设置
  const handleSaveSetting = async () => {
    const values = await settingForm.validateFields()
    setSavingSetting(true)
    try {
      const data = await saveSentimentSetting({
        smtp_host: values.smtp_host,
        smtp_port: values.smtp_port,
        smtp_secure: values.smtp_secure,
        smtp_user: values.smtp_user,
        smtp_password: values.smtp_password || undefined,
        sender_name: values.sender_name,
        report_emails: values.report_emails || [],
        enabled: values.enabled,
      })
      setSetting(data)
      message.success('邮件设置已保存')
    } finally {
      setSavingSetting(false)
    }
  }

  // 发送测试邮件
  const handleTestMail = async () => {
    if (!testEmail) {
      message.warning('请填写测试收件邮箱')
      return
    }
    setTesting(true)
    try {
      const result = await testSentimentMail(testEmail)
      message.success(result?.message || '测试邮件已发送')
    } finally {
      setTesting(false)
    }
  }

  // 发送报告邮件
  const handleSend = async () => {
    if (!sendTarget) return
    setSending(true)
    try {
      const result = await sendSentimentReport(
        sendTarget.id,
        sendEmails.length ? sendEmails : undefined,
      )
      message.success(`邮件已发送：${(result?.recipients || []).join('、')}`)
      setSendTarget(null)
      setSendEmails([])
    } finally {
      setSending(false)
    }
  }

  const columns = [
    {
      title: '报告标题',
      dataIndex: 'title',
      key: 'title',
      width: 320,
      render: (title: string) => <span style={{ fontWeight: 500 }}>{title || '-'}</span>,
    },
    {
      title: '统计区间',
      key: 'period',
      width: 220,
      render: (_: unknown, record: SentimentReportItem) =>
        `${formatDateTime(record.period_start)} 至 ${formatDateTime(record.period_end)}`,
    },
    {
      title: '概览',
      key: 'overview',
      width: 240,
      render: (_: unknown, record: SentimentReportItem) => (
        <span style={{ fontSize: 12, color: '#717785' }}>{overviewText(record)}</span>
      ),
    },
    {
      title: '生成人',
      dataIndex: 'created_by_name',
      key: 'created_by_name',
      width: 120,
      render: (value: string) => value || '-',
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
      width: 320,
      render: (_: unknown, record: SentimentReportItem) => (
        <Space size={0} wrap>
          <Button type="link" size="small" onClick={() => handleDownload(record, 'excel')}>
            下载 Excel
          </Button>
          <Button type="link" size="small" onClick={() => handleDownload(record, 'md')}>
            下载 Markdown
          </Button>
          <Button type="link" size="small" onClick={() => handleDownload(record, 'html')}>
            下载 HTML
          </Button>
          <Button
            type="link"
            size="small"
            onClick={() => {
              setSendTarget(record)
              setSendEmails([])
            }}
          >
            发送邮件
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Alert
        type="warning"
        showIcon
        message="报告中的疑似负面仅为风险提示，不等同于事实认定，对外沟通前必须人工复核。"
      />

      <div className="stitch-filter-bar">
        <Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={openGenerate}>
            生成报告
          </Button>
          <Button icon={<SettingOutlined />} onClick={openSetting}>
            邮件设置
          </Button>
          <Button icon={<MailOutlined />} onClick={() => setTemplateOpen(true)}>
            邮件模板
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => fetchReports(1, pageSize)}>
            刷新
          </Button>
        </Space>
        {setting && (
          <Tag color={setting.enabled ? 'green' : 'default'}>
            {setting.enabled ? '邮件外发已启用' : '邮件外发未启用'}
          </Tag>
        )}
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
              void fetchReports(nextPage, nextPageSize)
            },
          }}
        />
      </Card>

      <Modal
        title="生成舆情报告"
        open={generateOpen}
        onCancel={() => setGenerateOpen(false)}
        onOk={handleGenerate}
        confirmLoading={generating}
        okText="生成"
      >
        <Form form={generateForm} layout="vertical">
          <Form.Item
            name="range"
            label="统计时间范围"
            rules={[{ required: true, message: '请选择统计时间范围' }]}
          >
            <DatePicker.RangePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="task_id" label="监控任务（不选表示覆盖本组织全部任务）">
            <Select
              allowClear
              placeholder="全部任务"
              options={tasks.map((task) => ({ label: task.name, value: task.id }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="邮件设置"
        open={settingOpen}
        onCancel={() => setSettingOpen(false)}
        onOk={handleSaveSetting}
        confirmLoading={savingSetting}
        okText="保存"
        width={620}
      >
        <Form form={settingForm} layout="vertical">
          <Form.Item
            name="smtp_host"
            label="SMTP 主机"
            rules={[{ required: true, message: '请填写 SMTP 主机' }]}
          >
            <Input placeholder="例如 smtp.exmail.qq.com" />
          </Form.Item>
          <Form.Item name="smtp_port" label="SMTP 端口" initialValue={465}>
            <InputNumber style={{ width: '100%' }} min={1} max={65535} />
          </Form.Item>
          <Form.Item name="smtp_secure" label="使用 SSL" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item
            name="smtp_user"
            label="SMTP 账号"
            rules={[{ required: true, message: '请填写 SMTP 账号' }]}
          >
            <Input placeholder="发件邮箱账号" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="smtp_password"
            label={`SMTP 密码${setting?.smtp_password_set ? '（已配置，留空表示不修改）' : ''}`}
          >
            <Input.Password placeholder="授权码或密码" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="sender_name" label="发件人名称">
            <Input placeholder="显示在收件人邮箱中的发件人名称" />
          </Form.Item>
          <Form.Item name="report_emails" label="默认收件邮箱">
            <Select mode="tags" placeholder="输入邮箱后回车，可填多个" tokenSeparators={[',', ';']} />
          </Form.Item>
          <Form.Item name="enabled" label="启用邮件外发" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              placeholder="测试收件邮箱"
              value={testEmail}
              onChange={(event) => setTestEmail(event.target.value)}
            />
            <Button icon={<MailOutlined />} loading={testing} onClick={handleTestMail}>
              发送测试邮件
            </Button>
          </Space.Compact>
        </Form>
      </Modal>

      <Modal
        title="发送报告邮件"
        open={!!sendTarget}
        onCancel={() => setSendTarget(null)}
        onOk={handleSend}
        confirmLoading={sending}
        okText="发送"
      >
        {sendTarget && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: '#414753' }}>{sendTarget.title}</div>
            <Select
              mode="tags"
              placeholder="留空则使用任务或组织配置的收件人"
              value={sendEmails}
              onChange={(value) => setSendEmails(value)}
              tokenSeparators={[',', ';']}
            />
          </div>
        )}
      </Modal>

      <MailTemplateModal open={templateOpen} onClose={() => setTemplateOpen(false)} />
    </div>
  )
}
