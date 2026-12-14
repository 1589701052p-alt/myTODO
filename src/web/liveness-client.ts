/**
 * 便携版：让服务器知道这个窗口还在显示应用。
 *
 * 一条长连接让「关掉窗口」立刻可知；每 5 秒一次心跳证明页面还在运行，并告诉
 * 服务器页面是否可见：藏在后台的页面最多再算一分钟的窗口。浏览器把连接留在
 * 后台却没有页面在跑时，没有心跳，服务器随即当作没有窗口。服务器退出后本页
 * 顶部会提示重新启动。
 */
export const PORTABLE_BEAT_INTERVAL_MS = 5_000

const GONE_MESSAGE = '工作台已退出：没有窗口显示它超过 1 分钟。请重新启动「个人任务工作台.exe」或「启动.bat」，启动后本页会自动刷新。'

export interface PortableLiveness {
  stop(): void
}

export function startPortableLiveness(doc: Document = document, win: Window = window): PortableLiveness {
  const windowId = crypto.randomUUID()
  const stream = new EventSource(`/api/liveness?window=${windowId}`)
  let stopped = false
  let failures = 0
  let banner: HTMLElement | null = null

  const showGone = (): void => {
    if (banner) return
    banner = doc.createElement('div')
    banner.className = 'portable-gone-banner'
    banner.setAttribute('role', 'alert')
    banner.textContent = GONE_MESSAGE
    doc.body.appendChild(banner)
  }

  const beat = (): void => {
    if (stopped) return
    const visible = doc.visibilityState === 'visible' ? 1 : 0
    void fetch(`/api/liveness/beat?window=${windowId}&visible=${visible}`, { method: 'POST' }).then(
      () => {
        failures = 0
        // The server is back after having quit: this page's data is stale.
        if (banner) win.location.reload()
      },
      () => {
        failures += 1
        // One failed beat can be a hiccup; two in a row mean the server is gone.
        if (failures >= 2) showGone()
      },
    )
  }

  const onVisibility = (): void => {
    // Showing the app again proves it at once. Becoming hidden proves nothing:
    // a closing page reports "hidden" on its way out, and that must not turn a
    // connection the browser leaves behind into a window.
    if (doc.visibilityState === 'visible') beat()
  }

  const onPageHide = (): void => {
    // The window is closing or navigating away: end the stream and beat no
    // more, so the server drops this window at once instead of waiting for
    // silence (and never counts a connection the browser leaves behind).
    stopped = true
    stream.close()
  }

  const onPageShow = (event: PageTransitionEvent): void => {
    // Restored from the back/forward cache: this page's stream is gone, so it
    // starts over.
    if (event.persisted) win.location.reload()
  }

  const timer = win.setInterval(beat, PORTABLE_BEAT_INTERVAL_MS)
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('pageshow', onPageShow as EventListener)
  beat()

  return {
    stop() {
      stopped = true
      win.clearInterval(timer)
      doc.removeEventListener('visibilitychange', onVisibility)
      win.removeEventListener('pagehide', onPageHide)
      win.removeEventListener('pageshow', onPageShow as EventListener)
      stream.close()
      banner?.remove()
      banner = null
    },
  }
}
