/**
 * 所见即所得：便携版服务器只在至少有一个窗口显示应用时存活。
 *
 * 每个页面用随机 id 认领一个「窗口」：一条 `/api/liveness` 长连接，加上每几秒
 * 一次的心跳（心跳带页面是否可见）。
 * - 连接断开（关掉窗口）立即注销这个窗口；
 * - 完全没有心跳（页面被关闭但浏览器把连接留在后台、页面被冻结或丢弃）超过
 *   静默时间后注销；
 * - 页面藏在后台（切到别的标签页、最小化）最多再算一分钟的窗口，超时即注销，
 *   之后它的隐藏心跳不能再把窗口续上；
 * - 从未心跳的连接（还没加载完的页面、旧版页面）不算窗口。
 * 没有任何窗口后留一段宽限期（刷新页面会在几百毫秒内重新认领），宽限期满仍
 * 没有窗口就调用 `onIdle` 一次。
 */
export const LIVENESS_GRACE_MS = 8_000
/** No beat at all for this long: the page behind the stream is gone. */
export const LIVENESS_SILENCE_MS = 12_000
/** A page hidden this long is no longer a window showing the app. */
export const LIVENESS_HIDDEN_MS = 60_000
/** A stream that never beats is not a window; it is forgotten after this long. */
export const LIVENESS_UNPROVEN_MS = 10_000

export interface Liveness {
  /** Windows (pages that proved they are showing the app) currently alive. */
  readonly clients: number
  /** A page opened its stream. The window counts only once it beats. */
  open(windowId: string, streamId: string): void
  /** A stream ended (its window was closed, or the page reconnected). */
  close(streamId: string): void
  /** A running page proves its window is still there; visible says whether it shows the app. */
  beat(windowId: string, visible: boolean): void
}

export interface LivenessOptions {
  graceMs?: number
  silenceMs?: number
  hiddenMs?: number
  unprovenMs?: number
  onIdle: () => void
  /** Injectable for deterministic tests; defaults to the platform timers. */
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

interface WindowState {
  streams: Set<string>
  proven: boolean
  /** Silence timer while proven, the unproven deadline before the first beat. */
  timer: unknown
  /** Set while the page is hidden: when it runs out the window is dismissed. */
  hiddenTimer: unknown
}

export function createLiveness(options: LivenessOptions): Liveness {
  const graceMs = options.graceMs ?? LIVENESS_GRACE_MS
  const silenceMs = options.silenceMs ?? LIVENESS_SILENCE_MS
  const hiddenMs = options.hiddenMs ?? LIVENESS_HIDDEN_MS
  const unprovenMs = options.unprovenMs ?? LIVENESS_UNPROVEN_MS
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const clearTimer = options.clearTimer
    ?? ((handle: unknown) => { clearTimeout(handle as ReturnType<typeof setTimeout>) })
  const windows = new Map<string, WindowState>()
  const streamWindow = new Map<string, string>()
  /** Windows hidden for too long: only a visible page can bring them back. */
  const dismissed = new Set<string>()
  let everProven = false
  let idle = false
  let countdown: unknown

  const cancelCountdown = (): void => {
    if (countdown === undefined) return
    clearTimer(countdown)
    countdown = undefined
  }

  const provenCount = (): number => {
    let count = 0
    for (const window of windows.values()) if (window.proven) count += 1
    return count
  }

  const clearTimerOf = (window: WindowState, key: 'timer' | 'hiddenTimer'): void => {
    if (window[key] === undefined) return
    clearTimer(window[key])
    window[key] = undefined
  }

  /** Forgets a window; with no proven window left the quit countdown starts. */
  const drop = (windowId: string): void => {
    const window = windows.get(windowId)
    if (!window) return
    clearTimerOf(window, 'timer')
    clearTimerOf(window, 'hiddenTimer')
    for (const streamId of window.streams) streamWindow.delete(streamId)
    windows.delete(windowId)
    if (provenCount() > 0 || !everProven || countdown !== undefined) return
    countdown = setTimer(() => {
      countdown = undefined
      if (idle || provenCount() > 0) return
      idle = true
      options.onIdle()
    }, graceMs)
  }

  return {
    get clients() {
      return provenCount()
    },
    open(windowId, streamId) {
      if (idle || dismissed.has(windowId)) return
      streamWindow.set(streamId, windowId)
      const existing = windows.get(windowId)
      if (existing) {
        existing.streams.add(streamId)
        return
      }
      const window: WindowState = { streams: new Set([streamId]), proven: false, timer: undefined, hiddenTimer: undefined }
      window.timer = setTimer(() => {
        const current = windows.get(windowId)
        // A beat in the meantime made it a real window; its own timer owns it now.
        if (!current || current.proven) return
        drop(windowId)
      }, unprovenMs)
      windows.set(windowId, window)
    },
    close(streamId) {
      const windowId = streamWindow.get(streamId)
      if (windowId === undefined) return
      streamWindow.delete(streamId)
      if (idle) return
      const window = windows.get(windowId)
      if (!window) return
      window.streams.delete(streamId)
      // No stream left: the window was closed, or it is reconnecting and its
      // next beat reclaims it.
      if (window.streams.size === 0) drop(windowId)
    },
    beat(windowId, visible) {
      if (idle) return
      if (dismissed.has(windowId)) {
        // Hidden too long: its hidden beats no longer count. Showing the app
        // again makes it a window.
        if (!visible) return
        dismissed.delete(windowId)
      }
      let window = windows.get(windowId)
      if (!window) {
        // A hidden page without a stream proves nothing.
        if (!visible) return
        window = { streams: new Set(), proven: false, timer: undefined, hiddenTimer: undefined }
        windows.set(windowId, window)
      }
      window.proven = true
      everProven = true
      // A window is here: any countdown is void.
      cancelCountdown()
      clearTimerOf(window, 'timer')
      window.timer = setTimer(() => {
        const current = windows.get(windowId)
        if (!current || !current.proven) return
        drop(windowId)
      }, silenceMs)
      if (visible) {
        clearTimerOf(window, 'hiddenTimer')
        return
      }
      if (window.hiddenTimer !== undefined) return
      window.hiddenTimer = setTimer(() => {
        dismissed.add(windowId)
        drop(windowId)
      }, hiddenMs)
    },
  }
}
