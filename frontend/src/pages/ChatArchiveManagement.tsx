import { useState, useEffect, useCallback } from 'react'
import {
  Button,
  Modal,
  Form,
  Input,
  Select,
  message,
  Tag,
  Space,
  Card,
  Empty,
  Spin,
  Switch,
  Pagination,
  Tabs,
} from 'antd'
import {
  SearchOutlined,
  DownloadOutlined,
  ImportOutlined,
  SettingOutlined,
  SafetyCertificateOutlined,
  ReloadOutlined,
  PaperClipOutlined,
  TeamOutlined,
} from '@ant-design/icons'
import axios from '../api/axios'
import { formatDateTime } from '../utils/format'
import { theme } from '../constants/theme'
import ChatMessageQuery from './ChatMessageQuery'
const { TextArea } = Input

// 会话卡片数据
interface ConversationItem {
  id: string
  client_id: string
  client_name?: string | null
  employee_id: string
  employee_name?: string | null
  last_message_at?: string | null
  message_count: number
  risk_count: number
  // 会话类型：single=单聊 / group=群聊
  session_type?: string | null
  room_id?: string | null
}

// 企微身份映射数据
interface ContactItem {
  id: string
  contact_type: string
  wecom_id: string
  name: string
  source: string
  remark?: string | null
}

// 时间线消息数据
interface ArchiveMessage {
  id: string
  message_type: string
  content?: string | null
  sent_at?: string | null
  archived_at?: string | null
  direction?: string | null
  sender_name?: string | null
  revoked?: boolean
  has_file?: boolean
  compliance_synced?: boolean
  compliance_result?: string | null
}

const messageTypeOptions = [
  { value: 'text', label: '文本' },
  { value: 'image', label: '图片' },
  { value: 'voice', label: '语音' },
  { value: 'video', label: '视频' },
  { value: 'file', label: '文件' },
]

const messageTypeLabel: Record<string, string> = {
  text: '文本',
  image: '图片',
  voice: '语音',
  video: '视频',
  file: '文件',
}

// 把 blob 保存到本地
const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export default function ChatArchiveManagement() {
  const user = JSON.parse(localStorage.getItem('user') || '{}')
  // 仅超管与组织管理员可维护企微存档设置
  const canManageConfig = ['super_admin', 'org_admin'].includes(user.role)
  // 视图切换：会话视图 / 消息查询
  const [viewMode, setViewMode] = useState('conversations')

  // 会话列表状态
  const [conversations, setConversations] = useState<ConversationItem[]>([])
  const [convTotal, setConvTotal] = useState(0)
  const [convPage, setConvPage] = useState(1)
  const [convLoading, setConvLoading] = useState(false)
  const [convKeyword, setConvKeyword] = useState('')
  const [convType, setConvType] = useState('')
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(null)

  // 企微身份映射：把 userid / external_userid 映射成真实姓名
  const [contactVisible, setContactVisible] = useState(false)
  const [contacts, setContacts] = useState<ContactItem[]>([])
  const [contactLoading, setContactLoading] = useState(false)
  const [backfilling, setBackfilling] = useState(false)
  const [contactForm] = Form.useForm()

  // 时间线状态
  const [messages, setMessages] = useState<ArchiveMessage[]>([])
  const [msgTotal, setMsgTotal] = useState(0)
  const [msgPage, setMsgPage] = useState(1)
  const [msgLoading, setMsgLoading] = useState(false)
  const [msgKeyword, setMsgKeyword] = useState('')
  const [msgType, setMsgType] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [appliedType, setAppliedType] = useState('')

  // 弹窗状态
  const [importVisible, setImportVisible] = useState(false)
  const [importText, setImportText] = useState('')
  const [importing, setImporting] = useState(false)
  const [configVisible, setConfigVisible] = useState(false)
  const [configLoading, setConfigLoading] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [configStatus, setConfigStatus] = useState<any>(null)
  const [configForm] = Form.useForm()

  const orgId = user.organization_id

  // 拉取会话列表
  const fetchConversations = useCallback(async (p = 1, keyword = convKeyword, type = convType) => {
    setConvLoading(true)
    try {
      const params: any = { page: p, limit: 20 }
      if (orgId) params.org_id = orgId
      if (keyword) params.keyword = keyword
      if (type) params.session_type = type
      const res: any = await axios.get('/scrm/chat-conversations', { params })
      const list: ConversationItem[] = res?.data || []
      setConversations(list)
      setConvTotal(res?.total || 0)
      setConvPage(p)
      // 默认选中第一段会话
      setSelectedConv((prev) => {
        if (prev && list.some((item) => item.id === prev.id)) return prev
        return list.length ? list[0] : null
      })
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setConvLoading(false)
    }
  }, [convKeyword, convType, orgId])

  // 拉取企微身份映射
  const loadContacts = async () => {
    setContactLoading(true)
    try {
      const res: any = await axios.get('/scrm/contacts', {
        params: orgId ? { org_id: orgId } : {},
      })
      setContacts(Array.isArray(res) ? res : res?.data || [])
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setContactLoading(false)
    }
  }

  // 打开身份映射弹窗
  const handleOpenContacts = () => {
    setContactVisible(true)
    void loadContacts()
  }

  // 新增或更新一条映射
  const handleBindContact = async () => {
    const values = await contactForm.validateFields()
    await axios.post('/scrm/contacts', { ...values, org_id: orgId })
    message.success('已绑定')
    contactForm.resetFields()
    await loadContacts()
    await fetchConversations(1)
  }

  // 把映射姓名回填到历史会话
  const handleBackfillContacts = async () => {
    setBackfilling(true)
    try {
      const res: any = await axios.post('/scrm/contacts/backfill', { org_id: orgId })
      message.success(`已回填 ${res?.employees || 0} 个员工、${res?.clients || 0} 个客户`)
      await fetchConversations(1)
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setBackfilling(false)
    }
  }

  // 拉取会话时间线
  const fetchMessages = useCallback(async (conversationId: string, p = 1, keyword = '', type = '') => {
    if (!conversationId) return
    setMsgLoading(true)
    try {
      const params: any = { page: p, limit: 50 }
      if (keyword) params.keyword = keyword
      if (type) params.message_type = type
      const res: any = await axios.get(`/scrm/chat-conversations/${conversationId}/messages`, { params })
      setMessages(res?.data || [])
      setMsgTotal(res?.total || 0)
      setMsgPage(p)
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setMsgLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchConversations(1, '')
  }, [])

  useEffect(() => {
    if (selectedConv) {
      fetchMessages(selectedConv.id, 1, appliedKeyword, appliedType)
    } else {
      setMessages([])
      setMsgTotal(0)
    }
  }, [selectedConv, appliedKeyword, appliedType, fetchMessages])

  const handleConvSearch = () => {
    fetchConversations(1, convKeyword)
  }

  const handleMessageSearch = () => {
    setAppliedKeyword(msgKeyword)
    setAppliedType(msgType)
    if (selectedConv) {
      fetchMessages(selectedConv.id, 1, msgKeyword, msgType)
    }
  }

  const handleMessageReset = () => {
    setMsgKeyword('')
    setMsgType('')
    setAppliedKeyword('')
    setAppliedType('')
    if (selectedConv) {
      fetchMessages(selectedConv.id, 1, '', '')
    }
  }

  // 批量合规同步
  const handleBatchSync = async () => {
    try {
      const res: any = await axios.post('/scrm/chat-archives/batch-sync-compliance', {
        org_id: orgId,
        limit: 100,
      })
      message.success(`已处理 ${res.synced} 条, 违规 ${res.violations} 条`)
      if (selectedConv) {
        fetchMessages(selectedConv.id, msgPage, appliedKeyword, appliedType)
        fetchConversations(convPage, convKeyword)
      }
    } catch (error) {
      // 错误已由拦截器统一处理
    }
  }

  // 导出整段会话（markdown）
  const handleExportConversation = async () => {
    if (!selectedConv) {
      message.warning('请先选择会话')
      return
    }
    try {
      const res: any = await axios.get(`/scrm/chat-conversations/${selectedConv.id}/export`, {
        params: { format: 'md' },
        responseType: 'blob',
      })
      const filename = `${selectedConv.client_name || selectedConv.client_id}-${selectedConv.employee_name || selectedConv.employee_id}.md`
      saveBlob(res as unknown as Blob, filename)
    } catch (error) {
      // 错误已由拦截器统一处理
    }
  }

  // 下载附件（受控接口，不带真实路径）
  const handleDownloadFile = async (msg: ArchiveMessage) => {
    try {
      const res: any = await axios.get(`/scrm/chat-archives/${msg.id}/file`, { responseType: 'blob' })
      saveBlob(res as unknown as Blob, `${msg.message_type}-${msg.id}`)
    } catch (error) {
      // 错误已由拦截器统一处理
    }
  }

  // 粘贴 JSON 批量导入
  const handleImport = async () => {
    let parsed: any
    try {
      parsed = JSON.parse(importText)
    } catch (error) {
      message.error('JSON 格式不正确，请检查后重试')
      return
    }
    const list = Array.isArray(parsed) ? parsed : parsed?.messages
    if (!Array.isArray(list) || list.length === 0) {
      message.error('未解析到 messages 数组')
      return
    }
    setImporting(true)
    try {
      const res: any = await axios.post('/scrm/chat-archives/import', {
        org_id: orgId,
        messages: list,
      })
      message.success(`导入完成：共 ${res.total} 条，新增 ${res.created} 条，跳过 ${res.skipped} 条`)
      setImportVisible(false)
      setImportText('')
      fetchConversations(1, convKeyword)
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setImporting(false)
    }
  }

  // 读取企微存档配置（不回传明文密钥）
  const loadConfig = async () => {
    setConfigLoading(true)
    try {
      const res: any = await axios.get('/scrm/chat-archive-config', {
        params: orgId ? { org_id: orgId } : {},
      })
      setConfigStatus(res)
      configForm.setFieldsValue({
        corp_id: res?.corp_id || '',
        sync_url: res?.sync_url || '',
        qw_base_url: res?.qw_base_url || '',
        qw_username: res?.qw_username || '',
        qw_password: '',
        enabled: !!res?.enabled,
        secret: '',
        private_key: '',
      })
    } catch (error) {
      // 错误已由拦截器统一处理
    } finally {
      setConfigLoading(false)
    }
  }

  const handleOpenConfig = () => {
    setConfigVisible(true)
    loadConfig()
  }

  const handleSaveConfig = async () => {
    try {
      const values = await configForm.validateFields()
      const payload: any = {
        corp_id: values.corp_id,
        sync_url: values.sync_url,
        qw_base_url: values.qw_base_url,
        qw_username: values.qw_username,
        enabled: !!values.enabled,
        org_id: orgId,
      }
      // 空值表示不修改已保存的密文
      if (values.secret) payload.secret = values.secret
      if (values.private_key) payload.private_key = values.private_key
      if (values.qw_password) payload.qw_password = values.qw_password
      const res: any = await axios.put('/scrm/chat-archive-config', payload)
      setConfigStatus(res)
      message.success('配置已保存')
    } catch (error) {
      // 错误已由拦截器统一处理
    }
  }

  // 立即同步（失败原因由后端原样返回）
  const handleTestSync = async () => {
    setSyncLoading(true)
    try {
      const res: any = await axios.post('/scrm/chat-archive-config/test-sync', { org_id: orgId })
      message.success(`同步完成：新增 ${res.created} 条，跳过 ${res.skipped} 条`)
      setConfigStatus(res?.config || configStatus)
      fetchConversations(1, convKeyword)
    } catch (error) {
      // 错误已由拦截器统一处理并展示后端原文
    } finally {
      setSyncLoading(false)
    }
  }

  // 单条消息气泡渲染
  const renderMessageBody = (msg: ArchiveMessage) => {
    if (msg.revoked) {
      return <span style={{ color: '#86868b', fontStyle: 'italic' }}>已撤回</span>
    }
    if (msg.message_type === 'text') {
      return <span>{msg.content || '[空消息]'}</span>
    }
    return (
      <Space size={6} wrap>
        <Tag className="stitch-tag">{messageTypeLabel[msg.message_type] || msg.message_type}</Tag>
        {msg.content && <span>{msg.content}</span>}
        {msg.has_file && (
          <Button
            size="small"
            type="link"
            icon={<PaperClipOutlined />}
            onClick={() => handleDownloadFile(msg)}
          >
            下载附件
          </Button>
        )}
      </Space>
    )
  }

  const riskTag = (msg: ArchiveMessage) => {
    if (!msg.compliance_synced) return <Tag className="stitch-tag">未检测</Tag>
    if (msg.compliance_result && msg.compliance_result !== 'pass') {
      return <Tag className="stitch-tag stitch-tag-error">风险</Tag>
    }
    return <Tag className="stitch-tag stitch-tag-success">通过</Tag>
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <div>
          <h2 style={{ fontSize: 24, fontWeight: 700, color: '#1d1d1f', margin: 0 }}>会话存档</h2>
          <p style={{ fontSize: 14, color: '#86868b', marginTop: 4 }}>会话维度归档 / 时间线回溯 / 合规质检 / 企微存档接入</p>
        </div>
        <Space className="stitch-btn-group">
          <Button
            icon={<SafetyCertificateOutlined />}
            onClick={handleBatchSync}
            style={{ borderRadius: 10, padding: '8px 20px', border: '1px solid rgba(0, 0, 0, 0.08)' }}
          >
            批量合规同步
          </Button>
          <Button
            icon={<DownloadOutlined />}
            onClick={handleExportConversation}
            style={{ borderRadius: 10, padding: '8px 20px', border: '1px solid rgba(0, 0, 0, 0.08)' }}
          >
            导出会话
          </Button>
          <Button
            icon={<ImportOutlined />}
            onClick={() => setImportVisible(true)}
            style={{ borderRadius: 10, padding: '8px 20px', border: '1px solid rgba(0, 0, 0, 0.08)' }}
          >
            导入消息
          </Button>
          <Button
            icon={<TeamOutlined />}
            onClick={handleOpenContacts}
            style={{ borderRadius: 10, padding: '8px 20px', border: '1px solid rgba(0, 0, 0, 0.08)' }}
          >
            身份绑定
          </Button>
          {canManageConfig && (
            <Button
              type="primary"
              icon={<SettingOutlined />}
              onClick={handleOpenConfig}
              style={{ borderRadius: 10, padding: '8px 20px', background: theme.primary, border: 'none' }}
            >
              企业微信存档设置
            </Button>
          )}
        </Space>
      </div>

      <Tabs
        activeKey={viewMode}
        onChange={setViewMode}
        items={[
          {
            key: 'conversations',
            label: '会话视图',
            children: (
              <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        {/* 左侧会话列表 */}
        <div style={{
          width: 340,
          flexShrink: 0,
          background: '#fff',
          borderRadius: 16,
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.04)',
          padding: 16,
        }}>
          <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
            <Input
              placeholder="搜索客户/员工/关键词"
              prefix={<SearchOutlined style={{ color: '#86868b' }} />}
              value={convKeyword}
              onChange={(e) => setConvKeyword(e.target.value)}
              onPressEnter={handleConvSearch}
              style={{ borderRadius: 10 }}
            />
            <Button onClick={handleConvSearch} style={{ borderRadius: 10 }}>搜索</Button>
          </Space.Compact>

          <Select
            allowClear
            placeholder="全部会话"
            style={{ width: '100%', marginBottom: 12 }}
            value={convType || undefined}
            onChange={(value) => {
              const next = value || ''
              setConvType(next)
              void fetchConversations(1, convKeyword, next)
            }}
            options={[
              { value: 'single', label: '单聊' },
              { value: 'group', label: '群聊' },
            ]}
          />

          <Spin spinning={convLoading}>
            <div style={{ maxHeight: 560, overflowY: 'auto' }}>
              {conversations.length === 0 && !convLoading && (
                <Empty description="暂无会话" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              )}
              {conversations.map((conv) => {
                const active = selectedConv?.id === conv.id
                return (
                  <div
                    key={conv.id}
                    onClick={() => setSelectedConv(conv)}
                    style={{
                      padding: '12px 14px',
                      marginBottom: 10,
                      borderRadius: 12,
                      cursor: 'pointer',
                      background: active ? '#f0f5ff' : '#f5f5f7',
                      border: active ? `1px solid ${theme.primary}` : '1px solid transparent',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Space size={6}>
                        <span style={{ fontSize: 14, fontWeight: 600, color: '#1d1d1f' }}>
                          {conv.client_name || conv.client_id}
                        </span>
                        {conv.session_type === 'group' && <Tag color="blue">群</Tag>}
                      </Space>
                      {conv.risk_count > 0 && (
                        <Tag className="stitch-tag stitch-tag-error">风险 {conv.risk_count}</Tag>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: '#86868b', marginTop: 4 }}>
                      {conv.session_type === 'group'
                        ? '群聊会话'
                        : `员工：${conv.employee_name || conv.employee_id}`}
                    </div>
                    <div style={{ fontSize: 12, color: '#86868b', marginTop: 4 }}>
                      {conv.last_message_at ? formatDateTime(conv.last_message_at) : '暂无消息'} · {conv.message_count} 条
                    </div>
                  </div>
                )
              })}
            </div>
          </Spin>

          {convTotal > 20 && (
            <Pagination
              size="small"
              current={convPage}
              pageSize={20}
              total={convTotal}
              onChange={(p) => fetchConversations(p, convKeyword)}
              style={{ marginTop: 8, textAlign: 'right' }}
            />
          )}
        </div>

        {/* 右侧时间线 */}
        <div style={{
          flex: 1,
          minWidth: 0,
          background: '#fff',
          borderRadius: 16,
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.04)',
          padding: 20,
        }}>
          {!selectedConv ? (
            <Empty description="请选择左侧会话查看消息" />
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 600, color: '#1d1d1f' }}>
                    {selectedConv.session_type === 'group' ? (
                      <>
                        <Tag color="blue">群</Tag>
                        {selectedConv.client_name || selectedConv.room_id || selectedConv.client_id}
                      </>
                    ) : (
                      <>
                        {selectedConv.client_name || selectedConv.client_id}
                        <span style={{ color: '#86868b', fontWeight: 400, margin: '0 8px' }}>×</span>
                        {selectedConv.employee_name || selectedConv.employee_id}
                      </>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: '#86868b', marginTop: 4 }}>
                    消息 {selectedConv.message_count} 条 · 风险 {selectedConv.risk_count} 条
                  </div>
                </div>
                <Space>
                  <Input
                    placeholder="关键词过滤"
                    prefix={<SearchOutlined style={{ color: '#86868b' }} />}
                    value={msgKeyword}
                    onChange={(e) => setMsgKeyword(e.target.value)}
                    onPressEnter={handleMessageSearch}
                    style={{ width: 200, borderRadius: 10 }}
                  />
                  <Select
                    placeholder="消息类型"
                    allowClear
                    style={{ width: 120 }}
                    value={msgType || undefined}
                    onChange={(v) => setMsgType(v || '')}
                    options={messageTypeOptions}
                  />
                  <Button onClick={handleMessageSearch} style={{ borderRadius: 10 }}>搜索</Button>
                  <Button icon={<ReloadOutlined />} onClick={handleMessageReset} style={{ borderRadius: 10 }}>重置</Button>
                </Space>
              </div>

              <Spin spinning={msgLoading}>
                <div style={{ maxHeight: 520, overflowY: 'auto', padding: '8px 4px' }}>
                  {messages.length === 0 && !msgLoading && (
                    <Empty description="暂无消息" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                  )}
                  {messages.map((msg) => {
                    const isSend = msg.direction === 'send'
                    return (
                      <div
                        key={msg.id}
                        style={{
                          display: 'flex',
                          justifyContent: isSend ? 'flex-end' : 'flex-start',
                          marginBottom: 14,
                        }}
                      >
                        <div style={{ maxWidth: '72%' }}>
                          <div style={{
                            fontSize: 12,
                            color: '#86868b',
                            marginBottom: 4,
                            textAlign: isSend ? 'right' : 'left',
                          }}>
                            {(msg.sender_name || (selectedConv.session_type === 'group'
                              ? (isSend ? '员工' : '群成员')
                              : (isSend
                                ? selectedConv.employee_name || selectedConv.employee_id
                                : selectedConv.client_name || selectedConv.client_id)))}
                            {' · '}
                            {formatDateTime(msg.sent_at || msg.archived_at || '')}
                          </div>
                          <div style={{
                            padding: '10px 14px',
                            borderRadius: 12,
                            background: isSend ? '#f0f5ff' : '#f5f5f7',
                            fontSize: 14,
                            color: '#1d1d1f',
                            lineHeight: 1.6,
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}>
                            {renderMessageBody(msg)}
                          </div>
                          <div style={{
                            marginTop: 4,
                            textAlign: isSend ? 'right' : 'left',
                          }}>
                            {riskTag(msg)}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Spin>

              {msgTotal > 50 && (
                <Pagination
                  size="small"
                  current={msgPage}
                  pageSize={50}
                  total={msgTotal}
                  onChange={(p) => fetchMessages(selectedConv.id, p, appliedKeyword, appliedType)}
                  style={{ marginTop: 8, textAlign: 'right' }}
                />
              )}
            </>
          )}
        </div>
              </div>
            ),
          },
          {
            key: 'messages',
            label: '消息查询',
            children: <ChatMessageQuery orgId={orgId} />,
          },
        ]}
      />

      {/* 导入消息 */}
      <Modal
        title="导入消息"
        open={importVisible}
        onCancel={() => setImportVisible(false)}
        onOk={handleImport}
        confirmLoading={importing}
        okText="导入"
        width={720}
      >
        <div style={{ fontSize: 13, color: '#86868b', marginBottom: 8 }}>
          粘贴 JSON 数组（或 {'{'} messages: [...] {'}'}），每条需包含 client_id、employee_id，建议带 msg_id 去重。
        </div>
        <TextArea
          rows={12}
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          placeholder='[{"msg_id":"m1","client_id":"c1","client_name":"张三","employee_id":"u1","employee_name":"李四","direction":"receive","message_type":"text","content":"你好","sent_at":"2026-01-01 10:00:00"}]'
          style={{ borderRadius: 10, fontFamily: 'monospace' }}
        />
      </Modal>

      {/* 企业微信存档设置 */}
      <Modal
        title="企业微信存档设置"
        open={configVisible}
        onCancel={() => setConfigVisible(false)}
        footer={
          <Space>
            <Button onClick={() => setConfigVisible(false)}>关闭</Button>
            <Button loading={syncLoading} onClick={handleTestSync}>立即同步</Button>
            <Button type="primary" onClick={handleSaveConfig} style={{ background: theme.primary, border: 'none' }}>
              保存
            </Button>
          </Space>
        }
        width={640}
      >
        <Spin spinning={configLoading}>
          <Form form={configForm} layout="vertical">
            <div style={{ fontSize: 13, color: '#86868b', marginBottom: 8 }}>
              QWProject 接口（推荐）：填生产 QWProject 地址与后台账号，按时间增量同步群聊消息
            </div>
            <Form.Item name="qw_base_url" label="QWProject 接口地址">
              <Input placeholder="http://127.0.0.1:8866" style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item name="qw_username" label="QWProject 账号">
              <Input placeholder="后台登录账号" autoComplete="off" style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item
              name="qw_password"
              label={
                <span>
                  QWProject 密码
                  <span style={{ color: '#86868b', marginLeft: 6 }}>
                    {configStatus?.has_qw_password ? '（已配置，留空不修改）' : '（未配置）'}
                  </span>
                </span>
              }
            >
              <Input.Password style={{ borderRadius: 10 }} autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="corp_id" label="企业 ID（corp_id）">
              <Input style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item
              name="secret"
              label={
                <span>
                  会话存档 Secret
                  <span style={{ color: '#86868b', marginLeft: 6 }}>
                    {configStatus?.has_secret ? '（已配置，留空不修改）' : '（未配置）'}
                  </span>
                </span>
              }
            >
              <Input.Password style={{ borderRadius: 10 }} autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="private_key"
              label={
                <span>
                  会话存档私钥
                  <span style={{ color: '#86868b', marginLeft: 6 }}>
                    {configStatus?.has_private_key ? '（已配置，留空不修改）' : '（未配置）'}
                  </span>
                </span>
              }
            >
              <TextArea rows={5} style={{ borderRadius: 10, fontFamily: 'monospace' }} placeholder="-----BEGIN PRIVATE KEY-----" />
            </Form.Item>
            <Form.Item name="sync_url" label="同步地址">
              <Input placeholder="https://example.com/wecom/chat-data" style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item name="enabled" label="启用同步" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Form>

          <Card size="small" style={{ borderRadius: 12, background: '#f5f5f7' }}>
            <div style={{ fontSize: 13, color: '#48484a' }}>
              最近同步：{configStatus?.last_sync_at ? formatDateTime(configStatus.last_sync_at) : '未同步'}
              {configStatus?.last_sync_status ? ` · ${configStatus.last_sync_status}` : ''}
            </div>
            <div style={{ fontSize: 13, color: '#48484a', marginTop: 4 }}>
              同步游标：{configStatus?.last_sync_time ? formatDateTime(configStatus.last_sync_time) : '未开始'}
            </div>
            {configStatus?.last_sync_error && (
              <div style={{ fontSize: 13, color: '#ff3b30', marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                {configStatus.last_sync_error}
              </div>
            )}
          </Card>
        </Spin>
      </Modal>

      {/* 企微身份绑定：把 userid / external_userid 映射成真实姓名 */}
      <Modal
        title="企微身份绑定"
        open={contactVisible}
        onCancel={() => setContactVisible(false)}
        footer={null}
        width={640}
      >
        <div style={{ fontSize: 13, color: '#86868b', marginBottom: 12 }}>
          企微会话存档只回传 ID，不返回姓名。绑定后会话列表会显示真实姓名；已存在的会话点下方“回填历史会话”即可生效。
        </div>
        <Form form={contactForm} layout="vertical">
          <Space size={12} style={{ width: '100%' }} align="end">
            <Form.Item name="contact_type" label="类型" rules={[{ required: true }]} style={{ width: 130 }}>
              <Select
                options={[
                  { label: '客户', value: 'client' },
                  { label: '员工', value: 'employee' },
                ]}
              />
            </Form.Item>
            <Form.Item name="wecom_id" label="企微ID" rules={[{ required: true }]} style={{ width: 260 }}>
              <Input placeholder="external_userid 或 userid" style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item name="name" label="姓名" rules={[{ required: true }]} style={{ width: 160 }}>
              <Input placeholder="真实姓名" style={{ borderRadius: 10 }} />
            </Form.Item>
            <Form.Item>
              <Button type="primary" onClick={handleBindContact} style={{ background: theme.primary, border: 'none' }}>
                绑定
              </Button>
            </Form.Item>
          </Space>
        </Form>
        <Space style={{ marginBottom: 12 }}>
          <Button loading={backfilling} onClick={handleBackfillContacts}>
            回填历史会话
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => void loadContacts()}>
            刷新
          </Button>
        </Space>
        <Spin spinning={contactLoading}>
          <div style={{ maxHeight: 320, overflowY: 'auto' }}>
            {contacts.length === 0 ? (
              <Empty description="还没有绑定任何企微身份" />
            ) : (
              contacts.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderBottom: '1px solid rgba(0, 0, 0, 0.06)',
                  }}
                >
                  <div>
                    <Tag color={item.contact_type === 'employee' ? 'blue' : 'green'}>
                      {item.contact_type === 'employee' ? '员工' : '客户'}
                    </Tag>
                    <span style={{ fontWeight: 500 }}>{item.name}</span>
                    <span style={{ fontSize: 12, color: '#86868b', marginLeft: 8 }}>{item.wecom_id}</span>
                  </div>
                  <Button
                    type="link"
                    danger
                    size="small"
                    onClick={async () => {
                      await axios.delete(`/scrm/contacts/${item.id}`)
                      message.success('已解绑')
                      await loadContacts()
                    }}
                  >
                    解绑
                  </Button>
                </div>
              ))
            )}
          </div>
        </Spin>
      </Modal>
    </div>
  )
}
