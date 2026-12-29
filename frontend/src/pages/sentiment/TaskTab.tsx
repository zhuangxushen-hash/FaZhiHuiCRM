import { useEffect, useState } from 'react'
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined, PlayCircleOutlined, SearchOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import { getOrganizations } from '../../api/organization'
import {
  SentimentAccount,
  SentimentAiSetting,
  SentimentMailTemplate,
  SentimentProxy,
  SentimentTask,
  createSentimentTask,
  deleteSentimentTask,
  getSentimentAccounts,
  getSentimentAiSettings,
  getSentimentMailTemplates,
  getSentimentProxies,
  getSentimentTasks,
  runSentimentTask,
  updateSentimentTask,
} from '../../api/sentiment'

// 常用定时频率，自定义表达式可直接编辑
const CRON_OPTIONS = [
  { label: '手动运行（不自动）', value: '' },
  { label: '每天 09:00', value: '0 9 * * *' },
  { label: '每天 18:00', value: '0 18 * * *' },
  { label: '每 6 小时', value: '0 */6 * * *' },
  { label: '每周一 09:00', value: '0 9 * * 1' },
]

// 平台展示名
const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音',
  kuaishou: '快手',
  xhs: '小红书',
  weibo: '微博',
}

interface TaskTabProps {
  isSuperAdmin: boolean
}

/**
 * 监控任务页签
 * 客户只维护关键词与律所信息；账号由平台统一调度，超管可指定账号。
 */
export default function TaskTab({ isSuperAdmin }: TaskTabProps) {
  const [tasks, setTasks] = useState<SentimentTask[]>([])
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<SentimentTask | null>(null)
  const [accounts, setAccounts] = useState<SentimentAccount[]>([])
  const [proxies, setProxies] = useState<SentimentProxy[]>([])
  // 任务可绑定的 AI 接入与邮件模板（按任务归属组织加载）
  const [aiSettings, setAiSettings] = useState<SentimentAiSetting[]>([])
  const [mailTemplates, setMailTemplates] = useState<SentimentMailTemplate[]>([])
  const [organizations, setOrganizations] = useState<Array<{ id: string; name: string }>>([])
  const [submitting, setSubmitting] = useState(false)
  const [form] = Form.useForm()
  // 已选平台，用于过滤可指定的采集账号，避免抖音账号跑小红书任务
  const selectedPlatforms: string[] = Form.useWatch('platforms', form) || []

  // 拉取任务列表
  const fetchTasks = async () => {
    setLoading(true)
    try {
      const rows = await getSentimentTasks({ keyword })
      setTasks(rows || [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchTasks()
  }, [])

  // 超管才需要账号下拉、代理下拉与组织下拉
  useEffect(() => {
    if (!isSuperAdmin) return
    void getSentimentAccounts().then((rows) => setAccounts(rows || []))
    void getSentimentProxies().then((rows) => setProxies(rows || []))
    void getOrganizations().then((rows) => setOrganizations(rows || []))
  }, [isSuperAdmin])

  // 加载指定组织可绑定的 AI 接入与邮件模板
  const loadBindOptions = async (organizationId?: string) => {
    if (isSuperAdmin && !organizationId) {
      setAiSettings([])
      setMailTemplates([])
      return
    }
    const [aiRows, templateRows] = await Promise.all([
      getSentimentAiSettings(organizationId),
      getSentimentMailTemplates(organizationId),
    ])
    setAiSettings(aiRows || [])
    setMailTemplates(templateRows || [])
  }

  // 非超管固定本组织，进入页面即可加载
  useEffect(() => {
    if (isSuperAdmin) return
    void loadBindOptions()
  }, [isSuperAdmin])

  // 打开新建弹窗
  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({
      platforms: ['douyin'],
      crawl_days: 7,
      max_pages: 10,
      max_items: 200,
      search_sort: 2,
      collect_comments: false,
      strict_match: false,
      cover_ocr: true,
      cron: '',
      enabled: true,
    })
    if (isSuperAdmin) {
      setAiSettings([])
      setMailTemplates([])
    }
    setModalOpen(true)
  }

  // 打开编辑弹窗
  const openEdit = (task: SentimentTask) => {
    setEditing(task)
    form.setFieldsValue({
      organization_id: task.organization_id,
      name: task.name,
      law_firm_name: task.law_firm_name,
      aliases: task.aliases || [],
      keywords: task.keywords || [],
      exclude_words: task.exclude_words || [],
      platforms: task.platforms || ['douyin'],
      crawl_days: task.crawl_days,
      max_pages: task.max_pages,
      max_items: task.max_items,
      search_sort: task.search_sort ?? 2,
      collect_comments: task.collect_comments,
      strict_match: task.strict_match ?? false,
      cover_ocr: task.cover_ocr ?? true,
      account_id: task.account_id || undefined,
      proxy_id: task.proxy_id || undefined,
      ai_setting_id: task.ai_setting_id || undefined,
      mail_template_id: task.mail_template_id || undefined,
      cron: task.cron || '',
      enabled: task.enabled,
    })
    void loadBindOptions(task.organization_id)
    setModalOpen(true)
  }

  // 提交新建/编辑
  const handleSubmit = async () => {
    const values = await form.validateFields()
    setSubmitting(true)
    try {
      const payload = {
        ...values,
        cron: values.cron || null,
        account_id: values.account_id || null,
        proxy_id: values.proxy_id || null,
        ai_setting_id: values.ai_setting_id || null,
        mail_template_id: values.mail_template_id || null,
      }
      if (editing) {
        await updateSentimentTask(editing.id, payload)
        message.success('任务已更新')
      } else {
        await createSentimentTask(payload)
        message.success('任务已创建')
      }
      setModalOpen(false)
      void fetchTasks()
    } finally {
      setSubmitting(false)
    }
  }

  // 立即运行
  const handleRun = async (task: SentimentTask) => {
    try {
      await runSentimentTask(task.id)
      message.success('已提交运行，可在运行中心查看进度')
      void fetchTasks()
    } catch {
      // 错误提示由请求拦截器统一处理
    }
  }

  // 删除任务
  const handleDelete = async (task: SentimentTask) => {
    await deleteSentimentTask(task.id)
    message.success('任务已删除')
    void fetchTasks()
  }

  const columns = [
    ...(isSuperAdmin
      ? [
          {
            title: '所属组织',
            dataIndex: 'organization_id',
            key: 'organization_id',
            width: 170,
            render: (value: string) =>
              organizations.find((item) => item.id === value)?.name || value,
          },
        ]
      : []),
    {
      title: '任务名称',
      dataIndex: 'name',
      key: 'name',
      width: 200,
      render: (value: string, record: SentimentTask) => (
        <div>
          <div style={{ fontWeight: 500 }}>{value}</div>
          <div style={{ fontSize: 12, color: '#717785' }}>{record.law_firm_name}</div>
        </div>
      ),
    },
    {
      title: '关键词',
      dataIndex: 'keywords',
      key: 'keywords',
      width: 260,
      render: (words: string[]) => (
        <Space size={[4, 4]} wrap>
          {(words || []).slice(0, 4).map((word) => (
            <Tag key={word}>{word}</Tag>
          ))}
          {(words || []).length > 4 && <Tag>+{(words || []).length - 4}</Tag>}
        </Space>
      ),
    },
    {
      title: '平台',
      dataIndex: 'platforms',
      key: 'platforms',
      width: 110,
      render: (platforms: string[]) =>
        (platforms || []).map((item) => PLATFORM_LABELS[item] || item).join('、'),
    },
    {
      title: '采集范围',
      key: 'range',
      width: 160,
      render: (_: unknown, record: SentimentTask) =>
        `近 ${record.crawl_days} 天 / ${record.max_pages} 页 / ${record.max_items} 条`,
    },
    {
      title: '运行频率',
      dataIndex: 'cron',
      key: 'cron',
      width: 140,
      render: (cron: string) =>
        cron ? CRON_OPTIONS.find((item) => item.value === cron)?.label || cron : '仅手动',
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      key: 'enabled',
      width: 90,
      render: (enabled: boolean) =>
        enabled ? <Tag color="success">已启用</Tag> : <Tag>已暂停</Tag>,
    },
    {
      title: '最近运行',
      dataIndex: 'last_run_at',
      key: 'last_run_at',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '操作',
      key: 'action',
      width: 200,
      render: (_: unknown, record: SentimentTask) => (
        <Space size={0}>
          <Button type="link" size="small" icon={<PlayCircleOutlined />} onClick={() => handleRun(record)}>
            运行
          </Button>
          <Button type="link" size="small" onClick={() => openEdit(record)}>
            编辑
          </Button>
          <Popconfirm title="确认删除该任务？历史采集内容会保留" onConfirm={() => handleDelete(record)}>
            <Button type="link" size="small" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="stitch-filter-bar">
        <Input
          placeholder="任务名称"
          prefix={<SearchOutlined />}
          style={{ width: 220 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={() => fetchTasks()}
        />
        <Space>
          <Button type="primary" icon={<SearchOutlined />} onClick={() => fetchTasks()}>
            查询
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => setKeyword('')}>
            重置
          </Button>
        </Space>
        <div style={{ marginLeft: 'auto' }}>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建任务
          </Button>
        </div>
      </div>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <AppTable
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={tasks}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          scroll={{ x: 1400 }}
        />
      </Card>

      <Modal
        title={editing ? '编辑监控任务' : '新建监控任务'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSubmit}
        confirmLoading={submitting}
        width={720}
        destroyOnClose
      >
        <Form
          form={form}
          layout="vertical"
          style={{ marginTop: 12 }}
          onValuesChange={(changed) => {
            // 超管切换归属组织后，重新加载该组织的接入与模板选项
            if (isSuperAdmin && changed.organization_id !== undefined) {
              form.setFieldsValue({ ai_setting_id: undefined, mail_template_id: undefined })
              void loadBindOptions(changed.organization_id)
            }
          }}
        >
          {isSuperAdmin && (
            <Form.Item
              name="organization_id"
              label="所属组织"
              rules={[{ required: true, message: '请选择任务归属组织' }]}
              extra="舆情任务按组织隔离，数据只对该组织可见"
            >
              <Select
                placeholder="选择组织"
                options={organizations.map((item) => ({ label: item.name, value: item.id }))}
              />
            </Form.Item>
          )}
          <Form.Item name="name" label="任务名称" rules={[{ required: true, message: '请填写任务名称' }]}>
            <Input placeholder="如：某某律所 抖音口碑监控" maxLength={60} />
          </Form.Item>
          <Form.Item
            name="law_firm_name"
            label="律所名称"
            rules={[{ required: true, message: '请填写律所名称' }]}
            extra="默认取组织名称，可按需修改"
          >
            <Input placeholder="被监控律所全称" maxLength={80} />
          </Form.Item>
          <Form.Item name="aliases" label="律所别名" extra="简称、品牌名等，用于扩大召回">
            <Select mode="tags" placeholder="输入后回车添加" tokenSeparators={[',', '，']} />
          </Form.Item>
          <Form.Item
            name="keywords"
            label="搜索关键词"
            rules={[{ required: true, message: '请至少填写一个关键词' }]}
          >
            <Select mode="tags" placeholder="输入后回车添加" tokenSeparators={[',', '，']} />
          </Form.Item>
          <Form.Item name="exclude_words" label="排除词" extra="命中的内容会被丢弃">
            <Select mode="tags" placeholder="输入后回车添加" tokenSeparators={[',', '，']} />
          </Form.Item>
          <Form.Item
            name="platforms"
            label="采集平台"
            rules={[{ required: true, message: '请选择平台' }]}
          >
            <Select
              mode="multiple"
              options={[
                { label: '抖音', value: 'douyin' },
                { label: '小红书', value: 'xhs' },
                { label: '微博', value: 'weibo' },
              ]}
              placeholder="请选择采集平台"
            />
          </Form.Item>
          <Space size={16} style={{ display: 'flex' }}>
            <Form.Item name="crawl_days" label="采集范围（天）" style={{ flex: 1 }}>
              <InputNumber min={1} max={180} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="max_pages" label="最大页数" style={{ flex: 1 }}>
              <InputNumber min={1} max={50} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="max_items" label="最大条数" style={{ flex: 1 }}>
              <InputNumber min={10} max={2000} step={10} style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Form.Item
            name="search_sort"
            label="搜索排序"
            tooltip="最新发布按时间倒序，多次巡检结果稳定，适合品牌监测；综合排序结果每次不同，容易漏采"
          >
            <Select
              options={[
                { label: '最新发布（推荐）', value: 2 },
                { label: '综合排序', value: 0 },
              ]}
            />
          </Form.Item>
          <Form.Item name="cron" label="运行频率">
            <Select options={CRON_OPTIONS} placeholder="选择或输入定时表达式" />
          </Form.Item>
          {isSuperAdmin && (
            <Form.Item
              name="account_id"
              label="指定采集账号"
              extra="不指定时自动选择可用账号"
            >
              <Select
                allowClear
                placeholder="自动选择"
                options={accounts
                  .filter(
                    (item) =>
                      !selectedPlatforms.length || selectedPlatforms.includes(item.platform),
                  )
                  .map((item) => ({
                    label: `${item.name}（${PLATFORM_LABELS[item.platform] || item.platform} · ${
                      item.status === 'valid' ? '有效' : '未登录'
                    }）`,
                    value: item.id,
                  }))}
              />
            </Form.Item>
          )}
          {isSuperAdmin && (
            <Form.Item
              name="proxy_id"
              label="采集代理"
              extra="不指定时直连；绑定后从代理出口采集，用于分散 IP"
            >
              <Select
                allowClear
                placeholder="直连"
                options={proxies.map((item) => ({
                  label: `${item.name}（${item.status === 'active' ? '可用' : item.status === 'disabled' ? '已停用' : '待检测'}）`,
                  value: item.id,
                  disabled: item.status === 'disabled',
                }))}
              />
            </Form.Item>
          )}
          <Form.Item
            name="ai_setting_id"
            label="AI 接入"
            extra="不指定时使用组织默认接入；未配置接入则使用系统内置模型"
          >
            <Select
              allowClear
              placeholder={
                isSuperAdmin && !aiSettings.length ? '请先选择所属组织' : '组织默认接入'
              }
              options={aiSettings.map((item) => ({
                label: `${item.name}（${item.model || '未填模型'}）${item.is_default ? ' · 默认' : ''}${item.enabled ? '' : ' · 已停用'}`,
                value: item.id,
                disabled: !item.enabled,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="mail_template_id"
            label="报告邮件模板"
            extra="不指定时使用组织启用模板；都没有则使用系统内置版式"
          >
            <Select
              allowClear
              placeholder={
                isSuperAdmin && !mailTemplates.length ? '请先选择所属组织' : '组织启用模板'
              }
              options={mailTemplates.map((item) => ({
                label: `${item.name}${item.is_active ? ' · 启用中' : ''}`,
                value: item.id,
              }))}
            />
          </Form.Item>
          <Space size={32}>
            <Form.Item name="collect_comments" label="采集评论" valuePropName="checked">
              <Switch disabled />
            </Form.Item>
            <Form.Item
              name="cover_ocr"
              label="识别封面文字"
              valuePropName="checked"
              tooltip="识别视频封面上的文字，能发现标题没写品牌名、但画面里出现品牌名的内容"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              name="strict_match"
              label="仅保留命中关键词"
              valuePropName="checked"
              tooltip="开启后，标题、正文、封面文字都没命中关键词或别名的内容会在入库前被过滤掉"
            >
              <Switch />
            </Form.Item>
            <Form.Item name="enabled" label="启用任务" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <div style={{ fontSize: 12, color: '#717785' }}>
            评论采集将在后续版本开放；品牌名监测建议同时填写别名（如「炳坤」），否则标题只写简称的内容会被判为噪音
          </div>
        </Form>
      </Modal>
    </div>
  )
}
