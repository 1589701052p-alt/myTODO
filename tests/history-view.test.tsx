// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet } from '../src/shared/commands'
import { HUMAN_ACTOR, type WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import {
  ApiError,
  executeCommand,
  getChangeSets,
  getSnapshot,
} from '../src/web/api'
import { ExportButtons } from '../src/web/components/ExportButtons'
import { HistoryPanel } from '../src/web/components/HistoryPanel'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return {
    ...actual,
    getSnapshot: vi.fn(),
    getChangeSets: vi.fn(),
    executeCommand: vi.fn(),
  }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const getChangeSetsMock = vi.mocked(getChangeSets)
const executeCommandMock = vi.mocked(executeCommand)

const originalTask = makeTask({ title: '旧标题', revision: 0 })
const editedTask = makeTask({ title: '新标题', revision: 1 })

const humanChangeSet: ChangeSet = {
  id: 'change-human',
  workspaceRevision: 1,
  actor: HUMAN_ACTOR,
  reason: '修正任务标题',
  operations: [{
    type: 'task.update',
    taskId: 'task-1',
    patch: { title: '新标题' },
  }],
  changes: [{
    entityType: 'task',
    entityId: 'task-1',
    before: originalTask,
    after: editedTask,
  }],
  createdAt: '2026-02-01T09:00:00.000Z',
}

const aiChangeSet: ChangeSet = {
  id: 'change-ai',
  workspaceRevision: 2,
  actor: { type: 'ai', id: 'assistant', sessionId: 'private-session' },
  reason: '整理迁移批次',
  operations: [
    { type: 'task.update', taskId: 'task-1', patch: { title: 'AI 标题' } },
    { type: 'task.update', taskId: 'task-2', patch: { nextAction: '检查接口' } },
  ],
  changes: [
    {
      entityType: 'task',
      entityId: 'task-1',
      before: editedTask,
      after: makeTask({ title: 'AI 标题', revision: 2 }),
    },
    {
      entityType: 'task',
      entityId: 'task-2',
      before: makeTask({ id: 'task-2', title: '接口整理', nextAction: '', revision: 1 }),
      after: makeTask({ id: 'task-2', title: '接口整理', nextAction: '检查接口', revision: 2 }),
    },
  ],
  createdAt: '2026-02-01T10:00:00.000Z',
}

const undoChangeSet: ChangeSet = {
  id: 'change-undo',
  workspaceRevision: 3,
  actor: HUMAN_ACTOR,
  reason: '撤销标题修正',
  operations: [{ type: 'changeset.undo', changeSetId: 'change-human' }],
  changes: [{
    entityType: 'task',
    entityId: 'task-1',
    before: editedTask,
    after: originalTask,
  }],
  createdAt: '2026-02-01T11:00:00.000Z',
  undoOf: 'change-human',
}

function makeSnapshot(revision = 1): WorkspaceSnapshot {
  return {
    revision,
    tasks: [makeTask({ title: revision === 1 ? '新标题' : '旧标题', revision })],
    dependencies: [],
    progressEntries: [],
  }
}

function entryWithReason(reason: string): HTMLElement {
  const entry = screen.getByText(`原因：${reason}`).closest('li')
  if (!entry) throw new Error(`History entry not found for ${reason}`)
  return entry
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('change history', () => {
  it('renders each atomic changeset once with readable actors, reasons, timestamps, and field diffs', async () => {
    getChangeSetsMock.mockResolvedValue([humanChangeSet, aiChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} />)

    expect(await screen.findByText('原因：整理迁移批次')).toBeInTheDocument()
    const entries = screen.getAllByRole('listitem')
    expect(entries).toHaveLength(2)

    const humanEntry = entryWithReason('修正任务标题')
    expect(within(humanEntry).getByText('人工（local-owner）')).toBeInTheDocument()
    expect(within(humanEntry).getByText('修改前：旧标题')).toBeInTheDocument()
    expect(within(humanEntry).getByText('修改后：新标题')).toBeInTheDocument()
    expect(within(humanEntry).getByText('标题')).toBeInTheDocument()
    expect(within(humanEntry).getByRole('time')).toHaveAttribute(
      'datetime',
      '2026-02-01T09:00:00.000Z',
    )

    const aiEntry = entryWithReason('整理迁移批次')
    expect(within(aiEntry).getByText('AI（assistant）')).toBeInTheDocument()
    expect(within(aiEntry).getByText('修改前：（空）')).toBeInTheDocument()
    expect(within(aiEntry).getByText('修改后：检查接口')).toBeInTheDocument()
    expect(screen.queryByText(/private-session|change-human|task-1/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除/ })).not.toBeInTheDocument()
  })

  it('labels an original changeset as undone through a later undoOf reference', async () => {
    getChangeSetsMock.mockResolvedValue([humanChangeSet, undoChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} />)

    const originalEntry = await waitFor(() => entryWithReason('修正任务标题'))
    expect(within(originalEntry).getByText('已撤销')).toBeInTheDocument()
    expect(within(originalEntry).queryByRole('button', { name: '撤销此变更' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除/ })).not.toBeInTheDocument()
  })

  it('sends only the selected undo operation and refreshes both snapshot and history', async () => {
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot(1))
      .mockResolvedValueOnce(makeSnapshot(2))
    getChangeSetsMock
      .mockResolvedValueOnce([humanChangeSet])
      .mockResolvedValueOnce([humanChangeSet, {
        ...undoChangeSet,
        workspaceRevision: 2,
        createdAt: '2026-02-01T10:00:00.000Z',
      }])
    executeCommandMock.mockResolvedValue({
      result: { revision: 2, changeSetId: 'change-undo', changedTaskIds: ['task-1'] },
      snapshot: makeSnapshot(2),
    })
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：1，共 1 项任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    await user.click(await screen.findByRole('button', { name: '撤销此变更' }))

    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledWith({
      expectedRevision: 1,
      reason: undefined,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-human' }],
    }))
    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()
    expect(await within(entryWithReason('修正任务标题')).findByText('已撤销')).toBeInTheDocument()
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)
    expect(getChangeSetsMock).toHaveBeenCalledTimes(2)
  })

  it('shows the exact undo-conflict message and preserves the history entry on 409', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot(1))
    getChangeSetsMock.mockResolvedValue([humanChangeSet])
    executeCommandMock.mockRejectedValue(new ApiError(
      'Cannot undo changeset change-human for task task-1: the entity has changed',
      409,
    ))
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：1，共 1 项任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    await user.click(await screen.findByRole('button', { name: '撤销此变更' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('该变更之后同一任务又被修改，请先检查冲突')
    expect(screen.getByText('原因：修正任务标题')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
    expect(screen.getByText('当前快照版本：1，共 1 项任务')).toBeInTheDocument()
    expect(getChangeSetsMock).toHaveBeenCalledTimes(1)
  })
})

describe('workspace exports', () => {
  it('uses the versioned JSON and Markdown download endpoints', () => {
    render(<ExportButtons />)

    expect(screen.getByRole('link', { name: '导出 JSON' })).toHaveAttribute('href', '/api/export/json')
    expect(screen.getByRole('link', { name: '导出 JSON' })).toHaveAttribute('download', 'workbench.json')
    expect(screen.getByRole('link', { name: '导出 Markdown' })).toHaveAttribute('href', '/api/export/markdown')
    expect(screen.getByRole('link', { name: '导出 Markdown' })).toHaveAttribute('download', 'workbench.md')
  })
})
