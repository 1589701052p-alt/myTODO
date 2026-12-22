// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet, CommandEnvelope, Operation } from '../src/shared/commands'
import { HUMAN_ACTOR, type Task, type WorkspaceSnapshot } from '../src/shared/model'
import { CommandService } from '../src/server/command-service'
import App from '../src/web/App'
import {
  ApiError,
  UNDO_CONFLICT_MESSAGE,
  executeCommand,
  getChangeSets,
  getSnapshot,
  getUndoState,
  type CommandResponse,
} from '../src/web/api'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { FakeUndoStacks, MemoryStore } from './harness'
import { openCardMenu } from './card-actions'
import { makeTask } from './factories'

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

type Stage = 'work' | 'acceptance'

function makeSnapshot(revision: number, stage: Stage, description = ''): WorkspaceSnapshot {
  return {
    revision,
    tasks: [makeTask({ id: 'task-1', title: '撤销目标', templateId: 'simple', stageId: stage, revision, description })],
    dependencies: [],
    progressEntries: [],
  }
}

const historyChangeSet: ChangeSet = {
  id: 'change-history',
  workspaceRevision: 1,
  actor: HUMAN_ACTOR,
  reason: '修正任务标题',
  operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '撤销目标' } }],
  changes: [{
    entityType: 'task',
    entityId: 'task-1',
    before: makeTask({ id: 'task-1', title: '旧标题', revision: 0 }),
    after: makeTask({ id: 'task-1', title: '撤销目标', revision: 1 }),
  }],
  createdAt: '2026-02-01T09:00:00.000Z',
}

/** The server diagnosis behind a 409: the UI must show only the generic message. */
const SERVER_DIAGNOSIS = 'Cannot undo changeset change-stage for task task-1: the entity has changed'

/** A tiny fake server: every successful command returns the real changeSetId. */
function installServer(options: { undoConflicts?: boolean; description?: string } = {}) {
  let revision = 1
  let stage: Stage = 'work'
  const stacks = new FakeUndoStacks()
  getSnapshotMock.mockImplementation(async () => makeSnapshot(revision, stage, options.description))
  getChangeSetsMock.mockResolvedValue([historyChangeSet])
  getUndoStateMock.mockImplementation(async () => stacks.state())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope): Promise<CommandResponse> => {
    const operation: Operation | undefined = envelope.operations[0]
    if (operation?.type === 'task.stage.change') {
      revision += 1
      stage = 'acceptance'
      return {
        result: {
          revision,
          changeSetId: 'change-stage',
          changedTaskIds: ['task-1'],
          undoState: stacks.push('change-stage', envelope.operations, envelope.reason),
        },
        snapshot: makeSnapshot(revision, stage, options.description),
      }
    }
    if (operation?.type === 'task.update') {
      // An auto-saved hero edit: an ordinary step below the card's own stage change.
      revision += 1
      return {
        result: {
          revision,
          changeSetId: 'change-older',
          changedTaskIds: ['task-1'],
          undoState: stacks.push('change-older', envelope.operations, envelope.reason),
        },
        snapshot: makeSnapshot(revision, stage, options.description),
      }
    }
    if (operation?.type === 'changeset.undo') {
      if (options.undoConflicts) {
        throw new ApiError(SERVER_DIAGNOSIS, 409)
      }
      revision += 1
      stage = 'work'
      return {
        result: {
          revision,
          changeSetId: 'change-undo',
          changedTaskIds: ['task-1'],
          undoState: stacks.apply(operation, 'change-undo', envelope.operations, envelope.reason),
        },
        snapshot: makeSnapshot(revision, stage, options.description),
      }
    }
    throw new Error(`Unexpected command: ${JSON.stringify(envelope.operations)}`)
  })
}

/**
 * REAL CommandService + MemoryStore for journeys that create/delete tasks and
 * undo them: the inverse plan (including removing a created task) is the server's.
 */
function installRealServer(tasks: Task[] = []) {
  const store = new MemoryStore(tasks)
  const service = new CommandService(store)
  getSnapshotMock.mockImplementation(async () => store.read())
  getChangeSetsMock.mockImplementation(async () => store.listChangeSets())
  getUndoStateMock.mockImplementation(async () => service.undoState())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope): Promise<CommandResponse> => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
  return store
}

async function renderCard() {
  window.history.replaceState(null, '', '/?selected=task-1&inspector=1')
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole('complementary', { name: '任务检查器：撤销目标' })
  return user
}

/** One successful card-originated mutation whose changeSetId is `change-stage`. */
async function advanceStage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^推进阶段：/ }))
  await waitFor(() => expect(executeCommandMock).toHaveBeenCalled())
}

function ctrlZ(target: HTMLElement | Document = document.body) {
  fireEvent.keyDown(target, { key: 'z', ctrlKey: true, bubbles: true })
}

// Probes appended outside React's render root are removed in afterEach even
// after a failing assertion, so a leaked editable node can never poison later tests.
const insertedNodes: HTMLElement[] = []
function appendProbe(element: HTMLElement): HTMLElement {
  document.body.appendChild(element)
  insertedNodes.push(element)
  return element
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
  getUndoStateMock.mockReset()
  // The 执行 → 待验收 advance asks ONE owner-gate confirm; accept it so the
  // card-originated command really commits through the shared submit channel.
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  installServer()
})

afterEach(() => {
  for (const node of insertedNodes) node.remove()
  insertedNodes.length = 0
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

const editableTargets: Array<[string, () => HTMLElement]> = [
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
  ['[role=textbox]', () => {
    const element = document.createElement('div')
    element.setAttribute('role', 'textbox')
    element.tabIndex = 0
    return element
  }],
]

describe('inline undo strip and Ctrl+Z on the card', () => {
  it('shows an aria-live strip carrying 撤销 (Ctrl+Z) after a successful card command and submits ONLY changeset.undo', async () => {
    const user = await renderCard()
    await advanceStage(user)

    const stripButton = await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })
    const strip = stripButton.closest('.task-card-undo-strip')
    expect(strip).toHaveAttribute('aria-live', 'polite')
    expect(strip).toHaveTextContent('撤销')
    expect(strip).toHaveTextContent('Ctrl+Z')
    // 悬浮：撤销条在卡片的浮层里；浮层接在头部之后（撤销条原来的位置），夹在中间的已经不是撤销条本身
    const card = screen.getByRole('complementary', { name: '任务检查器：撤销目标' })
    expect(strip!.closest('.task-card-undo-float')).not.toBeNull()
    expect(card.querySelector('.task-card-hero')!.nextElementSibling).toHaveClass('task-card-undo-float')
    expect(card.querySelector('.task-card-hero')!.nextElementSibling).not.toBe(strip)

    await user.click(stripButton)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    const envelope = executeCommandMock.mock.calls[1][0]
    expect(envelope.operations).toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
    expect(envelope.operations).toHaveLength(1)
    expect(await screen.findByText(/已撤销/)).toBeInTheDocument()
  })

  it('keeps the strip and the result notice in one floating layer', async () => {
    const user = await renderCard()
    await advanceStage(user)
    const card = screen.getByRole('complementary', { name: '任务检查器：撤销目标' })
    const float = card.querySelector('.task-card-undo-float')
    expect(float).not.toBeNull()
    expect(float!.querySelector('.task-card-undo-strip')).not.toBeNull()
    // 浮层接在头部之后，但不在文档流里占位置。
    expect(card.querySelector('.task-card-hero')!.nextElementSibling).toBe(float)
    expect(float).not.toHaveClass('has-notice')

    ctrlZ(document.body)
    const notice = await screen.findByText(/已撤销/)
    expect(notice.closest('.task-card-undo-float')).toBe(float)
  })

  it('marks the floating layer while an undo failure notice shares it with the strip', async () => {
    installServer({ undoConflicts: true })
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    expect(await screen.findByRole('alert')).toHaveTextContent(/无法撤销/)
    const card = screen.getByRole('complementary', { name: '任务检查器：撤销目标' })
    const float = card.querySelector('.task-card-undo-float')
    expect(float).toHaveClass('has-notice')
    expect(float!.querySelector('.task-card-undo-strip')).not.toBeNull()
    expect(float!.querySelector('.task-card-undo-notice')).not.toBeNull()
  })

  it('Ctrl+Z outside editable controls undoes, but inside input/textarea never reaches the app', async () => {
    const user = await renderCard()
    await advanceStage(user)
    await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })

    const search = document.querySelector<HTMLInputElement>('.workspace-search input[type="search"]')!
    search.focus()
    ctrlZ(search)
    const textarea = appendProbe(document.createElement('textarea'))
    textarea.focus()
    ctrlZ(textarea)
    expect(executeCommandMock).toHaveBeenCalledTimes(1)

    // A button is NOT an editable control: the shortcut must still work there.
    const chip = screen.getByRole('button', { name: /^完成任务：|^推进阶段：/ })
    chip.focus()
    ctrlZ(chip)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
  })

  it.each(editableTargets)('Ctrl+Z inside %s never reaches the app', async (_label, createTarget) => {
    const user = await renderCard()
    await advanceStage(user)
    const target = appendProbe(createTarget())
    target.focus()
    ctrlZ(target)
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+Z and / reach the app while the read-only description display has focus', async () => {
    installServer({ description: '只读的多行描述\n第二行' })
    const user = await renderCard()
    await advanceStage(user)
    await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })
    const display = document.querySelector<HTMLElement>('.task-card-desc')!
    expect(display).toHaveAttribute('role', 'textbox')
    expect(display).toHaveAttribute('aria-readonly', 'true')
    display.focus()

    // A single-key shortcut resolves to focus-search rather than dying on the textbox.
    fireEvent.keyDown(display, { key: '/', bubbles: true })
    expect(document.querySelector<HTMLInputElement>('.workspace-search input[type="search"]')).toHaveFocus()
    expect(executeCommandMock).toHaveBeenCalledTimes(1)

    display.focus()
    ctrlZ(display)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
  })

  it('clears lastUndoable after a successful undo: a second Ctrl+Z submits nothing', async () => {
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/已撤销/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).not.toBeInTheDocument()

    ctrlZ(document.body)
    ctrlZ(document.body)
    expect(executeCommandMock).toHaveBeenCalledTimes(2)
  })

  it('removes the strip after a successful undo even when an older step becomes the undo target', async () => {
    const user = await renderCard()
    // One auto-saved edit first, so the stage undo below reveals an older step.
    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    await user.type(screen.getByLabelText('卡片标题'), '改')
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(1))
    await advanceStage(user)

    const stripButton = await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })
    await user.click(stripButton)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    expect(executeCommandMock.mock.calls[2][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
    expect(await screen.findByText(/已撤销/)).toBeInTheDocument()
    // The older step is reachable by Ctrl+Z, but it is not offered as a fresh strip.
    expect(screen.queryByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).not.toBeInTheDocument()

    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(4))
    expect(executeCommandMock.mock.calls[3][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-older', fromStack: 'undo' }])
  })

  it('surfaces an honest conflict notice and keeps the undo target for a later retry', async () => {
    installServer({ undoConflicts: true })
    const user = await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)

    expect(await screen.findByRole('alert')).toHaveTextContent(/无法撤销/)
    // BEHAVIOR PIN: the text is the pre-existing generic message, not a server diagnosis.
    expect(screen.getByRole('alert')).toHaveTextContent(UNDO_CONFLICT_MESSAGE)
    expect(screen.getByRole('alert')).not.toHaveTextContent(SERVER_DIAGNOSIS)
    expect(screen.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).toBeInTheDocument()
    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()

    // State was not cleared: the same sole undo operation is retried.
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    expect(executeCommandMock.mock.calls[2][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
  })

  it('auto-dismisses the success notice after ~10s while the card stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    // Flush the effect that schedules the auto-dismiss timer before advancing.
    await act(async () => {})
    await act(async () => { vi.advanceTimersByTime(10_001) })
    expect(screen.queryByText('已撤销 · 重做 (Ctrl+Y)')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '任务检查器：撤销目标' })).toBeInTheDocument()
  })

  it('keeps an error notice until acknowledged or a later successful command', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    installServer({ undoConflicts: true })
    await renderCard()
    await advanceStage(user)
    ctrlZ(document.body)
    expect(await screen.findByRole('alert')).toHaveTextContent(/无法撤销/)
    await act(async () => { vi.advanceTimersByTime(10_001) })
    expect(screen.getByRole('alert')).toHaveTextContent(/无法撤销/)
    expect(document.querySelector('.task-card-undo-strip')).not.toBeNull()
  })

  it('announces an undo error as role="alert" in the workspace notice when the card is closed', async () => {
    installServer({ undoConflicts: true })
    const user = await renderCard()
    await advanceStage(user)
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '任务检查器：撤销目标' })).toBeNull())
    ctrlZ(document.body)
    const notice = await screen.findByText(/无法撤销/)
    const feedback = notice.closest('.undo-feedback')
    expect(feedback).not.toBeNull()
    expect(feedback).toHaveAttribute('role', 'alert')
    expect(feedback).toHaveClass('is-error')
    // 悬浮：工作区的撤销提示是窗口级浮层，不占列表的位置。
    expect(feedback).toHaveClass('undo-toast')
  })
})

describe('修改历史 discoverability and per-entry undo', () => {
  it('shows the static shortcut hint alongside the unchanged per-entry undo', async () => {
    const user = await renderCard()
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    expect(await screen.findByText('Ctrl+Z 撤销上一步 · Ctrl+Y 重做')).toBeInTheDocument()
    const undo = await screen.findByRole('button', { name: '撤销此变更' })
    await user.click(undo)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledWith({
      expectedRevision: 1,
      reason: undefined,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-history' }],
    }))
    // Wait for the post-command snapshot refresh so any status render has landed.
    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()
    // PIN: a history per-entry undo is NOT "已撤销 · 重做 (Ctrl+Y)" and adds no status line.
    expect(screen.queryByText('已撤销 · 重做 (Ctrl+Y)')).not.toBeInTheDocument()
    expect(document.querySelector('.task-card-undo-notice')).toBeNull()
    expect(document.querySelector('.undo-feedback')).toBeNull()
    // The hint is a static line, not a new interactive component.
    expect(screen.getByText('Ctrl+Z 撤销上一步 · Ctrl+Y 重做').closest('button')).toBeNull()
  })
})

describe('final fix wave: mount scope, stale notices and focus', () => {
  it('keeps the strip to the card that committed; a card mounted after the target was set shows no strip', async () => {
    const user = await renderCard()
    await advanceStage(user)
    // The SAME card whose own command just committed still offers the strip.
    expect(await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '任务检查器：撤销目标' })).toBeNull())
    await user.click(screen.getByRole('article', { name: '简洁项：撤销目标' }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：撤销目标' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).not.toBeInTheDocument()
    expect(document.querySelector('.task-card-undo-strip')).toBeNull()

    // The Ctrl+Z target itself stays session-global per ruling.
    ctrlZ(document.body)
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0].operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: 'change-stage', fromStack: 'undo' }])
  })

  it('clears the stale deletion notice when the session undo succeeds', async () => {
    installRealServer([makeTask({ id: 'task-1', title: '撤销目标', templateId: 'simple', stageId: 'work' })])
    window.history.replaceState(null, '', '/?selected=task-1&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    const inspector = await screen.findByRole('complementary', { name: '任务检查器：撤销目标' })
    openCardMenu()
    await user.click(within(inspector).getByRole('button', { name: '永久删除任务' }))
    await user.click(screen.getByRole('button', { name: '继续' }))
    await user.type(screen.getByLabelText('确认文字'), '永久删除')
    await user.click(screen.getByRole('button', { name: '永久删除' }))
    expect(await screen.findByText(/已永久删除 1 项任务/)).toBeInTheDocument()

    ctrlZ(document.body)
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/已永久删除 1 项任务/)).not.toBeInTheDocument(), { timeout: 5_000 })
  })

  it('undoing a creation closes the dead card, clears the stale selected URL and the creation notice', async () => {
    installRealServer()
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await user.click(screen.getByRole('button', { name: /^新建任务$/ }))
    // MIGRATED: 新建任务 opens the template picker first.
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await user.type(screen.getByLabelText('要做什么？'), '临时新建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：临时新建' })).toBeInTheDocument()
    const creationNotice = '已创建“临时新建”，已在任务工作台中定位'
    expect(await screen.findByText(creationNotice)).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).not.toBeNull()

    ctrlZ(document.body)
    await waitFor(() => expect(screen.queryByText('已撤销 · 重做 (Ctrl+Y)')).not.toBeNull(), { timeout: 5_000 })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: /任务检查器/ })).toBeNull(), { timeout: 5_000 })
    expect(screen.queryByRole('heading', { name: '未找到所选任务' })).not.toBeInTheDocument()
    expect(document.querySelector('.task-card-undo-strip')).toBeNull()
    await waitFor(() => expect(screen.queryByText(creationNotice)).not.toBeInTheDocument(), { timeout: 5_000 })
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: null, inspector: false })
  })

  it('pauses the strip timer while it holds focus and restores card focus after a successful undo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderCard()
    await advanceStage(user)
    const stripButton = await screen.findByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })
    stripButton.focus()
    await act(async () => { vi.advanceTimersByTime(10_001) })
    expect(screen.queryByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).toBeInTheDocument()

    // Focus leaves the strip: the ~10s window resumes.
    screen.getByRole('button', { name: '关闭任务检查器' }).focus()
    await act(async () => { vi.advanceTimersByTime(10_001) })
    expect(screen.queryByRole('button', { name: /撤销 \(Ctrl\+Z\)/ })).not.toBeInTheDocument()

    ctrlZ(document.body)
    expect(await screen.findByText('已撤销 · 重做 (Ctrl+Y)')).toBeInTheDocument()
    // A stable card control (chip, close button or the card itself), never body.
    const stable = document.activeElement
    expect(stable).not.toBe(document.body)
    expect(stable?.matches('button, .task-inspector')).toBe(true)
    expect(screen.getByRole('complementary', { name: '任务检查器：撤销目标' }).contains(stable)).toBe(true)
  })
})
