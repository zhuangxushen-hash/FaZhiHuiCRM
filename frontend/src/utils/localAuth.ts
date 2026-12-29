// 本地免登录模式引导：本地部署包构建时注入 VITE_LOCAL_NO_AUTH=1，
// 渲染前向后端换取默认管理员登录态并写入 localStorage，跳过登录页。
import { setAuth } from './authStorage'

// 本地模式标记：由构建时环境变量注入，普通构建不生效
const LOCAL_NO_AUTH = import.meta.env.VITE_LOCAL_NO_AUTH === '1'

// 本地模式默认进入的页面：舆情监控中心
const LOCAL_HOME_PATH = '/compliance/public-opinion'

export async function bootstrapLocalAuth(): Promise<void> {
  if (!LOCAL_NO_AUTH) return
  try {
    const res = await fetch('/api/auth/local-login')
    if (!res.ok) return
    const data = await res.json()
    if (data?.access_token && data?.user) {
      setAuth(data)
    }
    if (window.location.pathname === '/' || window.location.pathname === '/login') {
      window.history.replaceState({}, '', LOCAL_HOME_PATH)
    }
  } catch {
    // 后端未就绪时保持原有跳登录页逻辑
  }
}
