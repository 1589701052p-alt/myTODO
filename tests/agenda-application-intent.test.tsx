// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VirtualTaskListHandle, VirtualTaskListProps } from '../src/web/components/VirtualTaskList'
import { ConciseList } from '../src/web/components/ConciseList'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

const harness = vi.hoisted(() => ({
  virtualMounts: [] as Array<() => void>,
}))

vi.mock('../src/web/workspace/task-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/workspace/task-navigation')>()
  return {
    ...actual,
    afterVirtualMount: () => new Promise<void>((resolve) => harness.virtualMounts.push(resolve)),
  }
})

vi.mock('../src/web/components/VirtualTaskList', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    VirtualTaskList: forwardRef<VirtualTaskListHandle, VirtualTaskListProps>(function VirtualTaskList({
      rows, label, onToggleFocus,
    }, ref) {
      useImperativeHandle(ref, () => ({ scrollToTask: () => true }))
      return (
        <div role="list" aria-label={label}>
          {rows.map((row) => (
            <button
              key={row.item.task.id}
              type="button"
              className="focus-toggle"
              aria-label={`取消聚焦：${row.title}`}
              onClick={() => onToggleFocus(row.item.task.id, false)}
            >
              取消聚焦
            </button>
          ))}
        </div>
      )
    }),
  }
})

function mountRegroupedRow(taskId: string) {
  const row = document.createElement('article')
  row.className = 'concise-row'
  row.dataset.taskId = taskId
  row.dataset.primaryTask = taskId
  const toggle = document.createElement('button')
  toggle.className = 'focus-toggle'
  toggle.setAttribute('aria-label', '加入聚焦：键盘聚焦任务')
  row.append(toggle)
  document.querySelector('.concise-list')!.append(row)
}

async function finishVirtualMount() {
  await act(async () => {
    harness.virtualMounts.shift()?.()
    await Promise.resolve()
  })
}

beforeEach(() => {
  harness.virtualMounts.length = 0
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  for (const resolve of harness.virtualMounts.splice(0)) resolve()
  await act(async () => { await Promise.resolve() })
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('ConciseList application-intent guards', () => {
  it('does not focus a stale regroup completion after newer application navigation during await', async () => {
    window.localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({
      version: 1, focusTaskIds: ['keyboard-focus'], savedFilters: [],
    }))
    let applicationSequence = 7
    const task = makeTask({ id: 'keyboard-focus', title: '键盘聚焦任务', nextAction: '验证焦点恢复' })
    render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={{ revision: 0, tasks: [task], dependencies: [], progressEntries: [] }}
          getNavigationSequence={() => applicationSequence}
        />
      </WorkspaceProvider>,
    )
    const originalToggle = screen.getByRole('button', { name: '取消聚焦：键盘聚焦任务' })
    originalToggle.focus()
    fireEvent.click(originalToggle)
    originalToggle.remove()
    expect(document.activeElement).toBe(document.body)
    expect(harness.virtualMounts).toHaveLength(1)

    applicationSequence += 1
    mountRegroupedRow(task.id)
    await finishVirtualMount()

    expect({
      activeTask: document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>('[data-primary-task]')?.dataset.primaryTask ?? null
        : null,
      activeTag: document.activeElement?.tagName,
    }).toEqual({ activeTask: null, activeTag: 'BODY' })
  })

  it('restores the regrouped toggle when application intent is unchanged', async () => {
    window.localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({
      version: 1, focusTaskIds: ['keyboard-focus'], savedFilters: [],
    }))
    const task = makeTask({ id: 'keyboard-focus', title: '键盘聚焦任务', nextAction: '验证焦点恢复' })
    render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={{ revision: 0, tasks: [task], dependencies: [], progressEntries: [] }}
          getNavigationSequence={() => 7}
        />
      </WorkspaceProvider>,
    )
    const originalToggle = screen.getByRole('button', { name: '取消聚焦：键盘聚焦任务' })
    fireEvent.click(originalToggle)
    originalToggle.remove()
    expect(document.activeElement).toBe(document.body)

    mountRegroupedRow(task.id)
    await finishVirtualMount()

    expect(document.activeElement).toHaveClass('focus-toggle')
    expect(document.activeElement).toHaveAttribute('aria-label', '加入聚焦：键盘聚焦任务')
  })
})
