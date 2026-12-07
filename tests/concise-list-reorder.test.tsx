// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { ConciseList } from '../src/web/components/ConciseList'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

type SubmitCommand = (operations: Operation[], reason?: string) => Promise<boolean>

/** Test-only view of props the drag wave adds to ConciseList. */
type ReorderProps = {
  submitCommand?: SubmitCommand
  submitting?: boolean
}

function snapshotOf(): WorkspaceSnapshot {
  return {
    revision: 3,
    tasks: [
      makeTask({ id: 'goal', title: '顺序目标', order: 0, nextAction: '' }),
      makeTask({ id: 'first', parentId: 'goal', title: '第一步', order: 0, nextAction: '推进第一步' }),
      makeTask({
        id: 'second', parentId: 'goal', title: '第二步', order: 1,
        nextAction: '推进第二步', blockedPeople: ['阻塞者'],
      }),
      makeTask({ id: 'third', parentId: 'goal', title: '第三步', order: 2, nextAction: '收尾' }),
      makeTask({ id: 'root-a', title: '根任务甲', order: 1, nextAction: '推进甲' }),
      makeTask({ id: 'root-b', title: '根任务乙', order: 2, nextAction: '推进乙' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function threeRootSnapshot(): WorkspaceSnapshot {
  return {
    revision: 3,
    tasks: [
      makeTask({ id: 'a', title: '根甲', order: 0, nextAction: '推进甲' }),
      makeTask({ id: 'b', title: '根乙', order: 1, nextAction: '推进乙' }),
      makeTask({ id: 'c', title: '根丙', order: 2, nextAction: '推进丙' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function withOrders(snapshot: WorkspaceSnapshot, updates: Record<string, number>): WorkspaceSnapshot {
  return {
    ...snapshot,
    revision: snapshot.revision + 1,
    tasks: snapshot.tasks.map((task) => updates[task.id] === undefined
      ? task
      : { ...task, order: updates[task.id] }),
  }
}

function renderList(options: {
  snapshot?: WorkspaceSnapshot
  submitCommand?: ReorderProps['submitCommand']
  submitting?: boolean
} = {}) {
  const snapshot = options.snapshot ?? snapshotOf()
  const props = {
    snapshot,
    visibleTaskIds: new Set(snapshot.tasks.map((task) => task.id)),
    submitCommand: options.submitCommand,
    submitting: options.submitting,
  } as ComponentProps<typeof ConciseList>
  const view = render(
    <WorkspaceProvider>
      <ConciseList {...props} />
    </WorkspaceProvider>,
  )
  return {
    ...view,
    snapshot,
    rerenderWith(next: WorkspaceSnapshot, submitCommand?: ReorderProps['submitCommand'], submitting?: boolean) {
      const nextProps = {
        snapshot: next,
        visibleTaskIds: new Set(next.tasks.map((task) => task.id)),
        submitCommand,
        submitting,
      } as ComponentProps<typeof ConciseList>
      view.rerender(
        <WorkspaceProvider>
          <ConciseList {...nextProps} />
        </WorkspaceProvider>,
      )
    },
  }
}

function row(container: HTMLElement, taskId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`.concise-row[data-task-id="${taskId}"]`)
  if (!element) throw new Error(`Missing concise row ${taskId}`)
  return element
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
    .map((element) => element.dataset.taskId ?? '')
}

function grip(container: HTMLElement, taskId: string): HTMLElement {
  const title = row(container, taskId).querySelector('.concise-title')?.textContent ?? ''
  return within(row(container, taskId)).getByRole('button', { name: `调整清单顺序：${title}` })
}

function drag(container: HTMLElement, fromTaskId: string, toTaskId: string): void {
  fireEvent.dragStart(grip(container, fromTaskId))
  fireEvent.dragOver(row(container, toTaskId))
  fireEvent.drop(row(container, toTaskId))
}

function luminance(hex: string): number {
  const channels = hex.replace('#', '').match(/../g)!.map((part) => {
    const value = Number.parseInt(part, 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('canonical sibling order + drag reorder (RED on e874ad8)', () => {
  it('renders siblings by task.order, not attention, while the group keeps its intervention band', () => {
    const { container } = renderList()

    expect(rowIds(container)).toEqual(['goal', 'first', 'second', 'third', 'root-a', 'root-b'])
    for (const taskId of ['goal', 'first', 'second', 'third']) {
      expect(row(container, taskId)).toHaveAttribute('data-attention-band', 'intervention')
    }
    expect(row(container, 'first')).toHaveClass('is-nested')
    expect(row(container, 'second')).toHaveClass('is-nested')
  })

  it('gives every root and nested row a focusable drag grip without changing row heights', () => {
    const { container } = renderList()

    for (const taskId of ['goal', 'first', 'second', 'third', 'root-a', 'root-b']) {
      const handle = grip(container, taskId)
      expect(handle).toHaveAttribute('draggable', 'true')
      expect(handle).toHaveAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
      expect(handle).toBeEnabled()
    }
    expect(container.querySelector<HTMLElement>('.virtual-task-list')!.style.height).toBe(`${6 * 44}px`)
    expect(container.querySelectorAll('article:not(.concise-row)')).toHaveLength(0)
  })

  it('reorders root A below root B with task.move(parentId null) and only a saved snapshot refreshes', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const view = renderList({ submitCommand })
    drag(view.container, 'root-a', 'root-b')

    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'root-b', parentId: null, order: 1 },
      { type: 'task.move', taskId: 'root-a', parentId: null, order: 2 },
    ], '调整清单顺序')
    // No optimistic reorder: the old order stays until a saved snapshot arrives.
    expect(rowIds(view.container)).toEqual(['goal', 'first', 'second', 'third', 'root-a', 'root-b'])

    view.rerenderWith(withOrders(view.snapshot, { 'root-a': 2, 'root-b': 1 }), submitCommand)
    expect(rowIds(view.container)).toEqual(['goal', 'first', 'second', 'third', 'root-b', 'root-a'])
    // An unrelated root drag leaves the canonical sibling sequence untouched.
    expect(rowIds(view.container).slice(1, 4)).toEqual(['first', 'second', 'third'])
  })

  it('reorders a nested child within its parent with task.move(same parentId) and persists canonical order', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const view = renderList({ submitCommand })
    drag(view.container, 'first', 'third')

    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'second', parentId: 'goal', order: 0 },
      { type: 'task.move', taskId: 'third', parentId: 'goal', order: 1 },
      { type: 'task.move', taskId: 'first', parentId: 'goal', order: 2 },
    ], '调整清单顺序')

    view.rerenderWith(withOrders(view.snapshot, {
      first: 2, second: 0, third: 1,
    }), submitCommand)
    expect(rowIds(view.container)).toEqual(['goal', 'second', 'third', 'first', 'root-a', 'root-b'])
  })

  it('moves a row with ArrowDown/ArrowUp on the grip using the same task.move command', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const { container } = renderList({ submitCommand })
    const handle = grip(container, 'root-a')

    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'root-b', parentId: null, order: 1 },
      { type: 'task.move', taskId: 'root-a', parentId: null, order: 2 },
    ], '调整清单顺序')

    submitCommand.mockClear()
    fireEvent.keyDown(grip(container, 'first'), { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'second', parentId: 'goal', order: 0 },
      { type: 'task.move', taskId: 'first', parentId: 'goal', order: 1 },
    ], '调整清单顺序')
  })

  it('keeps the order and shows an error when the move fails', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(false)
    const { container } = renderList({ submitCommand })
    drag(container, 'root-a', 'root-b')

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('顺序未保存'))
    expect(rowIds(container)).toEqual(['goal', 'first', 'second', 'third', 'root-a', 'root-b'])
  })

  it('ignores cross-parent drops, self drops and moves while submitting', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const idle = renderList({ submitCommand })
    drag(idle.container, 'first', 'root-a')
    drag(idle.container, 'root-a', 'root-a')
    expect(submitCommand).not.toHaveBeenCalled()

    const busy = renderList({ submitCommand, submitting: true })
    // aria-disabled keeps focus in Chrome; the real guards live in moveRow/nudgeRow.
    expect(grip(busy.container, 'root-a')).toHaveAttribute('aria-disabled', 'true')
    expect(grip(busy.container, 'root-a')).not.toHaveAttribute('disabled')
    drag(busy.container, 'root-a', 'root-b')
    fireEvent.keyDown(grip(busy.container, 'root-a'), { key: 'ArrowDown' })
    expect(submitCommand).not.toHaveBeenCalled()
  })
})

describe('final review leftovers (RED on 1260565)', () => {
  it('keeps grip focus through TWO consecutive keyboard nudges and uses aria-disabled while submitting', () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    const view = renderList({ snapshot: threeRootSnapshot(), submitCommand })
    const firstHandle = grip(view.container, 'a')
    firstHandle.focus()
    expect(firstHandle).toHaveFocus()

    fireEvent.keyDown(firstHandle, { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'b', parentId: null, order: 0 },
      { type: 'task.move', taskId: 'a', parentId: null, order: 1 },
    ], '调整清单顺序')

    // Simulate the in-flight submitting render: a disabled button blurs in Chrome.
    view.rerenderWith(view.snapshot, submitCommand, true)
    const submittingHandle = grip(view.container, 'a')
    expect(submittingHandle).toHaveAttribute('aria-disabled', 'true')
    expect(submittingHandle).not.toHaveAttribute('disabled')
    expect(submittingHandle).toHaveFocus()

    const afterFirst = withOrders(view.snapshot, { a: 1, b: 0 })
    view.rerenderWith(afterFirst, submitCommand)
    expect(rowIds(view.container)).toEqual(['b', 'a', 'c'])
    expect(grip(view.container, 'a')).toHaveFocus()

    submitCommand.mockClear()
    fireEvent.keyDown(grip(view.container, 'a'), { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'c', parentId: null, order: 1 },
      { type: 'task.move', taskId: 'a', parentId: null, order: 2 },
    ], '调整清单顺序')
    view.rerenderWith(withOrders(afterFirst, { a: 2, c: 1 }), submitCommand)
    expect(rowIds(view.container)).toEqual(['b', 'c', 'a'])
    expect(grip(view.container, 'a')).toHaveFocus()
  })

  it('removes the dead attention-sort export', () => {
    const source = readFileSync('src/web/view-models/execution-row.ts', 'utf8')
    expect(source).not.toContain('sortExecutionRowsByAttention')
  })

  it('uses contrast-safe alert tokens for the reorder error banner', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const token = (name: string): string => {
      const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))
      if (!match) throw new Error(`Missing token --${name}`)
      return match[1]
    }
    const foreground = token('alert-text')
    const background = token('alert-surface')
    expect(css).toMatch(/\.concise-reorder-error\s*\{[^}]*color:\s*var\(--alert-text\)[^}]*background:\s*var\(--alert-surface\)/s)
    expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5)
  })
})
