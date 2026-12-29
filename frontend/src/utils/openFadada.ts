/**
 * 打开法大大页面（个人实名刷脸 / 互动视频签）的统一入口。
 *
 * 背景：微信小程序内 H5 被 <web-view> 承载，法大大页面走到「人脸识别 / 互动视频签」
 * 环节时需要跳转到法大大的人脸 / 音视频小程序。但 web-view 无法直接唤起小程序，
 * 必须借助法大大官方「刷脸 + 互动视频签小程序跳转中间页 DEMO」包（pagesFace）做桥接：
 * 由 pagesFace 的 webview 页加载法大大链接，内部负责「跳刷脸 / 互动视频签小程序
 * → 返回 → 二次重定向拿结果」。
 *
 * 参考文档：
 * - 微信小程序集成法大大页面开发流程（刷脸）：https://dev.fadada.com/api-help/EJ7BTI5DGW/EUOXLYDFCTHRD3ZA
 * - 微信小程序集成法大大页面开发流程（刷脸 + 互动视频签）：https://dev.fadada.com/api-help/6YHMCFJJC4/FIJYQHAS802K7UD9
 */

/** 是否处于微信小程序 web-view 环境（明确识别：UA 含 miniProgram，或链接带 mp_env=weapp） */
export function isInWeChatMiniProgram(): boolean {
  if (typeof navigator === 'undefined') return false
  // 微信 web-view 的 UA 含 miniProgram（iOS 上该标记经常丢失，不能只依赖它）
  if (/miniProgram/i.test(navigator.userAgent)) return true
  // 小程序 webview.js 会向 H5 透传 mp_env=weapp，作为双重保险
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.get('mp_env') === 'weapp') return true
  } catch {
    /* ignore */
  }
  return false
}

/** 是否为明确的桌面浏览器（仅用于兜底分流：桌面仍走新窗口，其余默认按小程序处理） */
function isDesktopBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  // 含 mobile / iphone / ipad / android / micromessenger 之一视为非桌面
  return !/iphone|ipad|ipod|android|mobile|micromessenger/i.test(ua)
}

/**
 * 打开法大大链接（非小程序环境下的打开方式）。
 * - **移动端（手机浏览器 / 微信内 / App 内嵌 / 识别不到桌面标记）一律当前页跳转**：
 *   移动端开新页签体验很差（新页签挂着旧状态、用户找不到回哪、微信内还会被拦截）。
 *   当前页跳转后：签完由法大大按 integrationCallbackUrl 回到应用，中途点「返回」也能回到上一页。
 * - **明确桌面浏览器**：新窗口打开，保留当前页；被浏览器拦截时才退化为当前页跳转。
 *
 * 注意：法大大 connect 链接（userAccessTicket）是**一次性**的，同一条链接只能打开一次。
 * 若带 noopener 打开（window.open 成功也返回 null）再兜底跳当前页，第二次必然
 * 「csrf_token 校验失败 / 链接已失效」，因此桌面分支不带 noopener，拿到句柄即不再跳当前页。
 */
function openByEnv(url: string): void {
  if (!isDesktopBrowser()) {
    // 移动端：当前页跳转（可返回）
    window.location.href = url
    return
  }
  // 桌面：新窗口；被拦截才退化为当前页跳转
  const win = window.open(url, '_blank')
  if (win) {
    // 尽量断开反向引用，兼顾打开成功可判定与基本安全
    try {
      win.opener = null
    } catch {
      /* 部分浏览器不允许改写 opener，忽略 */
    }
    return
  }
  window.location.href = url
}

export interface FadadaOpenOptions {
  /** 后端返回的 actorSignTaskMiniAppInfo（{ wxOriginalId, path }）。
   *  微信小程序 web-view 环境下，把法大大刷脸/互动视频签小程序的 appId/path 透传给
   *  pagesFace 中间页，避免在小程序代码里硬编码 appId。无则走小程序 app.js 配置兜底。 */
  miniAppInfo?: { wxOriginalId?: string; path?: string } | null
}

/**
 * 打开法大大页面链接（个人实名刷脸 / 互动视频签）。
 * - App 内嵌 web-view（UA 含 app_embed）：直接当前页跳转。
 * - 明确桌面浏览器：新窗口打开（保留当前页）；被拦截才退化为当前页跳转。
 * - **未确认处于小程序 web-view 的移动端（手机浏览器 / 微信内置浏览器）：当前页跳转**，
 *   签完由法大大按 integrationCallbackUrl 回应用，中途「返回」可回上一页，符合移动端习惯。
 *   注意：此处不能再走 wx 桥接 —— jweixin 加载后 wx.miniProgram.navigateTo 在任何网页都存在，
 *   但非小程序环境调用会静默失败（不跳也不报错），页面会一直卡在 loading。
 * - 已确认在微信小程序 web-view 内（UA 含 miniProgram 或带 mp_env=weapp）：
 *   通过 wx.miniProgram.navigateTo 桥接到 pagesFace 的 webview 页；法大大 H5 在该页内
 *   于刷脸/互动视频签环节会自动跳转到对应 middle / avsMiddlePage 中间页。把 mini_app_info
 *   的 appId/path 一并透传，供中间页优先使用，避免硬编码。wx SDK 未注入时动态加载 jweixin
 *   后重试，仍失败或超时则降级为当前页跳转。
 *
 * ⚠️ 另外：法大大 connect 链接（userAccessTicket）是**一次性**的，同一条链接只能打开一次，
 *    否则第二次必报「csrf_token 校验失败 / 链接已失效」。
 * @returns Promise<boolean> —— resolve(true) 表示已开始跳转。
 */
export function openFadadaUrl(url: string, opts?: FadadaOpenOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (!url) {
      resolve(false)
      return
    }
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''

    // 1. App 内嵌 web-view：直接当前页跳转
    if (ua.includes('app_embed')) {
      window.location.href = url
      resolve(true)
      return
    }

    // 2. 明确桌面浏览器：新窗口打开（保留当前页）
    if (isDesktopBrowser()) {
      openByEnv(url)
      resolve(true)
      return
    }

    // 3. 未确认处于微信小程序 web-view（普通手机浏览器 / 微信内置浏览器等）→ 直接当前页跳转。
    //    关键：不能到这里还去加载 jweixin 再调 wx.miniProgram.navigateTo —— jweixin 加载完成后
    //    wx.miniProgram.navigateTo 在任何网页里都存在，但非小程序环境下调用是**静默失败**：
    //    既不跳转也不报错，页面一直卡在 loading，表现为「点了预览合同没反应」。
    if (!isInWeChatMiniProgram()) {
      openByEnv(url)
      resolve(true)
      return
    }

    // 4. 已确认在微信小程序 web-view 内 → 桥接 pagesFace 的 webview 页
    //    （由法大大 H5 在刷脸/互动视频签环节自动跳转到对应的 middle / avsMiddlePage 中间页）。
    //    把 mini_app_info 的 appId/path 一并带上，
    //    webview 页写入 globalData/storage，供中间页优先使用，避免硬编码 appId。
    const mini = opts?.miniAppInfo
    const q = new URLSearchParams()
    q.set('url', url)
    if (mini?.wxOriginalId) q.set('appId', mini.wxOriginalId)
    if (mini?.path) q.set('path', mini.path)
    const navigateUrl = '/pagesFace/pages/webview/webview?' + q.toString()

    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      resolve(ok)
    }
    const bridge = (): boolean => {
      const wx = (window as any).wx
      if (wx?.miniProgram?.navigateTo) {
        try {
          wx.miniProgram.navigateTo({ url: navigateUrl })
          return true
        } catch {
          return false
        }
      }
      return false
    }
    // 小程序 web-view 内 wx 已注入 → 同步跳转，立即返回成功（避免 loading 过早复位）
    if (bridge()) {
      finish(true)
      return
    }

    // 已确认小程序环境但 wx JS-SDK 未注入（时序问题）→ 动态加载后重试；
    // 仍失败或超时则降级为当前页跳转（此时按成功处理，不再误报"打开失败"）
    const degrade = () => {
      if (done) return
      openByEnv(url)
      finish(true)
    }
    const script = document.createElement('script')
    script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js'
    script.onload = () => {
      if (bridge()) finish(true)
      else degrade()
    }
    script.onerror = degrade
    document.body.appendChild(script)
    // SDK 加载超时兜底（弱网环境）
    window.setTimeout(degrade, 5000)
  })
}
