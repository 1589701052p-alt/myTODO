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

    expect(autoSave.mock.calls.map(([item]) => item)).toEqual([
      { coalesceKey: 'task-1:title:0', operations: title('新'), reason: '编辑任务标题', retryable: true },
      { coalesceKey: 'task-1:title:0', operations: title('新标'), reason: '编辑任务标题', retryable: true },
      { coalesceKey: 'task-1:title:0', operations: title('新标题'), reason: '编辑任务标题', retryable: true },
    ])
  })

  it('starts a new key after commit', () => {
    const { autoSave, change, result } = setup()

    change('一')
    act(() => { result.current.commit() })
    change('一二')

    expect(autoSave.mock.calls.map(([item]) => item.coalesceKey))
      .toEqual(['task-1:title:0', 'task-1:title:1'])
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

    expect(autoSave.mock.calls.map(([item]) => item.coalesceKey))
      .toEqual(['task-1:title:0', 'task-1:title:0', 'task-1:title:0', 'task-1:title:1'])
  })

  it('keeps reporting failed after the idle window rotated the step', () => {
    vi.useFakeTimers()
    const { result, change, rerender } = setup({ 'task-1:title:0': 'failed' })
    expect(result.current.status).toBe('failed')

    change('一')
    act(() => { vi.advanceTimersByTime(3_000) })
    // Any later render reads the rotated step; the failed one is still failing.
    rerender({ status: { 'task-1:title:0': 'failed' } })
    expect(result.current.status).toBe('failed')
  })

  it('reports pending and failed from the status map', () => {
    const { result, rerender } = setup()
    expect(result.current.status).toBe('idle')

    rerender({ status: { 'task-1:title:0': 'pending' } })
    expect(result.current.status).toBe('pending')

    rerender({ status: { 'task-1:title:0': 'failed', 'task-1:title:1': 'pending' } })
    expect(result.current.status).toBe('failed')

    // Another field's status never leaks into this one.
    rerender({ status: { 'task-1:description:0': 'failed' } })
    expect(result.current.status).toBe('idle')
  })
})
