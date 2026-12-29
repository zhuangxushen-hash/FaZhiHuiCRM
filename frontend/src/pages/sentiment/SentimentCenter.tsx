import { useEffect, useState } from 'react'
import { Tabs } from 'antd'
import { theme } from '../../constants/theme'
import { getAuthUser } from '../../utils/authStorage'
import TaskTab from './TaskTab'
import OverviewTab from './OverviewTab'
import ContentTab from './ContentTab'
import LeadTab from './LeadTab'
import ReportTab from './ReportTab'
import RunTab from './RunTab'
import AccountTab from './AccountTab'
import ProxyTab from './ProxyTab'
import RuleTab from './RuleTab'

// 页面标题样式，与平台其他列表页保持一致
const pageH2Style: React.CSSProperties = {
  fontFamily: "'Noto Serif SC', serif",
  fontSize: 22,
  fontWeight: 600,
  color: theme.textBase,
  margin: 0,
  letterSpacing: '0.01em',
}

/**
 * 舆情中心
 * 单页九个页签：总览 / 任务 / 内容库 / 线索 / 报告 / 运行中心 / 账号资源 / 代理资源 / AI 规则。
 * 采集账号与代理是平台共享资源，组织管理员看不到；报告页签只对超管与组织管理员开放。
 */
export default function SentimentCenter() {
  const [activeTab, setActiveTab] = useState('overview')
  const [isSuperAdmin, setIsSuperAdmin] = useState(false)
  const [isOrgAdmin, setIsOrgAdmin] = useState(false)

  useEffect(() => {
    const user = getAuthUser<{ role?: string }>()
    setIsSuperAdmin(user?.role === 'super_admin')
    setIsOrgAdmin(user?.role === 'org_admin')
  }, [])

  const tabItems = [
    { key: 'overview', label: '总览' },
    { key: 'tasks', label: '监控任务' },
    { key: 'contents', label: '内容库' },
    { key: 'leads', label: '疑似负面' },
    { key: 'reports', label: '报告' },
    { key: 'runs', label: '运行中心' },
    { key: 'accounts', label: '账号资源' },
    { key: 'proxies', label: '代理资源' },
    { key: 'rules', label: 'AI 规则' },
  ].filter((item) => {
    if (item.key === 'accounts' || item.key === 'proxies') return isSuperAdmin
    if (item.key === 'reports') return isSuperAdmin || isOrgAdmin
    return true
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        className="page-header"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 0 }}
      >
        <h2 style={pageH2Style}>舆情中心</h2>
      </div>

      <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />

      {activeTab === 'overview' && <OverviewTab />}
      {activeTab === 'tasks' && <TaskTab isSuperAdmin={isSuperAdmin} />}
      {activeTab === 'contents' && <ContentTab isSuperAdmin={isSuperAdmin} />}
      {activeTab === 'leads' && <LeadTab />}
      {activeTab === 'reports' && (isSuperAdmin || isOrgAdmin) && <ReportTab />}
      {activeTab === 'runs' && <RunTab />}
      {activeTab === 'accounts' && isSuperAdmin && <AccountTab />}
      {activeTab === 'proxies' && isSuperAdmin && <ProxyTab />}
      {activeTab === 'rules' && <RuleTab />}
    </div>
  )
}
