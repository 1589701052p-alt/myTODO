// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import { getAvailability } from '../src/shared/availability'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { CardMenu } from '../src/web/components/inspector/CardMenu'
import { makeTask } from './factories'

function task(id: string, overrides: Partial<Task> = {}): Task {
  return makeTask({
    id,
    title: `状态 ${id}`,
    nextAction: '推进',
    templateId: 'simple',
    stageId: 'work',
    ...overrides,
  })
}

function snapshotOf(tasks: Task[], dependencies: WorkspaceSnapshot['dependencies'] = []): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

interface MenuOptions {
  dynamicsOpen?: boolean
  dynamicsPanelId?: string
  onToggleDynamics?: () => void
}

function renderCardMenu(current: Task, options: MenuOptions = {}) {
  const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
    .mockResolvedValue(true)
  render(
    <CardMenu
      task={current}
      submitting={false}
      submitCommand={submitCommand}
      onOpenFullEditor={vi.fn()}
      onShowHistory={vi.fn()}
      onSelectAction={vi.fn()}
      onResetPosition={vi.fn()}
      onRequestDelete={vi.fn()}
      dynamicsOpen={options.dynamicsOpen ?? false}
      dynamicsPanelId={options.dynamicsPanelId ?? 'card-dynamics-panel'}
      onToggleDynamics={options.onToggleDynamics ?? vi.fn()}
    />,
  )
  return submitCommand
}

function lifecycleEntries(): string[] {
  const group = screen.getByRole('group', { name: '生命周期' })
  return Array.from(group.querySelectorAll<HTMLElement>('.card-menu-item'))
    .map((item) => item.textContent?.trim() ?? '')
}

afterEach(cleanup)

const OPEN_ENTRIES = ['归档任务', '废弃任务', '永久删除']

const states: Array<{
  state: string
  status: ReturnType<typeof getAvailability>['status']
  current: Task
  snapshot: WorkspaceSnapshot
  expected: string[]
}> = [
  { state: 'ready', status: 'ready', current: task('ready'), snapshot: snapshotOf([task('ready')]), expected: OPEN_ENTRIES },
  {
    state: 'waiting',
    status: 'waiting',
    current: task('waiting', { waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' } }),
    snapshot: snapshotOf([task('waiting', { waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' } })]),
    expected: OPEN_ENTRIES,
  },
  {
    state: 'blocked',
    status: 'blocked',
    current: task('blocked'),
    snapshot: snapshotOf([task('predecessor'), task('blocked')], [
      { id: 'gate', predecessorId: 'predecessor', successorId: 'blocked', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    ]),
    expected: OPEN_ENTRIES,
  },
  {
    state: 'inactive',
    status: 'inactive',
    current: task('inactive', { lifecycle: 'done' }),
    snapshot: snapshotOf([task('inactive', { lifecycle: 'done' })]),
    expected: ['重开任务', '永久删除'],
  },
  {
    state: 'done',
    status: 'inactive',
    current: task('done', { lifecycle: 'done' }),
    snapshot: snapshotOf([task('done', { lifecycle: 'done' })]),
    expected: ['重开任务', '永久删除'],
  },
  {
    state: 'archived',
    status: 'inactive',
    current: task('archived', { lifecycle: 'archived' }),
    snapshot: snapshotOf([task('archived', { lifecycle: 'archived' })]),
    expected: ['恢复任务', '废弃任务', '永久删除'],
  },
  {
    state: 'discarded',
    status: 'inactive',
    current: task('discarded', { lifecycle: 'discarded', stageId: 'acceptance' }),
    snapshot: snapshotOf([task('discarded', { lifecycle: 'discarded', stageId: 'acceptance' })]),
    expected: ['恢复任务', '永久删除'],
  },
]

describe('CardMenu per-state lifecycle gating', () => {
  it.each(states)('shows exactly the legal lifecycle entries for $state ($status)', ({ status, current, snapshot, expected }) => {
    expect(getAvailability(snapshot, current.id).status).toBe(status)
    renderCardMenu(current)

    expect(lifecycleEntries()).toEqual(expected)
    // Relations are a first-class card section, not a ⋯ entry.
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看完整修改历史' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重置位置' })).toBeInTheDocument()
  })

  it('offers 完成任务 first only at acceptance', () => {
    renderCardMenu(task('at-work'))
    expect(lifecycleEntries()).toEqual(OPEN_ENTRIES)
    cleanup()

    renderCardMenu(task('at-acceptance', { stageId: 'acceptance' }))
    expect(lifecycleEntries()).toEqual(['完成任务', '归档任务', '废弃任务', '永久删除'])
  })

  it('emits the command-service transitions for done reopen and discarded restore', async () => {
    const done = task('done-command', { lifecycle: 'done' })
    const doneCommand = renderCardMenu(done)
    fireEvent.click(screen.getByRole('button', { name: '重开任务' }))
    await waitFor(() => expect(doneCommand).toHaveBeenCalledWith(
      [{ type: 'task.reopen', taskId: done.id }], '重开任务',
    ))
    cleanup()

    const discarded = task('discarded-command', { lifecycle: 'discarded', stageId: 'acceptance' })
    const discardCommand = renderCardMenu(discarded)
    fireEvent.click(screen.getByRole('button', { name: '恢复任务' }))
    await waitFor(() => expect(discardCommand).toHaveBeenCalledWith(
      [{ type: 'task.restore', taskId: discarded.id }], '恢复任务',
    ))
  })
})

describe('folded 最近动态 menu entry', () => {
  it('offers a truthful collapsed toggle pointing at the folded panel', () => {
    const onToggleDynamics = vi.fn()
    renderCardMenu(task('dynamics-collapsed'), { dynamicsOpen: false, onToggleDynamics })
    const entry = screen.getByRole('button', { name: '最近动态' })
    expect(entry).toHaveAttribute('aria-expanded', 'false')
    expect(entry).toHaveAttribute('aria-controls', 'card-dynamics-panel')
    expect(screen.getByRole('group', { name: '更多' })).toContainElement(entry)
    fireEvent.click(entry)
    expect(onToggleDynamics).toHaveBeenCalledTimes(1)
  })

  it('reports an expanded folded panel without adding a lifecycle entry', () => {
    renderCardMenu(task('dynamics-open'), { dynamicsOpen: true })
    expect(screen.getByRole('button', { name: '最近动态' })).toHaveAttribute('aria-expanded', 'true')
    expect(lifecycleEntries()).toEqual(OPEN_ENTRIES)
  })
})
