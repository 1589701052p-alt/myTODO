// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import { CommandService } from '../src/server/command-service'
import { HUMAN_ACTOR } from '../src/shared/model'
import { MemoryStore } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

function installRealServer() {
  const store = new MemoryStore([])
  const service = new CommandService(store)
  getSnapshotMock.mockImplementation(async () => store.read())
  executeCommandMock.mockImplementation(async (envelope) => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
  return store
}

function openPicker(user: ReturnType<typeof userEvent.setup>) {
  return user.click(screen.getByRole('button', { name: '新建任务' }))
}

function cardFor(name: string): HTMLElement {
  const card = screen.getByRole('radio', { name }).closest('label')
  if (!card) throw new Error(`Missing template card for ${name}`)
  return card as HTMLElement
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset().mockResolvedValue([])
  window.sessionStorage.clear()
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('create template picker', () => {
  it('opens a template picker from 新建任务 and no longer offers a 更多 menu', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await openPicker(user)

    const dialog = screen.getByRole('dialog', { name: '选择流程模板' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.queryByRole('button', { name: '更多：选择新建任务类型' })).not.toBeInTheDocument()
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2)
    expect(screen.getByRole('radio', { name: '开发流程' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '简单流程' })).toBeInTheDocument()
    expect(cardFor('开发流程')).toHaveTextContent('9 个阶段')
    expect(cardFor('开发流程')).toHaveTextContent('明确目标与拆分')
    expect(cardFor('开发流程')).toHaveTextContent('待验收')
    expect(cardFor('简单流程')).toHaveTextContent('2 个阶段')
    expect(cardFor('简单流程')).toHaveTextContent('执行')
    expect(cardFor('简单流程')).toHaveTextContent('待验收')
    expect(within(dialog).getByRole('button', { name: '下一步' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeInTheDocument()
  })

  it('picks a template and opens the matching create dialog', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await openPicker(user)
    await user.click(screen.getByRole('radio', { name: '开发流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('dialog', { name: '新建开发任务' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '选择流程模板' })).not.toBeInTheDocument()

    // Cancelling the create dialog returns to the workspace, never back to the picker.
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await openPicker(user)
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('dialog', { name: '新建任务' })).toBeInTheDocument()
  })

  it('cancels with 取消 or Escape without creating and returns focus', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    const trigger = screen.getByRole('button', { name: '新建任务' })

    await openPicker(user)
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '新建任务' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    await openPicker(user)
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '新建任务' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it('preselects 开发流程 first and remembers the last pick', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await openPicker(user)
    expect(screen.getByRole('radio', { name: '开发流程' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('dialog', { name: '新建任务' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))

    await openPicker(user)
    expect(screen.getByRole('radio', { name: '简单流程' })).toBeChecked()
    await user.keyboard('{Escape}')

    // A browser that refuses storage must not block the picker.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked') })
    await openPicker(user)
    expect(screen.getByRole('radio', { name: '简单流程' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '开发流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('dialog', { name: '新建开发任务' })).toBeInTheDocument()
  })

  it('supports keyboard selection', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await openPicker(user)
    const development = screen.getByRole('radio', { name: '开发流程' })
    const simple = screen.getByRole('radio', { name: '简单流程' })
    expect(development).toBeChecked()
    development.focus()

    await user.keyboard('{ArrowDown}')
    expect(simple).toBeChecked()
    expect(development).not.toBeChecked()
    await user.keyboard('{ArrowUp}')
    expect(development).toBeChecked()
    expect(simple).not.toBeChecked()

    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: '新建开发任务' })).toBeInTheDocument()
  })
})
