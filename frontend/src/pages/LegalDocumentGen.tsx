import { useState, useEffect } from 'react'
import { Button, Modal, Form, Input, Select, Space, message, Tabs, Card, Tag, Checkbox } from 'antd'
import { PlusOutlined, EditOutlined, DeleteOutlined, FileTextOutlined, EyeOutlined, ThunderboltOutlined, SearchOutlined, CopyOutlined, FileDoneOutlined } from '@ant-design/icons'
import axios from '../api/axios'
import { theme } from '../constants/theme'
import AppTable from '../components/AppTable'
import { fetchLegalDocumentTypes, generateLegalDocument as generateLegalDocByAI } from '../api/ai'

type DocField = {
  key: string
  label: string
  type: 'text' | 'textarea' | 'select'
  required?: boolean
  placeholder?: string
  options?: string[]
  span?: 1 | 2
}

type DocTypeDef = {
  key: string
  label: string
  group: string
  description: string
  fields: DocField[]
}

const pageH2Style: React.CSSProperties = {
  fontFamily: "'Noto Serif SC', serif",
  fontSize: 22,
  fontWeight: 600,
  color: theme.textBase,
  margin: 0,
  letterSpacing: '0.01em',
}

const searchBarStyle: React.CSSProperties = {
  background: theme.white,
  padding: 16,
  borderRadius: 12,
  border: `1px solid ${theme.border}`,
  marginBottom: 16,
  display: 'flex',
  gap: 12,
  flexWrap: 'wrap',
  alignItems: 'center',
}

const tableCardStyle: React.CSSProperties = {
  borderRadius: 16,
  overflow: 'hidden',
}

const sectionTitleStyle: React.CSSProperties = {
  fontFamily: "'Noto Serif SC', serif",
  fontSize: 15,
  fontWeight: 600,
  color: theme.textBase,
  marginBottom: 16,
}

const caseTypeOptions = [
  { value: 'marriage', label: '婚姻家事' },
  { value: 'traffic', label: '交通事故' },
  { value: 'labor', label: '劳动争议' },
  { value: 'debt', label: '债务逾期' },
  { value: 'other', label: '其他' },
]

// 文书类型清单（模板管理下拉用；AI 生成表单由后端 /ai/legal/document-types 动态驱动）
const documentTypeOptions = [
  { value: 'filing_complaint', label: '立案书（立案用起诉状）' },
  { value: 'complaint', label: '民事起诉状' },
  { value: 'answer', label: '民事答辩状' },
  { value: 'appeal', label: '民事上诉状' },
  { value: 'agency_opinion', label: '民事代理词' },
  { value: 'authorization', label: '授权委托书' },
  { value: 'legal_opinion', label: '法律意见书' },
  { value: 'lawyer_letter', label: '律师函' },
  { value: 'retainer_contract', label: '委托代理合同' },
  { value: 'investigation_order', label: '调查令' },
  { value: 'evidence_list', label: '证据清单' },
  { value: 'other', label: '其他' },
]

// 历史模板里保存的旧 type 值，展示时映射到新名称，避免老数据显示成原始 key
const legacyDocumentTypeLabels: Record<string, string> = {
  defense: '民事答辩状',
  response: '民事答辩状',
  appearance: '民事代理词',
  notice: '律师函',
  retainer: '委托代理合同',
  contract: '委托代理合同',
  settlement: '其他',
  evidence: '证据清单',
}

const getCaseTypeLabel = (value: string) => {
  return caseTypeOptions.find(o => o.value === value)?.label || value
}

const resolveDocTypeKey = (value: string) => {
  const aliases: Record<string, string> = {
    response: 'answer', defense: 'answer', appearance: 'agency_opinion',
    notice: 'lawyer_letter', retainer: 'retainer_contract', contract: 'retainer_contract',
    evidence: 'evidence_list', settlement: 'other',
  }
  return aliases[value] || value
}

const getDocumentTypeLabel = (value: string) => {
  return documentTypeOptions.find(o => o.value === value)?.label || legacyDocumentTypeLabels[value] || value
}

export default function LegalDocumentGen() {
  const [activeTab, setActiveTab] = useState('templates')
  const [templates, setTemplates] = useState<any[]>([])
  const [loading, setLoading] = useState(false)
  const [modalVisible, setModalVisible] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [currentTemplate, setCurrentTemplate] = useState<any>(null)

  // AI 文书生成（类型驱动，真 LLM + 兜底模板）
  const [docTypes, setDocTypes] = useState<DocTypeDef[]>([])
  const [docType, setDocType] = useState<string>('filing_complaint')
  const [docValues, setDocValues] = useState<Record<string, string>>({})
  const [docResult, setDocResult] = useState<string>('')
  const [docLoading, setDocLoading] = useState(false)

  const [previewVisible, setPreviewVisible] = useState(false)
  const [previewContent, setPreviewContent] = useState('')
  const [previewTitle, setPreviewTitle] = useState('')

  const [searchKeyword, setSearchKeyword] = useState('')
  const [searchCaseType, setSearchCaseType] = useState<string>('')
  // 案由自定义选项（支持用户输入新案由）
  const [customCaseTypeOptions, setCustomCaseTypeOptions] = useState<Array<{ value: string; label: string }>>([])

  // 自动生成委托合同相关状态
  const [cases, setCases] = useState<any[]>([])
  const [contractCaseId, setContractCaseId] = useState<string>('')
  const [contractTemplateId, setContractTemplateId] = useState<string>('standard')
  const [contractResult, setContractResult] = useState<string>('')
  const [contractLoading, setContractLoading] = useState(false)

  // 批量生成相关状态
  const [batchCaseIds, setBatchCaseIds] = useState<string[]>([])
  const [batchTemplateId, setBatchTemplateId] = useState<string>('standard')
  const [batchResults, setBatchResults] = useState<any[]>([])
  const [batchLoading, setBatchLoading] = useState(false)

  const user = JSON.parse(localStorage.getItem('user') || '{}')

  // 合并预设选项和自定义选项
  const allCaseTypeOptions = [...caseTypeOptions, ...customCaseTypeOptions]

  // 处理案由搜索和新增
  const handleCaseTypeSearch = (input: string) => {
    if (input && !allCaseTypeOptions.find(o => o.label === input || o.value === input)) {
      const newOption = { value: input, label: input }
      setCustomCaseTypeOptions(prev => [...prev, newOption])
    }
  }

  const handleCaseTypeChange = (value: string) => {
    if (value && !allCaseTypeOptions.find(o => o.value === value)) {
      const newOption = { value, label: value }
      setCustomCaseTypeOptions(prev => [...prev, newOption])
    }
  }

  useEffect(() => {
    fetchTemplates()
    fetchCases()
    fetchDocTypes()
  }, [])

  // 获取 AI 文书类型清单（含每类结构化字段）
  const fetchDocTypes = async () => {
    try {
      const res: any = await fetchLegalDocumentTypes()
      const list = res?.types || res?.data?.types || []
      setDocTypes(Array.isArray(list) ? list : [])
    } catch {
      setDocTypes([])
    }
  }

  const currentDocTypeDef = docTypes.find(d => d.key === docType)

  const handleDocTypeChange = (value: string) => {
    setDocType(value)
    setDocValues({})
    setDocResult('')
  }

  // AI 生成文书（立案书 / 八大文书 / 调查令等）
  const handleAIGenerate = async () => {
    const def = docTypes.find(d => d.key === docType)
    const missing = (def?.fields || []).filter(f => f.required && !docValues[f.key]?.trim())
    if (missing.length > 0) {
      message.warning(`请填写必填项：${missing.map(f => f.label).join('、')}`)
      return
    }
    setDocLoading(true)
    try {
      const res: any = await generateLegalDocByAI({ type: docType, data: docValues })
      const doc = res?.document || res?.data?.document || ''
      if (doc && typeof doc === 'string' && doc.trim()) {
        setDocResult(doc.trim())
        message.success('文书生成成功')
      } else {
        message.error('生成结果为空，请稍后重试')
      }
    } catch {
      message.error('文书生成失败，请稍后重试')
    } finally {
      setDocLoading(false)
    }
  }

  const handleDownloadAIDoc = () => {
    if (!docResult) return
    const title = currentDocTypeDef?.label || '法律文书'
    const blob = new Blob([docResult], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title}_${new Date().toISOString().slice(0, 10)}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  // 获取案件列表，用于委托合同生成时选择案件
  const fetchCases = async () => {
    try {
      const res = await axios.get('/cases', { params: { org_id: user.organization_id, limit: 100 } })
      const list = (res as { data?: unknown })?.data || res || []
      setCases(Array.isArray(list) ? list : [])
    } catch (error) {
      setCases([])
    }
  }

  // 生成委托合同
  const handleGenerateContract = async () => {
    if (!contractCaseId) {
      message.warning('请选择案件')
      return
    }
    setContractLoading(true)
    try {
      const res = await axios.post('/cases/documents/generate-contract', {
        case_id: contractCaseId,
        template_id: contractTemplateId,
      })
      const result = (res as { content?: string })?.content !== undefined ? (res as { content?: string }) : (res as { content?: string })
      setContractResult(result.content || '')
      message.success('委托合同生成成功')
    } catch (error) {
      message.error('委托合同生成失败')
    } finally {
      setContractLoading(false)
    }
  }

  // 批量生成文书
  const handleBatchGenerate = async () => {
    if (batchCaseIds.length === 0) {
      message.warning('请至少选择一个案件')
      return
    }
    setBatchLoading(true)
    try {
      const res = await axios.post('/cases/documents/batch-generate', {
        case_ids: batchCaseIds,
        template_id: batchTemplateId,
      })
      const list = (res as unknown[]) || []
      setBatchResults(Array.isArray(list) ? list : [])
      message.success('批量生成完成')
    } catch (error) {
      message.error('批量生成失败')
    } finally {
      setBatchLoading(false)
    }
  }

  // 复制合同内容到剪贴板
  const handleCopyContract = () => {
    if (!contractResult) return
    navigator.clipboard.writeText(contractResult).then(() => {
      message.success('合同内容已复制到剪贴板')
    }).catch(() => {
      message.error('复制失败')
    })
  }

  const fetchTemplates = async () => {
    setLoading(true)
    try {
      const params: any = { org_id: user.organization_id }
      if (searchCaseType) params.case_type = searchCaseType
      const res = await axios.get('/legal-documents', { params }) as Record<string, unknown>
      let list = res.data || res || []
      if (Array.isArray(list)) {
        if (searchKeyword) {
          list = list.filter((t: any) =>
            t.template_name?.includes(searchKeyword) ||
            t.document_type?.includes(searchKeyword)
          )
        }
        setTemplates(list as Record<string, unknown>[])
      } else {
        setTemplates([])
      }
    } catch (error) {
      setTemplates([])
    } finally {
      setLoading(false)
    }
  }

  const handleCreateTemplate = () => {
    setModalMode('create')
    setCurrentTemplate(null)
    setModalVisible(true)
  }

  const handleEditTemplate = (record: any) => {
    setModalMode('edit')
    setCurrentTemplate(record)
    setModalVisible(true)
  }

  const handleDeleteTemplate = async (id: string) => {
    Modal.confirm({
      title: '确认删除',
      content: '确定要删除此文书模板吗？删除后不可恢复。',
      okText: '确认删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await axios.delete(`/legal-documents/${id}`)
          message.success('删除成功')
          fetchTemplates()
        } catch (error) {
          message.error('删除失败')
        }
      },
    })
  }

  const handleTemplateSubmit = async (values: any) => {
    try {
      const payload = {
        ...values,
        organization_id: user.organization_id,
        created_by: user.id,
      }
      if (modalMode === 'create') {
        await axios.post('/legal-documents', payload)
        message.success('模板创建成功')
      } else {
        await axios.put(`/legal-documents/${currentTemplate.id}`, payload)
        message.success('模板更新成功')
      }
      setModalVisible(false)
      fetchTemplates()
    } catch (error) {
      message.error(modalMode === 'create' ? '创建失败' : '更新失败')
    }
  }

  const handleGenerateDocument = (record: any) => {
    const typeKey = resolveDocTypeKey(record.document_type)
    if (typeKey && docTypes.some(d => d.key === typeKey)) {
      setDocType(typeKey)
      setDocValues({})
      setDocResult('')
    }
    setActiveTab('generate')
  }

  const parseVariables = (template: string): string[] => {
    if (!template) return []
    const regex = /\{\{(\w+)\}\}/g
    const vars: string[] = []
    let match
    while ((match = regex.exec(template)) !== null) {
      if (!vars.includes(match[1])) {
        vars.push(match[1])
      }
    }
    return vars
  }

  const columns = [
    { title: '模板名称', dataIndex: 'template_name', key: 'template_name', width: 180 },
    {
      title: '文书类型',
      dataIndex: 'document_type',
      key: 'document_type',
      width: 120,
      render: (type: string) => (
        <Tag className="stitch-tag stitch-tag-info">{getDocumentTypeLabel(type)}</Tag>
      ),
    },
    {
      title: '适用案由',
      dataIndex: 'case_type',
      key: 'case_type',
      width: 120,
      render: (type: string) => (
        <Tag className="stitch-tag stitch-tag-primary">{getCaseTypeLabel(type)}</Tag>
      ),
    },
    {
      title: '模板变量',
      key: 'variables',
      render: (_: any, record: any) => {
        const vars = parseVariables(record.content_template)
        if (vars.length === 0) return <span style={{ color: theme.textTertiary }}>无变量</span>
        return (
          <Space size={[4, 4]} wrap>
            {vars.map(v => <Tag key={v} className="stitch-tag stitch-tag-primary">{`{{${v}}}`}</Tag>)}
          </Space>
        )
      },
    },
    {
      title: '类型',
      dataIndex: 'is_system',
      key: 'is_system',
      width: 80,
      render: (isSystem: boolean) => (
        <Tag className={isSystem ? 'stitch-tag stitch-tag-gold' : 'stitch-tag stitch-tag-success'}>{isSystem ? '系统' : '自定义'}</Tag>
      ),
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'created_at', width: 160, render: (v: string) => new Date(v).toLocaleString('zh-CN') },
    {
      title: '操作',
      key: 'action',
      width: 200,
      render: (_: any, record: any) => (
        <Space className="stitch-btn-group">
          <Button
            type="primary"
            size="small"
            icon={<ThunderboltOutlined />}
            onClick={() => handleGenerateDocument(record)}
          >
            生成
          </Button>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => handleEditTemplate(record)}>
            编辑
          </Button>
          {!record.is_system && (
            <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={() => handleDeleteTemplate(record.id)}>
              删除
            </Button>
          )}
        </Space>
      ),
    },
  ]

  const renderTemplateTab = () => (
    <div>
      <div className="stitch-filter-bar" style={searchBarStyle}>
        <Input
          placeholder="搜索模板名称"
          prefix={<SearchOutlined />}
          style={{ width: 220 }}
          value={searchKeyword}
          onChange={(e) => setSearchKeyword(e.target.value)}
        />
        <Select
          placeholder="案由筛选"
          style={{ width: 180 }}
          allowClear
          showSearch
          value={searchCaseType || undefined}
          onChange={(value) => { setSearchCaseType(value || ''); handleCaseTypeChange(value) }}
          onSearch={handleCaseTypeSearch}
          filterOption={(input, option) =>
            (option?.label as unknown as string)?.toLowerCase().includes(input.toLowerCase()) ||
            (option?.value as unknown as string)?.toLowerCase().includes(input.toLowerCase())
          }
          options={allCaseTypeOptions}
        />
        <Button type="primary" onClick={fetchTemplates}>搜索</Button>
        <Button onClick={() => { setSearchKeyword(''); setSearchCaseType(''); fetchTemplates() }}>重置</Button>
        <div style={{ flex: 1 }} />
        <Button type="primary" icon={<PlusOutlined />} onClick={handleCreateTemplate}>新建模板</Button>
      </div>
      <Card className="stitch-table" style={tableCardStyle} styles={{ body: { padding: 0 } }}>
        <AppTable
          dataSource={templates}
          columns={columns}
          loading={loading}
          rowKey="id"
          size="small"
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (total) => `共 ${total} 条` }}
          scroll={{ x: 1200 }}
        />
      </Card>
    </div>
  )

  const renderGenerateTab = () => {
    const groups = ['立案文书', '八大文书', '专项文书', '其他']
    return (
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <Card style={{ flex: 1, borderRadius: 16 }}>
          <div style={sectionTitleStyle}>选择文书类型</div>
          <Select
            style={{ width: '100%', marginBottom: 8 }}
            value={docType}
            onChange={handleDocTypeChange}
            placeholder="请选择文书类型"
          >
            {groups.map(group => {
              const options = docTypes.filter(d => d.group === group)
              if (options.length === 0) return null
              return (
                <Select.OptGroup key={group} label={group}>
                  {options.map(d => (
                    <Select.Option key={d.key} value={d.key}>{d.label}</Select.Option>
                  ))}
                </Select.OptGroup>
              )
            })}
          </Select>
          {currentDocTypeDef && (
            <div style={{ fontSize: 12, color: theme.textTertiary, marginBottom: 20 }}>
              {currentDocTypeDef.description}
            </div>
          )}
          <div style={sectionTitleStyle}>填写案件信息</div>
          {!currentDocTypeDef ? (
            <div style={{ color: theme.textTertiary, padding: '16px 0' }}>文书类型加载中，请稍候…</div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              {currentDocTypeDef.fields.map(field => (
                <div key={field.key} style={{ gridColumn: field.span === 2 ? '1 / -1' : undefined }}>
                  <div style={{ fontSize: 13, color: theme.textSecondary, marginBottom: 6, fontWeight: 500 }}>
                    {field.label}{field.required && <span style={{ color: '#dc2626', marginLeft: 2 }}>*</span>}
                  </div>
                  {field.type === 'textarea' ? (
                    <Input.TextArea
                      rows={3}
                      placeholder={field.placeholder || `请输入${field.label}`}
                      value={docValues[field.key] || ''}
                      onChange={(e) => setDocValues({ ...docValues, [field.key]: e.target.value })}
                    />
                  ) : field.type === 'select' ? (
                    <Select
                      style={{ width: '100%' }}
                      placeholder={field.placeholder || `请选择${field.label}`}
                      value={docValues[field.key] || undefined}
                      onChange={(value) => setDocValues({ ...docValues, [field.key]: value })}
                      options={(field.options || []).map(o => ({ value: o, label: o }))}
                    />
                  ) : (
                    <Input
                      placeholder={field.placeholder || `请输入${field.label}`}
                      value={docValues[field.key] || ''}
                      onChange={(e) => setDocValues({ ...docValues, [field.key]: e.target.value })}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
            <Button type="primary" icon={<ThunderboltOutlined />} loading={docLoading} onClick={handleAIGenerate}>
              AI 生成文书
            </Button>
            <Button onClick={() => { setDocValues({}); setDocResult('') }}>清空</Button>
          </div>
          <div style={{ fontSize: 12, color: theme.textTertiary, marginTop: 12 }}>
            AI 生成仅供参考，请律师核对后再正式使用
          </div>
        </Card>
        <Card style={{ flex: 1, borderRadius: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div style={sectionTitleStyle}>生成结果</div>
            {docResult && (
              <Space className="stitch-btn-group">
                <Button size="small" icon={<CopyOutlined />} onClick={() => {
                  navigator.clipboard.writeText(docResult).then(() => message.success('已复制到剪贴板'))
                }}>复制</Button>
                <Button size="small" type="primary" icon={<FileDoneOutlined />} onClick={handleDownloadAIDoc}>下载 txt</Button>
              </Space>
            )}
          </div>
          {docResult ? (
            <div
              style={{
                background: theme.bgSurfaceLow,
                padding: 16,
                borderRadius: 8,
                minHeight: 480,
                maxHeight: 640,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
                fontFamily: "'Noto Serif SC', serif",
                fontSize: 14,
                lineHeight: 1.8,
                color: theme.textBase,
              }}
            >
              {docResult}
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: 100, color: theme.textTertiary }}>
              <FileTextOutlined style={{ fontSize: 48, marginBottom: 16, color: theme.textQuaternary }} />
              <div>选择文书类型并填写信息后，点击「AI 生成文书」</div>
            </div>
          )}
        </Card>
      </div>
    )
  }

  const renderPreviewTab = () => (
    <Card style={{ borderRadius: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div style={sectionTitleStyle}>文书预览</div>
        <Space className="stitch-btn-group">
          <Button onClick={() => { setPreviewContent(''); setPreviewTitle('') }}>清空</Button>
          {previewContent && (
            <Button type="primary" onClick={() => {
              const blob = new Blob([previewContent], { type: 'text/plain;charset=utf-8' })
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = `${previewTitle || '文书'}.txt`
              a.click()
              URL.revokeObjectURL(url)
            }}>下载文书</Button>
          )}
        </Space>
      </div>
      {previewContent ? (
        <div
          style={{
            background: theme.white,
            border: `1px solid ${theme.borderSecondary}`,
            padding: 32,
            borderRadius: 12,
            minHeight: 500,
            whiteSpace: 'pre-wrap',
            fontFamily: "'Noto Serif SC', serif",
            fontSize: 14,
            lineHeight: 2,
            color: theme.textBase,
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)',
          }}
        >
          {previewContent}
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: 80, color: theme.textTertiary }}>
          <EyeOutlined style={{ fontSize: 48, marginBottom: 16, color: theme.textQuaternary }} />
          <div>暂无预览内容，请在"AI智能生成"中点击"预览文书"</div>
        </div>
      )}
    </Card>
  )

  // 渲染自动生成委托合同功能区
  const renderContractTab = () => (
    <div style={{ display: 'flex', gap: 16 }}>
      <Card style={{ flex: 1, borderRadius: 16 }}>
        <div style={sectionTitleStyle}>自动生成委托合同</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div style={{ fontSize: 13, color: theme.textSecondary, marginBottom: 8, fontWeight: 500 }}>选择案件</div>
            <Select
              placeholder="请选择案件"
              style={{ width: '100%' }}
              value={contractCaseId || undefined}
              onChange={(value) => setContractCaseId(value)}
              showSearch
              optionFilterProp="label"
              options={cases.map((c: any) => ({
                value: c.id,
                label: c.case_name || c.case_no || c.client_name || c.id,
              }))}
            />
          </div>
          <div>
            <div style={{ fontSize: 13, color: theme.textSecondary, marginBottom: 8, fontWeight: 500 }}>选择模板</div>
            <Select
              style={{ width: '100%' }}
              value={contractTemplateId}
              onChange={(value) => setContractTemplateId(value)}
              options={[
                { value: 'standard', label: '标准模板' },
                { value: 'simple', label: '简版模板' },
              ]}
            />
          </div>
          <Button type="primary" icon={<ThunderboltOutlined />} loading={contractLoading} onClick={handleGenerateContract}>
            生成委托合同
          </Button>
        </div>
      </Card>
      <Card style={{ flex: 1, borderRadius: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={sectionTitleStyle}>合同内容</div>
          {contractResult && (
            <Button size="small" icon={<CopyOutlined />} onClick={handleCopyContract}>复制</Button>
          )}
        </div>
        {contractResult ? (
          <div
            style={{
              background: theme.bgSurfaceLow,
              padding: 16,
              borderRadius: 8,
              minHeight: 400,
              maxHeight: 600,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              fontFamily: "'Noto Serif SC', serif",
              fontSize: 14,
              lineHeight: 1.8,
              color: theme.textBase,
            }}
          >
            {contractResult}
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: 80, color: theme.textTertiary }}>
            <FileDoneOutlined style={{ fontSize: 48, marginBottom: 16, color: theme.textQuaternary }} />
            <div>请选择案件并点击"生成委托合同"</div>
          </div>
        )}
      </Card>
    </div>
  )

  // 渲染批量生成功能区
  const renderBatchTab = () => (
    <div style={{ display: 'flex', gap: 16 }}>
      <Card style={{ flex: 1, borderRadius: 16 }}>
        <div style={sectionTitleStyle}>批量生成文书</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div style={{ fontSize: 13, color: theme.textSecondary, marginBottom: 8, fontWeight: 500 }}>选择模板</div>
            <Select
              style={{ width: '100%' }}
              value={batchTemplateId}
              onChange={(value) => setBatchTemplateId(value)}
              options={[
                { value: 'standard', label: '标准模板' },
                { value: 'simple', label: '简版模板' },
              ]}
            />
          </div>
          <div>
            <div style={{ fontSize: 13, color: theme.textSecondary, marginBottom: 8, fontWeight: 500 }}>选择案件（可多选）</div>
            <div style={{ maxHeight: 300, overflow: 'auto', border: `1px solid ${theme.borderSecondary}`, borderRadius: 8, padding: 12 }}>
              {cases.length === 0 ? (
                <div style={{ textAlign: 'center', color: theme.textTertiary, padding: 24 }}>暂无案件</div>
              ) : (
                cases.map((c: any) => (
                  <div key={c.id} style={{ padding: '6px 0' }}>
                    <Checkbox
                      checked={batchCaseIds.includes(c.id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setBatchCaseIds([...batchCaseIds, c.id])
                        } else {
                          setBatchCaseIds(batchCaseIds.filter(id => id !== c.id))
                        }
                      }}
                    >
                      {c.case_name || c.case_no || c.client_name || c.id}
                    </Checkbox>
                  </div>
                ))
              )}
            </div>
          </div>
          <Button type="primary" icon={<ThunderboltOutlined />} loading={batchLoading} onClick={handleBatchGenerate}>
            批量生成
          </Button>
        </div>
      </Card>
      <Card style={{ flex: 1, borderRadius: 16 }}>
        <div style={sectionTitleStyle}>生成结果</div>
        {batchResults.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 80, color: theme.textTertiary }}>
            <FileDoneOutlined style={{ fontSize: 48, marginBottom: 16, color: theme.textQuaternary }} />
            <div>请选择案件并点击"批量生成"</div>
          </div>
        ) : (
          <div style={{ maxHeight: 500, overflow: 'auto' }}>
            {batchResults.map((item: any, index: number) => {
              const caseEntity = cases.find((c: any) => c.id === item.case_id)
              const caseName = caseEntity?.case_name || caseEntity?.case_no || caseEntity?.client_name || item.case_id
              return (
                <div key={index} style={{ borderBottom: `1px solid ${theme.borderSecondary}`, padding: '12px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>{caseName}</span>
                  <Tag className={item.success ? 'stitch-tag stitch-tag-success' : 'stitch-tag stitch-tag-error'}>{item.success ? '生成成功' : '生成失败'}</Tag>
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )

  const tabItems = [
    {
      key: 'templates',
      label: '文书模板管理',
      children: renderTemplateTab(),
    },
    {
      key: 'generate',
      label: 'AI智能生成',
      children: renderGenerateTab(),
    },
    {
      key: 'preview',
      label: '文书预览',
      children: renderPreviewTab(),
    },
    {
      key: 'contract',
      label: '委托合同生成',
      children: renderContractTab(),
    },
    {
      key: 'batch',
      label: '批量生成',
      children: renderBatchTab(),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h2 style={pageH2Style}>AI辅助文书生成</h2>
      </div>
      <Card style={{ borderRadius: 16 }}>
        <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
      </Card>

      <Modal
        title={modalMode === 'create' ? '新建文书模板' : '编辑文书模板'}
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={() => {}}
        footer={null}
        width={640}
      >
        <Form
          initialValues={modalMode === 'edit' ? {
            template_name: currentTemplate?.template_name,
            document_type: currentTemplate?.document_type,
            case_type: currentTemplate?.case_type,
            content_template: currentTemplate?.content_template,
          } : {}}
          onFinish={handleTemplateSubmit}
          layout="vertical"
        >
          <Form.Item name="template_name" label="模板名称" rules={[{ required: true, message: '请输入模板名称' }]}>
            <Input placeholder="例如：离婚起诉状模板" />
          </Form.Item>
          <div style={{ display: 'flex', gap: 12 }}>
            <Form.Item name="document_type" label="文书类型" style={{ flex: 1 }}>
              <Select placeholder="请选择文书类型">
                {documentTypeOptions.map(opt => <Select.Option key={opt.value} value={opt.value}>{opt.label}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="case_type" label="适用案由" style={{ flex: 1 }}>
              <Select
                placeholder="请选择或输入适用案由"
                showSearch
                onSearch={handleCaseTypeSearch}
                onChange={(value) => handleCaseTypeChange(value)}
                filterOption={(input, option) =>
                  (option?.label as unknown as string)?.toLowerCase().includes(input.toLowerCase()) ||
                  (option?.value as unknown as string)?.toLowerCase().includes(input.toLowerCase())
                }
                options={allCaseTypeOptions}
              />
            </Form.Item>
          </div>
          <Form.Item
            name="content_template"
            label="模板内容"
            rules={[{ required: true, message: '请输入模板内容' }]}
            extra={
              <span style={{ fontSize: 12, color: theme.textTertiary }}>
                使用 {"{{变量名}}"} 作为占位符，例如：{"原告姓名：{{plaintiff_name}}"}
              </span>
            }
          >
            <Input.TextArea
              placeholder="请输入模板内容，使用 {{变量名}} 作为占位符"
              rows={10}
              style={{ fontFamily: "'Noto Serif SC', serif" }}
            />
          </Form.Item>
          <Form.Item>
            <Space className="stitch-btn-group">
              <Button type="primary" htmlType="submit">{modalMode === 'create' ? '创建' : '保存'}</Button>
              <Button onClick={() => setModalVisible(false)}>取消</Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="文书预览"
        open={previewVisible}
        onCancel={() => setPreviewVisible(false)}
        footer={[
          <Button key="close" onClick={() => setPreviewVisible(false)}>关闭</Button>,
          <Button key="download" type="primary" onClick={() => {
            const blob = new Blob([previewContent], { type: 'text/plain;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = `${previewTitle || '文书'}.txt`
            a.click()
            URL.revokeObjectURL(url)
          }}>下载文书</Button>,
        ]}
        width={720}
      >
        <div
          style={{
            background: theme.bgSurface,
            padding: 24,
            borderRadius: 8,
            maxHeight: 500,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            fontFamily: "'Noto Serif SC', serif",
            fontSize: 14,
            lineHeight: 2,
            color: theme.textBase,
          }}
        >
          {previewContent}
        </div>
      </Modal>
    </div>
  )
}