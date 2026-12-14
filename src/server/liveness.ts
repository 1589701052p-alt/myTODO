/**
 * 所见即所得：便携版服务器只在至少有一个窗口显示应用时存活。
 *
 * 每个打开的页面保持一条 `/api/liveness` 长连接。连接全部断开后留一段宽限期
 * （刷新页面会在几百毫秒内重连），宽限期满仍没有窗口就调用 `onIdle` 一次。
 * 没有便携标志时路由直接返回 204，开发、e2e 和仓库内启动都不受影响。
 */
export interface Liveness {
  /** Windows (open streams) currently showing the app. */
  readonly clients: number
  open(): void
  close(): void
}

export const LIVENESS_GRACE_MS = 8_000

export interface LivenessOptions {
  graceMs?: number
  onIdle: () => void
  /** Injectable for deterministic tests; defaults to the platform timers. */
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export function createLiveness(options: LivenessOptions): Liveness {
  const graceMs = options.graceMs ?? LIVENESS_GRACE_MS
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const clearTimer = options.clearTimer
    ?? ((handle: unknown) => { clearTimeout(handle as ReturnType<typeof setTimeout>) })
  let clients = 0
  let everOpened = false
  let idle = false
  let timer: unknown

  const cancel = (): void => {
    if (timer === undefined) return
    clearTimer(timer)
    timer = undefined
  }

  return {
    get clients() {
      return clients
    },
    open() {
      if (idle) return
      clients += 1
      everOpened = true
      // A window came back (reload, second window): the countdown is void.
      cancel()
    },
    close() {
      if (idle) return
      clients = Math.max(0, clients - 1)
      if (clients > 0 || !everOpened || timer !== undefined) return
      timer = setTimer(() => {
        timer = undefined
        if (idle || clients > 0) return
        idle = true
        options.onIdle()
      }, graceMs)
    },
  }
}
