// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet } from '../src/shared/commands'
import { HUMAN_ACTOR, type Dependency, type WorkspaceSnapshot } from '../src/shared/model'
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

const createdDependency: Dependency = {
  id: 'dependency-1',
  predecessorId: 'task-1',
  successorId: 'task-2',
  kind: 'finish-to-start',
  source: 'human-report',
  revision: 3,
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

function entitySection(entry: HTMLElement, heading: string): HTMLElement {
  const section = within(entry).getByRole('heading', { name: heading }).closest('section')
  if (!section) throw new Error(`Entity section not found for ${heading}`)
  return section
}

function fieldRow(section: HTMLElement, label: string): HTMLElement {
  const row = within(section).getByText(label, { selector: 'dt' }).closest('.history-diff-row')
  if (!(row instanceof HTMLElement)) throw new Error(`History field row not found for ${label}`)
  return row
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
  it('names the user-entered progress fields in the diff', async () => {
    const progressChangeSet: ChangeSet = {
      id: 'change-progress',
      workspaceRevision: 1,
      actor: HUMAN_ACTOR,
      reason: '更新进度',
      operations: [{
        type: 'task.update',
        taskId: 'task-1',
        patch: { progressCurrent: 3, progressTotal: 5 },
      }],
      changes: [{
        entityType: 'task',
        entityId: 'task-1',
        before: makeTask({ title: '排查任务', revision: 0 }),
        after: makeTask({ title: '排查任务', revision: 1, progressCurrent: 3, progressTotal: 5 }),
      }],
      createdAt: '2026-02-01T09:00:00.000Z',
    }
    getChangeSetsMock.mockResolvedValue([progressChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)

    await screen.findByText('原因：更新进度')
    const entry = entryWithReason('更新进度')
    expect(within(entry).getByText('进度当前值')).toBeInTheDocument()
    expect(within(entry).getByText('进度总数')).toBeInTheDocument()
    expect(within(entry).getAllByText('修改前：无')).toHaveLength(2)
    expect(within(entry).getByText('修改后：3')).toBeInTheDocument()
    expect(within(entry).getByText('修改后：5')).toBeInTheDocument()
    expect(within(entry).queryByText('progressCurrent')).not.toBeInTheDocument()
  })

  it('keeps history guidance screen-reader available but visually hidden', () => {
    getChangeSetsMock.mockResolvedValue([])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)
    expect(screen.getByText(/每次原子提交显示为一条变更记录/)).toHaveClass('visually-hidden')
  })
  it('renders each atomic changeset once with readable actors, reasons, timestamps, and field diffs', async () => {
    getChangeSetsMock.mockResolvedValue([humanChangeSet, aiChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)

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

  it('renders field-level rows for dependency and progress creation', async () => {
    const creationChangeSet: ChangeSet = {
      id: 'change-create-related',
      workspaceRevision: 3,
      actor: HUMAN_ACTOR,
      reason: '创建依赖与进展',
      operations: [
        {
          type: 'dependency.add',
          predecessorId: 'task-1',
          successorId: 'task-2',
          source: 'human-report',
        },
        {
          type: 'progress.add',
          taskId: 'task-1',
          entry: { kind: 'ai-note', summary: '完成历史字段审查' },
        },
      ],
      changes: [
        {
          entityType: 'dependency',
          entityId: createdDependency.id,
          before: null,
          after: createdDependency,
        },
        {
          entityType: 'progress-entry',
          entityId: 'progress-1',
          before: null,
          after: {
            id: 'progress-1',
            taskId: 'task-1',
            kind: 'ai-note',
            summary: '完成历史字段审查',
            observedStageId: null,
            externalRef: null,
            observedAt: '2026-02-01T12:00:00.000Z',
            createdAt: '2026-02-01T12:00:00.000Z',
            conflict: false,
            revision: 3,
          },
        },
      ],
      createdAt: '2026-02-01T12:00:00.000Z',
    }
    getChangeSetsMock.mockResolvedValue([aiChangeSet, creationChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)

    const entry = await waitFor(() => entryWithReason('创建依赖与进展'))
    const dependency = entitySection(entry, '任务依赖')
    const predecessor = fieldRow(dependency, '前置任务')
    expect(within(predecessor).getByText('修改前：无')).toBeInTheDocument()
    expect(within(predecessor).getByText('修改后：AI 标题')).toBeInTheDocument()
    const successor = fieldRow(dependency, '后续任务')
    expect(within(successor).getByText('修改前：无')).toBeInTheDocument()
    expect(within(successor).getByText('修改后：接口整理')).toBeInTheDocument()
    const dependencyKind = fieldRow(dependency, '类型')
    expect(within(dependencyKind).getByText('修改后：完成后开始')).toBeInTheDocument()

    const progress = entitySection(entry, '进展记录（AI 标题）')
    const progressKind = fieldRow(progress, '类型')
    expect(within(progressKind).getByText('修改前：无')).toBeInTheDocument()
    expect(within(progressKind).getByText('修改后：AI 记录')).toBeInTheDocument()
    const summary = fieldRow(progress, '进展摘要')
    expect(within(summary).getByText('修改前：无')).toBeInTheDocument()
    expect(within(summary).getByText('修改后：完成历史字段审查')).toBeInTheDocument()
  })

  it('renders field-level rows for dependency deletion', async () => {
    const deletionChangeSet: ChangeSet = {
      id: 'change-delete-dependency',
      workspaceRevision: 4,
      actor: HUMAN_ACTOR,
      reason: '删除依赖',
      operations: [{ type: 'dependency.remove', dependencyId: createdDependency.id }],
      changes: [{
        entityType: 'dependency',
        entityId: createdDependency.id,
        before: { ...createdDependency, revision: 4 },
        after: null,
      }],
      createdAt: '2026-02-01T13:00:00.000Z',
    }
    getChangeSetsMock.mockResolvedValue([aiChangeSet, deletionChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)

    const entry = await waitFor(() => entryWithReason('删除依赖'))
    const dependency = entitySection(entry, '任务依赖')
    const predecessor = fieldRow(dependency, '前置任务')
    expect(within(predecessor).getByText('修改前：AI 标题')).toBeInTheDocument()
    expect(within(predecessor).getByText('修改后：无')).toBeInTheDocument()
    const successor = fieldRow(dependency, '后续任务')
    expect(within(successor).getByText('修改前：接口整理')).toBeInTheDocument()
    expect(within(successor).getByText('修改后：无')).toBeInTheDocument()
    const kind = fieldRow(dependency, '类型')
    expect(within(kind).getByText('修改前：完成后开始')).toBeInTheDocument()
    expect(within(kind).getByText('修改后：无')).toBeInTheDocument()
  })

  it('labels a discard lifecycle change with the Chinese discarded state', async () => {
    const discardChangeSet: ChangeSet = {
      id: 'change-discard',
      workspaceRevision: 2,
      actor: HUMAN_ACTOR,
      reason: '废弃重复任务',
      operations: [{ type: 'task.discard', taskId: 'task-1' }],
      changes: [{
        entityType: 'task',
        entityId: 'task-1',
        before: makeTask({ id: 'task-1', title: '待废弃任务', revision: 1 }),
        after: makeTask({ id: 'task-1', title: '待废弃任务', lifecycle: 'discarded', revision: 2 }),
      }],
      createdAt: '2026-02-01T12:00:00.000Z',
    }
    getChangeSetsMock.mockResolvedValue([discardChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={2} />)

    const entry = await waitFor(() => entryWithReason('废弃重复任务'))
    const section = entitySection(entry, '任务「待废弃任务」')
    const lifecycle = fieldRow(section, '生命周期')
    expect(within(lifecycle).getByText('修改前：进行中')).toBeInTheDocument()
    expect(within(lifecycle).getByText('修改后：已废弃')).toBeInTheDocument()
  })

  it('labels an original changeset as undone through a later undoOf reference', async () => {
    getChangeSetsMock.mockResolvedValue([humanChangeSet, undoChangeSet])
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)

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
      result: { revision: 2, changeSetId: 'change-undo', changedTaskIds: ['task-1'], undoState: { undo: null, redo: null } },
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

  it('refreshes open history when a focus sync advances the shared snapshot revision', async () => {
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot(1))
      .mockResolvedValueOnce(makeSnapshot(2))
    getChangeSetsMock
      .mockResolvedValueOnce([humanChangeSet])
      .mockResolvedValue([humanChangeSet, aiChangeSet])
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：1，共 1 项任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    expect(await screen.findByText('原因：修正任务标题')).toBeInTheDocument()

    fireEvent.focus(window)

    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()
    expect(await screen.findByText('原因：整理迁移批次')).toBeInTheDocument()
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
    // MIGRATED: an undo rejection is framed as 无法撤销 inside the history panel,
    // never as a generic 保存失败 command banner; the diagnosis stays verbatim.
    expect(screen.getByRole('alert')).toHaveTextContent('无法撤销')
    expect(screen.getByRole('alert').closest('.history-panel')).not.toBeNull()
    // 悬浮：撤销失败提示是窗口级浮层，不占历史列表的位置。
    expect(screen.getByRole('alert')).toHaveClass('undo-toast')
    expect(screen.queryByText('保存失败')).not.toBeInTheDocument()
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
