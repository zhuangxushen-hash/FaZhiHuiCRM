import { useState, useEffect, useRef } from 'react'
import { Card, Row, Col, Select, Button, Space, Progress, Statistic, message, Upload, Tag, Modal, Descriptions, Empty } from 'antd'
import {
  UploadOutlined,
  DownloadOutlined,
  FileExcelOutlined,
  ReloadOutlined,
  MinusCircleOutlined,
  LoadingOutlined,
} from '@ant-design/icons'
import axios from '../api/axios'
import { getOrganizations } from '../api/organization'
import { getSignTemplateList } from '../api/signTemplate'
import { getAuthUser } from '../utils/authStorage'
import { theme } from '../constants/theme'
import AppTable from '../components/AppTable'

interface OrgOption {
  id: string
  name: string
}

interface BatchItem {
  id: string
  rowIndex: number
  name: string
  phone: string
  templateId: string
  status: 'queued' | 'success' | 'skipped' | 'failed'
  message?: string
  signUrl?: string
}

interface BatchJob {
  id: string
  fileName: string
  organizationId: string
  status: 'processing' | 'done'
  total: number
  processed: number
  success: number
  failed: number
  skipped: number
  createdAt: string
  finishedAt?: string
}

const statusMeta: Record<BatchItem['status'], { label: string; color: string }> = {
  queued: { label: '待处理', color: 'default' },
  success: { label: '成功', color: 'success' },
  skipped: { label: '跳过(重复)', color: 'warning' },
  failed: { label: '失败', color: 'error' },
}

export default function BatchContract() {
  const authUser = getAuthUser<{ role?: string; organization_id?: string }>()
  const isSuper = authUser?.role === 'super_admin'

  const [orgs, setOrgs] = useState<OrgOption[]>([])
  const [orgId, setOrgId] = useState<string>(authUser?.organization_id || '')
  const [templates, setTemplates] = useState<{ sign_template_id: string; name: string }[]>([])
  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)

  const [current, setCurrent] = useState<BatchJob | null>(null)
  const [currentItems, setCurrentItems] = useState<BatchItem[]>([])
  const [polling, setPolling] = useState(false)
  const pollRef = useRef<number | null>(null)

  const [jobs, setJobs] = useState<BatchJob[]>([])
  const [detailJob, setDetailJob] = useState<BatchJob | null>(null)
  const [detailItems, setDetailItems] = useState<BatchItem[]>([])
  const [detailOpen, setDetailOpen] = useState(false)

  // 初始化：组织选项 + 当前组织
  useEffect(() => {
    if (isSuper) {
      getOrganizations()
        .then((list) => setOrgs(list.map((o) => ({ id: o.id, name: o.name }))))
        .catch(() => {})
    }
  }, [isSuper])

  // 切换组织时拉取该组织下的模板（帮助用户填写 Excel 的模板ID 列）
  useEffect(() => {
    if (!orgId) return
    getSignTemplateList({ organization_id: orgId, enabled: true })
      .then((list) =>
        setTemplates(list.map((t) => ({ sign_template_id: t.sign_template_id, name: t.name }))),
      )
      .catch(() => setTemplates([]))
  }, [orgId])

  // 加载批次历史
  const loadJobs = () => {
    axios
      .get<BatchJob[]>('/batch-contracts')
      .then(setJobs)
      .catch(() => {})
  }
  useEffect(() => {
    loadJobs()
  }, [])

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current)
    }
  }, [])

  // 下载样例模板
  const handleDownloadSample = async () => {
    try {
      const res = await axios.get('/batch-contracts/sample', { responseType: 'blob' })
      triggerDownload(res as unknown as Blob, '批量发合同样例.xlsx')
    } catch {
      message.error('下载样例模板失败')
    }
  }

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.URL.revokeObjectURL(url)
  }

  // 提交上传
  const handleUpload = async () => {
    if (!file) {
      message.warning('请先选择 Excel 文件')
      return
    }
    if (isSuper && !orgId) {
      message.warning('请选择归属组织（团队）')
      return
    }
    const fd = new FormData()
    fd.append('file', file)
    if (orgId) fd.append('organizationId', orgId)
    setUploading(true)
    try {
      const res = await axios.post<{ batchId: string; total: number }>(
        '/batch-contracts/upload',
        fd,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      )
      message.success(`已提交，共 ${res.total} 行，正在处理`)
      setFile(null)
      startPolling(res.batchId)
      loadJobs()
    } catch (e: any) {
      // 错误已由拦截器展示
      void e
    } finally {
      setUploading(false)
    }
  }

  // 轮询进度
  const startPolling = (id: string) => {
    setPolling(true)
    if (pollRef.current) window.clearInterval(pollRef.current)
    const tick = async () => {
      try {
        const res = await axios.get<{ job: BatchJob; items: BatchItem[] }>(
          `/batch-contracts/${id}`,
        )
        setCurrent(res.job)
        setCurrentItems(res.items)
        if (res.job.status === 'done') {
          if (pollRef.current) window.clearInterval(pollRef.current)
          pollRef.current = null
          setPolling(false)
          loadJobs()
        }
      } catch {
        if (pollRef.current) window.clearInterval(pollRef.current)
        pollRef.current = null
        setPolling(false)
      }
    }
    tick()
    pollRef.current = window.setInterval(tick, 1500)
  }

  // 查看历史批次详情
  const openDetail = async (job: BatchJob) => {
    setDetailJob(job)
    setDetailOpen(true)
    try {
      const res = await axios.get<{ job: BatchJob; items: BatchItem[] }>(
        `/batch-contracts/${job.id}`,
      )
      setDetailItems(res.items)
    } catch {
      message.error('获取批次详情失败')
    }
  }

  const handleExport = async (id: string) => {
    try {
      const res = await axios.get(`/batch-contracts/${id}/export`, { responseType: 'blob' })
      triggerDownload(res as unknown as Blob, `批量发合同结果-${id.slice(0, 8)}.xlsx`)
    } catch {
      message.error('导出结果失败')
    }
  }

  const progressPercent =
    current && current.total > 0
      ? Math.round((current.processed / current.total) * 100)
      : 0

  const itemColumns = [
    { title: '行号', dataIndex: 'rowIndex', width: 70 },
    { title: '姓名', dataIndex: 'name', width: 110 },
    { title: '手机号', dataIndex: 'phone', width: 130 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (s: BatchItem['status']) => <Tag color={statusMeta[s].color}>{statusMeta[s].label}</Tag>,
    },
    {
      title: '说明/签署链接',
      dataIndex: 'message',
      render: (v: string, r: BatchItem) =>
        r.status === 'success' && r.signUrl ? (
          <a href={r.signUrl} target="_blank" rel="noreferrer">
            签署链接
          </a>
        ) : (
          <span style={{ color: theme.textTertiary }}>{v || '-'}</span>
        ),
    },
  ]

  const jobColumns = [
    { title: '文件名', dataIndex: 'fileName', ellipsis: true },
    {
      title: '总数',
      dataIndex: 'total',
      width: 70,
      render: (v: number) => v ?? 0,
    },
    {
      title: '成功',
      dataIndex: 'success',
      width: 70,
      render: (v: number) => <span style={{ color: theme.success }}>{v ?? 0}</span>,
    },
    {
      title: '跳过',
      dataIndex: 'skipped',
      width: 70,
      render: (v: number) => <span style={{ color: theme.warning }}>{v ?? 0}</span>,
    },
    {
      title: '失败',
      dataIndex: 'failed',
      width: 70,
      render: (v: number) => <span style={{ color: theme.error }}>{v ?? 0}</span>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (s: string) =>
        s === 'done' ? (
          <Tag color="success">已完成</Tag>
        ) : (
          <Tag color="processing">处理中</Tag>
        ),
    },
    {
      title: '提交时间',
      dataIndex: 'createdAt',
      width: 170,
      render: (v: string) => (v ? new Date(v).toLocaleString('zh-CN') : '-'),
    },
    {
      title: '操作',
      width: 160,
      render: (_: unknown, r: BatchJob) => (
        <Space>
          <Button type="link" size="small" onClick={() => openDetail(r)}>
            详情
          </Button>
          <Button type="link" size="small" onClick={() => handleExport(r.id)}>
            导出结果
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <h2 style={{ fontSize: 22, fontWeight: 600, color: theme.textBase, margin: 0 }}>
          批量发合同
        </h2>
        <p style={{ color: theme.textTertiary, margin: '4px 0 0' }}>
          上传 Excel 批量向客户发起电子签约。整批锁定在同一组织（团队）下，每行指定一个签署模板。
        </p>
      </div>

      {/* 上传卡片 */}
      <Card style={{ borderRadius: 12 }} styles={{ body: { padding: 20 } }}>
        <Row gutter={16} align="middle">
          <Col xs={24} md={10}>
            <Upload
              accept=".xlsx,.xls"
              showUploadList={false}
              beforeUpload={(f) => {
                setFile(f as File)
                return false
              }}
            >
              <Button icon={<UploadOutlined />} block style={{ height: 48 }}>
                {file ? `已选择：${file.name}` : '选择 Excel 文件'}
              </Button>
            </Upload>
            <div style={{ marginTop: 8 }}>
              <Button type="link" size="small" icon={<DownloadOutlined />} onClick={handleDownloadSample}>
                下载样例模板
              </Button>
            </div>
          </Col>
          <Col xs={24} md={8}>
            {isSuper ? (
              <Select
                placeholder="选择归属组织（团队）"
                style={{ width: '100%' }}
                value={orgId || undefined}
                onChange={setOrgId}
                options={orgs.map((o) => ({ value: o.id, label: o.name }))}
                showSearch
                optionFilterProp="label"
              />
            ) : (
              <Select
                style={{ width: '100%' }}
                value={orgId || undefined}
                disabled
                options={orgs.map((o) => ({ value: o.id, label: o.name }))}
              />
            )}
          </Col>
          <Col xs={24} md={6}>
            <Button
              type="primary"
              block
              icon={<FileExcelOutlined />}
              loading={uploading}
              onClick={handleUpload}
            >
              开始批量发合同
            </Button>
          </Col>
        </Row>

        {/* 模板提示 */}
        {templates.length > 0 && (
          <div
            style={{
              marginTop: 14,
              padding: 12,
              background: theme.bgSurfaceLow,
              borderRadius: 8,
              fontSize: 13,
              color: theme.textSecondary,
            }}
          >
            <div style={{ marginBottom: 6, fontWeight: 500 }}>
              本组织可用模板（Excel「模板ID」列请填下方 19 位法大大模板编号）：
            </div>
            <Space wrap size={[8, 8]}>
              {templates.map((t) => (
                <Tag key={t.sign_template_id} color="blue">
                  {t.name}：{t.sign_template_id}
                </Tag>
              ))}
            </Space>
          </div>
        )}
      </Card>

      {/* 当前批次进度 */}
      {current && (
        <Card style={{ borderRadius: 12 }} styles={{ body: { padding: 20 } }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 12,
            }}
          >
            <span style={{ fontWeight: 600, fontSize: 16 }}>
              当前批次进度
              {polling && (
                <LoadingOutlined style={{ marginLeft: 8, color: theme.primary }} spin />
              )}
            </span>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => startPolling(current.id)}>
              刷新
            </Button>
          </div>
          <Progress
            percent={progressPercent}
            status={current.status === 'done' ? 'success' : 'active'}
            strokeColor={theme.primary}
          />
          <Row gutter={16} style={{ marginTop: 12 }}>
            <Col span={6}>
              <Statistic title="总计" value={current.total} suffix="行" />
            </Col>
            <Col span={6}>
              <Statistic title="成功" value={current.success} suffix="行" valueStyle={{ color: theme.success }} />
            </Col>
            <Col span={6}>
              <Statistic title="跳过(重复)" value={current.skipped} suffix="行" valueStyle={{ color: theme.warning }} />
            </Col>
            <Col span={6}>
              <Statistic title="失败" value={current.failed} suffix="行" valueStyle={{ color: theme.error }} />
            </Col>
          </Row>

          {currentItems.length > 0 && (
            <AppTable
              style={{ marginTop: 12 }}
              dataSource={currentItems}
              columns={itemColumns}
              rowKey="id"
              size="small"
              pagination={{ pageSize: 8 }}
              scroll={{ x: 700 }}
            />
          )}
        </Card>
      )}

      {/* 历史批次 */}
      <Card
        style={{ borderRadius: 16, overflow: 'hidden' }}
        styles={{ body: { padding: 0 } }}
        title="批次记录"
      >
        <AppTable
          dataSource={jobs}
          columns={jobColumns}
          rowKey="id"
          size="middle"
          pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 批` }}
          locale={{ emptyText: <Empty description="暂无批次记录" /> }}
        />
      </Card>

      {/* 详情弹窗 */}
      <Modal
        title="批次详情"
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        footer={[
          <Button key="export" onClick={() => detailJob && handleExport(detailJob.id)}>
            导出结果
          </Button>,
          <Button key="close" type="primary" onClick={() => setDetailOpen(false)}>
            关闭
          </Button>,
        ]}
        width={760}
        destroyOnClose
      >
        {detailJob && (
          <>
            <Descriptions size="small" column={4} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="总数">{detailJob.total}</Descriptions.Item>
              <Descriptions.Item label="成功">
                <span style={{ color: theme.success }}>{detailJob.success}</span>
              </Descriptions.Item>
              <Descriptions.Item label="跳过">
                <span style={{ color: theme.warning }}>{detailJob.skipped}</span>
              </Descriptions.Item>
              <Descriptions.Item label="失败">
                <span style={{ color: theme.error }}>{detailJob.failed}</span>
              </Descriptions.Item>
            </Descriptions>
            <AppTable
              dataSource={detailItems}
              columns={itemColumns}
              rowKey="id"
              size="small"
              pagination={{ pageSize: 10 }}
              scroll={{ x: 700 }}
              locale={{
                emptyText: (
                  <span>
                    <MinusCircleOutlined /> 无明细
                  </span>
                ),
              }}
            />
          </>
        )}
      </Modal>
    </div>
  )
}
