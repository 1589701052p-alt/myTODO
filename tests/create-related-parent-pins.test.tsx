// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import { CommandService } from '../src/server/command-service'
import type { CommandEnvelope, Operation } from '../src/shared/commands'
import { HUMAN_ACTOR, type Task } from '../src/shared/model'
import { expandCardSection } from './card-actions'
import { makeTask } from './factories'
import { MemoryStore } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

const PARENT_ID = 'parent-p'
const CHILD_ID = 'child-c'
const ROOT_ID = 'root-r'
const PARENT_NAME = '上级 P'
const CHILD_NAME = '子任务 C'
const ROOT_NAME = '根任务 R'

const hierarchy: Task[] = [
  makeTask({ id: PARENT_ID, title: PARENT_NAME }),
  makeTask({ id: CHILD_ID, parentId: PARENT_ID, title: CHILD_NAME }),
  makeTask({ id: ROOT_ID, title: ROOT_NAME }),
]

type User = ReturnType<typeof userEvent.setup>

/** Real App + real CommandService/MemoryStore; only the HTTP layer is stubbed. */
function installApp() {
  const store = new MemoryStore(hierarchy)
  const service = new CommandService(store)
  getSnapshotMock.mockImplementation(async () => store.read())
  getChangeSetsMock.mockImplementation(async () => store.listChangeSets())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope) => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
  return store
}

async function renderAppCard(sourceId: string, name: string): Promise<User> {
  window.history.replaceState(null, '', `/?selected=${sourceId}&inspector=1`)
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole('complementary', { name: `任务检查器：${name}` })
  return user
}

/** Opens a relation-creation dialog from the REAL card's 关系 section. */
async function openRelatedDialog(user: User, name: string, buttonName: string) {
  const inspector = screen.getByRole('complementary', { name: `任务检查器：${name}` })
  // The card's mount effect can reset open sections once; retry the real toggle
  // until the lazy 关系 body is genuinely expanded instead of clicking a ghost.
  await waitFor(() => {
    expandCardSection('关系')
    expect(within(inspector).getByRole('button', { name: buttonName })).toBeInTheDocument()
  })
  await user.click(within(inspector).getByRole('button', { name: buttonName }))
  return screen.findByRole('dialog', { name: '新建任务' })
}

async function submitTitle(user: User, title: string) {
  await user.type(screen.getByLabelText('要做什么？'), title)
  await user.click(screen.getByRole('button', { name: '创建并查看' }))
  await waitFor(() => expect(executeCommandMock).toHaveBeenCalled())
}

function submittedOperations(title: string): Operation[] {
  const call = executeCommandMock.mock.calls.findLast(([envelope]) =>
    envelope.operations.some((operation) => operation.type === 'task.create' && operation.input.title === title))
  if (!call) throw new Error(`Missing submitted create operations for ${title}`)
  return call[0].operations
}

function createdId(operations: Operation[], title: string): string {
  const create = operations.find((operation) => operation.type === 'task.create' && operation.input.title === title)
  if (!create || create.type !== 'task.create') throw new Error(`Missing task.create for ${title}`)
  const id = create.input.id
  if (!id) throw new Error(`Missing task.create id for ${title}`)
  return id
}

function expectCreateUnderParent(operations: Operation[], parentId: string | null) {
  expect(operations).toContainEqual(expect.objectContaining({
    type: 'task.create', input: expect.objectContaining({ parentId }),
  }))
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('related-task parent defaults in the real App', () => {
  it('新建前置任务 on a child preselects the same parent', async () => {
    installApp()
    const user = await renderAppCard(CHILD_ID, CHILD_NAME)
    await openRelatedDialog(user, CHILD_NAME, '新建前置任务')

    expect(screen.getByLabelText('属于某个上级任务')).toHaveValue(PARENT_ID)
    expect(screen.getByRole('list', { name: '另一任务依赖于该任务已选任务' })).toHaveTextContent(CHILD_NAME)
  })

  it('creates the predecessor under the same parent with the dependency', async () => {
    installApp()
    const user = await renderAppCard(CHILD_ID, CHILD_NAME)
    await openRelatedDialog(user, CHILD_NAME, '新建前置任务')
    await submitTitle(user, '新前置')

    const operations = submittedOperations('新前置')
    const newTaskId = createdId(operations, '新前置')
    expectCreateUnderParent(operations, PARENT_ID)
    expect(operations).toContainEqual({
      type: 'dependency.add', predecessorId: newTaskId, successorId: CHILD_ID,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    })
  })

  it('新建后续任务 preselects the same parent and depends on the source', async () => {
    installApp()
    const user = await renderAppCard(CHILD_ID, CHILD_NAME)
    await openRelatedDialog(user, CHILD_NAME, '新建后续任务')
    expect(screen.getByLabelText('属于某个上级任务')).toHaveValue(PARENT_ID)
    expect(screen.getByRole('list', { name: '该任务依赖于已选任务' })).toHaveTextContent(CHILD_NAME)
    await submitTitle(user, '新后续')

    const operations = submittedOperations('新后续')
    const newTaskId = createdId(operations, '新后续')
    expectCreateUnderParent(operations, PARENT_ID)
    expect(operations).toContainEqual({
      type: 'dependency.add', predecessorId: CHILD_ID, successorId: newTaskId,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    })
  })

  it('新建关联任务 and a root source keep no parent', async () => {
    installApp()
    const rootUser = await renderAppCard(ROOT_ID, ROOT_NAME)
    for (const button of ['新建前置任务', '新建后续任务', '新建关联任务']) {
      await openRelatedDialog(rootUser, ROOT_NAME, button)
      expect(screen.getByLabelText('属于某个上级任务')).toHaveValue('')
      await rootUser.click(screen.getByRole('button', { name: '取消' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    }

    // A related task stays unrelated to the hierarchy even for a child source.
    cleanup()
    const childUser = await renderAppCard(CHILD_ID, CHILD_NAME)
    await openRelatedDialog(childUser, CHILD_NAME, '新建关联任务')
    expect(screen.getByLabelText('属于某个上级任务')).toHaveValue('')
    expect(screen.getByRole('list', { name: '关联任务已选任务' })).toHaveTextContent(CHILD_NAME)
  })

  it('the parent stays editable in the dialog', async () => {
    installApp()
    const user = await renderAppCard(CHILD_ID, CHILD_NAME)
    await openRelatedDialog(user, CHILD_NAME, '新建前置任务')
    expect(screen.getByLabelText('属于某个上级任务')).toHaveValue(PARENT_ID)
    await user.selectOptions(screen.getByLabelText('属于某个上级任务'), '')
    expect(screen.getByLabelText('属于某个上级任务')).toHaveValue('')
    await submitTitle(user, '顶层前置')

    const operations = submittedOperations('顶层前置')
    const newTaskId = createdId(operations, '顶层前置')
    expectCreateUnderParent(operations, null)
    expect(operations).toContainEqual({
      type: 'dependency.add', predecessorId: newTaskId, successorId: CHILD_ID,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    })
  })
})
