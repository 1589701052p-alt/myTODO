// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { PROGRESS_PAIR_ERROR } from '../src/shared/progress-pair'
import { ConciseRow } from '../src/web/components/ConciseRow'
import { buildExecutionRow, type ExecutionRowData } from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

const NOW = new Date(2026, 11, 3, 12)

type SubmitCommand = (operations: Operation[], reason?: string) => Promise<boolean>

function snapshotOf(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function rowOf(snapshot: WorkspaceSnapshot, taskId: string): ExecutionRowData {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)!
  return buildExecutionRow(snapshot, getSnapshotPerformanceSelectors(snapshot), { task, reasons: [] }, NOW)
}

function renderRow(
  data: ExecutionRowData,
  submitCommand?: SubmitCommand,
  onSelectTask?: (taskId: string) => void,
) {
  return render(
    <WorkspaceProvider>
      <ConciseRow data={data} submitCommand={submitCommand} onSelectTask={onSelectTask} />
    </WorkspaceProvider>,
  )
}

function openEditor() {
  fireEvent.click(screen.getByRole('button', { name: /进度|填写进度/ }))
  return {
    current: screen.getByLabelText('进度当前值') as HTMLInputElement,
    total: screen.getByLabelText('进度总数') as HTMLInputElement,
  }
}

function fill(current: HTMLInputElement, total: HTMLInputElement, currentValue: string, totalValue: string) {
  fireEvent.change(current, { target: { value: currentValue } })
  fireEvent.change(total, { target: { value: totalValue } })
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('concise row progress slot', () => {
  it('shows a status word when the task has no progress', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'ready', title: '可推进任务' }),
      makeTask({ id: 'predecessor', title: '前置任务' }),
      makeTask({ id: 'blocked', title: '受阻任务' }),
      makeTask({
        id: 'waiting', title: '等待任务',
        waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' },
      }),
    ], [dependency('edge', 'predecessor', 'blocked')])
    const words = { ready: '进行中', blocked: '阻塞中', waiting: '等待中' } as const

    for (const [taskId, word] of Object.entries(words)) {
      const data = rowOf(snapshot, taskId)
      expect(data).toMatchObject({ statusWord: word, progressCurrent: null, progressTotal: null })
      const { container, unmount } = renderRow(data, vi.fn())
      const slot = container.querySelector<HTMLElement>('.concise-progress')!
      expect(slot).toHaveTextContent(word)
      expect(slot.querySelector('.concise-progress-status')).toHaveTextContent(word)
      expect(slot.querySelector('.concise-progress-bar')).toBeNull()
      expect(slot).toHaveAttribute('aria-label', `${word}，填写进度：${data.title}`)
      // The old hidden status line is gone; the visible word carries the status.
      expect(container.querySelector('.visually-hidden')).toBeNull()
      unmount()
    }
  })

  it('offers the status word as the way to fill in progress', () => {
    const snapshot = snapshotOf([makeTask({ id: 'ready', title: '可推进任务' })])
    const { container } = renderRow(rowOf(snapshot, 'ready'), vi.fn())
    const slot = container.querySelector<HTMLElement>('.concise-progress')!

    expect(slot).toHaveAttribute('title', '点击填写进度')
  })

  it('puts the fraction inside the bar and leaves no fill hint on a row that has progress', () => {
    const snapshot = snapshotOf([makeTask({ id: 'p', title: '有进度的任务', progressCurrent: 3, progressTotal: 5 })])
    const { container } = renderRow(rowOf(snapshot, 'p'), vi.fn())
    const slot = container.querySelector<HTMLElement>('.concise-progress')!
    const bar = slot.querySelector('.concise-progress-bar')!

    expect(bar.querySelector('.concise-progress-text')).toHaveTextContent('3/5')
    expect(slot).not.toHaveAttribute('title')
  })

  it('shows only the 已完成 pill on a done row without progress, and a bar when it has progress', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'done', title: '已完成任务', lifecycle: 'done' }),
      makeTask({ id: 'done-with-progress', title: '已完成且有进度', lifecycle: 'done', progressCurrent: 5, progressTotal: 5 }),
    ])
    const { container } = renderRow(rowOf(snapshot, 'done'), vi.fn())

    expect(container.querySelector('.concise-progress')).toBeNull()
    expect(container.querySelector('.concise-lifecycle-pill')).toHaveTextContent('已完成')
    expect(container.textContent).not.toContain('进行中')

    // A done task keeps its pill and still shows the bar it was given.
    const doneRow = renderRow(rowOf(snapshot, 'done-with-progress'), vi.fn()).container
    expect(doneRow.querySelector('.concise-progress-text')).toHaveTextContent('5/5')
    expect(doneRow.querySelector('.concise-lifecycle-pill')).toHaveTextContent('已完成')
  })

  it('shows a bar and current/total when progress is set', () => {
    const data = rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p')
    const { container } = renderRow(data, vi.fn())
    const slot = container.querySelector<HTMLElement>('.concise-progress')!

    expect(slot.querySelector('.concise-progress-text')).toHaveTextContent('3/5')
    expect(slot.querySelector('.concise-progress-fill')).toHaveStyle({ width: '60%' })
    expect(slot).toHaveAttribute('aria-label', '进度 3/5：排查任务')
    expect(slot.querySelector('.concise-progress-status')).toBeNull()
  })

  it('opens the two-number editor with the current values and saves on Enter', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), submitCommand)

    const { current, total } = openEditor()
    expect(current).toHaveValue(3)
    expect(total).toHaveValue(5)
    fill(current, total, '4', '6')
    fireEvent.keyDown(total, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByLabelText('进度当前值')).toBeNull())
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 4, progressTotal: 6 } },
    ], '更新进度')
    // A keyboard user keeps their place: focus returns to the slot.
    expect(screen.getByRole('button', { name: /进度/ })).toHaveFocus()
  })

  it('removes progress when both fields are cleared and saved', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), submitCommand)

    const { current, total } = openEditor()
    fill(current, total, '', '')
    fireEvent.keyDown(current, { key: 'Enter' })

    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: null, progressTotal: null } },
    ], '更新进度'))
  })

  it('refuses unparseable input instead of treating it as empty', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), submitCommand)

    const { current, total } = openEditor()
    // A number input reports an empty value for text it cannot parse (a pasted "3/5").
    fill(current, total, '', '')
    for (const input of [current, total]) {
      Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })
    }
    fireEvent.keyDown(total, { key: 'Enter' })

    expect(screen.getByRole('alert')).toHaveTextContent(PROGRESS_PAIR_ERROR)
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('rejects invalid pairs without submitting', () => {
    const pairs: Array<[string, string]> = [['7', '5'], ['3', '0'], ['3', ''], ['', '5'], ['1.5', '5']]
    for (const [currentValue, totalValue] of pairs) {
      const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
      const { unmount } = renderRow(rowOf(snapshotOf([
        makeTask({ id: 'p', title: '排查任务' }),
      ]), 'p'), submitCommand)

      const { current, total } = openEditor()
      fill(current, total, currentValue, totalValue)
      fireEvent.keyDown(total, { key: 'Enter' })

      expect(screen.getByRole('alert')).toHaveTextContent(PROGRESS_PAIR_ERROR)
      expect(submitCommand).not.toHaveBeenCalled()
      expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
      unmount()
    }
  })

  it('cancels on Escape and on leaving the editor', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand)

    const first = openEditor()
    fill(first.current, first.total, '4', '6')
    fireEvent.keyDown(first.current, { key: 'Escape' })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: '进行中，填写进度：排查任务' })).toHaveFocus()
    expect(submitCommand).not.toHaveBeenCalled()

    const second = openEditor()
    fill(second.current, second.total, '4', '6')
    // Moving between the two inputs keeps the editor open.
    fireEvent.blur(second.current, { relatedTarget: second.total })
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    // Leaving the editor discards what was typed and never steals focus back.
    fireEvent.blur(second.total, { relatedTarget: document.body })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: '进行中，填写进度：排查任务' })).not.toHaveFocus()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('keeps the editor open when the save fails', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(false)
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand)

    const { current, total } = openEditor()
    fill(current, total, '3', '5')
    fireEvent.keyDown(total, { key: 'Enter' })

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('进度未保存，请重试。'))
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('never opens the task card from the progress control', () => {
    const onSelectTask = vi.fn()
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand, onSelectTask)

    openEditor()
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    fireEvent.click(screen.getByText('/'))
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
  })

  it('keeps the visible status word inside the slot button\'s accessible name', () => {
    // WCAG 2.5.3 (axe label-content-name-mismatch): a button's visible text must be in its name.
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), vi.fn())

    expect(screen.getByRole('button', { name: '进行中，填写进度：排查任务' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '填写进度：排查任务' })).not.toBeInTheDocument()
  })

  it('renders a non-interactive slot without a command pipeline', () => {
    const { container } = renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'))
    const slot = container.querySelector<HTMLElement>('.concise-progress')!

    expect(slot.tagName).toBe('SPAN')
    expect(slot).toHaveTextContent('进行中')
    expect(screen.queryByRole('button', { name: /进度/ })).toBeNull()
  })
})
