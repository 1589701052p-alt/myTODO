// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet, CommandEnvelope, Operation } from '../src/shared/commands'
import { HUMAN_ACTOR, type WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import type { UndoTarget } from '../src/web/useWorkbench'
import {
  ApiError,
  RevisionConflictError,
  UNDO_CONFLICT_MESSAGE,
  executeCommand,
  getChangeSets,
  getSnapshot,
  getUndoState,
  type CommandResponse,
} from '../src/web/api'
import { useWorkbench } from '../src/web/useWorkbench'
import { makeTask } from './factories'
import { FakeUndoStacks } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return {
    ...actual,
    getSnapshot: vi.fn(),
    getChangeSets: vi.fn(),
    executeCommand: vi.fn(),
    getUndoState: vi.fn(),
  }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const getChangeSetsMock = vi.mocked(getChangeSets)
const executeCommandMock = vi.mocked(executeCommand)
const getUndoStateMock = vi.mocked(getUndoState)

const NOW = '2026-02-01T10:00:00.000Z'
const SHARED_MESSAGE = '该操作与其他操作修改了同一实体，无法单独撤销'
const ORPHAN_MESSAGE = '撤销该操作会造成孤儿引用：任务依赖仍指向被移除的任务'
const REDO_CONFLICT_MESSAGE = '重做失败：该撤销变更之后同一任务又被修改'

function makeSnapshot(revision = 1): WorkspaceSnapshot {
  return {
    revision,
    tasks: [makeTask({ id: 'task-1', title: '撤销目标', templateId: 'simple', stageId: 'work', revision })],
    dependencies: [],
    progressEntries: [],
  }
}

const taskBefore = makeTask({ id: 'task-1', title: '旧标题', revision: 0 })
const taskAfter = makeTask({ id: 'task-1', title: '撤销目标', revision: 1 })

/** A 2-operation batch with attribution on EVERY change (expandable in 修改历史). */
const batchChangeSet: ChangeSet = {
  id: 'change-batch',
  workspaceRevision: 1,
  actor: HUMAN_ACTOR,
  reason: '批量编辑与进展',
  operations: [
    { type: 'task.update', taskId: 'task-1', patch: { title: '撤销目标' } },
    { type: 'progress.add', taskId: 'task-1', entry: { kind: 'human-report', summary: '批量进展' } },
  ],
  changes: [
    { entityType: 'task', entityId: 'task-1', before: taskBefore, after: taskAfter, operationIndexes: [0] },
    {
      entityType: 'progress-entry', entityId: 'progress-1', before: null,
      after: {
        id: 'progress-1', taskId: 'task-1', kind: 'human-report', summary: '批量进展',
        observedStageId: null, externalRef: null, observedAt: NOW, createdAt: NOW,
        conflict: false, revision: 1,
      },
      operationIndexes: [1],
    },
  ],
  createdAt: NOW,
}

/** An old AI batch whose changes carry NO attribution: no per-op rows. */
const legacyBatch: ChangeSet = {
  ...batchChangeSet,
  id: 'change-legacy',
  reason: '旧批次',
  changes: batchChangeSet.changes.map(({ operationIndexes: _indexes, ...change }) => change),
}

interface ServerOptions {
  changeSets?: ChangeSet[]
  failPerOperation?: ApiError
  failRedo?: ApiError
}

/** Tiny fake server: deterministic changeSetIds, no writes on rejection. */
function installServer(options: ServerOptions = {}) {
  let revision = 1
  let undoCount = 0
  const changeSets: ChangeSet[] = structuredClone(options.changeSets ?? [batchChangeSet])
  const stacks = new FakeUndoStacks()
  getSnapshotMock.mockImplementation(async () => makeSnapshot(revision))
  getChangeSetsMock.mockImplementation(async () => structuredClone(changeSets))
  getUndoStateMock.mockImplementation(async () => stacks.state())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope): Promise<CommandResponse> => {
    const operation: Operation | undefined = envelope.operations[0]
    if (operation?.type === 'task.stage.change') {
      revision += 1
      changeSets.push({
        id: 'change-stage', workspaceRevision: revision, actor: HUMAN_ACTOR,
        reason: '人工推进阶段', operations: envelope.operations, changes: [], createdAt: NOW,
      })
      return {
        result: {
          revision,
          changeSetId: 'change-stage',
          changedTaskIds: ['task-1'],
          undoState: stacks.push('change-stage', envelope.operations, envelope.reason),
        },
        snapshot: makeSnapshot(revision),
      }
    }
    if (operation?.type === 'changeset.undo') {
      const isRedo = operation.fromStack === 'redo'
      if (operation.operationIndex !== undefined && options.failPerOperation) throw options.failPerOperation
      if (isRedo && options.failRedo) throw options.failRedo
      undoCount += 1
      revision += 1
      const changeSetId = `change-undo-${undoCount}`
      changeSets.push({
        id: changeSetId, workspaceRevision: revision, actor: HUMAN_ACTOR,
        operations: envelope.operations, changes: [], createdAt: NOW,
        undoOf: operation.changeSetId,
        ...(operation.operationIndex !== undefined
          ? { undoOperationIndex: operation.operationIndex }
          : {}),
      })
      return {
        result: {
          revision,
          changeSetId,
          changedTaskIds: ['task-1'],
          undoState: stacks.apply(operation, changeSetId, envelope.operations, envelope.reason),
        },
        snapshot: makeSnapshot(revision),
      }
    }
    // Any ordinary batch: the slot must carry distinct labels in first-appearance order.
    revision += 1
    const changeSetId = `change-normal-${revision}`
    changeSets.push({
      id: changeSetId, workspaceRevision: revision, actor: HUMAN_ACTOR,
      operations: envelope.operations, changes: [], createdAt: NOW,
    })
    return {
      result: {
        revision,
        changeSetId,
        changedTaskIds: ['task-1'],
        undoState: stacks.push(changeSetId, envelope.operations, envelope.reason),
      },
      snapshot: makeSnapshot(revision),
    }
  })
  return { changeSets }
}

async function renderHistory() {
  window.history.replaceState(null, '', '/?view=history')
  const user = userEvent.setup()
  render(<App />)
  await screen.findByText('原因：批量编辑与进展')
  return user
}

async function renderCard() {
  window.history.replaceState(null, '', '/?selected=task-1&inspector=1')
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole('complementary', { name: '任务检查器：撤销目标' })
  return user
}

async function advanceStage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^推进阶段：/ }))
  await waitFor(() => expect(executeCommandMock).toHaveBeenCalled())
}

function ctrlZ(target: HTMLElement | Document = document.body) {
  fireEvent.keyDown(target, { key: 'z', ctrlKey: true, bubbles: true })
}

function ctrlY(target: HTMLElement | Document = document.body) {
  fireEvent.keyDown(target, { key: 'y', ctrlKey: true, bubbles: true })
}

function historyEntry(reason: string): HTMLElement {
  const entry = screen.getByText(`原因：${reason}`).closest('li')
  if (!entry) throw new Error(`History entry not found for ${reason}`)
  return entry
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

/** Seeded compensation records for the effective-state pins; no command needed. */
function compensation(id: string, workspaceRevision: number, undoOf: string, operationIndex?: number): ChangeSet {
  return {
    id, workspaceRevision, actor: HUMAN_ACTOR,
    operations: [operationIndex === undefined
      ? { type: 'changeset.undo', changeSetId: undoOf }
      : { type: 'changeset.undo', changeSetId: undoOf, operationIndex }],
    changes: [], createdAt: NOW, undoOf,
    ...(operationIndex !== undefined ? { undoOperationIndex: operationIndex } : {}),
  }
}

const insertedNodes: HTMLElement[] = []
function appendProbe(element: HTMLElement): HTMLElement {
  document.body.appendChild(element)
  insertedNodes.push(element)
  return element
}

/** Renders the real useWorkbench slot so the label derivation can be inspected. */
function SlotProbe() {
  const workbench = useWorkbench()
  const target = workbench.lastUndoable as UndoTarget & { operationLabels?: string[] } | null
  return (
    <>
      <button type="button" onClick={() => void workbench.submitCommand([
        { type: 'task.update', taskId: 'task-1', patch: { title: '甲' } },
        { type: 'progress.add', taskId: 'task-1', entry: { kind: 'human-report', summary: '批次' } },
        { type: 'task.update', taskId: 'task-1', patch: { title: '乙' } },
        {
          type: 'criterion.upsert', taskId: 'task-1',
          criterion: { id: 'c-1', text: '条件', required: false },
        },
      ])}>提交批次</button>
      <output data-testid="slot-labels">{JSON.stringify(target?.operationLabels ?? null)}</output>
    </>
  )
}

const editableTargets: Array<[string, () => HTMLElement]> = [
  ['input', () => document.createElement('input')],
  ['textarea', () => document.createElement('textarea')],
  ['select', () => {
    const element = document.createElement('select')
    element.innerHTML = '<option>甲</option><option>乙</option>'
    return element
  }],
  ['contenteditable', () => {
    const element = document.createElement('div')
    element.setAttribute('contenteditable', 'true')
    element.tabIndex = 0
    return element
  }],
]

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
  getUndoStateMock.mockReset()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  installServer()
})

afterEach(() => {
  for (const node of insertedNodes) node.remove()
  insertedNodes.length = 0
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('修改历史: 逐条操作撤销', () => {
  it('expands an attributed multi-operation batch into labeled per-operation undo rows', async () => {
    await renderHistory()

    const entry = historyEntry('批量编辑与进展')
    expect(within(entry).getByText('原子批次，共 2 项操作')).toBeInTheDocument()
    const rows = within(entry).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('编辑任务')).toBeInTheDocument()
    expect(within(rows[1]).getByText('记录进展')).toBeInTheDocument()
    const buttons = within(entry).getAllByRole('button', { name: /^撤销此操作/ })
    expect(buttons).toHaveLength(2)
    expect(within(entry).getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
  })

  it('never expands a legacy batch with missing attribution', async () => {
    installServer({ changeSets: [legacyBatch] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)
    const entry = await waitFor(() => historyEntry('旧批次'))
    expect(within(entry).queryByRole('button', { name: /^撤销此操作/ })).not.toBeInTheDocument()
    expect(within(entry).getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
  })

  it('submits a SOLE changeset.undo carrying operationIndex and promises no redo', async () => {
    const user = await renderHistory()
    const entry = historyEntry('批量编辑与进展')
    const buttons = within(entry).getAllByRole('button', { name: /^撤销此操作/ })

    await user.click(buttons[1])
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledWith({
      expectedRevision: 1,
      reason: undefined,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-batch', operationIndex: 1 }],
    }))
    // A history-page undo drops the redo stack: the notice must not promise Ctrl+Y.
    expect(await screen.findByText('已撤销此操作', { selector: '.undo-feedback p' })).toBeInTheDocument()
    expect(screen.queryByText('已撤销 · 重做 (Ctrl+Y)')).not.toBeInTheDocument()
    expect(await screen.findByText(`当前快照版本：2，共 1 项任务`)).toBeInTheDocument()
    // The compensated operation has no second button; the other one still does.
    await waitFor(() => expect(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(1))
  })

  it('shows the exact server 400 shared-entity rejection verbatim on the per-op path', async () => {
    installServer({ failPerOperation: new ApiError(SHARED_MESSAGE, 400) })
    const user = await renderHistory()
    await user.click(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })[0])

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(SHARED_MESSAGE)
    expect(alert).not.toHaveTextContent(UNDO_CONFLICT_MESSAGE)
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(2)
  })

  it('shows the server 409 orphan diagnosis verbatim on the per-op path', async () => {
    installServer({ failPerOperation: new ApiError(ORPHAN_MESSAGE, 409) })
    const user = await renderHistory()
    await user.click(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })[1])

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(ORPHAN_MESSAGE)
    expect(alert).not.toHaveTextContent(UNDO_CONFLICT_MESSAGE)
    expect(await screen.findByText('当前快照版本：1，共 1 项任务')).toBeInTheDocument()
  })

  it('frames a history per-op undo rejection as 无法撤销 inside the panel, never as 保存失败', async () => {
    installServer({ failPerOperation: new ApiError(SHARED_MESSAGE, 400) })
    const user = await renderHistory()
    await user.click(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })[0])

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('无法撤销')
    expect(alert).toHaveTextContent(SHARED_MESSAGE)
    expect(alert.closest('.history-panel')).not.toBeNull()
    expect(screen.queryByText('保存失败')).not.toBeInTheDocument()
    expect(screen.queryByText('修改尚未保存，当前内容和旧数据仍会保留。请解决错误后重试。'))
      .not.toBeInTheDocument()
    // The rejected undo does not retire its button.
    expect(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(2)
  })

  it('keeps the contextual undo error through a revision bump / history reload', async () => {
    installServer({ failPerOperation: new ApiError(SHARED_MESSAGE, 400) })
    const user = await renderHistory()
    await user.click(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })[0])
    expect(await screen.findByRole('alert')).toHaveTextContent(SHARED_MESSAGE)

    // A background sync / RevisionConflict refresh advances the shared revision
    // and reloads the history without any successful command of our own.
    getSnapshotMock.mockImplementation(async () => makeSnapshot(2))
    fireEvent.focus(window)
    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()
    await waitFor(() => expect(getChangeSetsMock.mock.calls.length).toBeGreaterThan(1))
    expect(screen.getByRole('alert')).toHaveTextContent(`无法撤销：${SHARED_MESSAGE}`)
    expect(screen.getByRole('alert').closest('.history-panel')).not.toBeNull()

    // Explicit dismissal is still the way out.
    await user.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('replaces the dead 撤销此变更 button with a quiet note after a per-operation undo', async () => {
    const perOpUndone: ChangeSet = {
      id: 'change-op-undo', workspaceRevision: 2, actor: HUMAN_ACTOR,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-batch', operationIndex: 1 }],
      changes: [], createdAt: NOW, undoOf: 'change-batch', undoOperationIndex: 1,
    }
    const wholeUndone: ChangeSet = {
      ...perOpUndone, id: 'change-whole-undo', workspaceRevision: 3,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-legacy' }],
      undoOf: 'change-legacy', undoOperationIndex: undefined,
    }
    installServer({ changeSets: [batchChangeSet, legacyBatch, perOpUndone, wholeUndone] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const batchEntry = await waitFor(() => historyEntry('批量编辑与进展'))
    const rows = within(batchEntry).getAllByRole('listitem')
    expect(within(rows[0]).getByRole('button', { name: /^撤销此操作/ })).toBeInTheDocument()
    expect(within(rows[1]).queryByRole('button', { name: /^撤销此操作/ })).not.toBeInTheDocument()
    expect(within(rows[1]).getByText('已撤销此操作')).toBeInTheDocument()
    // MIGRATED (F2): the whole-undo button ALWAYS 409s once one operation was
    // compensated; the quiet note replaces it instead of offering a dead click.
    expect(within(batchEntry).queryByRole('button', { name: '撤销此变更' })).not.toBeInTheDocument()
    expect(within(batchEntry).getByText('已逐条撤销其中部分操作，整条撤销不可用'))
      .toBeInTheDocument()
    expect(within(batchEntry).queryByText('已撤销')).not.toBeInTheDocument()

    const legacyEntry = historyEntry('旧批次')
    expect(within(legacyEntry).getByText('已撤销')).toBeInTheDocument()
    expect(within(legacyEntry).queryByRole('button', { name: '撤销此变更' })).not.toBeInTheDocument()
  })

  it('shows a per-operation undo as LIVE again after Ctrl+Y redid its compensation', async () => {
    // redo = whole changeset.undo of the per-op compensation record; this is also
    // the F2 pin that 撤销此变更 COMES BACK when the compensation leaves the state.
    installServer({ changeSets: [
      batchChangeSet,
      compensation('change-op-undo', 2, batchChangeSet.id, 1),
      compensation('change-redo', 3, 'change-op-undo'),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).queryByText('已撤销此操作')).not.toBeInTheDocument()
    expect(within(entry).queryByText('已撤销')).not.toBeInTheDocument()
    expect(within(entry).getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(2)
    expect(within(entry).getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
    expect(within(entry).queryByText('已逐条撤销其中部分操作，整条撤销不可用'))
      .not.toBeInTheDocument()
    expect(within(entry).getByText('编辑任务')).toBeInTheDocument()
    expect(within(entry).getByText('记录进展')).toBeInTheDocument()
  })

  it('shows a whole-undo entry as LIVE again after Ctrl+Y redid that undo', async () => {
    installServer({ changeSets: [
      batchChangeSet,
      compensation('change-whole-undo', 2, batchChangeSet.id),
      compensation('change-redo', 3, 'change-whole-undo'),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).queryByText('已撤销')).not.toBeInTheDocument()
    expect(within(entry).getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
    expect(within(entry).getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(2)
  })

  it('keeps a Z→Y→Z→Y chain truthful: only effects of live compensations are retired', async () => {
    // C1 per-op undo, R1 redo, C2 undo of R1, R2 redo of C2 → batch stays live.
    installServer({ changeSets: [
      batchChangeSet,
      compensation('C1', 2, batchChangeSet.id, 1),
      compensation('R1', 3, 'C1'),
      compensation('C2', 4, 'R1'),
      compensation('R2', 5, 'C2'),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).queryByText('已撤销此操作')).not.toBeInTheDocument()
    expect(within(entry).getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(2)
  })

  it('conservatively keeps a retired row when its compensation was only per-op-undone', async () => {
    installServer({ changeSets: [
      batchChangeSet,
      compensation('C1', 2, batchChangeSet.id, 1),
      compensation('partial', 3, 'C1', 0),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).getByText('已撤销此操作')).toBeInTheDocument()
    expect(within(entry).getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(1)
  })

  it('keeps the TRUE 已撤销 state on an odd whole-undo chain edit → Z → Y → Z', async () => {
    // W1 whole-undoes B; R redoes W1; Z2 whole-undoes R → W1 is LIVE again.
    installServer({ changeSets: [
      batchChangeSet,
      compensation('W1', 2, batchChangeSet.id),
      compensation('R', 3, 'W1'),
      compensation('Z2', 4, 'R'),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).getByText('已撤销')).toBeInTheDocument()
    expect(within(entry).queryByRole('button', { name: '撤销此变更' })).not.toBeInTheDocument()
    // A fully undone changeset shows NO per-operation rows.
    expect(within(entry).queryAllByRole('listitem')).toHaveLength(0)
    expect(within(entry).queryByRole('button', { name: /^撤销此操作/ })).not.toBeInTheDocument()
  })

  it('keeps the TRUE 已撤销此操作 state on an odd per-op chain undo → Y → Z', async () => {
    // C1 per-op-undoes B:1; R1 redoes C1; C2 whole-undoes R1 → C1 is LIVE again.
    installServer({ changeSets: [
      batchChangeSet,
      compensation('C1', 2, batchChangeSet.id, 1),
      compensation('R1', 3, 'C1'),
      compensation('C2', 4, 'R1'),
    ] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('批量编辑与进展'))
    expect(within(entry).getByText('已撤销此操作')).toBeInTheDocument()
    expect(within(entry).getAllByRole('button', { name: /^撤销此操作/ })).toHaveLength(1)
    const rows = within(entry).getAllByRole('listitem')
    expect(within(rows[0]).getByRole('button', { name: /^撤销此操作/ })).toBeInTheDocument()
    expect(within(rows[1]).getByText('已撤销此操作')).toBeInTheDocument()
    // MIGRATED (F2): a LIVE per-op compensation replaces the guaranteed-409
    // whole-undo button with the honest note. The badge assertion stays.
    expect(within(entry).queryByRole('button', { name: '撤销此变更' })).not.toBeInTheDocument()
    expect(within(entry).getByText('已逐条撤销其中部分操作，整条撤销不可用'))
      .toBeInTheDocument()
    expect(within(entry).queryByText('已撤销')).not.toBeInTheDocument()
  })

  it('never expands a multi-operation changeset with ZERO changes (F6)', async () => {
    installServer({ changeSets: [{ ...batchChangeSet, id: 'empty-batch', reason: '零变更批次', changes: [] }] })
    window.history.replaceState(null, '', '/?view=history')
    render(<App />)

    const entry = await waitFor(() => historyEntry('零变更批次'))
    expect(within(entry).queryByRole('button', { name: /^撤销此操作/ })).not.toBeInTheDocument()
    expect(within(entry).queryByRole('list', { name: '逐条操作' })).not.toBeInTheDocument()
    // The whole-changeset button is untouched by the vacuous truthiness.
    expect(within(entry).getByRole('button', { name: '撤销此变更' })).toBeInTheDocument()
  })

  it('uses the Chinese revision-conflict notice on the NEW per-op path (F4)', async () => {
    installServer({ failPerOperation: new RevisionConflictError(1, 2, 'Expected workspace revision 1, found 2') })
    const user = await renderHistory()
    await user.click(within(historyEntry('批量编辑与进展'))
      .getAllByRole('button', { name: /^撤销此操作/ })[0])

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('无法撤销：数据已被其他窗口更新，请重试')
    expect(alert).not.toHaveTextContent('Expected workspace revision')
  })

  it('uses the Chinese revision-conflict notice on the NEW redo path (F4)', async () => {
    installServer({ failRedo: new RevisionConflictError(1, 2, 'Expected workspace revision 1, found 2') })
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    ctrlY(document.body)

    const notice = await screen.findByText(/无法重做/)
    expect(notice).toHaveTextContent('数据已被其他窗口更新，请重试')
    expect(notice).not.toHaveTextContent('Expected workspace revision')
  })
})

describe('撤销条: 含 N 条操作', () => {
  it('appends 含 N 条操作 to a multi-op strip while still undoing the whole changeset', async () => {
    const task = makeTask({ id: 'task-1', title: '撤销目标' })
    const onUndo = vi.fn()
    const props = {
      task,
      snapshot: makeSnapshot(1),
      activeAction: null,
      submitCommand: vi.fn(),
      onActionChange: vi.fn(),
      onClose: vi.fn(),
      onSelectTask: vi.fn(),
      onShowHistory: vi.fn(),
      onUndo,
    }
    const mounted = { changeSetId: 'change-mounted', label: '装载' } as UndoTarget
    const batch = { changeSetId: 'change-batch', label: '批量', operationCount: 3 } as UndoTarget
    const { rerender } = render(<TaskInspector {...props} lastUndoable={mounted}  autoSave={vi.fn()} autoSaveStatus={{}} />)
    rerender(<TaskInspector {...props} lastUndoable={batch}  autoSave={vi.fn()} autoSaveStatus={{}} />)

    const button = await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })
    const strip = button.closest('.task-card-undo-strip')!
    expect(strip).toHaveTextContent('含 3 条操作')
    expect(strip).toHaveTextContent('批量')
    await userEvent.setup().click(button)
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it('lists the exact distinct operation labels on the suffix of a 2-operation batch (F5)', async () => {
    const onUndo = vi.fn()
    const props = {
      task: makeTask({ id: 'task-1', title: '撤销目标' }),
      snapshot: makeSnapshot(1),
      activeAction: null,
      submitCommand: vi.fn(),
      onActionChange: vi.fn(),
      onClose: vi.fn(),
      onSelectTask: vi.fn(),
      onShowHistory: vi.fn(),
      onUndo,
    }
    const mounted = { changeSetId: 'change-mounted', label: '装载' } as UndoTarget
    const batch = {
      changeSetId: 'change-batch', label: '批量', operationCount: 2,
      operationLabels: ['编辑任务', '记录进展'],
    } as UndoTarget
    const { rerender } = render(<TaskInspector {...props} lastUndoable={mounted}  autoSave={vi.fn()} autoSaveStatus={{}} />)
    rerender(<TaskInspector {...props} lastUndoable={batch}  autoSave={vi.fn()} autoSaveStatus={{}} />)

    const suffix = document.querySelector('.task-card-undo-count')
    expect(suffix?.textContent).toBe('含 2 条操作：编辑任务、记录进展')
    // Whole-changeset strip undo behaviour is unchanged.
    await userEvent.setup().click(screen.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }))
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it('caps the suffix at the first 3 distinct labels followed by 等 (F5)', () => {
    const props = {
      task: makeTask({ id: 'task-1', title: '撤销目标' }),
      snapshot: makeSnapshot(1),
      activeAction: null,
      submitCommand: vi.fn(),
      onActionChange: vi.fn(),
      onClose: vi.fn(),
      onSelectTask: vi.fn(),
      onShowHistory: vi.fn(),
    }
    const batch = {
      changeSetId: 'change-batch', label: '批量', operationCount: 6,
      operationLabels: ['删除依赖', '添加依赖', '编辑任务', '记录进展', '完成任务'],
    } as UndoTarget
    const { rerender } = render(<TaskInspector {...props} lastUndoable={null}  autoSave={vi.fn()} autoSaveStatus={{}} />)
    rerender(<TaskInspector {...props} lastUndoable={batch}  autoSave={vi.fn()} autoSaveStatus={{}} />)

    expect(document.querySelector('.task-card-undo-count')?.textContent)
      .toBe('含 6 条操作：删除依赖、添加依赖、编辑任务 等')
  })

  it('keeps distinct labels in first-appearance order on the undo slot (F5)', async () => {
    render(<SlotProbe />)
    expect(screen.getByTestId('slot-labels')).toHaveTextContent('null')
    await userEvent.setup().click(screen.getByRole('button', { name: '提交批次' }))
    await waitFor(() => expect(screen.getByTestId('slot-labels'))
      .toHaveTextContent('["编辑任务","记录进展","编辑完成标准"]'))
  })

  it('uses tokens for the new history-row styles and keeps WCAG AA (F7)', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const block = (name: string): string => {
      const match = css.match(new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`))
      if (!match) throw new Error(`Missing CSS block .${name}`)
      return match[1]
    }
    const row = block('history-operation-row')
    const label = block('history-operation-label')
    const undone = block('history-operation-undone')
    expect(row).toMatch(/background:\s*var\(--surface\)/)
    expect(row).toMatch(/border:\s*1px solid var\(--border\)/)
    expect(label).toMatch(/color:\s*var\(--text\)/)
    expect(undone).toMatch(/color:\s*var\(--text\)/)
    expect(undone).toMatch(/background:\s*var\(--nested-surface\)/)
    for (const section of [row, label, undone]) expect(section).not.toMatch(/#[0-9a-fA-F]{6}/)
    const token = (name: string): string => {
      const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))
      if (!match) throw new Error(`Missing token --${name}`)
      return match[1]
    }
    expect(contrastRatio(token('text'), token('surface'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(token('text'), token('nested-surface'))).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps the quiet 含 N 条操作 suffix at WCAG AA contrast (no opacity dimming)', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    // The strip's own rule (a grouped selector that merely hides the suffix must not match).
    const block = css.match(/^\.task-card-undo-count\s*\{([^}]*)\}/m)?.[1]
    expect(block).toBeDefined()
    expect(block).not.toMatch(/opacity\s*:/)
    const strip = css.match(/^\.task-card-undo-strip\s*\{([^}]*)\}/m)?.[1]
    expect(strip).toMatch(/background:\s*var\(--surface\)/)
    const token = (name: string): string => {
      const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`))
      if (!match) throw new Error(`Missing token --${name}`)
      return match[1]
    }
    const color = block!.match(/color:\s*(#[0-9a-fA-F]{6}|var\(--([a-z0-9-]+)\))/)
    expect(color).not.toBeNull()
    const foreground = color![1].startsWith('#') ? color![1] : token(color![2])
    expect(contrastRatio(foreground, token('surface'))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('Ctrl+Y 重做', () => {
  it('triggers redo on body and on a button, never inside editable controls or via Ctrl+Shift+Z', async () => {
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()

    // Native text redo wins inside every editable control.
    const search = document.querySelector<HTMLInputElement>('.workspace-search input[type="search"]')!
    search.focus()
    ctrlY(search)
    for (const [label, createTarget] of editableTargets) {
      const target = appendProbe(createTarget())
      target.focus()
      ctrlY(target)
      expect(executeCommandMock, label).toHaveBeenCalledTimes(2)
    }
    expect(executeCommandMock).toHaveBeenCalledTimes(2)
    // No Ctrl+Shift+Z alias.
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true })
    expect(executeCommandMock).toHaveBeenCalledTimes(2)

    // A button is NOT an editable control: redo must fire there.
    const chip = screen.getByRole('button', { name: /^完成任务：|^推进阶段：/ })
    chip.focus()
    ctrlY(chip)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    expect(executeCommandMock.mock.calls[2][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-undo-1', fromStack: 'redo' }])
    expect(await screen.findByText('已重做')).toBeInTheDocument()
    // A second Ctrl+Y submits nothing: redoTarget was consumed.
    ctrlY(document.body)
    expect(executeCommandMock).toHaveBeenCalledTimes(3)
  })

  it('Z → Y → Z → Y alternates the undo/redo slots (Ctrl+Z undoes the redo)', async () => {
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    // Deflake: the redo slot is React state; wait for the landed success notice.
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    ctrlY(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    // The redo notice proves the redo slot landed before the next shortcut.
    expect(await screen.findByText('已重做')).toBeInTheDocument()
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(4))
    await waitFor(() => expect(screen.queryByText('已重做')).not.toBeInTheDocument())
    ctrlY(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(5))

    expect(executeCommandMock.mock.calls.map(([envelope]) => envelope.operations)).toEqual([
      [expect.objectContaining({ type: 'task.stage.change' })],
      [{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }],
      [{ type: 'changeset.undo', changeSetId: 'change-undo-1', fromStack: 'redo' }],
      [{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }],
      // Every undo call writes a record, the redo (call 3) included: the second
      // undo of the stage change is `change-undo-3`, and that is what redo targets.
      [{ type: 'changeset.undo', changeSetId: 'change-undo-3', fromStack: 'redo' }],
    ])
  })

  it('surfaces the server redo conflict honestly and keeps the redo target for a retry', async () => {
    installServer({ failRedo: new ApiError(REDO_CONFLICT_MESSAGE, 409) })
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    ctrlY(document.body)

    const notice = await screen.findByText(/无法重做/)
    expect(notice).toHaveTextContent(REDO_CONFLICT_MESSAGE)
    expect(notice).not.toHaveTextContent(UNDO_CONFLICT_MESSAGE)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    ctrlY(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(4))
    expect(executeCommandMock.mock.calls[3][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-undo-1', fromStack: 'redo' }])
  })
})

describe('可发现性文案', () => {
  it('uses 已撤销 · 重做 (Ctrl+Y) and the Ctrl+Z/Ctrl+Y history hint', async () => {
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    expect(await screen.findByText('Ctrl+Z 撤销上一步 · Ctrl+Y 重做')).toBeInTheDocument()
  })
})
