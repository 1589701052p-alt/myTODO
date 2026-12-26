// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandService } from '../src/server/command-service'
import type { CommandEnvelope } from '../src/shared/commands'
import { HUMAN_ACTOR } from '../src/shared/model'
import App from '../src/web/App'
import {
  ApiError,
  executeCommand,
  getChangeSets,
  getSnapshot,
  getUndoState,
  type CommandResponse,
} from '../src/web/api'
import { expandCardSection } from './card-actions'
import { makeTask } from './factories'
import { MemoryStore } from './harness'
import { pickTask, queryTaskTrigger, taskTrigger } from './task-menu-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), getChangeSets: vi.fn(), executeCommand: vi.fn(), getUndoState: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const getChangeSetsMock = vi.mocked(getChangeSets)
const executeCommandMock = vi.mocked(executeCommand)
const getUndoStateMock = vi.mocked(getUndoState)

let store: MemoryStore
let service: CommandService

/** Four root tasks; a and c already share a 关联 relation. */
function seed(): void {
  store = new MemoryStore([
    makeTask({ id: 'a', title: '任务 A' }),
    makeTask({ id: 'b', title: '任务 B' }),
    makeTask({ id: 'c', title: '任务 C' }),
    makeTask({ id: 'd', title: '任务 D' }),
  ])
  service = new CommandService(store)
  service.execute(HUMAN_ACTOR, {
    expectedRevision: store.read().revision,
    reason: '种子',
    operations: [{ type: 'dependency.add', predecessorId: 'a', successorId: 'c', kind: 'related', source: 'human-report' }],
  })
  getSnapshotMock.mockImplementation(async () => store.read())
  getChangeSetsMock.mockImplementation(async () => store.listChangeSets())
  getUndoStateMock.mockImplementation(async () => service.undoState())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope): Promise<CommandResponse> => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
  getUndoStateMock.mockReset()
  seed()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const node = (id: string) => document.querySelector(`[data-graph-node="${id}"]`)!
const graph = () => document.querySelector('.dependency-graph')!
/** The card's relation row; the workspace list shows a link of the same name. */
const relationRow = (name: string) =>
  within(screen.getByRole('complementary', { name: '任务检查器：任务 A' })).queryByRole('button', { name })

async function openAddRelation(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTitle('任务 A'))
  await screen.findByRole('complementary', { name: '任务检查器：任务 A' })
  expandCardSection('关系')
  await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
}

describe('creating a relation by clicking a task in the graph', () => {
  it('links a task by clicking it in the graph, keeps the menu working, and ignores ineligible tasks', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：1，共 4 项任务')
    await openAddRelation(user)

    // A click on a graph task links it at once, exactly as a menu choice does.
    fireEvent.click(node('b'))
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledWith(expect.objectContaining({
      reason: '添加任务关系',
      operations: [{
        type: 'dependency.add', predecessorId: 'b', successorId: 'a',
        kind: 'finish-to-start', role: 'manual', source: 'human-report',
      }],
    })))
    expect(relationRow('依赖于：任务 B')).not.toBeNull()
    expect(queryTaskTrigger('选择任务')).toBeNull()
    // The graph leaves pick mode once the closed form's cleanup has run.
    await waitFor(() => expect(graph()).not.toHaveClass('is-picking'))

    // Removing the link, looking at another card and coming back, then opening the
    // form again does not link it once more.
    await user.click(screen.getByRole('button', { name: '移除关系：依赖于任务 B' }))
    await waitFor(() => expect(relationRow('依赖于：任务 B')).toBeNull())
    await user.click(screen.getByTitle('任务 B'))
    await screen.findByRole('complementary', { name: '任务检查器：任务 B' })
    await user.click(screen.getByTitle('任务 A'))
    await screen.findByRole('complementary', { name: '任务检查器：任务 A' })
    expandCardSection('关系')
    await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
    expect(taskTrigger('选择任务')).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(2)

    // The multi-level menu still works.
    await pickTask(user, '选择任务', 'd')
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledWith(expect.objectContaining({
      reason: '添加任务关系',
      operations: [{
        type: 'dependency.add', predecessorId: 'd', successorId: 'a',
        kind: 'finish-to-start', role: 'manual', source: 'human-report',
      }],
    })))
    expect(relationRow('依赖于：任务 D')).not.toBeNull()
    expect(executeCommandMock).toHaveBeenCalledTimes(3)

    // An already related task and the task itself are not links.
    await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
    fireEvent.click(node('c'))
    fireEvent.click(node('a'))
    expect(executeCommandMock).toHaveBeenCalledTimes(3)
    expect(taskTrigger('选择任务')).toBeInTheDocument()

    // Escape leaves the form; an ordinary click on a task opens its card instead.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('complementary', { name: /任务检查器/ })).toBeNull())
    expect(graph()).not.toHaveClass('is-picking')
    fireEvent.click(node('b'))
    expect(await screen.findByRole('complementary', { name: '任务检查器：任务 B' })).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the form open and keeps picking when the server refuses the link', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：1，共 4 项任务')
    await openAddRelation(user)
    executeCommandMock.mockRejectedValueOnce(new ApiError('服务器拒绝', 400))

    fireEvent.click(node('b'))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(taskTrigger('选择任务')).toBeInTheDocument()
    expect(graph()).toHaveClass('is-picking')
  })
})
