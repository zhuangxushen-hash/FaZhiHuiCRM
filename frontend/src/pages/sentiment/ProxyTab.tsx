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
  Select,
  Space,
  Tag,
  Tooltip,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import {
  SentimentProxy,
  checkSentimentProxy,
  createSentimentProxy,
  deleteSentimentProxy,
  getSentimentProxies,
  updateSentimentProxy,
} from '../../api/sentiment'

// 代理状态展示
const STATUS_META: Record<string, { label: string; color: string }> = {
  active: { label: '可用', color: 'success' },
  standby: { label: '待检测', color: 'default' },
  disabled: { label: '已停用', color: 'error' },
}

// 代理来源
const PROVIDER_OPTIONS = [
  { label: '手动录入', value: 'manual' },
  { label: '代理服务商', value: 'vendor' },
]

/**
 * 代理资源页签
 * 采集代理属于平台共享资源，地址含账号密码，列表只展示掩码。
 * 任务绑定代理后从该出口采集，用于分散 IP、降低账号风控。
 */
export default function ProxyTab() {
  const [rows, setRows] = useState<SentimentProxy[]>([])
  const [loading, setLoading] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<SentimentProxy | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [checkingId, setCheckingId] = useState('')
  const [form] = Form.useForm()

  // 拉取代理列表
  const fetchRows = async () => {
    setLoading(true)
    try {
      const list = await getSentimentProxies()
      setRows(list || [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchRows()
  }, [])

  // 打开新建弹窗
  const openCreate = () => {
    setEditing(null)
    form.resetFields()
    form.setFieldsValue({ provider: 'manual', max_concurrency: 1 })
    setModalOpen(true)
  }

  // 打开编辑弹窗
  const openEdit = (record: SentimentProxy) => {
    setEditing(record)
    form.setFieldsValue({
      name: record.name,
      provider: record.provider || 'manual',
      proxy_url: '',
      status: record.status,
      max_concurrency: record.max_concurrency,
      notes: record.notes || '',
    })
    setModalOpen(true)
  }

  // 提交新建/编辑
  const handleSubmit = async () => {
    const values = await form.validateFields()
    setSubmitting(true)
    try {
      if (editing) {
        await updateSentimentProxy(editing.id, {
          name: values.name,
          provider: values.provider,
          proxy_url: values.proxy_url || undefined,
          status: values.status,
          max_concurrency: values.max_concurrency,
          notes: values.notes,
        })
        message.success('代理已更新，地址变更后需重新检测')
      } else {
        await createSentimentProxy({
          name: values.name,
          provider: values.provider,
          proxy_url: values.proxy_url,
          max_concurrency: values.max_concurrency,
          notes: values.notes,
        })
        message.success('代理已添加，请点击检测确认可用')
      }
      setModalOpen(false)
      void fetchRows()
    } finally {
      setSubmitting(false)
    }
  }

  // 检测代理连通性
  const handleCheck = async (record: SentimentProxy) => {
    setCheckingId(record.id)
    try {
      const result = await checkSentimentProxy(record.id)
      if (result.status === 'active') {
        message.success('代理可用')
      } else {
        message.error(result.last_error || '代理不可用')
      }
      void fetchRows()
    } finally {
      setCheckingId('')
    }
  }

  // 删除代理
  const handleDelete = async (record: SentimentProxy) => {
    await deleteSentimentProxy(record.id)
    message.success('代理已删除')
    void fetchRows()
  }

  const columns = [
    {
      title: '代理名称',
      dataIndex: 'name',
      key: 'name',
      width: 180,
      render: (value: string) => <span style={{ fontWeight: 500 }}>{value}</span>,
    },
    {
      title: '代理地址',
      dataIndex: 'proxy_hint',
      key: 'proxy_hint',
      width: 260,
      render: (value: string) => value || '-',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (value: string) => (
        <Tag color={STATUS_META[value]?.color || 'default'}>
          {STATUS_META[value]?.label || value}
        </Tag>
      ),
    },
    {
      title: '并发上限',
      dataIndex: 'max_concurrency',
      key: 'max_concurrency',
      width: 100,
    },
    {
      title: '最近检测',
      dataIndex: 'last_checked_at',
      key: 'last_checked_at',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '最近错误',
      dataIndex: 'last_error',
      key: 'last_error',
      width: 220,
      render: (value: string) =>
        value ? (
          <Tooltip title={value}>
            <span style={{ color: '#c0392b' }}>{value.length > 24 ? `${value.slice(0, 24)}...` : value}</span>
          </Tooltip>
        ) : (
          '-'
        ),
    },
    {
      title: '操作',
      key: 'action',
      width: 200,
      render: (_: unknown, record: SentimentProxy) => (
        <Space size={0}>
          <Button
            type="link"
            size="small"
            icon={<ThunderboltOutlined />}
            loading={checkingId === record.id}
            onClick={() => handleCheck(record)}
          >
            检测
          </Button>
          <Button type="link" size="small" onClick={() => openEdit(record)}>
            编辑
          </Button>
          <Popconfirm title="确认删除该代理？已绑定该代理的任务会改为直连" onConfirm={() => handleDelete(record)}>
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
        message="代理地址含账号密码，保存后只展示掩码；检测通过后状态变为可用，任务绑定该代理即从对应出口采集"
      />

      <div className="stitch-filter-bar">
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => fetchRows()}>
            刷新
          </Button>
        </Space>
        <div style={{ marginLeft: 'auto' }}>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新增代理
          </Button>
        </div>
      </div>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <AppTable
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          scroll={{ x: 1200 }}
        />
      </Card>

      <Modal
        title={editing ? '编辑代理' : '新增代理'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSubmit}
        confirmLoading={submitting}
        destroyOnClose
        width={560}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item name="name" label="代理名称" rules={[{ required: true, message: '请填写代理名称' }]}>
            <Input placeholder="如：抖音采集代理 01" maxLength={40} />
          </Form.Item>
          <Form.Item name="provider" label="代理来源">
            <Select options={PROVIDER_OPTIONS} />
          </Form.Item>
          <Form.Item
            name="proxy_url"
            label="代理地址"
            rules={
              editing
                ? []
                : [
                    { required: true, message: '请填写代理地址' },
                    { pattern: /^(http|https|socks5):\/\//i, message: '需以 http://、https:// 或 socks5:// 开头' },
                  ]
            }
            extra={editing ? '留空表示不修改；修改地址后需重新检测' : '格式：http://账号:密码@主机:端口'}
          >
            <Input placeholder="http://user:pass@127.0.0.1:8080" autoComplete="off" />
          </Form.Item>
          {editing && (
            <Form.Item name="status" label="状态">
              <Select
                options={[
                  { label: '可用', value: 'active' },
                  { label: '待检测', value: 'standby' },
                  { label: '已停用', value: 'disabled' },
                ]}
              />
            </Form.Item>
          )}
          <Form.Item name="max_concurrency" label="并发上限" tooltip="同一个代理允许同时跑几个采集任务">
            <InputNumber min={1} max={20} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="notes" label="备注">
            <Input.TextArea rows={2} placeholder="用途、到期时间等" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
