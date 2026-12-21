// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import { CommandService } from '../src/server/command-service'
import { HUMAN_ACTOR, type Task } from '../src/shared/model'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'
import { MemoryStore } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

function installRealServer(tasks: Task[] = []) {
  const store = new MemoryStore(tasks)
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
    expect(cardFor('简单流程')).toHaveTextContent('进行中')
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

    // A throwing READ is just as harmless: the picker falls back to 开发流程.
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
    await user.click(screen.getByRole('button', { name: '取消' }))
    await openPicker(user)
    expect(screen.getByRole('radio', { name: '开发流程' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('dialog', { name: '新建任务' })).toBeInTheDocument()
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

  it('Escape with an inspector open cancels ONLY the modal picker', async () => {
    installRealServer([makeTask({ id: 'card-task', title: '卡片任务' })])
    window.history.replaceState(null, '', '/?selected=card-task&inspector=1')
    const user = userEvent.setup()
    const view = render(<App />)
    const card = await screen.findByRole('complementary', { name: '任务检查器：卡片任务' })

    // A deliberate create click that does not reach the card's document
    // click-away guard (same idiom as the dirty-card creation pin): the clean
    // card must still be open when the modal picker receives Escape.
    const stop = (event: Event) => {
      event.stopPropagation()
      view.container.removeEventListener('click', stop)
    }
    view.container.addEventListener('click', stop)
    await user.click(screen.getByRole('button', { name: '新建任务' }))
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    expect(card).toBeInTheDocument()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: '选择流程模板' })).not.toBeInTheDocument()
    expect(card).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '任务检查器：卡片任务' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建任务' })).toHaveFocus()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it('keeps Ctrl+Z and Ctrl+Y from reaching the workspace while the picker is open', async () => {
    const store = installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    // Establish a real session undo target through the UI.
    await openPicker(user)
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await user.type(screen.getByLabelText('要做什么？'), '可撤销任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await waitFor(() => expect(store.read().tasks).toHaveLength(1))

    executeCommandMock.mockClear()
    await openPicker(user)
    // A footer button is not an editable target, so App's capture-phase undo
    // handler would see this key unless the picker is truly modal.
    within(screen.getByRole('dialog', { name: '选择流程模板' })).getByRole('button', { name: '下一步' }).focus()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'z', ctrlKey: true, bubbles: true })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'y', ctrlKey: true, bubbles: true })
    expect(executeCommandMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))

    // Establish a real redo target, then verify Ctrl+Y is also inert.
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, bubbles: true })
    await waitFor(() => expect(store.read().tasks).toHaveLength(0))
    executeCommandMock.mockClear()
    await openPicker(user)
    within(screen.getByRole('dialog', { name: '选择流程模板' })).getByRole('button', { name: '下一步' }).focus()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'y', ctrlKey: true, bubbles: true })
    expect(executeCommandMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
  })

  it('blocks workspace shortcuts when focus is on a picker footer button', async () => {
    installRealServer([
      makeTask({ id: 'row-a', title: '任务 A' }),
      makeTask({ id: 'row-b', title: '任务 B' }),
    ])
    window.history.replaceState(null, '', '/?view=workspace')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 2 项任务')

    await openPicker(user)
    const dialog = screen.getByRole('dialog', { name: '选择流程模板' })
    within(dialog).getByRole('button', { name: '取消' }).focus()

    for (const key of ['j', '1', '/']) {
      await user.keyboard(key)
      expect(dialog).toContainElement(document.activeElement as HTMLElement)
    }
    expect(parseWorkspaceUrl(window.location.href).view).toBe('workspace')
    expect(new URL(window.location.href).searchParams.get('q')).toBeNull()
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
  })

  it('traps Tab around the actually tabbable radio and the footer buttons', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await openPicker(user)
    const dialog = screen.getByRole('dialog', { name: '选择流程模板' })
    const simple = screen.getByRole('radio', { name: '简单流程' })
    const next = within(dialog).getByRole('button', { name: '下一步' })
    await user.click(simple)
    expect(simple).toBeChecked()

    simple.focus()
    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(next).toHaveFocus()

    next.focus()
    await user.tab()
    expect(simple).toHaveFocus()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('cancels only on a real backdrop click whose press started on the backdrop', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    await openPicker(user)
    const backdrop = document.querySelector<HTMLElement>('.template-picker-backdrop')
    if (!backdrop) throw new Error('Missing picker backdrop')

    // A press alone must not remove the backdrop (that leaks the click underneath).
    fireEvent.mouseDown(backdrop)
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    fireEvent.click(backdrop)
    expect(screen.queryByRole('dialog', { name: '选择流程模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建任务' })).toHaveFocus()
    expect(executeCommandMock).not.toHaveBeenCalled()

    // A press that started inside the dialog and is released over the backdrop is not a cancel.
    await openPicker(user)
    const dialog = screen.getByRole('dialog', { name: '选择流程模板' })
    fireEvent.mouseDown(within(dialog).getByRole('heading', { name: '选择流程模板' }))
    const nextBackdrop = document.querySelector<HTMLElement>('.template-picker-backdrop')
    if (!nextBackdrop) throw new Error('Missing reopened picker backdrop')
    fireEvent.click(nextBackdrop)
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
  })

  it('obscures the floating card while the picker is open', async () => {
    installRealServer([makeTask({ id: 'card-task', title: '卡片任务' })])
    window.history.replaceState(null, '', '/?selected=card-task&inspector=1')
    const user = userEvent.setup()
    const view = render(<App />)
    const card = await screen.findByRole('complementary', { name: '任务检查器：卡片任务' })
    const stop = (event: Event) => {
      event.stopPropagation()
      view.container.removeEventListener('click', stop)
    }
    view.container.addEventListener('click', stop)
    await user.click(screen.getByRole('button', { name: '新建任务' }))
    expect(screen.getByRole('dialog', { name: '选择流程模板' })).toBeInTheDocument()
    expect(card).toHaveAttribute('inert')
    expect(card).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog', { name: '选择流程模板' })).not.toBeInTheDocument()
    expect(card).not.toHaveAttribute('inert')
    expect(card).toBeInTheDocument()
  })

  it('keeps Escape working when focus falls to the dialog header', async () => {
    installRealServer()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    const trigger = screen.getByRole('button', { name: '新建任务' })
    await openPicker(user)
    const dialog = screen.getByRole('dialog', { name: '选择流程模板' })
    expect(dialog).toHaveAttribute('tabindex', '-1')
    await user.click(within(dialog).getByRole('heading', { name: '选择流程模板' }))
    expect(document.activeElement).toBe(dialog)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '选择流程模板' })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
})
