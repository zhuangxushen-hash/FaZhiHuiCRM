import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Avatar,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  message,
} from 'antd'
import { PlusOutlined, ReloadOutlined, ToolOutlined } from '@ant-design/icons'
import AppTable from '../../components/AppTable'
import { formatDateTime } from '../../utils/format'
import {
  QrcodeSession,
  SentimentAccount,
  SentimentDiagnostics,
  SentimentProxy,
  checkAccountLogin,
  createSentimentAccount,
  deleteSentimentAccount,
  getAccountQrcodeLogin,
  getSentimentAccountAvatar,
  getSentimentAccounts,
  getSentimentDiagnostics,
  getSentimentProxies,
  importAccountCookie,
  sendAccountSmsCode,
  startAccountQrcodeLogin,
  updateSentimentAccount,
  verifyAccountSmsCode,
} from '../../api/sentiment'

// 登录态展示
const STATUS_MAP: Record<string, { text: string; color: string }> = {
  unbound: { text: '未登录', color: 'default' },
  valid: { text: '登录有效', color: 'success' },
  expired: { text: '已失效', color: 'error' },
  restricted: { text: '账号受限', color: 'warning' },
  checking: { text: '检测中', color: 'processing' },
}

// 诊断状态展示
const DIAGNOSTIC_STATUS: Record<string, { text: string; color: string }> = {
  ok: { text: '正常', color: 'success' },
  warn: { text: '待完善', color: 'warning' },
  fail: { text: '异常', color: 'error' },
}

// 平台展示名，用于表格、登录提示与手机号输入提示
const PLATFORM_NAMES: Record<string, string> = {
  douyin: '抖音',
  xhs: '小红书',
  weibo: '微博',
}

// 取平台中文名，未知平台回退原值
function platformLabel(platform?: string): string {
  if (!platform) return '平台'
  return PLATFORM_NAMES[platform] || platform
}

/**
 * 账号头像：有缓存时按需拉取二进制并转成本地地址，避免把平台签名链接暴露到前端
 */
function AccountAvatar({ record }: { record: SentimentAccount }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let objectUrl = ''
    let cancelled = false
    if (!record.has_avatar) {
      setSrc('')
      return
    }
    void getSentimentAccountAvatar(record.id)
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => setSrc(''))
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [record.id, record.has_avatar])
  return (
    <Avatar size={32} src={src || undefined}>
      {(record.name || '?').slice(0, 1)}
    </Avatar>
  )
}

/**
 * 账号资源页签（仅平台超管可见）
 * 账号为共享资源池，支持扫码登录与 Cookie 导入；Cookie 只显示掩码。
 */
export default function AccountTab() {
  const [accounts, setAccounts] = useState<SentimentAccount[]>([])
  const [loading, setLoading] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [cookieOpen, setCookieOpen] = useState(false)
  const [current, setCurrent] = useState<SentimentAccount | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  const [session, setSession] = useState<QrcodeSession | null>(null)
  // 手机验证码登录：扫码受二维码有效期限制时改用短信验证码
  const [smsOpen, setSmsOpen] = useState(false)
  const [smsAccount, setSmsAccount] = useState<SentimentAccount | null>(null)
  const [smsPhone, setSmsPhone] = useState('')
  const [smsCode, setSmsCode] = useState('')
  const [smsSent, setSmsSent] = useState(false)
  const [smsBusy, setSmsBusy] = useState(false)
  const [form] = Form.useForm()
  const [cookieForm] = Form.useForm()
  // 环境诊断
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [diagnostics, setDiagnostics] = useState<SentimentDiagnostics | null>(null)
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false)
  // 固定出口代理：账号维度的 IP 绑定，登录、检测、采集与证据抓取都走同一出口
  const [proxies, setProxies] = useState<SentimentProxy[]>([])
  const [proxyOpen, setProxyOpen] = useState(false)
  const [proxyAccount, setProxyAccount] = useState<SentimentAccount | null>(null)
  const [proxyValue, setProxyValue] = useState<string | undefined>(undefined)
  const [proxySaving, setProxySaving] = useState(false)
  const qrTimer = useRef<number | null>(null)

  // 拉取账号列表
  const fetchAccounts = async () => {    setLoading(true)
    try {
      const rows = await getSentimentAccounts()
      setAccounts(rows || [])
    } finally {
      setLoading(false)
    }
  }

  // 拉取代理列表，供账号固定出口选择与表格回显名称
  const fetchProxies = async () => {
    try {
      const rows = await getSentimentProxies()
      setProxies(rows || [])
    } catch {
      setProxies([])
    }
  }

  useEffect(() => {
    void fetchAccounts()
    void fetchProxies()
    return () => {
      if (qrTimer.current) {
        window.clearInterval(qrTimer.current)
      }
    }
  }, [])

  // 代理展示：未绑定显示直连，代理被删除时给出明确提示
  const proxyLabelOf = (proxyId?: string | null): string => {
    if (!proxyId) return '直连'
    const hit = proxies.find((item) => item.id === proxyId)
    return hit ? `${hit.name}（${hit.proxy_hint}）` : '代理已删除'
  }

  // 打开固定代理设置
  const openProxyModal = (record: SentimentAccount) => {
    setProxyAccount(record)
    setProxyValue(record.proxy_id || undefined)
    setProxyOpen(true)
  }

  // 保存固定代理：空值表示解绑，解绑后跟随任务代理或直连
  const handleSaveProxy = async () => {
    if (!proxyAccount) return
    setProxySaving(true)
    try {
      await updateSentimentAccount(proxyAccount.id, { proxy_id: proxyValue || null })
      message.success('固定代理已更新，账号下次登录与采集从新出口发出')
      setProxyOpen(false)
      void fetchAccounts()
    } catch (error) {
      message.error((error as Error).message || '固定代理保存失败')
    } finally {
      setProxySaving(false)
    }
  }

  // 新建账号
  const handleCreate = async () => {
    const values = await form.validateFields()
    await createSentimentAccount(values)
    message.success('账号已创建，请完成登录')
    setCreateOpen(false)
    form.resetFields()
    void fetchAccounts()
  }

  // 发起扫码登录并轮询结果：每次都强制刷新二维码，避免复用已失效的旧码
  const handleQrcode = async (record: SentimentAccount) => {
    setCurrent(record)
    setQrOpen(true)
    setSession(null)
    if (qrTimer.current) {
      window.clearInterval(qrTimer.current)
      qrTimer.current = null
    }
    const result = await startAccountQrcodeLogin(record.id, true)
    setSession(result)
    qrTimer.current = window.setInterval(async () => {
      try {
        const latest = await getAccountQrcodeLogin(record.id)
        setSession(latest)
        // 成功立即关闭弹窗；失效则保留弹窗并停止轮询，由用户点重新获取
        if (latest.status === 'success') {
          message.success('登录成功')
          void fetchAccounts()
          closeQrcode()
        } else if (latest.status === 'expired' || latest.status === 'failed') {
          message.warning(latest.message || '二维码已失效，请重新获取')
          if (qrTimer.current) {
            window.clearInterval(qrTimer.current)
            qrTimer.current = null
          }
        }
      } catch {
        if (qrTimer.current) {
          window.clearInterval(qrTimer.current)
          qrTimer.current = null
        }
      }
    }, 2000)
  }

  // 关闭扫码弹窗
  // 发送短信验证码
  const handleSendSms = async () => {
    if (!smsAccount) return
    if (!/^1\d{10}$/.test(smsPhone.trim())) {
      message.warning('请输入 11 位手机号')
      return
    }
    setSmsBusy(true)
    try {
      const res = await sendAccountSmsCode(smsAccount.id, smsPhone.trim())
      setSmsSent(true)
      message.success(res.message || '验证码已发送')
    } catch (error) {
      message.error((error as Error).message || '验证码发送失败')
    } finally {
      setSmsBusy(false)
    }
  }

  // 提交短信验证码完成登录
  const handleVerifySms = async () => {
    if (!smsAccount) return
    if (!smsCode.trim()) {
      message.warning('请输入收到的验证码')
      return
    }
    setSmsBusy(true)
    try {
      const res = await verifyAccountSmsCode(smsAccount.id, smsCode.trim())
      if (res.status === 'success') {
        message.success(res.message || '登录成功')
        setSmsOpen(false)
        void fetchAccounts()
      } else {
        message.warning(res.message || '登录未完成')
      }
    } catch (error) {
      message.error((error as Error).message || '验证码提交失败')
    } finally {
      setSmsBusy(false)
    }
  }

  const closeQrcode = () => {    setQrOpen(false)
    if (qrTimer.current) {
      window.clearInterval(qrTimer.current)
      qrTimer.current = null
    }
  }

  // 导入 Cookie
  const handleCookie = async () => {
    const values = await cookieForm.validateFields()
    if (!current) return
    const updated = await importAccountCookie(current.id, values.cookie)
    message.success(updated.status === 'valid' ? 'Cookie 导入成功' : 'Cookie 已保存，但校验未通过')
    setCookieOpen(false)
    cookieForm.resetFields()
    void fetchAccounts()
  }

  // 检测登录态
  const handleCheck = async (record: SentimentAccount) => {
    const updated = await checkAccountLogin(record.id)
    message.success(updated.status === 'valid' ? '登录态有效' : '登录态已失效，请重新登录')
    void fetchAccounts()
  }

  // 删除账号
  const handleDelete = async (record: SentimentAccount) => {
    await deleteSentimentAccount(record.id)
    message.success('账号已删除')
    void fetchAccounts()
  }

  // 运行环境诊断
  const openDiagnostics = async () => {
    setDiagnosticsOpen(true)
    setDiagnosticsLoading(true)
    try {
      setDiagnostics(await getSentimentDiagnostics())
    } finally {
      setDiagnosticsLoading(false)
    }
  }

  const columns = [
    {
      title: '账号名称',
      dataIndex: 'name',
      key: 'name',
      width: 220,
      render: (value: string, record: SentimentAccount) => (
        <Space size={8}>
          <AccountAvatar record={record} />
          <span>{value}</span>
        </Space>
      ),
    },
    {
      title: '平台',
      dataIndex: 'platform',
      key: 'platform',
      width: 90,
      render: (value: string) => platformLabel(value),
    },
    {
      title: '登录方式',
      dataIndex: 'login_type',
      key: 'login_type',
      width: 100,
      render: (value: string) => (value === 'cookie' ? 'Cookie' : '扫码'),
    },
    {
      title: '登录态',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (value: string) => {
        const info = STATUS_MAP[value] || STATUS_MAP.unbound
        return <Tag color={info.color}>{info.text}</Tag>
      },
    },
    {
      title: '固定代理',
      dataIndex: 'proxy_id',
      key: 'proxy_id',
      width: 200,
      render: (value: string | null) => proxyLabelOf(value),
    },
    {
      title: '凭据',
      dataIndex: 'cookie_hint',
      key: 'cookie_hint',
      width: 220,
      render: (value: string) => value || '-',
    },
    {
      title: '最近检测',
      dataIndex: 'last_checked_at',
      key: 'last_checked_at',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '错误信息',
      dataIndex: 'error_msg',
      key: 'error_msg',
      width: 220,
      render: (value: string) => value || '-',
    },
    {
      title: '操作',
      key: 'action',
      width: 280,
      render: (_: unknown, record: SentimentAccount) => (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => handleQrcode(record)}>
            扫码登录
          </Button>
          {/* 微博本期只开放扫码与 Cookie 导入，不提供短信验证码登录 */}
          {record.platform !== 'weibo' && (
            <Button
              type="link"
              size="small"
              onClick={() => {
                setSmsAccount(record)
                setSmsPhone('')
                setSmsCode('')
                setSmsSent(false)
                setSmsOpen(true)
              }}
            >
              验证码登录
            </Button>
          )}
          <Button
            type="link"
            size="small"
            onClick={() => {
              setCurrent(record)
              setCookieOpen(true)
            }}
          >
            导入Cookie
          </Button>
          <Button type="link" size="small" onClick={() => handleCheck(record)}>
            检测
          </Button>
          <Button type="link" size="small" onClick={() => openProxyModal(record)}>
            固定代理
          </Button>
          <Popconfirm title="确认删除该账号？" onConfirm={() => handleDelete(record)}>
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
        <div style={{ fontSize: 13, color: '#717785' }}>
          采集账号由平台统一维护，客户任务运行时会自动选用可用账号
        </div>
        <Space style={{ marginLeft: 'auto' }}>
          <Button icon={<ToolOutlined />} onClick={openDiagnostics}>
            环境诊断
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => fetchAccounts()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            新增账号
          </Button>
        </Space>
      </div>

      <Card style={{ borderRadius: 16 }} styles={{ body: { padding: 0 } }}>
        <AppTable
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={accounts}
          scroll={{ x: 1400 }}
          pagination={{ pageSize: 10, showSizeChanger: false }}
        />
      </Card>

      <Modal
        title="新增采集账号"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreate}
        destroyOnClose
      >
        <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item name="name" label="账号名称" rules={[{ required: true, message: '请填写账号名称' }]}>
            <Input placeholder="如：抖音运营号1" maxLength={40} />
          </Form.Item>
          <Form.Item name="platform" label="所属平台" rules={[{ required: true, message: '请选择平台' }]}>
            <Select
              options={[
                { label: '抖音', value: 'douyin' },
                { label: '小红书', value: 'xhs' },
                { label: '微博', value: 'weibo' },
              ]}
            />
          </Form.Item>
          <Form.Item name="login_type" label="登录方式" initialValue="qrcode">
            <Select
              options={[
                { label: '扫码登录', value: 'qrcode' },
                { label: 'Cookie 导入', value: 'cookie' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="proxy_id"
            label="固定出口代理"
            extra="绑定后该账号的登录、检测、采集与证据抓取固定走此代理；不绑定则跟随任务代理或直连"
          >
            <Select
              allowClear
              placeholder="不绑定，跟随任务代理"
              options={proxies.map((item) => ({
                label: `${item.name}（${item.proxy_hint}）`,
                value: item.id,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title="扫码登录" open={qrOpen} onCancel={closeQrcode} footer={null} width={420}>
        <div style={{ textAlign: 'center', padding: '12px 0' }}>
          {session?.status === 'verification' && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12, textAlign: 'left' }}
              message={`平台要求完成${session.verification_type || '二次验证'}`}
              description={
                session.qrcode
                  ? `已获取人脸验证二维码，请用${platformLabel(current?.platform)} App 扫码，在手机上完成人脸验证。`
                  : `请在手机${platformLabel(current?.platform)} App 上按提示完成验证；若提示在网页完成，请在弹出的浏览器窗口里操作。处理完这里会自动继续检测，无需重新扫码。`
              }
            />
          )}
          {session?.qrcode && (session.status === 'waiting' || session.status === 'verification') && (
            <img src={session.qrcode} alt="登录二维码" style={{ width: 260, height: 260 }} />
          )}
          {!session?.qrcode && session?.status === 'waiting' && <div>正在获取二维码...</div>}
          <div style={{ marginTop: 12, color: '#414753' }}>{session?.message || '请稍候'}</div>
          {(session?.status === 'expired' || session?.status === 'failed') && (
            <Button
              type="primary"
              style={{ marginTop: 12 }}
              onClick={() => current && handleQrcode(current)}
            >
              重新获取二维码
            </Button>
          )}
          <div style={{ marginTop: 8, fontSize: 12, color: '#717785' }}>
            二维码会自动刷新，请用{platformLabel(current?.platform)} App 扫码并在手机上点确认登录
          </div>
        </div>
      </Modal>

      <Modal
        title="验证码登录"
        open={smsOpen}
        onCancel={() => setSmsOpen(false)}
        footer={null}
        width={420}
        destroyOnClose
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '8px 0' }}>
          <div style={{ fontSize: 12, color: '#717785' }}>
            二维码有时效限制时可改用短信验证码登录，验证码 5 分钟内有效
          </div>
          <Input
            placeholder={`请输入${platformLabel(smsAccount?.platform)}绑定手机号`}
            value={smsPhone}
            maxLength={11}
            onChange={(e) => setSmsPhone(e.target.value.replace(/\D/g, ''))}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              placeholder="请输入短信验证码"
              value={smsCode}
              maxLength={6}
              onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, ''))}
            />
            <Button loading={smsBusy} onClick={handleSendSms}>
              {smsSent ? '重新发送' : '获取验证码'}
            </Button>
          </div>
          <Button type="primary" block loading={smsBusy} onClick={handleVerifySms}>
            提交登录
          </Button>
        </div>
      </Modal>

      <Modal
        title="导入 Cookie"
        open={cookieOpen}
        onCancel={() => setCookieOpen(false)}
        onOk={handleCookie}
        width={560}
        destroyOnClose
      >
        <Form form={cookieForm} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item
            name="cookie"
            label="Cookie 内容"
            rules={[{ required: true, message: '请粘贴 Cookie' }]}
            extra="格式：key=value; key2=value2。保存后仅显示掩码，不显示明文"
          >
            <Input.TextArea rows={6} placeholder="粘贴浏览器中复制的 Cookie" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title={`固定出口代理 - ${proxyAccount?.name || ''}`}
        open={proxyOpen}
        onCancel={() => setProxyOpen(false)}
        onOk={handleSaveProxy}
        confirmLoading={proxySaving}
        destroyOnClose
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 8 }}>
          <div style={{ fontSize: 12, color: '#717785' }}>
            绑定后该账号的登录、登录态检测、采集与证据抓取都固定从该代理出口发出，避免 IP 漂移触发平台风控；解绑后跟随任务代理或直连
          </div>
          <Select
            allowClear
            style={{ width: '100%' }}
            placeholder="不绑定，跟随任务代理"
            value={proxyValue}
            onChange={(value) => setProxyValue(value)}
            options={proxies.map((item) => ({
              label: `${item.name}（${item.proxy_hint}）`,
              value: item.id,
            }))}
          />
          {proxies.length === 0 && (
            <div style={{ fontSize: 12, color: '#d46b08' }}>
              暂无可用代理，请先在代理资源中新增并检测通过
            </div>
          )}
        </div>
      </Modal>
      <Modal
        title="运行环境诊断"
        open={diagnosticsOpen}
        onCancel={() => setDiagnosticsOpen(false)}
        footer={null}
        width={720}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
          <div style={{ fontSize: 12, color: '#717785' }}>
            检查采集链路的运行时、密钥、数据库、浏览器、目录、OCR 与配置状态；异常项会导致采集或报告失败
          </div>
          {diagnosticsLoading && <div style={{ fontSize: 13 }}>正在检查...</div>}
          {!diagnosticsLoading && diagnostics && (
            <>
              <Alert
                type={diagnostics.ok ? 'success' : 'error'}
                showIcon
                message={
                  diagnostics.ok
                    ? '检查完成，未发现阻断性问题'
                    : '检查完成，存在阻断性问题，请按下方提示处理'
                }
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {diagnostics.checks.map((item) => {
                  const meta = DIAGNOSTIC_STATUS[item.status] || DIAGNOSTIC_STATUS.warn
                  return (
                    <div
                      key={item.key}
                      style={{
                        display: 'flex',
                        gap: 10,
                        alignItems: 'flex-start',
                        padding: '8px 10px',
                        background: '#fafafa',
                        borderRadius: 8,
                      }}
                    >
                      <Tag color={meta.color}>{meta.text}</Tag>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>{item.label}</div>
                        <div style={{ fontSize: 12, color: '#717785', wordBreak: 'break-all' }}>
                          {item.message}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              <Space>
                <Button loading={diagnosticsLoading} onClick={() => openDiagnostics()}>
                  重新检查
                </Button>
                <span style={{ fontSize: 12, color: '#8a909c' }}>
                  检查时间：{formatDateTime(diagnostics.checked_at)}
                </span>
              </Space>
            </>
          )}
        </div>
      </Modal>
    </div>
  )
}
