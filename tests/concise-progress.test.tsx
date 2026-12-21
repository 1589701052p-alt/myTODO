// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { PROGRESS_VALUE_ERROR } from '../src/shared/progress-pair'
import { ConciseRow } from '../src/web/components/ConciseRow'
import type { AutoSaveItem, AutoSaveStatus } from '../src/web/auto-save-queue'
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
  autoSave?: (item: AutoSaveItem) => void,
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>,
) {
  return render(
    <WorkspaceProvider>
      <ConciseRow
        data={data}
        submitCommand={submitCommand}
        onSelectTask={onSelectTask}
        autoSave={autoSave}
        autoSaveStatus={autoSaveStatus}
      />
    </WorkspaceProvider>,
  )
}

/** The operations of the most recent queued edit. */
function lastQueued(autoSave: ReturnType<typeof vi.fn<(item: AutoSaveItem) => void>>) {
  return autoSave.mock.calls.at(-1)![0].operations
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

  it('opens the two-number editor with the current values', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), submitCommand, undefined, autoSave)

    const { current, total } = openEditor()
    expect(current).toHaveValue(3)
    expect(total).toHaveValue(5)
    // Opening it sends nothing, and Enter only closes it.
    expect(autoSave).not.toHaveBeenCalled()
    fireEvent.keyDown(total, { key: 'Enter' })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(submitCommand).not.toHaveBeenCalled()
    // A keyboard user keeps their place: focus returns to the slot.
    expect(screen.getByRole('button', { name: /进度/ })).toHaveFocus()
  })

  it('saves each typed number without Enter', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    fireEvent.change(current, { target: { value: '3' } })
    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 3, progressTotal: null } },
    ])
    fireEvent.change(total, { target: { value: '5' } })
    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 3, progressTotal: 5 } },
    ])
    // Typing never needs Enter: the editor is still open.
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('removes progress when both fields are cleared', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    fill(current, total, '', '')

    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: null, progressTotal: null } },
    ])
  })

  it('keeps a current typed without a total', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    fill(current, total, '3', '')

    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 3, progressTotal: null } },
    ])
  })

  it('opens the editor with a kept current and no total', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: null }),
    ]), 'p'), submitCommand, undefined, autoSave)

    const { current, total } = openEditor()
    expect(current).toHaveValue(3)
    expect(total).toHaveValue(null)
    fireEvent.keyDown(total, { key: 'Enter' })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(autoSave).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('brings the kept current back when only the total is typed', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: null }),
    ]), 'p'), vi.fn(), undefined, autoSave)

    const { total } = openEditor()
    fireEvent.change(total, { target: { value: '5' } })

    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 3, progressTotal: 5 } },
    ])
  })

  it('shows zero once only the total is typed', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), vi.fn(), undefined, autoSave)

    const { total } = openEditor()
    fireEvent.change(total, { target: { value: '5' } })

    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 0, progressTotal: 5 } },
    ])
  })

  it('keeps a current above the total', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    fill(current, total, '7', '5')

    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 7, progressTotal: 5 } },
    ])
  })

  it('refuses unparseable input instead of treating it as empty', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    // A number input reports an empty value for text it cannot parse (a pasted "3/5").
    for (const input of [current, total]) {
      Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })
    }
    fill(current, total, '', '')

    expect(screen.getByRole('alert')).toHaveTextContent(PROGRESS_VALUE_ERROR)
    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('rejects values that are not whole numbers', () => {
    const pairs: Array<[string, string]> = [['1.5', '5'], ['-1', '5'], ['3', '2.5']]
    for (const [currentValue, totalValue] of pairs) {
      const autoSave = vi.fn<(item: AutoSaveItem) => void>()
      const { unmount } = renderRow(rowOf(snapshotOf([
        makeTask({ id: 'p', title: '排查任务' }),
      ]), 'p'), vi.fn(), undefined, autoSave)

      const { current, total } = openEditor()
      fill(current, total, currentValue, totalValue)

      expect(screen.getByRole('alert')).toHaveTextContent(PROGRESS_VALUE_ERROR)
      // A keystroke that is whole on its own may be queued; the invalid text never is.
      for (const [item] of autoSave.mock.calls) {
        expect(JSON.stringify(item.operations)).not.toMatch(/[.-]\d/)
      }
      expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
      unmount()
    }
  })

  it('hints without saving when the text is not a whole number', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([
      makeTask({ id: 'p', title: '排查任务', progressCurrent: 3, progressTotal: 5 }),
    ]), 'p'), vi.fn(), undefined, autoSave)

    const { current, total } = openEditor()
    fill(current, total, '1.5', '5')
    expect(screen.getByRole('alert')).toHaveTextContent(PROGRESS_VALUE_ERROR)
    expect(autoSave).not.toHaveBeenCalled()

    // Leaving the editor closes it; the slot shows the last saved value.
    fireEvent.blur(total, { relatedTarget: document.body })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: '进度 3/5：排查任务' })).toBeInTheDocument()
  })

  it('closes on Enter, Escape and blur without discarding', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand, undefined, autoSave)

    const first = openEditor()
    fill(first.current, first.total, '4', '6')
    fireEvent.keyDown(first.total, { key: 'Enter' })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: /进度|填写进度/ })).toHaveFocus()

    const second = openEditor()
    fill(second.current, second.total, '4', '6')
    fireEvent.keyDown(second.current, { key: 'Escape' })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: /进度|填写进度/ })).toHaveFocus()

    const third = openEditor()
    fill(third.current, third.total, '4', '6')
    // Moving between the two inputs keeps the editor open.
    fireEvent.blur(third.current, { relatedTarget: third.total })
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    // Leaving the editor closes it and never steals focus back.
    fireEvent.blur(third.total, { relatedTarget: document.body })
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: /进度|填写进度/ })).not.toHaveFocus()

    // Every close kept what was typed: it was queued, never submitted or discarded.
    expect(autoSave.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(lastQueued(autoSave)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 4, progressTotal: 6 } },
    ])
    expect(submitCommand).not.toHaveBeenCalled()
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

describe('concise progress editor with an unsaved change', () => {
  it('keeps the editor open while its change is unsaved', () => {
    const snapshot = snapshotOf([makeTask({ id: 'ready', title: '可推进任务' })])
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderRow(rowOf(snapshot, 'ready'), vi.fn(), undefined, autoSave, { 'ready:progress:0': 'failed' })

    const { current, total } = openEditor()
    fill(current, total, '3', '5')
    expect(screen.getByRole('status')).toHaveTextContent('未保存')

    fireEvent.keyDown(current, { key: 'Escape' })
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})
