// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const originalGetContext = HTMLCanvasElement.prototype.getContext

function archiveSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'active', title: '进行中任务', order: 0, nextAction: '推进' }),
      makeTask({ id: 'archived', title: '归档任务', order: 1, lifecycle: 'archived' }),
      makeTask({ id: 'discarded', title: '废弃任务', order: 2, lifecycle: 'discarded' }),
      makeTask({ id: 'arch-parent', title: '归档的上级', order: 3, lifecycle: 'archived' }),
      makeTask({ id: 'arch-child', parentId: 'arch-parent', title: '上级归档的子任务', order: 0, nextAction: '继续' }),
      makeTask({ id: 'done', title: '已完成任务', order: 4, lifecycle: 'done' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function activeOnlySnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [makeTask({ id: 'active', title: '进行中任务', order: 0, nextAction: '推进' })],
    dependencies: [],
    progressEntries: [],
  }
}

function conciseRow(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.concise-row[data-task-id="${id}"]`)
}

function graphNode(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-graph-target="${id}"]`)
}

async function openArchiveView(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await screen.findByRole('region', { name: '工作台清单' })
  const navigation = screen.getByRole('navigation', { name: '主导航' })
  await user.click(within(navigation).getByRole('button', { name: '归档' }))
  return await screen.findByRole('region', { name: '归档内容' })
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getSnapshotMock.mockResolvedValue(archiveSnapshot())
  executeCommandMock.mockResolvedValue({
    result: { revision: 1, changeSetId: 'cs-1', changedTaskIds: ['archived'], undoState: { undo: null, redo: null } },
    snapshot: archiveSnapshot(),
  })
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

describe('archived and discarded tasks leave the workspace', () => {
  it('promotes unfinished children of an archived parent to top-level rows and nodes', async () => {
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    const childRow = conciseRow('arch-child')
    expect(childRow).toBeInTheDocument()
    expect(childRow).not.toHaveClass('is-nested')
    expect(childRow).not.toHaveAttribute('data-parent-task-id')
    expect(graphNode('arch-child')).toBeInTheDocument()
    for (const id of ['archived', 'discarded', 'arch-parent']) {
      expect(conciseRow(id)).toBeNull()
      expect(graphNode(id)).toBeNull()
    }
    expect(conciseRow('active')).toBeInTheDocument()
    expect(conciseRow('done')).toBeInTheDocument()
  })
})

describe('archive view', () => {
  it('lists archived and discarded tasks in two groups with 恢复 on every row', async () => {
    const user = userEvent.setup()
    render(<App />)
    const panel = await openArchiveView(user)

    const archived = within(panel).getByRole('region', { name: '已归档' })
    const discarded = within(panel).getByRole('region', { name: '已废弃' })
    expect(within(archived).getAllByRole('listitem').map((item) => item.dataset.archiveTaskId).sort())
      .toEqual(['arch-parent', 'archived'])
    expect(within(discarded).getAllByRole('listitem').map((item) => item.dataset.archiveTaskId))
      .toEqual(['discarded'])
    expect(within(archived).getByRole('button', { name: '恢复：归档任务' })).toBeVisible()
    expect(within(archived).getByRole('button', { name: '恢复：归档的上级' })).toBeVisible()
    expect(within(discarded).getByRole('button', { name: '恢复：废弃任务' })).toBeVisible()
    expect(within(panel).queryByRole('button', { name: '恢复：进行中任务' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '恢复：已完成任务' })).toBeNull()
  })

  it('restores a task through task.restore', async () => {
    const user = userEvent.setup()
    render(<App />)
    const panel = await openArchiveView(user)

    await user.click(within(panel).getByRole('button', { name: '恢复：归档任务' }))

    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(1))
    expect(executeCommandMock).toHaveBeenCalledWith(expect.objectContaining({
      operations: [{ type: 'task.restore', taskId: 'archived' }],
      reason: '恢复任务',
    }))
  })

  it('shows both groups with a count and an empty hint when nothing is archived', async () => {
    getSnapshotMock.mockResolvedValue(activeOnlySnapshot())
    const user = userEvent.setup()
    render(<App />)
    const panel = await openArchiveView(user)

    const archived = within(panel).getByRole('region', { name: '已归档' })
    const discarded = within(panel).getByRole('region', { name: '已废弃' })
    expect(within(archived).getByRole('heading', { name: '已归档（0）' })).toBeVisible()
    expect(within(discarded).getByRole('heading', { name: '已废弃（0）' })).toBeVisible()
    expect(within(archived).getByText('暂无')).toBeVisible()
    expect(within(discarded).getByText('暂无')).toBeVisible()
  })

  it('stays listed while a search matches nothing', async () => {
    const user = userEvent.setup()
    render(<App />)
    const panel = await openArchiveView(user)

    await user.type(screen.getByLabelText('搜索任务'), 'zzz-不存在的任务')

    expect(within(panel).getByRole('button', { name: '恢复：归档任务' })).toBeVisible()
    expect(within(panel).getByRole('button', { name: '恢复：废弃任务' })).toBeVisible()
  })

  it('shows the archive view even when no task passes the filter', async () => {
    window.history.replaceState(null, '', '/?view=archive&q=zzz')
    render(<App />)

    const panel = await screen.findByRole('region', { name: '归档内容' })
    expect(within(panel).getByRole('button', { name: '恢复：归档任务' })).toBeVisible()
    expect(within(panel).getByRole('button', { name: '恢复：废弃任务' })).toBeVisible()
  })
})
