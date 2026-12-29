import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tag,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import {
  SentimentAiSetting,
  createSentimentAiSetting,
  deleteSentimentAiSetting,
  getSentimentAiRule,
  getSentimentAiSettings,
  saveSentimentAiRule,
  setDefaultSentimentAiSetting,
  testSentimentAiSetting,
  updateSentimentAiSetting,
} from '../../api/sentiment'

/**
 * AI 规则页签
 * 上半部分维护模型接入（组织内可多套，任务可指定），下半部分维护筛查提示词。
 * 未配置模型或关闭开关时，初筛自动降级为人工复核。
 */
export default function RuleTab() {
  const [form] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [isDefault, setIsDefault] = useState(false)

  // 模型接入
  const [settings, setSettings] = useState<SentimentAiSetting[]>([])
  const [settingLoading, setSettingLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<SentimentAiSetting | null>(null)
  const [settingForm] = Form.useForm()
  const [settingSaving, setSettingSaving] = useState(false)
  const [testingId, setTestingId] = useState('')

  // 读取本组织规则
  const fetchRule = async () => {
    setLoading(true)
    try {
      const rule = await getSentimentAiRule()
      form.setFieldsValue({
        relevance_prompt: rule?.relevance_prompt || '',
        negative_prompt: rule?.negative_prompt || '',
        risk_prompt: rule?.risk_prompt || '',
        enabled: rule?.enabled !== false,
      })
      setIsDefault(!!rule?.is_default)
    } finally {
      setLoading(false)
    }
  }

  // 读取本组织模型接入列表
  const fetchSettings = async () => {
    setSettingLoading(true)
    try {
      const rows = await getSentimentAiSettings()
      setSettings(rows || [])
    } finally {
      setSettingLoading(false)
    }
  }

  useEffect(() => {
    void fetchRule()
    void fetchSettings()
  }, [])

  // 保存规则
  const handleSave = async () => {
    const values = await form.validateFields()
    setSaving(true)
    try {
      await saveSentimentAiRule(values)
      message.success('规则已保存')
      setIsDefault(false)
    } finally {
      setSaving(false)
    }
  }

  // 打开新建接入
  const openCreate = () => {
    setEditing(null)
    settingForm.resetFields()
    settingForm.setFieldsValue({
      provider: 'openai',
      temperature: 0.1,
      enabled: true,
      is_default: settings.length === 0,
    })
    setModalOpen(true)
  }

  // 打开编辑接入
  const openEdit = (record: SentimentAiSetting) => {
    setEditing(record)
    settingForm.setFieldsValue({
      name: record.name,
      base_url: record.base_url || '',
      model: record.model || '',
      api_key: '',
      temperature: record.temperature ?? 0.1,
      enabled: record.enabled !== false,
      is_default: !!record.is_default,
    })
    setModalOpen(true)
  }

  // 提交接入配置
  const handleSaveSetting = async () => {
    const values = await settingForm.validateFields()
    setSettingSaving(true)
    try {
      if (editing) {
        await updateSentimentAiSetting(editing.id, {
          name: values.name,
          base_url: values.base_url,
          model: values.model,
          api_key: values.api_key || undefined,
          temperature: values.temperature,
          enabled: values.enabled,
          is_default: values.is_default,
        })
        message.success('接入已更新')
      } else {
        await createSentimentAiSetting({
          name: values.name,
          provider: values.provider,
          base_url: values.base_url,
          model: values.model,
          api_key: values.api_key || undefined,
          temperature: values.temperature,
          enabled: values.enabled,
          is_default: values.is_default,
        })
        message.success('接入已创建')
      }
      setModalOpen(false)
      void fetchSettings()
    } finally {
      setSettingSaving(false)
    }
  }

  // 测试接入连接
  const handleTest = async (record: SentimentAiSetting) => {
    setTestingId(record.id)
    try {
      const result = await testSentimentAiSetting(record.id)
      if (result.status === 'success') {
        message.success(`连接成功，模型返回：${result.reply || 'OK'}`)
      } else {
        message.error(result.message || '连接失败')
      }
      void fetchSettings()
    } finally {
      setTestingId('')
    }
  }

  // 设为默认接入
  const handleSetDefault = async (record: SentimentAiSetting) => {
    await setDefaultSentimentAiSetting(record.id)
    message.success('已设为默认接入')
    void fetchSettings()
  }

  // 删除接入
  const handleDelete = async (record: SentimentAiSetting) => {
    await deleteSentimentAiSetting(record.id)
    message.success('接入已删除')
    void fetchSettings()
  }

  // 测试状态展示
  const testTag = (record: SentimentAiSetting) => {
    if (record.last_test_status === 'success') return <Tag color="success">连接正常</Tag>
    if (record.last_test_status === 'failed') return <Tag color="error">连接失败</Tag>
    return <Tag>未测试</Tag>
  }

  const columns = [
    {
      title: '接入名称',
      dataIndex: 'name',
      key: 'name',
      width: 160,
      render: (value: string, record: SentimentAiSetting) => (
        <Space size={6}>
          <span style={{ fontWeight: 500 }}>{value}</span>
          {record.is_default && <Tag color="blue">默认</Tag>}
        </Space>
      ),
    },
    {
      title: '接口与模型',
      key: 'endpoint',
      width: 300,
      render: (_: unknown, record: SentimentAiSetting) => (
        <div>
          <div>{record.model || '-'}</div>
          <div style={{ fontSize: 12, color: '#717785' }}>{record.base_url || '-'}</div>
        </div>
      ),
    },
    {
      title: '密钥',
      dataIndex: 'api_key_hint',
      key: 'api_key_hint',
      width: 130,
      render: (value: string) => value || '未配置',
    },
    {
      title: '状态',
      key: 'status',
      width: 180,
      render: (_: unknown, record: SentimentAiSetting) => (
        <Space size={6} wrap>
          {record.enabled ? <Tag color="success">已启用</Tag> : <Tag>已停用</Tag>}
          {testTag(record)}
        </Space>
      ),
    },
    {
      title: '最近测试',
      dataIndex: 'last_test_at',
      key: 'last_test_at',
      width: 160,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '操作',
      key: 'action',
      width: 260,
      render: (_: unknown, record: SentimentAiSetting) => (
        <Space size={0} wrap>
          <Button
            type="link"
            size="small"
            loading={testingId === record.id}
            onClick={() => handleTest(record)}
          >
            测试
          </Button>
          {!record.is_default && (
            <Button type="link" size="small" onClick={() => handleSetDefault(record)}>
              设为默认
            </Button>
          )}
          <Button type="link" size="small" onClick={() => openEdit(record)}>
            编辑
          </Button>
          <Popconfirm title="确认删除该接入？" onConfirm={() => handleDelete(record)}>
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
      <Alert
        type="info"
        showIcon
        message="任务未指定接入时使用默认接入；都没有时使用系统内置模型。模型调用失败的内容会自动进入待人工复核"
      />

      <Card
        title="模型接入"
        style={{ borderRadius: 16 }}
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => fetchSettings()}>
              刷新
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新建接入
            </Button>
          </Space>
        }
        styles={{ body: { padding: 0 } }}
      >
        <AppTable
          rowKey="id"
          loading={settingLoading}
          columns={columns}
          dataSource={settings}
          pagination={false}
          scroll={{ x: 1100 }}
        />
      </Card>

      <Card title="筛查规则" style={{ borderRadius: 16 }} loading={loading}>
        <Form form={form} layout="vertical">
          <Form.Item name="enabled" label="启用 AI 初筛" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item
            name="relevance_prompt"
            label="相关性判断"
            extra={isDefault ? '当前使用系统默认规则' : undefined}
          >
            <Input.TextArea rows={3} placeholder="留空使用默认规则：判断内容是否直接提及目标律所" />
          </Form.Item>
          <Form.Item name="negative_prompt" label="疑似负面判断">
            <Input.TextArea rows={4} placeholder="留空使用默认规则：投诉、纠纷、收费争议等" />
          </Form.Item>
          <Form.Item name="risk_prompt" label="风险等级评定">
            <Input.TextArea rows={4} placeholder="留空使用默认规则：高/中/低/无 的判定口径" />
          </Form.Item>
          <Space>
            <Button type="primary" loading={saving} onClick={handleSave}>
              保存规则
            </Button>
            <Button onClick={() => fetchRule()}>重新加载</Button>
          </Space>
        </Form>
      </Card>

      <Modal
        title={editing ? '编辑模型接入' : '新建模型接入'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSaveSetting}
        confirmLoading={settingSaving}
        destroyOnClose
        width={620}
      >
        <Form form={settingForm} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item name="name" label="接入名称" rules={[{ required: true, message: '请填写接入名称' }]}>
            <Input placeholder="如：本地 DeepSeek 接入" maxLength={40} />
          </Form.Item>
          <Form.Item
            name="base_url"
            label="接口地址"
            extra="OpenAI 兼容协议，填到 /v1 为止，例如 http://127.0.0.1:8000/v1"
          >
            <Input placeholder="https://api.openai.com/v1" autoComplete="off" />
          </Form.Item>
          <Form.Item name="model" label="模型名称" extra="填写服务端提供的模型标识">
            <Input placeholder="如 deepseek-v4-flash" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="api_key"
            label={`接口密钥${editing?.has_api_key ? `（${editing.api_key_hint}，留空表示不修改）` : ''}`}
          >
            <Input.Password placeholder="以服务商控制台提供的密钥为准" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="temperature" label="温度" tooltip="越低判定越稳定，舆情初筛建议 0.1">
            <InputNumber min={0} max={1} step={0.1} style={{ width: 160 }} />
          </Form.Item>
          <Space size={32}>
            <Form.Item name="enabled" label="启用接入" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              name="is_default"
              label="设为默认接入"
              valuePropName="checked"
              tooltip="任务未指定接入时使用默认接入"
            >
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  )
}
