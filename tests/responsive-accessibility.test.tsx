// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { makeTask } from './factories'
import { openCardMenu } from './card-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

function fixture(): WorkspaceSnapshot {
  return {
    revision: 11,
    tasks: [1, 2, 3].map((number) => makeTask({
      id: `a11y-task-${number}`,
      order: number - 1,
      title: number === 1 ? '超长执行单元标题：鉴权、审计、灰度、回滚与真实证据验收完整路径' : `可访问任务 ${number}`,
      nextAction: number === 1 ? '完成包含全部上下文的下一行动并保留截断文本访问' : `行动 ${number}`,
      blockedPeople: number === 2 ? ['检视负责人'] : [],
      waitingFor: number === 3 ? { person: '等待负责人', since: '2026-11-18', nextFollowUp: '2030-01-02', note: '保留完整跟进事实' } : null,
    })),
    dependencies: [],
    progressEntries: [],
  }
}

function media(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const value = {
    get matches() { return matches },
    media: '(max-width: 800px)',
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
  } as unknown as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn(() => value))
}

async function renderApp() {
  getSnapshotMock.mockResolvedValue(fixture())
  render(<App />)
  await screen.findByText('当前快照版本：11，共 3 项任务')
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset()
  getChangeSetsMock.mockResolvedValue([])
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('responsive accessibility and Inspector containment', () => {
  it('uses a labeled trapped mobile dialog with inert background and exact origin return', async () => {
    media(true)
    const user = userEvent.setup()
    await renderApp()
    const origin = screen.getByRole('article', { name: /简洁项：超长执行单元标题/ })
    origin.focus()
    await user.keyboard('{Enter}')

    const dialog = screen.getByRole('dialog', { name: /任务检查器：超长执行单元标题/ })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(document.querySelector('.workspace-background')).toHaveAttribute('inert')
    await user.click(within(dialog).getByRole('button', { name: '卡片更多操作' }))
    await user.click(within(dialog).getByRole('button', { name: '打开完整编辑器' }))
    const title = screen.getByLabelText('任务标题')
    title.focus()
    expect(title).toHaveFocus()
    const close = within(dialog).getByRole('button', { name: '关闭任务检查器' })
    close.focus()
    await user.keyboard('2jkx/')
    expect(window.location.search).toContain('a11y-task-1')
    expect(document.querySelector('.workspace-view-layout')).not.toBeNull()
    expect(close).toHaveFocus()

    const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter((control) => !control.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls.at(-1)!
    last.focus()
    await user.tab()
    expect(first).toHaveFocus()
    await user.tab({ shift: true })
    expect(last).toHaveFocus()

    fireEvent.keyDown(title, { key: 's', ctrlKey: true })
    expect(await screen.findByText('没有需要保存的修改')).toBeInTheDocument()
    fireEvent.keyDown(title, { key: 'Escape', isComposing: true })
    expect(dialog).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(origin).toHaveFocus())
    expect(document.querySelector('.workspace-background')).not.toHaveAttribute('inert')
  })

  it('keeps the desktop Inspector complementary without modal isolation', async () => {
    media(false)
    const user = userEvent.setup()
    await renderApp()
    const row = screen.getByRole('article', { name: /简洁项：超长执行单元标题/ })
    row.focus()
    await user.keyboard('{Enter}')

    const inspector = screen.getByRole('complementary', { name: /任务检查器：超长执行单元标题/ })
    expect(inspector).not.toHaveAttribute('aria-modal')
    expect(document.querySelector('.workspace-background')).not.toHaveAttribute('inert')
  })

  it('exposes intervention reasons in the inspector and full ellipsized text in concise rows', async () => {
    media(false)
    const user = userEvent.setup()
    await renderApp()
    const longRow = screen.getByRole('article', { name: /简洁项：超长执行单元标题/ })
    expect(longRow.querySelector('.concise-title')?.getAttribute('title')).toMatch(/完整路径$/)
    expect(longRow.querySelector('.concise-next-action')?.getAttribute('title')).toMatch(/截断文本访问$/)

    await user.click(screen.getByRole('article', { name: '简洁项：可访问任务 2' }))
    openCardMenu()
    const inspector = screen.getByRole('complementary', { name: '任务检查器：可访问任务 2' })
    expect(within(inspector).getByText(/阻塞的人或工作：检视负责人/)).toBeInTheDocument()
  })

  it('exposes waiting follow-up facts through the read-only inspector', async () => {
    media(false)
    const user = userEvent.setup()
    await renderApp()
    const waitingRow = screen.getByRole('article', { name: '简洁项：可访问任务 3' })
    await user.click(waitingRow)
    openCardMenu()

    const inspector = screen.getByRole('complementary', { name: '任务检查器：可访问任务 3' })
    const waitingFact = inspector.querySelector('.inspector-waiting-fact')!
    expect(waitingFact).toHaveTextContent(/等待 等待负责人，开始于 2026-11-18；下次跟进：2030-01-02/)
  })
})

describe('lifecycle and danger zone containment', () => {
  function renderLifecycleInspector(onRequestDelete = vi.fn(), submitCommand = vi.fn().mockResolvedValue(true)) {
    const task: Task = makeTask({ id: 'a11y-lifecycle', title: '生命周期可访问任务', lifecycle: 'active' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
    render(
      <TaskInspector
        task={task}
        snapshot={snapshot}
        activeAction={null}
        submitCommand={submitCommand}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
        onRequestDelete={onRequestDelete}
      />,
    )
    openCardMenu()
    return { task, onRequestDelete, submitCommand }
  }

  it('keeps lifecycle and danger controls inside the trapped mobile dialog', async () => {
    media(true)
    const user = userEvent.setup()
    renderLifecycleInspector()

    const dialog = screen.getByRole('dialog', { name: /任务检查器：生命周期可访问任务/ })
    expect(within(dialog).getByRole('button', { name: '归档' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '废弃' })).toBeInTheDocument()
    const danger = within(dialog).getByRole('region', { name: '危险操作' })
    const deleteEntry = within(danger).getByRole('button', { name: '永久删除任务' })

    const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
    expect(controls.at(-1)).toBe(deleteEntry)
    deleteEntry.focus()
    await user.tab()
    expect(controls[0]).toHaveFocus()
    await user.tab({ shift: true })
    expect(deleteEntry).toHaveFocus()
  })

  it('separates the danger region visually and structurally on desktop', () => {
    media(false)
    renderLifecycleInspector()

    const inspector = screen.getByRole('complementary', { name: /任务检查器：生命周期可访问任务/ })
    const lifecycle = within(inspector).getByRole('region', { name: '生命周期' })
    const danger = within(inspector).getByRole('region', { name: '危险操作' })
    expect(lifecycle).toHaveClass('inspector-lifecycle')
    expect(danger).toHaveClass('inspector-danger-zone')
    expect(lifecycle).not.toContainElement(danger)
    expect(within(danger).getByRole('button', { name: '永久删除任务' })).toHaveClass('danger-button')
    expect(document.querySelector('.inspector-lifecycle-actions')).toBeInTheDocument()
  })

  it('activates the danger entry by keyboard without submitting any command', async () => {
    media(false)
    const user = userEvent.setup()
    const { task, onRequestDelete, submitCommand } = renderLifecycleInspector()

    const deleteEntry = screen.getByRole('button', { name: '永久删除任务' })
    deleteEntry.focus()
    await user.keyboard('{Enter}')

    expect(onRequestDelete).toHaveBeenCalledWith(task.id)
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('guards mobile Escape with an unsaved discard reason and keeps the draft', async () => {
    media(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderLifecycleInspector()

    await user.click(screen.getByRole('button', { name: '废弃' }))
    const reason = screen.getByLabelText('废弃原因（可选）')
    await user.type(reason, '移动端未保存原因')
    await user.keyboard('{Escape}')

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: /任务检查器/ })).toBeInTheDocument()
    expect(reason).toHaveValue('移动端未保存原因')
  })

  it('styles the new lifecycle and danger controls for mobile targets and focus visibility', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/web/styles.css'), 'utf8')
    expect(css).toContain('.inspector-danger-zone')
    expect(css).toContain('.inspector-lifecycle-actions button')
    expect(css).toContain('.inspector-danger-zone button')
    expect(css).toContain('.task-inspector button:focus-visible')
  })
})
