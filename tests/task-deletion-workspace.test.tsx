// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { ApiError, RevisionConflictError, executeCommand, getSnapshot } from '../src/web/api'
import { CommandService } from '../src/server/command-service'
import { HUMAN_ACTOR, type WorkspaceSnapshot } from '../src/shared/model'
import type { DependencyGraphProps } from '../src/web/components/board/DependencyGraph'
import { loadPreferences, WORKSPACE_PREFERENCES_STORAGE_KEY } from '../src/web/workspace/preferences'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { useWorkspace, WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'
import { openCardMenu } from './card-actions'
import { MemoryStore } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

vi.mock('../src/web/components/board/DependencyGraph', () => ({
  DependencyGraph: ({ model, revealRequest, onEditTask }: DependencyGraphProps) => (
    <div data-testid="dependency-graph" data-reveal-task={revealRequest?.taskId ?? ''}>
      {[...model.nodes.map((node) => node.taskId), ...model.groups.map((group) => group.taskId)].map((taskId) => (
        <button key={taskId} type="button" onClick={() => onEditTask?.(taskId)}>打开任务图节点：{taskId}</button>
      ))}
    </div>
  ),
}))

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

class MemoryStorage implements Storage {
  private values = new Map<string, string>()
  get length(): number { return this.values.size }
  clear(): void { this.values.clear() }
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null }
  removeItem(key: string): void { this.values.delete(key) }
  setItem(key: string, value: string): void { this.values.set(key, value) }
}

function WorkspaceDeletionProbe({ deletedIds }: { deletedIds: readonly string[] }) {
  const workspace = useWorkspace()
  return (
    <div>
      <output data-testid="workspace-state">{JSON.stringify(workspace.state)}</output>
      <output data-testid="workspace-preferences">{JSON.stringify(workspace.preferences)}</output>
      <button type="button" onClick={() => workspace.removeDeletedTasksFromWorkspace(deletedIds)}>清理已删任务</button>
    </div>
  )
}

function readWorkspaceState() {
  return JSON.parse(screen.getByTestId('workspace-state').textContent ?? '{}') as ReturnType<typeof parseWorkspaceUrl>
}

function readWorkspacePreferences() {
  return JSON.parse(screen.getByTestId('workspace-preferences').textContent ?? '{}') as ReturnType<typeof loadPreferences>
}

function seededStorage(): MemoryStorage {
  const storage = new MemoryStorage()
  storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
    version: 1,
    focusTaskIds: ['root', 'child', 'survivor'],
    savedFilters: [{
      id: 'custom-root', name: '保留的自定义筛选', search: '保留搜索', builtIn: false,
      filter: {
        goalId: 'root', deadline: 'today', evidenceOlderThanDays: 3, missingNextAction: true,
        hasMergeRequest: true, waitingOverdue: true, includeCompleted: true,
      },
    }],
  }))
  return storage
}

function appWith(tasks: ReturnType<typeof makeTask>[]) {
  const store = new MemoryStore(tasks)
  const service = new CommandService(store)
  getSnapshotMock.mockImplementation(async () => store.read())
  executeCommandMock.mockImplementation(async (envelope) => {
    const result = service.execute(HUMAN_ACTOR, envelope)
    return { result, snapshot: store.read() }
  })
  return store
}

async function requestDeletion(user: ReturnType<typeof userEvent.setup>, taskTitle: string) {
  const inspector = await screen.findByRole('complementary', { name: `任务检查器：${taskTitle}` })
  openCardMenu()
  await user.click(within(inspector).getByRole('button', { name: '永久删除任务' }))
  return screen.getByRole('dialog', { name: '永久删除任务' })
}

async function confirmDeletion(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '继续' }))
  await user.type(screen.getByLabelText('确认文字'), '永久删除')
  await user.click(screen.getByRole('button', { name: '永久删除' }))
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('WorkspaceProvider deleted-task cleanup', () => {
  it('clears only deleted selection, action, focus and applied target-filter state', async () => {
    window.history.replaceState(null, '', '/?view=workspace&q=当前搜索&goal=root&saved=custom-root&selected=root&inspector=1&action=progress')
    const storage = seededStorage()
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={storage}><WorkspaceDeletionProbe deletedIds={['root', 'child']} /></WorkspaceProvider>)

    await user.click(screen.getByRole('button', { name: '清理已删任务' }))
    expect(readWorkspaceState()).toMatchObject({
      view: 'workspace', search: '当前搜索', selectedTask: null,
      inspector: false, activeAction: null, appliedFilterId: null,
    })
    expect(readWorkspaceState().filter).toMatchObject({ goalId: null, deadline: 'all' })
    expect(readWorkspacePreferences().focusTaskIds).toEqual(['survivor'])
    expect(readWorkspacePreferences().savedFilters.find((filter) => filter.id === 'custom-root')).toMatchObject({
      search: '保留搜索', filter: { goalId: 'root' },
    })
    expect(loadPreferences(storage).focusTaskIds).toEqual(['survivor'])
  })

  it('preserves survivor selection, inspector action and an unrelated applied target filter', async () => {
    window.history.replaceState(null, '', '/?view=workspace&goal=survivor&saved=custom-root&selected=survivor&inspector=1&action=details')
    const storage = seededStorage()
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={storage}><WorkspaceDeletionProbe deletedIds={['root', 'child']} /></WorkspaceProvider>)

    await user.click(screen.getByRole('button', { name: '清理已删任务' }))
    expect(readWorkspaceState()).toMatchObject({
      view: 'workspace', selectedTask: 'survivor', inspector: true,
      activeAction: 'details', appliedFilterId: 'custom-root',
    })
    expect(readWorkspaceState().filter.goalId).toBe('survivor')
    expect(readWorkspacePreferences().focusTaskIds).toEqual(['survivor'])
  })

  it('drops collapsed ids of deleted tasks', async () => {
    const storage = seededStorage()
    const stored = JSON.parse(storage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY) ?? '{}') as Record<string, unknown>
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      ...stored, collapsedTaskIds: ['root', 'child', 'survivor'],
    }))
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={storage}><WorkspaceDeletionProbe deletedIds={['root', 'child']} /></WorkspaceProvider>)

    await user.click(screen.getByRole('button', { name: '清理已删任务' }))
    expect(readWorkspacePreferences().collapsedTaskIds).toEqual(['survivor'])
    expect(readWorkspacePreferences().focusTaskIds).toEqual(['survivor'])
    expect(loadPreferences(storage).collapsedTaskIds).toEqual(['survivor'])
  })
})

describe('task deletion in App', () => {
  it('submits the sole exact delete command and cleans deleted workspace state while preserving survivors', async () => {
    const root = makeTask({ id: 'root', title: '待删除根任务' })
    const child = makeTask({ id: 'child', parentId: 'root', title: '待删除子任务' })
    const survivor = makeTask({ id: 'survivor', title: '幸存任务', order: 0 })
    const otherSurvivor = makeTask({ id: 'other-survivor', title: '另一幸存任务', order: 1 })
    appWith([root, child, survivor, otherSurvivor])
    const storage = seededStorage()
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App storage={storage} />)
    await screen.findByText('当前快照版本：0，共 4 项任务')
    await user.click(screen.getByText('更多筛选'))
    const goalFilter = screen.getByRole('combobox', { name: '所属目标' })
    const workflowFilter = screen.getByRole('combobox', { name: '按工作流' })
    await user.selectOptions(goalFilter, 'root')
    await user.selectOptions(workflowFilter, 'simple')
    // Ordinary filter controls dismiss the floating card; restore the URL-selected card
    // without another outside click so the deletion flow still starts from the real inspector.
    await act(async () => {
      const url = new URL(window.location.href)
      url.searchParams.set('selected', 'root')
      url.searchParams.set('inspector', '1')
      window.history.replaceState(null, '', `${url.pathname}${url.search}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    const dialog = await requestDeletion(user, '待删除根任务')
    expect(document.querySelector('.workspace-background')).toHaveAttribute('inert')
    expect(screen.getByRole('complementary', { name: '任务检查器：待删除根任务' })).toHaveAttribute('inert')
    await confirmDeletion(user)

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '永久删除任务' })).not.toBeInTheDocument())
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(executeCommandMock).toHaveBeenCalledWith({
      expectedRevision: 0,
      reason: '永久删除任务',
      operations: [{ type: 'task.delete', taskId: 'root', confirmation: '永久删除' }],
    })
    expect(screen.getByText('已永久删除 2 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步')).toBeInTheDocument()
    const workspace = parseWorkspaceUrl(window.location.href)
    expect(workspace).toMatchObject({ selectedTask: null, inspector: false, activeAction: null })
    expect(loadPreferences(storage).focusTaskIds).toEqual(['survivor'])
    expect(goalFilter).toHaveValue('')
    expect(workflowFilter).toHaveValue('simple')
    expect(screen.queryByRole('complementary', { name: /任务检查器/ })).not.toBeInTheDocument()
    expect(dialog).not.toBeInTheDocument()
    // Manual order (survivor order 0) keeps the focused survivor as the first
    // surviving row; focus no longer pulls it ahead by attention band.
    await waitFor(() => expect(screen.getByRole('article', { name: '简洁项：幸存任务' })).toHaveFocus())
    expect(document.querySelector('.workspace-background')).not.toHaveAttribute('inert')
  })

  it('dismisses the deletion notice after a successful delete', async () => {
    appWith([makeTask({ id: 'root', title: '删除后关闭提示' })])
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    await requestDeletion(user, '删除后关闭提示')
    await confirmDeletion(user)

    const notice = '已永久删除 1 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步'
    expect(await screen.findByText(notice)).toBeInTheDocument()
    const dismiss = screen.getByRole('button', { name: '关闭删除提示' })
    await user.click(dismiss)
    expect(screen.queryByText(notice)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '关闭删除提示' })).not.toBeInTheDocument()
  })

  it('blocks global workspace shortcuts while deletion is open and cancels without writes', async () => {
    appWith([makeTask({ id: 'root', title: '不可误删任务' }), makeTask({ id: 'survivor', title: '保留任务' })])
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    await requestDeletion(user, '不可误删任务')

    await user.keyboard('2jkx/')
    expect(screen.getByRole('dialog', { name: '永久删除任务' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '任务工作台', level: 2 })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(executeCommandMock).not.toHaveBeenCalled()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('root')
  })

  it('does not reopen a stale deletion dialog when a cross-window deletion is later undone', async () => {
    const root = makeTask({ id: 'root', title: '跨窗口任务', revision: 1 })
    const survivor = makeTask({ id: 'survivor', title: '幸存任务', revision: 1 })
    const initial: WorkspaceSnapshot = { revision: 1, tasks: [root, survivor], dependencies: [], progressEntries: [] }
    const externallyDeleted: WorkspaceSnapshot = { revision: 2, tasks: [survivor], dependencies: [], progressEntries: [] }
    const restored: WorkspaceSnapshot = {
      revision: 3,
      tasks: [{ ...root, revision: 3 }, { ...survivor, revision: 3 }], dependencies: [], progressEntries: [],
    }
    getSnapshotMock
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(externallyDeleted)
      .mockResolvedValueOnce(restored)
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    await requestDeletion(user, '跨窗口任务')

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(await screen.findByText('当前快照版本：2，共 1 项任务')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '永久删除任务' })).not.toBeInTheDocument()
    expect(await screen.findByText('该任务已在其他窗口被删除，删除确认已关闭')).toBeInTheDocument()

    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(await screen.findByText('当前快照版本：3，共 2 项任务')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '永久删除任务' })).not.toBeInTheDocument()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it.each([false, true])('restores the original danger trigger after revision conflict and cancel (mobile inspector: %s)', async (mobile) => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: mobile && query === '(max-width: 800px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList))
    const initial: WorkspaceSnapshot = {
      revision: 4,
      tasks: [makeTask({ id: 'root', title: '冲突焦点任务', revision: 4 }), makeTask({ id: 'survivor', title: '幸存任务', revision: 4 })],
      dependencies: [], progressEntries: [],
    }
    const refreshed: WorkspaceSnapshot = {
      ...initial, revision: 5,
      tasks: [makeTask({ id: 'root', title: '冲突焦点任务', revision: 5 }), { ...initial.tasks[1], revision: 5 }],
    }
    getSnapshotMock.mockResolvedValueOnce(initial).mockResolvedValueOnce(refreshed)
    executeCommandMock.mockRejectedValue(new RevisionConflictError(4, 5))
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    const inspector = await screen.findByRole(mobile ? 'dialog' : 'complementary', { name: '任务检查器：冲突焦点任务' })
    openCardMenu()
    const trigger = within(inspector).getByRole('button', { name: '永久删除任务' })
    await user.click(trigger)
    await confirmDeletion(user)

    await screen.findByText('当前快照版本：5，共 2 项任务')
    const dialog = screen.getByRole('dialog', { name: '永久删除任务' })
    expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))

    await waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.queryByRole('dialog', { name: '永久删除任务' })).not.toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
  })

  it('resets to review after a revision conflict and never automatically posts the deletion again', async () => {
    const initial: WorkspaceSnapshot = {
      revision: 4,
      tasks: [makeTask({ id: 'root', title: '冲突前根任务', revision: 4 }), makeTask({ id: 'survivor', title: '幸存任务', revision: 4 })],
      dependencies: [], progressEntries: [],
    }
    const refreshed: WorkspaceSnapshot = {
      ...initial,
      revision: 5,
      tasks: [makeTask({ id: 'root', title: '其他窗口更新后的根任务', revision: 5 }), initial.tasks[1]],
    }
    getSnapshotMock.mockResolvedValueOnce(initial).mockResolvedValueOnce(refreshed)
    executeCommandMock.mockRejectedValue(new RevisionConflictError(4, 5))
    window.history.replaceState(null, '', '/?view=workspace&selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    await requestDeletion(user, '冲突前根任务')
    await confirmDeletion(user)

    expect(await screen.findByText('当前快照版本：5，共 2 项任务')).toBeInTheDocument()
    expect(await within(screen.getByRole('dialog', { name: '永久删除任务' })).findByRole('alert')).toHaveTextContent('数据已被其他窗口更新，请重试')
    expect(screen.getByRole('dialog', { name: '永久删除任务' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument()
    expect(screen.queryByLabelText('确认文字')).not.toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: '将删除的任务' })).getByText('其他窗口更新后的根任务')).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '继续' }))
    expect(screen.getByLabelText('确认文字')).toHaveValue('')
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
  })

  it('preserves confirmation context and selection after a non-conflict validation failure', async () => {
    const initial: WorkspaceSnapshot = {
      revision: 2, tasks: [makeTask({ id: 'root', title: '校验失败任务', revision: 2 })], dependencies: [], progressEntries: [],
    }
    getSnapshotMock.mockResolvedValue(initial)
    executeCommandMock.mockRejectedValue(new ApiError('确认文字校验失败', 400))
    window.history.replaceState(null, '', '/?selected=root&inspector=1')
    const user = userEvent.setup()
    render(<App />)
    await requestDeletion(user, '校验失败任务')
    await confirmDeletion(user)

    expect(await within(screen.getByRole('dialog', { name: '永久删除任务' })).findByRole('alert')).toHaveTextContent('确认文字校验失败')
    expect(screen.getByLabelText('确认文字')).toHaveValue('永久删除')
    expect(screen.getByRole('button', { name: '上一步' })).toBeInTheDocument()
    expect(screen.queryByText('已永久删除 1 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步')).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('root')
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(getSnapshotMock).toHaveBeenCalledTimes(1)
  })

  it('clears a creation notice belonging to a successfully deleted tree and focuses the view heading without survivors', async () => {
    const store = appWith([])
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    await user.click(screen.getByRole('button', { name: /^新建任务$/ }))
    // MIGRATED: 新建任务 opens the template picker first.
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await user.type(screen.getByLabelText('要做什么？'), '创建后删除的父任务')
    await user.click(screen.getByRole('button', { name: '拆解这个任务' }))
    await user.type(screen.getByLabelText('第 1 步内容'), '创建后删除的子任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await screen.findByRole('complementary', { name: '任务检查器：创建后删除的父任务' })
    expect(screen.getByText('已创建“创建后删除的父任务”，已在任务工作台中定位')).toBeInTheDocument()

    await requestDeletion(user, '创建后删除的父任务')
    await confirmDeletion(user)
    expect(await screen.findByText('已永久删除 2 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步')).toBeInTheDocument()
    expect(screen.queryByText('已创建“创建后删除的父任务”，已在任务工作台中定位')).not.toBeInTheDocument()
    expect(store.read().tasks).toEqual([])
    await waitFor(() => expect(screen.getByRole('heading', { name: '任务工作台', level: 2 })).toHaveFocus())
  })

  it('clears a pending graph reveal when its task is deleted', async () => {
    const store = appWith([makeTask({ id: 'survivor', title: '图中幸存任务' })])
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')
    await user.click(screen.getByRole('button', { name: /^新建任务$/ }))
    // MIGRATED: 新建任务 opens the template picker first.
    await user.click(screen.getByRole('radio', { name: '简单流程' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await user.type(screen.getByLabelText('要做什么？'), '待删除图节点')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await screen.findByText('已创建“待删除图节点”，已在任务工作台中定位')
    const createdRootId = store.read().tasks.find((task) => task.title === '待删除图节点')!.id
    await user.click(screen.getByRole('button', { name: '在依赖总览中查看' }))
    expect(screen.getByTestId('dependency-graph')).toHaveAttribute('data-reveal-task', createdRootId)

    await user.click(screen.getByRole('button', { name: `打开任务图节点：${createdRootId}` }))
    await requestDeletion(user, '待删除图节点')
    await confirmDeletion(user)

    expect(await screen.findByText('已永久删除 1 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步')).toBeInTheDocument()
    expect(screen.getByTestId('dependency-graph')).toHaveAttribute('data-reveal-task', '')
    expect(store.read().tasks.map((task) => task.id)).toEqual(['survivor'])
  })
})
