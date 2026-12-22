// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandService } from '../src/server/command-service'
import type { CommandEnvelope } from '../src/shared/commands'
import { HUMAN_ACTOR } from '../src/shared/model'
import App from '../src/web/App'
import {
  executeCommand,
  getChangeSets,
  getSnapshot,
  getUndoState,
  type CommandResponse,
} from '../src/web/api'
import { MemoryStore } from './harness'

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

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
  getUndoStateMock.mockReset()
  store = new MemoryStore()
  service = new CommandService(store)
  getSnapshotMock.mockImplementation(async () => store.read())
  getChangeSetsMock.mockImplementation(async () => store.listChangeSets())
  getUndoStateMock.mockImplementation(async () => service.undoState())
  executeCommandMock.mockImplementation(async (envelope: CommandEnvelope): Promise<CommandResponse> => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
  // jsdom has no layout: the graph's reveal needs a viewport with a real size.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 900, height: 560, x: 0, y: 0, top: 0, right: 900, bottom: 560, left: 0, toJSON: () => ({}),
  } as DOMRect)
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('a task created later in the same session', () => {
  it('is revealed in the graph and can be hidden once it is completed', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    const create = async (title: string): Promise<string> => {
      await user.click(screen.getByRole('button', { name: /^新建任务$/ }))
      await user.click(screen.getByRole('radio', { name: '简单流程' }))
      await user.click(screen.getByRole('button', { name: '下一步' }))
      await user.type(screen.getByLabelText('要做什么？'), title)
      await user.click(screen.getByRole('button', { name: '创建并查看' }))
      expect(await screen.findByRole('complementary', { name: `任务检查器：${title}` })).toBeInTheDocument()
      const root = store.read().tasks.find((task) => task.title === title)
      if (!root) throw new Error(`Missing created task: ${title}`)
      await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
      return root.id
    }

    const first = await create('第一次创建')
    const second = await create('第二次创建')

    // The second creation is revealed in the graph just like the first.
    const canvas = document.querySelector('svg.dependency-graph-canvas')
    await waitFor(() => expect(canvas).toHaveAttribute('data-revealed-task', second))

    // Completed outside the UI: the app picks the change up on the next sync.
    service.execute(HUMAN_ACTOR, {
      expectedRevision: store.read().revision,
      reason: '完成',
      operations: [
        { type: 'task.stage.change', taskId: second, stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
        { type: 'task.complete', taskId: second },
      ],
    })
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(document.querySelector(`[data-graph-hide="${second}"]`)).not.toBeNull())

    // Its own 隐 button hides it, and keeps it hidden.
    fireEvent.click(document.querySelector(`[data-graph-hide="${second}"]`)!)
    await waitFor(() => expect(document.querySelector(`[data-graph-target="${second}"]`)).toBeNull())

    // The master switch stays on and hides it too.
    const master = screen.getByRole('switch', { name: '隐藏已完成' })
    fireEvent.click(master)
    await waitFor(() => expect(master).toHaveAttribute('aria-checked', 'true'))
    expect(document.querySelector(`[data-graph-target="${second}"]`)).toBeNull()
    expect(document.querySelector(`[data-graph-target="${first}"]`)).not.toBeNull()
  })
})
