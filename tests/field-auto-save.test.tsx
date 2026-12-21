// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../src/web/auto-save-queue'
import { useFieldAutoSave } from '../src/web/components/inspector/use-field-auto-save'

function title(value: string): Operation[] {
  return [{ type: 'task.update', taskId: 'task-1', patch: { title: value } }]
}

type StatusMap = Readonly<Record<string, AutoSaveStatus>>

function setup(status: StatusMap = {}) {
  const autoSave = vi.fn<(item: AutoSaveItem) => void>()
  const view = renderHook(
    ({ status: autoSaveStatus }: { status: StatusMap }) =>
      useFieldAutoSave('task-1:title', autoSave, autoSaveStatus),
    { initialProps: { status } },
  )
  const change = (value: string) => {
    act(() => { view.result.current.change(title(value), '编辑任务标题') })
  }
  return { autoSave, change, ...view }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useFieldAutoSave', () => {
  it('sends every change under one key until commit', () => {
    const { autoSave, change } = setup()

    change('新')
    change('新标')
    change('新标题')

    const items = autoSave.mock.calls.map(([item]) => item)
    expect(items[0].coalesceKey).toMatch(/^task-1:title:\d+$/)
    expect(items.map((item) => item.coalesceKey)).toEqual([items[0].coalesceKey, items[0].coalesceKey, items[0].coalesceKey])
    expect(items.map(({ operations, reason, retryable }) => ({ operations, reason, retryable }))).toEqual([
      { operations: title('新'), reason: '编辑任务标题', retryable: true },
      { operations: title('新标'), reason: '编辑任务标题', retryable: true },
      { operations: title('新标题'), reason: '编辑任务标题', retryable: true },
    ])
  })

  it('starts a new key after commit', () => {
    const { autoSave, change, result } = setup()

    change('一')
    act(() => { result.current.commit() })
    change('一二')

    const [first, second] = autoSave.mock.calls.map(([item]) => item.coalesceKey)
    expect(first).toMatch(/^task-1:title:\d+$/)
    expect(second).not.toBe(first)
  })

  it('starts a new key after three idle seconds', () => {
    vi.useFakeTimers()
    const { autoSave, change } = setup()

    change('一')
    act(() => { vi.advanceTimersByTime(2_999) })
    change('一二')
    // The second keystroke restarted the window: it is still the same step.
    act(() => { vi.advanceTimersByTime(2_999) })
    change('一二三')
    act(() => { vi.advanceTimersByTime(3_000) })
    change('一二三四')

    const keys = autoSave.mock.calls.map(([item]) => item.coalesceKey)
    expect(new Set(keys.slice(0, 3)).size).toBe(1)
    expect(keys[3]).not.toBe(keys[0])
  })

  it('never reuses a step key after the editor is mounted again', () => {
    const first = setup()
    first.change('一')
    const firstKey = first.autoSave.mock.calls[0][0].coalesceKey
    first.unmount()

    const second = setup()
    second.change('二')
    const secondKey = second.autoSave.mock.calls[0][0].coalesceKey

    // The server merges same-key steps for five minutes: a new editor must not land in the old step.
    expect(secondKey).not.toBe(firstKey)
    expect(secondKey.startsWith('task-1:title:')).toBe(true)
  })

  it('does not reuse a step key across page loads', async () => {
    const first = setup()
    first.change('一')
    const firstKey = first.autoSave.mock.calls[0][0].coalesceKey
    first.unmount()

    vi.resetModules()
    const { useFieldAutoSave: reloaded } = await import('../src/web/components/inspector/use-field-auto-save')
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const view = renderHook(() => reloaded('task-1:title', autoSave, {}))
    act(() => { view.result.current.change(title('二'), '编辑任务标题') })

    expect(autoSave.mock.calls[0][0].coalesceKey).not.toBe(firstKey)
  })

  it('keeps reporting failed after the idle window rotated the step', () => {
    vi.useFakeTimers()
    const { autoSave, result, change, rerender } = setup({ 'task-1:title:0': 'failed' })
    expect(result.current.status).toBe('failed')

    change('一')
    const key = autoSave.mock.calls[0][0].coalesceKey
    act(() => { vi.advanceTimersByTime(3_000) })
    // Any later render reads the rotated step; the failed one is still failing.
    rerender({ status: { [key]: 'failed' } })
    expect(result.current.status).toBe('failed')
  })

  it('reports pending and failed from the status map', () => {
    const { autoSave, change, result, rerender } = setup()
    expect(result.current.status).toBe('idle')

    change('一')
    const key = autoSave.mock.calls[0][0].coalesceKey
    rerender({ status: { [key]: 'pending' } })
    expect(result.current.status).toBe('pending')

    rerender({ status: { [key]: 'failed' } })
    expect(result.current.status).toBe('failed')

    // Another field's status never leaks into this one.
    rerender({ status: { 'task-1:description:0': 'failed' } })
    expect(result.current.status).toBe('idle')
  })
})
