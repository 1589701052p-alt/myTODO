// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { ConciseList, type ConciseListProps } from '../src/web/components/ConciseList'
import { WORKSPACE_PREFERENCES_STORAGE_KEY } from '../src/web/workspace/preferences'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import type { LogicalTaskNavigation } from '../src/web/workspace/task-navigation'
import { makeTask } from './factories'

// 右侧清单分级折叠（方案 A）。设计：docs/superpowers/specs/2026-12-15-list-collapse-design.md

/** goal → sub → step-1, goal → step-2, other (top-level leaf) */
function tree(): Task[] {
  return [
    makeTask({ id: 'goal', title: '目标', order: 0 }),
    makeTask({ id: 'sub', parentId: 'goal', title: '子目标', order: 1 }),
    makeTask({ id: 'step-1', parentId: 'sub', title: '步骤一', order: 2 }),
    makeTask({ id: 'step-2', parentId: 'goal', title: '步骤二', order: 3 }),
    makeTask({ id: 'other', title: '别的任务', order: 4 }),
  ]
}

function snapshotOf(tasks: Task[]): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies: [], progressEntries: [] }
}

function list(tasks: Task[], props: Partial<ConciseListProps> = {}) {
  return (
    <WorkspaceProvider>
      <ConciseList snapshot={snapshotOf(tasks)} visibleTaskIds={new Set(tasks.map((task) => task.id))} {...props} />
    </WorkspaceProvider>
  )
}

function renderList(tasks: Task[] = tree(), props: Partial<ConciseListProps> = {}) {
  return render(list(tasks, props))
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
    .map((row) => row.dataset.taskId ?? '')
}

function storedCollapsedIds(): unknown {
  const raw = window.localStorage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as { collapsedTaskIds?: unknown }).collapsedTaskIds : undefined
}

const ALL = ['goal', 'sub', 'step-1', 'step-2', 'other']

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

describe('concise list collapse', () => {
  it('expands everything by default', () => {
    const { container } = renderList()

    expect(rowIds(container)).toEqual(ALL)
    expect(screen.getByRole('button', { name: '收起下级：目标' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '收起下级：子目标' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('button', { name: /下级：步骤/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /下级：别的任务/ })).not.toBeInTheDocument()
  })

  it('collapses a parent\'s whole subtree and shows the hidden count', async () => {
    const user = userEvent.setup()
    const { container } = renderList()

    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(rowIds(container)).toEqual(['goal', 'other'])
    expect(screen.getByRole('button', { name: '展开下级：目标（已收起 3 项）' })).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.concise-row[data-task-id="goal"] .concise-fold-count')).toHaveTextContent('3')

    await user.click(screen.getByRole('button', { name: '展开下级：目标（已收起 3 项）' }))
    expect(rowIds(container)).toEqual(ALL)
    expect(container.querySelector('.concise-row[data-task-id="goal"] .concise-fold-count')).toBeNull()
  })

  it('keeps each level\'s own state', async () => {
    const user = userEvent.setup()
    const { container } = renderList()

    await user.click(screen.getByRole('button', { name: '收起下级：子目标' }))
    expect(rowIds(container)).toEqual(['goal', 'sub', 'step-2', 'other'])
    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(rowIds(container)).toEqual(['goal', 'other'])
    await user.click(screen.getByRole('button', { name: '展开下级：目标（已收起 3 项）' }))
    expect(rowIds(container)).toEqual(['goal', 'sub', 'step-2', 'other'])
    expect(screen.getByRole('button', { name: '展开下级：子目标（已收起 1 项）' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('remembers the collapsed state across a remount', async () => {
    const user = userEvent.setup()
    const { container, unmount } = renderList()

    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(storedCollapsedIds()).toEqual(['goal'])
    unmount()

    const again = renderList()
    expect(rowIds(again.container)).toEqual(['goal', 'other'])
    expect(screen.getByRole('button', { name: '展开下级：目标（已收起 3 项）' })).toBeInTheDocument()
    expect(container.querySelector('.concise-row')).toBeNull()
  })

  it('collapses and expands every parent with the two buttons', async () => {
    const user = userEvent.setup()
    const { container } = renderList()

    await user.click(screen.getByRole('button', { name: '全部折叠' }))
    expect(rowIds(container)).toEqual(['goal', 'other'])
    expect(storedCollapsedIds()).toEqual(['goal', 'sub'])
    await user.click(screen.getByRole('button', { name: '全部展开' }))
    expect(rowIds(container)).toEqual(ALL)
    expect(storedCollapsedIds()).toEqual([])
  })

  it('shows a newly added parent expanded', () => {
    const { container, rerender } = renderList()
    const grown = [
      ...tree(),
      makeTask({ id: 'fresh', title: '新目标', order: 5 }),
      makeTask({ id: 'fresh-step', parentId: 'fresh', title: '新步骤', order: 6 }),
    ]

    rerender(list(grown))
    expect(rowIds(container)).toEqual([...ALL, 'fresh', 'fresh-step'])
    expect(screen.getByRole('button', { name: '收起下级：新目标' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('expands the collapsed parents of a newly created task', async () => {
    const user = userEvent.setup()
    const { container, rerender } = renderList()
    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(rowIds(container)).toEqual(['goal', 'other'])

    const grown = [...tree(), makeTask({ id: 'new-step', parentId: 'sub', title: '新步骤', order: 7 })]
    rerender(list(grown))

    await waitFor(() => expect(rowIds(container)).toEqual(['goal', 'sub', 'step-1', 'new-step', 'step-2', 'other']))
    expect(storedCollapsedIds()).toEqual([])
  })

  it('expands hidden ancestors when a reveal asks for a hidden row', async () => {
    const user = userEvent.setup()
    let navigation: LogicalTaskNavigation | null = null
    const { container } = renderList(tree(), { onRegisterTaskNavigation: (next) => { navigation = next } })

    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(navigation!.taskIds).not.toContain('step-1')
    expect(navigation!.expandTask?.('step-1')).toBe(true)
    await waitFor(() => expect(rowIds(container)).toContain('step-1'))
    expect(storedCollapsedIds()).toEqual([])
    expect(navigation!.expandTask?.('missing')).toBe(false)

    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    const row = await navigation!.revealTask('step-1')
    expect(row?.dataset.taskId).toBe('step-1')
    expect(rowIds(container)).toContain('step-1')
  })

  it('does not open the task when the fold button is clicked', async () => {
    const user = userEvent.setup()
    const onSelectTask = vi.fn()
    renderList(tree(), { onSelectTask })

    await user.click(screen.getByRole('button', { name: '收起下级：目标' }))
    expect(onSelectTask).not.toHaveBeenCalled()
  })

  it('shows every row at phone widths, where the fold controls are hidden', () => {
    window.localStorage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1, focusTaskIds: [], collapsedTaskIds: ['goal'], savedFilters: [],
    }))
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 800px'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia
    try {
      const { container } = renderList()
      expect(rowIds(container)).toEqual(ALL)
      // The remembered state is untouched: desktop widths fold again.
      expect(storedCollapsedIds()).toEqual(['goal'])
    } finally {
      window.matchMedia = original
    }
  })
})
