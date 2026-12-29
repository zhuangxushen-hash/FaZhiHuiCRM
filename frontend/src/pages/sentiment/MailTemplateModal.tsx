import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Divider,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  message,
} from 'antd'
import {
  MailTemplatePreview,
  SentimentMailTemplate,
  createSentimentMailTemplate,
  deleteSentimentMailTemplate,
  getSentimentMailTemplateDefault,
  getSentimentMailTemplates,
  previewSentimentMailTemplate,
  updateSentimentMailTemplate,
} from '../../api/sentiment'

interface MailTemplateModalProps {
  open: boolean
  onClose: () => void
}

// 可用占位符说明，前端固定展示，避免运营写错变量
const PLACEHOLDER_HINT =
  '可用占位符：{law_firm_name} 律所名称、{date} 日期、{new_contents} 新增条数、{negative_count} 疑似负面数、{high_count} 高风险数、{pending_review_count} 待复核数、{platforms} 覆盖平台、{report_html} 报告正文（必须保留）';

/**
 * 邮件模板管理弹窗
 * 一个组织可维护多套模板，同时只有一套启用；启用模板用于报告邮件外发。
 */
export default function MailTemplateModal({ open, onClose }: MailTemplateModalProps) {
  const [form] = Form.useForm()
  const [list, setList] = useState<SentimentMailTemplate[]>([])
  const [currentId, setCurrentId] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [preview, setPreview] = useState<MailTemplatePreview | null>(null)

  // 把模板内容填进表单
  const fillForm = (template: {
    name?: string
    subject_template?: string
    html_template?: string
    is_active?: boolean
  }) => {
    form.setFieldsValue({
      name: template.name || '',
      subject_template: template.subject_template || '',
      html_template: template.html_template || '',
      is_active: !!template.is_active,
    })
  }

  // 拉取模板列表；首次进入无模板时载入默认内容
  const fetchList = async (preferId?: string) => {
    setLoading(true)
    try {
      const rows = await getSentimentMailTemplates()
      setList(rows || [])
      const target = preferId
        ? rows.find((item) => item.id === preferId)
        : rows.find((item) => item.id === currentId) || rows.find((item) => item.is_active) || rows[0]
      if (target) {
        setCurrentId(target.id)
        fillForm(target)
      } else {
        setCurrentId('')
        const defaults = await getSentimentMailTemplateDefault()
        fillForm(defaults)
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setPreview(null)
    void fetchList()
  }, [open])

  // 切换模板
  const handleSelect = (id: string) => {
    const target = list.find((item) => item.id === id)
    if (!target) return
    setCurrentId(id)
    fillForm(target)
    setPreview(null)
  }

  // 新建：清空当前选择，载入默认模板内容
  const handleNew = async () => {
    setCurrentId('')
    setPreview(null)
    const defaults = await getSentimentMailTemplateDefault()
    fillForm({ ...defaults, is_active: list.length === 0 })
  }

  // 保存（新建或更新）
  const handleSave = async () => {
    const values = await form.validateFields()
    setSaving(true)
    try {
      if (currentId) {
        await updateSentimentMailTemplate(currentId, values)
        message.success('模板已保存')
        await fetchList(currentId)
      } else {
        const created = await createSentimentMailTemplate(values)
        message.success('模板已创建')
        await fetchList(created.id)
      }
    } finally {
      setSaving(false)
    }
  }

  // 删除当前模板
  const handleDelete = async () => {
    if (!currentId) return
    await deleteSentimentMailTemplate(currentId)
    message.success('模板已删除')
    setPreview(null)
    await fetchList()
  }

  // 样例预览
  const handlePreview = async () => {
    const values = await form.validateFields()
    setPreviewing(true)
    try {
      const result = await previewSentimentMailTemplate({
        subject_template: values.subject_template,
        html_template: values.html_template,
      })
      setPreview(result)
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <Modal
      title="邮件模板"
      open={open}
      onCancel={onClose}
      footer={null}
      width={920}
      destroyOnClose
      forceRender
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
        <Alert type="info" showIcon message={PLACEHOLDER_HINT} />

        <Space>
          <Select
            style={{ width: 320 }}
            placeholder={loading ? '加载中' : '选择模板'}
            value={currentId || undefined}
            onChange={handleSelect}
            options={list.map((item) => ({
              label: `${item.name}${item.is_active ? '（启用中）' : ''}`,
              value: item.id,
            }))}
          />
          <Button onClick={() => handleNew()}>新建模板</Button>
          {currentId && (
            <Popconfirm title="确认删除该模板？" onConfirm={handleDelete}>
              <Button danger>删除</Button>
            </Popconfirm>
          )}
        </Space>

        <Form form={form} layout="vertical">
          <Form.Item name="name" label="模板名称" rules={[{ required: true, message: '请填写模板名称' }]}>
            <Input placeholder="如：律所舆情日报模板" maxLength={40} />
          </Form.Item>
          <Form.Item
            name="subject_template"
            label="邮件主题"
            extra="支持占位符，留空时使用默认主题"
          >
            <Input placeholder="【律所舆情日报】{law_firm_name} - {date}" />
          </Form.Item>
          <Form.Item
            name="html_template"
            label="HTML 正文"
            rules={[
              {
                validator: (_, value: string) => {
                  // 允许留空（使用系统内置版式），非空时必须保留报告正文占位符
                  if (!value || !value.trim()) return Promise.resolve()
                  if (value.includes('{report_html}') || value.includes('{report_body}')) {
                    return Promise.resolve()
                  }
                  return Promise.reject(new Error('正文必须包含 {report_html} 或 {report_body}'))
                },
              },
            ]}
          >
            <Input.TextArea rows={12} placeholder="HTML 内容，保留 {report_html} 插入报告正文" />
          </Form.Item>
          <Form.Item
            name="is_active"
            label="启用该模板"
            valuePropName="checked"
            extra="启用后同组织其他模板自动停用；报告邮件按启用模板渲染"
          >
            <Switch />
          </Form.Item>
          <Space>
            <Button type="primary" loading={saving} onClick={handleSave}>
              保存模板
            </Button>
            <Button loading={previewing} onClick={handlePreview}>
              样例预览
            </Button>
            <Tag color={currentId ? 'default' : 'blue'}>{currentId ? '编辑中' : '新建中'}</Tag>
          </Space>
        </Form>

        {preview && (
          <>
            <Divider style={{ margin: '8px 0' }}>预览</Divider>
            <div style={{ fontSize: 13, color: '#414753' }}>主题：{preview.subject}</div>
            <div style={{ fontSize: 12, color: preview.has_report_body_placeholder ? '#717785' : '#c0392b' }}>
              {preview.body_guardrail}
            </div>
            <iframe
              title="邮件模板预览"
              style={{ width: '100%', height: 360, border: '1px solid #e2e2e2', borderRadius: 8, background: '#ffffff' }}
              srcDoc={preview.html}
            />
          </>
        )}
      </div>
    </Modal>
  )
}
