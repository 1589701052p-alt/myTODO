import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAutoSaveQueue, type AutoSaveItem } from '../src/web/auto-save-queue'

function item(key: string, title: string, retryable = true): AutoSaveItem {
  return {
    coalesceKey: key,
    operations: [{ type: 'task.update', taskId: 'task-1', patch: { title } }],
    reason: '编辑任务',
    retryable,
  }
}

function titleOf(queued: AutoSaveItem): string {
  const operation = queued.operations[0]
  return operation.type === 'task.update' ? String(operation.patch.title) : ''
}

function deferred(): { promise: Promise<boolean>; resolve: (value: boolean) => void } {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>((settle) => { resolve = settle })
  return { promise, resolve }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('auto-save queue', () => {
  it('drops a rejected item without retrying it and lets other keys through', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce('rejected').mockResolvedValue(true)
    const onStatus = vi.fn()
    const onError = vi.fn()
    const queue = createAutoSaveQueue({ send, onStatus, onError })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('b', '2'))
    await vi.advanceTimersByTimeAsync(0)

    // b went out at once: the rejected a is not at the head any more.
    expect(send.mock.calls.map(([queued]) => queued.coalesceKey)).toEqual(['a', 'b'])
    expect(onStatus).toHaveBeenCalledWith('a', 'failed')
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ coalesceKey: 'a' }), '服务器未接受这次修改')

    // Nothing retries the rejected edit, not after five seconds, not on the next enqueue.
    await vi.advanceTimersByTimeAsync(10_000)
    queue.enqueue(item('c', '3'))
    await queue.flush()
    expect(send.mock.calls.map(([queued]) => queued.coalesceKey)).toEqual(['a', 'b', 'c'])
  })

  it('sends every waiting key as one keepalive batch when the page is torn down mid-request', async () => {
    const first = deferred()
    const send = vi.fn((queued: AutoSaveItem) => (queued.coalesceKey === 'a' ? first.promise : Promise.resolve(true)))
    const sendBatch = vi.fn<(items: AutoSaveItem[], options: { keepalive: boolean; inFlight: boolean }) => Promise<boolean>>()
      .mockResolvedValue(true)
    const queue = createAutoSaveQueue({ send, sendBatch })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('a', '2'))
    queue.enqueue(item('b', '3'))
    await queue.flush({ keepalive: true })

    expect(sendBatch).toHaveBeenCalledTimes(1)
    expect(sendBatch.mock.calls[0][0].map((queued) => [queued.coalesceKey, titleOf(queued)]))
      .toEqual([['a', '2'], ['b', '3']])
    // It does not wait for the request still in flight, and says so.
    expect(sendBatch.mock.calls[0][1]).toEqual({ keepalive: true, inFlight: true })
    first.resolve(true)
  })

  it('sends one item at a time in first-in order', async () => {
    const first = deferred()
    const sent: string[] = []
    const send = vi.fn((queued: AutoSaveItem) => {
      sent.push(queued.coalesceKey)
      return queued.coalesceKey === 'a' ? first.promise : Promise.resolve(true)
    })
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('b', '2'))
    expect(sent).toEqual(['a'])

    first.resolve(true)
    await queue.flush()
    expect(sent).toEqual(['a', 'b'])
  })

  it('replaces a pending item with the same key and keeps its place', async () => {
    const first = deferred()
    const sent: Array<[string, string]> = []
    const send = vi.fn((queued: AutoSaveItem) => {
      sent.push([queued.coalesceKey, titleOf(queued)])
      return sent.length === 1 ? first.promise : Promise.resolve(true)
    })
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('a', '2'))
    queue.enqueue(item('b', '3'))
    queue.enqueue(item('a', '4'))
    first.resolve(true)
    await queue.flush()

    expect(sent).toEqual([['a', '1'], ['a', '4'], ['b', '3']])
  })

  it('retries a failed retryable item after five seconds and reports it', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const onStatus = vi.fn()
    const onError = vi.fn()
    const queue = createAutoSaveQueue({ send, onStatus, onError })

    queue.enqueue(item('a', '1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(onStatus).toHaveBeenCalledWith('a', 'failed')
    expect(onError).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(onStatus).toHaveBeenLastCalledWith('a', 'saved')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('retries a failed item on the next enqueue', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    queue.enqueue(item('b', '2'))
    await queue.flush()

    expect(send.mock.calls.map(([queued]) => queued.coalesceKey)).toEqual(['a', 'a', 'b'])
  })

  it('waits five seconds between retries instead of spinning on a failure', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true)
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    // Let the failed send settle. A retry that goes out at once would already
    // have called send again by now.
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(send).toHaveBeenCalledTimes(3)
    expect(queue.hasPending()).toBe(false)
  })

  it('resolves a flush after one failed retry instead of spinning on the failure', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true)
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve()
    // A flush tries the failed save once more, then resolves whatever the outcome:
    // the explicit command that awaited it is not held back by the retry.
    await queue.flush()

    expect(send).toHaveBeenCalledTimes(2)
    expect(queue.hasPending()).toBe(true)
  })

  it('keeps a newer edit of the same field when the older one fails in flight', async () => {
    const first = deferred()
    const sent: string[] = []
    const send = vi.fn((queued: AutoSaveItem) => {
      sent.push(titleOf(queued))
      return sent.length === 1 ? first.promise : Promise.resolve(true)
    })
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('a', '2'))
    first.resolve(false)
    await queue.flush()

    expect(sent).toEqual(['1', '2'])
    expect(queue.hasPending()).toBe(false)
  })

  it('drops a failed item that is not retryable', async () => {
    const send = vi.fn().mockResolvedValue(false)
    const onError = vi.fn()
    const queue = createAutoSaveQueue({ send, onError })

    queue.enqueue(item('a', '1', false))
    await queue.flush()

    expect(onError).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(queue.hasPending()).toBe(false)
  })

  it('sends every request with keepalive, also the one already in flight', async () => {
    const first = deferred()
    const flags: boolean[] = []
    const send = vi.fn((_queued: AutoSaveItem, options: { keepalive: boolean }) => {
      flags.push(options.keepalive)
      return flags.length === 1 ? first.promise : Promise.resolve(true)
    })
    const queue = createAutoSaveQueue({ send })

    queue.enqueue(item('a', '1'))
    queue.enqueue(item('b', '2'))
    const flushed = queue.flush({ keepalive: true })
    first.resolve(true)
    await flushed

    // The request in flight when the page starts going away survives it too.
    expect(flags).toEqual([true, true])
    expect(queue.hasPending()).toBe(false)
  })

  it('reports pending when an item is queued', () => {
    const send = vi.fn(() => new Promise<boolean>(() => {}))
    const onStatus = vi.fn()
    const queue = createAutoSaveQueue({ send, onStatus })

    queue.enqueue(item('a', '1'))

    expect(onStatus).toHaveBeenCalledWith('a', 'pending')
    expect(queue.hasPending()).toBe(true)
  })
})
