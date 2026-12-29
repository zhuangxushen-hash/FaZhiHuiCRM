import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Card,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Button,
  Drawer,
  Descriptions,
  Timeline,
  Empty,
  message,
  Spin,
  Popconfirm,
} from 'antd'
import {
  LdCase,
  LdDetail,
  LdTenant,
  approve,
  getDetail,
  getPending,
  getTenants,
  pdfUrl,
  reject,
  saveDraft,
} from '../api/legal-draft'

/** 状态文案与颜色 */
const STATUS: Record<string, { text: string; color: string }> = {
  DRAFT: { text: '采集中', color: 'gold' },
  PENDING: { text: '待审核', color: 'blue' },
  APPROVED: { text: '已通过', color: 'green' },
  REJECTED: { text: '已退回', color: 'red' },
  DELIVERED: { text: '已下载', color: 'green' },
}

const ACTION: Record<string, string> = {
  SUBMITTED: '提交申请',
  AI_DRAFTED: '按模板生成初稿',
  LAWYER_EDITED: '律师修改',
  APPROVED: '审核通过',
  REJECTED: '退回',
  PDF_GENERATED: '生成 PDF',
  DOWNLOADED: '业务员下载',
}

export default function LegalDraftReview() {
  const [tenants, setTenants] = useState<LdTenant[]>([])
  const [corpid, setCorpid] = useState<string>('')
  const [status, setStatus] = useState<string>('PENDING')
  const [list, setList] = useState<LdCase[]>([])
  const [loading, setLoading] = useState(false)

  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<LdDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectText, setRejectText] = useState('')
  const editorRef = useRef<HTMLDivElement>(null)

  /** 拉企业列表，默认选第一个 */
  useEffect(() => {
    getTenants()
      .then((res) => {
        const data = res?.data || []
        setTenants(data)
        if (data.length && !corpid) setCorpid(data[0].corpid)
      })
      .catch(() => message.error('加载企业列表失败'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadList = useCallback(() => {
    if (!corpid) return
    setLoading(true)
    getPending(corpid, status)
      .then((res) => setList(res?.data || []))
      .catch((e) => message.error(e?.response?.data?.message || '加载待审列表失败'))
      .finally(() => setLoading(false))
  }, [corpid, status])

  useEffect(() => {
    loadList()
  }, [loadList])

  const openDetail = (id: number) => {
    setOpen(true)
    setDetailLoading(true)
    setDirty(false)
    setRejectOpen(false)
    setRejectText('')
    getDetail(id)
      .then((res) => setDetail(res))
      .catch((e) => message.error(e?.response?.data?.message || '加载详情失败'))
      .finally(() => setDetailLoading(false))
  }

  /** 详情加载完成后把正文灌进可编辑区 */
  useEffect(() => {
    if (detail?.draft?.content && editorRef.current) {
      editorRef.current.innerHTML = detail.draft.content
      setDirty(false)
    }
  }, [detail])

  const currentId = detail?.case?.id
  const editable = detail?.case?.status === 'PENDING' || detail?.case?.status === 'DRAFT'

  const onSave = async () => {
    if (!currentId || !editorRef.current) return
    setSaving(true)
    try {
      const res = await saveDraft(currentId, editorRef.current.innerHTML)
      message.success(`已保存为 v${res?.version ?? ''}`)
      setDirty(false)
      openDetail(currentId)
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const onApprove = async () => {
    if (!currentId) return
    setSaving(true)
    try {
      const res = await approve(currentId)
      message.success(`已通过，PDF：${res?.pdf || ''}`)
      openDetail(currentId)
      loadList()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '操作失败')
    } finally {
      setSaving(false)
    }
  }

  const onReject = async () => {
    if (!currentId) return
    const reason = rejectText.trim()
    if (!reason) {
      message.warning('请填写退回原因，业务员要照此补充')
      return
    }
    setSaving(true)
    try {
      await reject(currentId, reason)
      setRejectOpen(false)
      setRejectText('')
      message.success('已退回')
      openDetail(currentId)
      loadList()
    } catch (e: any) {
      message.error(e?.response?.data?.message || '操作失败')
    } finally {
      setSaving(false)
    }
  }

  const columns = [
    {
      title: '案件号',
      dataIndex: 'caseNo',
      width: 170,
      render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</span>,
    },
    { title: '文书类型', dataIndex: 'docType', width: 110 },
    { title: '委托人', dataIndex: 'clientName', ellipsis: true },
    { title: '业务员', dataIndex: 'initiatorUserid', width: 130 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v: string) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.text || v}</Tag>,
    },
    { title: '提交时间', dataIndex: 'createAt', width: 170 },
    {
      title: '操作',
      width: 90,
      render: (_: any, row: LdCase) => <a onClick={() => openDetail(row.id)}>审核</a>,
    },
  ]

  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768

  const brief = (() => {
    try {
      return detail?.case?.briefJson ? JSON.parse(detail.case.briefJson) : {}
    } catch {
      return {}
    }
  })()

  return (
    <div style={{ padding: 16 }}>
      <Card
        title="文书审核台"
        extra={
          <Space wrap>
            <Select
              style={{ width: isMobile ? 150 : 220 }}
              placeholder="选择企业"
              value={corpid || undefined}
              onChange={setCorpid}
              options={tenants.map((t) => ({ label: t.name, value: t.corpid }))}
            />
            <Select
              style={{ width: 120 }}
              value={status}
              onChange={setStatus}
              options={[
                { label: '待审核', value: 'PENDING' },
                { label: '已通过', value: 'APPROVED' },
                { label: '已退回', value: 'REJECTED' },
                { label: '全部', value: 'ALL' },
              ]}
            />
            <Button onClick={loadList}>刷新</Button>
          </Space>
        }
      >
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns as any}
          dataSource={list}
          scroll={{ x: 780 }}
          pagination={{ pageSize: 20, showSizeChanger: false, simple: isMobile }}
          locale={{ emptyText: <Empty description="暂无文书" /> }}
        />
      </Card>

      <Drawer
        title={detail?.case?.caseNo || '文书详情'}
        width={isMobile ? '100%' : 980}
        open={open}
        onClose={() => setOpen(false)}
        destroyOnClose
        extra={
          editable ? (
            <Space wrap>
              <Button loading={saving} onClick={onSave} type="default">
                保存改稿
              </Button>
              <Popconfirm title="确认通过？将按当前正文生成 PDF" onConfirm={onApprove}>
                <Button type="primary" loading={saving}>
                  通过并生成 PDF
                </Button>
              </Popconfirm>
              <Button danger onClick={() => setRejectOpen(!rejectOpen)}>
                {rejectOpen ? '取消退回' : '退回'}
              </Button>
            </Space>
          ) : (
            <Button href={currentId ? pdfUrl(currentId) : undefined} target="_blank">
              下载 PDF
            </Button>
          )
        }
      >
        {editable && rejectOpen && (
          <Card size="small" title="退回原因（业务员可见，必填）" style={{ marginBottom: 12 }}>
            <Input.TextArea
              rows={3}
              value={rejectText}
              onChange={(e) => setRejectText(e.target.value)}
              placeholder="写明需要补充的内容，例如：事实经过请补充合同签订时间和催款记录"
            />
            <div style={{ textAlign: 'right', marginTop: 8 }}>
              <Space>
                <Button onClick={() => { setRejectOpen(false); setRejectText('') }}>取消</Button>
                <Button danger loading={saving} onClick={onReject}>确认退回</Button>
              </Space>
            </div>
          </Card>
        )}
        {detailLoading ? (
          <div style={{ textAlign: 'center', padding: 40 }}>
            <Spin />
          </div>
        ) : !detail ? (
          <Empty />
        ) : (
          <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 16 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Card size="small" title="正文" style={{ marginBottom: 12 }}>
                <div
                  ref={editorRef}
                  contentEditable={editable}
                  suppressContentEditableWarning
                  onInput={() => setDirty(true)}
                  style={{
                    minHeight: 520,
                    padding: '24px 28px',
                    background: '#fff',
                    border: '1px solid #f0f0f0',
                    fontFamily: '"SimSun", serif',
                    fontSize: 15,
                    lineHeight: 1.75,
                    outline: 'none',
                  }}
                  className="ld-editor"
                />
                {dirty && <div style={{ color: '#fa8c16', fontSize: 12, marginTop: 6 }}>有未保存的修改</div>}
              </Card>
            </div>

            <div style={{ width: isMobile ? 'auto' : 320, flexShrink: 0 }}>
              <Card size="small" title="案件信息" style={{ marginBottom: 12 }}>
                <Descriptions column={1} size="small">
                  <Descriptions.Item label="委托人">{detail.case.clientName || '—'}</Descriptions.Item>
                  <Descriptions.Item label="文书类型">{detail.case.docType || '—'}</Descriptions.Item>
                  <Descriptions.Item label="业务员">{detail.case.initiatorUserid || '—'}</Descriptions.Item>
                  <Descriptions.Item label="当前版本">
                    {detail.draft ? `v${detail.draft.version}` : '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="提交时间">{detail.case.createAt || '—'}</Descriptions.Item>
                  {detail.case.rejectReason && (
                    <Descriptions.Item label="退回原因">
                      <span style={{ color: '#cf1322' }}>{detail.case.rejectReason}</span>
                    </Descriptions.Item>
                  )}
                </Descriptions>
              </Card>

              <Card size="small" title="业务员填写的事实" style={{ marginBottom: 12 }}>
                {Object.keys(brief).length ? (
                  <Descriptions column={1} size="small">
                    {Object.entries(brief).map(([k, v]) => (
                      <Descriptions.Item key={k} label={k}>
                        <span style={{ whiteSpace: 'pre-wrap' }}>{String(v ?? '—')}</span>
                      </Descriptions.Item>
                    ))}
                  </Descriptions>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="无" />
                )}
              </Card>

              <Card size="small" title="审批记录">
                {detail.events?.length ? (
                  <Timeline
                    items={detail.events.map((e) => ({
                      color: e.action === 'REJECTED' ? 'red' : 'green',
                      children: (
                        <div>
                          <div>{ACTION[e.action] || e.action}</div>
                          <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                            {e.operator || '系统'} · {e.createAt}
                          </div>
                          {e.detail && <div style={{ fontSize: 12, color: '#8c8c8c' }}>{e.detail}</div>}
                        </div>
                      ),
                    }))}
                  />
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无记录" />
                )}
              </Card>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  )
}
