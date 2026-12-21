import type { Operation } from '../shared/commands'

export type AutoSaveStatus = 'pending' | 'failed'

/** true: saved. false: failed, try again later. 'rejected': refused for good, never sent again. */
export type AutoSaveResult = boolean | 'rejected'

/** One field edit waiting to be saved. */
export interface AutoSaveItem {
  /** Edits of one typing burst share a key; a later item with the same key replaces an unsent one. */
  coalesceKey: string
  operations: Operation[]
  reason: string
  /** Non-idempotent operations (adding a relation, a progress record) must not be sent twice. */
  retryable: boolean
}

export interface AutoSaveQueueOptions {
  /** Every request survives the page going away, so one that is in flight is never lost. */
  send: (item: AutoSaveItem, options: { keepalive: boolean }) => Promise<AutoSaveResult>
  /**
   * The page is being torn down: everything still waiting goes out now, in one
   * request, without waiting for the request in flight. `inFlight` tells whether
   * a request is still in flight and will move the revision on once.
   */
  sendBatch?: (items: AutoSaveItem[], options: { keepalive: boolean; inFlight: boolean }) => Promise<boolean>
  onStatus?: (coalesceKey: string, status: AutoSaveStatus | 'saved') => void
  onError?: (item: AutoSaveItem, message: string) => void
  retryDelayMs?: number
}

export interface AutoSaveQueue {
  enqueue(item: AutoSaveItem): void
  /**
   * Resolves once nothing is in flight or waiting. With keepalive (and a
   * `sendBatch`) it resolves as soon as the last-chance batch is out.
   */
  flush(options?: { keepalive?: boolean }): Promise<void>
  hasPending(): boolean
}

export const AUTO_SAVE_RETRY_MESSAGE = '修改尚未保存，正在重试'
export const AUTO_SAVE_REJECTED_MESSAGE = '服务器未接受这次修改'

/**
 * Serializes auto-saves: one request in flight, later edits to the same key
 * replace an unsent one, and a failed retryable item goes back to the front
 * and waits for its retry delay (or for the next enqueue/flush). An item the
 * server refused for good is dropped so nothing stays behind it.
 */
export function createAutoSaveQueue(options: AutoSaveQueueOptions): AutoSaveQueue {
  const retryDelayMs = options.retryDelayMs ?? 5_000
  const pending = new Map<string, AutoSaveItem>()
  const order: string[] = []
  let inFlight: AutoSaveItem | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let waiters: Array<() => void> = []

  const idle = (): boolean => inFlight === null && pending.size === 0

  /** Nothing is in flight: a flush has done all it can, failed items wait for their retry. */
  const settle = (): void => {
    if (inFlight !== null) return
    const current = waiters
    waiters = []
    for (const resolve of current) resolve()
  }

  const clearRetry = (): void => {
    if (retryTimer === null) return
    clearTimeout(retryTimer)
    retryTimer = null
  }

  const armRetry = (): void => {
    clearRetry()
    retryTimer = setTimeout(() => {
      retryTimer = null
      pump()
    }, retryDelayMs)
  }

  const fail = (item: AutoSaveItem, message: string): void => {
    options.onStatus?.(item.coalesceKey, 'failed')
    options.onError?.(item, message)
  }

  /** Back to the front; false when a newer edit of the field, or the item itself, says no. */
  const requeue = (item: AutoSaveItem): boolean => {
    if (!item.retryable || pending.has(item.coalesceKey)) return false
    order.unshift(item.coalesceKey)
    pending.set(item.coalesceKey, item)
    return true
  }

  const finish = (item: AutoSaveItem, result: AutoSaveResult): void => {
    inFlight = null
    if (result === true) {
      options.onStatus?.(item.coalesceKey, 'saved')
      pump()
      return
    }
    if (result === 'rejected') {
      // Refused for good: sending it again would hold everything behind it forever.
      fail(item, AUTO_SAVE_REJECTED_MESSAGE)
      pump()
      return
    }
    fail(item, AUTO_SAVE_RETRY_MESSAGE)
    // A newer edit of the same field is already waiting: it supersedes the failure.
    if (!requeue(item)) {
      pump()
      return
    }
    // The failed save goes back to the front and waits: sending it again at
    // once would spin on a failing server. Nothing else goes out before it.
    armRetry()
    settle()
  }

  function pump(): void {
    if (inFlight !== null) return
    const key = order.shift()
    if (key === undefined) {
      settle()
      return
    }
    const item = pending.get(key)
    if (item === undefined) {
      pump()
      return
    }
    pending.delete(key)
    inFlight = item
    options.onStatus?.(item.coalesceKey, 'pending')
    void options.send(item, { keepalive: true }).then(
      (result) => finish(item, result),
      () => finish(item, false),
    )
  }

  /** The page is going away: what is still waiting goes out now, in one request. */
  const sendLastBatch = (): void => {
    const sendBatch = options.sendBatch
    if (!sendBatch) return
    const items: AutoSaveItem[] = []
    for (const key of order) {
      const item = pending.get(key)
      if (item !== undefined) items.push(item)
    }
    if (items.length === 0) return
    order.length = 0
    pending.clear()
    clearRetry()
    const failed = (): void => {
      // The page may come back (bfcache): what failed waits for a retry like any other failure.
      let waiting = false
      for (const item of [...items].reverse()) {
        fail(item, AUTO_SAVE_RETRY_MESSAGE)
        if (requeue(item)) waiting = true
      }
      if (waiting) armRetry()
    }
    void sendBatch(items, { keepalive: true, inFlight: inFlight !== null }).then(
      (saved) => {
        if (!saved) {
          failed()
          return
        }
        for (const item of items) options.onStatus?.(item.coalesceKey, 'saved')
      },
      failed,
    )
  }

  return {
    enqueue(item: AutoSaveItem): void {
      if (!pending.has(item.coalesceKey)) order.push(item.coalesceKey)
      pending.set(item.coalesceKey, item)
      clearRetry()
      pump()
    },

    flush(flushOptions: { keepalive?: boolean } = {}): Promise<void> {
      if (flushOptions.keepalive && options.sendBatch) {
        sendLastBatch()
        return Promise.resolve()
      }
      clearRetry()
      pump()
      if (inFlight === null) return Promise.resolve()
      return new Promise<void>((resolve) => { waiters.push(resolve) })
    },

    hasPending(): boolean {
      return !idle()
    },
  }
}
