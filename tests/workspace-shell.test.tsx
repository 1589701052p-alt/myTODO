// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { useWorkspace, WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { WORKSPACE_PREFERENCES_STORAGE_KEY } from '../src/web/workspace/preferences'
import { isEditedTarget, resolveWorkspaceShortcut } from '../src/web/workspace/keyboard'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'
import { openCardAction } from './card-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

class MemoryStorage implements Storage {
  private values = new Map<string, string>()

  get length(): number {
    return this.values.size
  }

  clear(): void {
    this.values.clear()
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

class FailingStorage extends MemoryStorage {
  override setItem(): void {
    throw new Error('浏览器存储不可用')
  }
}

function snapshot(title = '当前任务'): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [makeTask({ id: 'task-1', title, nextAction: '推进当前行动' })],
    dependencies: [],
    progressEntries: [],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function WorkspaceProbe() {
  const workspace = useWorkspace()
  return (
    <div>
      <output data-testid="workspace-state">{JSON.stringify(workspace.state)}</output>
      <output data-testid="preference-state">{JSON.stringify(workspace.preferences)}</output>
      {workspace.preferenceError && <p role="alert">{workspace.preferenceError}</p>}
      <button type="button" onClick={() => workspace.setView('gantt')}>切换甘特图</button>
      <button type="button" onClick={() => workspace.applySavedFilter('unmerged-mrs')}>应用未合入 MR</button>
      <button type="button" onClick={() => workspace.setTaskFocused('task-1', true)}>聚焦第一项</button>
      <button type="button" onClick={() => workspace.toggleCompareTask('task-1')}>比较第一项</button>
      <button type="button" onClick={() => workspace.toggleCompareTask('task-2')}>比较第二项</button>
    </div>
  )
}

function readProbeState() {
  const text = screen.getByTestId('workspace-state').textContent
  if (!text) throw new Error('Missing workspace probe state')
  return JSON.parse(text) as ReturnType<typeof parseWorkspaceUrl>
}

function storedCustomFilters(): Array<{ id: string; name: string; search: string }> {
  const raw = window.localStorage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY)
  if (!raw) return []
  return (JSON.parse(raw) as { savedFilters: Array<{ id: string; name: string; search: string }> }).savedFilters
}

let online = true
let currentScroll = 0

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  online = true
  currentScroll = 0
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('converged navigation shortcuts', () => {
  const context = { comparisonOpen: false, inspectorOpen: false, activeAction: null } as const

  it.each([
    { key: '1', view: 'workspace' },
    { key: '2', view: 'gantt' },
    { key: '3', view: 'history' },
  ] as const)('maps digit $key to the $view view', ({ key, view }) => {
    expect(resolveWorkspaceShortcut(new KeyboardEvent('keydown', { key }), context))
      .toEqual({ type: 'switch-view', view })
  })

  it('ignores the retired fourth and fifth digit shortcuts', () => {
    for (const key of ['4', '5']) {
      expect(resolveWorkspaceShortcut(new KeyboardEvent('keydown', { key }), context)).toBeNull()
    }
  })
})

describe('editable-target boundary for global shortcuts', () => {
  it('treats a read-only textbox as a shortcut target but keeps editable textboxes protected', () => {
    const readOnly = document.createElement('div')
    readOnly.setAttribute('role', 'textbox')
    readOnly.setAttribute('aria-readonly', 'true')
    document.body.appendChild(readOnly)
    const editable = document.createElement('div')
    editable.setAttribute('role', 'textbox')
    document.body.appendChild(editable)
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(isEditedTarget(readOnly)).toBe(false)
    expect(isEditedTarget(editable)).toBe(true)
    expect(isEditedTarget(input)).toBe(true)
    expect(isEditedTarget(null)).toBe(false)
    readOnly.remove()
    editable.remove()
    input.remove()
  })
})

describe('WorkspaceProvider', () => {
  it('defaults to workspace and keeps focus IDs in preferences rather than the URL', async () => {
    const storage = new MemoryStorage()
    const save = vi.spyOn(storage, 'setItem')
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={storage}><WorkspaceProbe /></WorkspaceProvider>)

    expect(readProbeState().view).toBe('workspace')
    expect(window.location.search).toBe('')
    await user.click(screen.getByRole('button', { name: '聚焦第一项' }))

    expect(save).toHaveBeenCalledWith(WORKSPACE_PREFERENCES_STORAGE_KEY, expect.stringContaining('task-1'))
    expect(JSON.parse(screen.getByTestId('preference-state').textContent ?? '{}').focusTaskIds).toEqual(['task-1'])
    expect(window.location.search).not.toContain('task-1')
  })

  it('restores URL edits and retains the complete scene across view navigation', async () => {
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={new MemoryStorage()}><WorkspaceProbe /></WorkspaceProvider>)

    act(() => {
      window.history.pushState(null, '', '/?view=map&q=MR-42&goal=goal-1&deadline=this-week&evidence=3&missingNext=1&mr=1&waitingOverdue=1&completed=0&selected=task-2&compare=task-1&compare=task-2&inspector=1&action=evidence&saved=custom-1')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(readProbeState()).toEqual({
      view: 'workspace',
      search: 'MR-42',
      filter: {
        goalId: 'goal-1',
        deadline: 'this-week',
        evidenceOlderThanDays: 3,
        missingNextAction: true,
        hasMergeRequest: true,
        waitingOverdue: true,
        // MIGRATED (Task 3): ?completed=0 is the explicit hide flag; the full
        // scene round-trip now proves the non-default boolean survives too.
        includeCompleted: false,
        templateId: 'all',
      },
      selectedTask: 'task-2',
      compareSet: ['task-1', 'task-2'],
      inspector: true,
      activeAction: 'evidence',
      appliedFilterId: 'custom-1',
    })

    const beforeNavigation = readProbeState()
    await user.click(screen.getByRole('button', { name: '切换甘特图' }))
    const navigated = parseWorkspaceUrl(window.location.href)
    expect(navigated).toEqual({ ...beforeNavigation, view: 'gantt' })
    expect(navigated.compareSet).toEqual(['task-1', 'task-2'])
    expect(navigated.selectedTask).toBe('task-2')
    expect(navigated.activeAction).toBe('evidence')
    expect(new URL(window.location.href).searchParams.get('completed')).toBe('0')
  })

  it('applies a saved filter through the shared contract without dropping selection or comparison', async () => {
    window.history.replaceState(null, '', '/?view=gantt&selected=task-2&compare=task-1&compare=task-2&inspector=1&action=details')
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={new MemoryStorage()}><WorkspaceProbe /></WorkspaceProvider>)

    await user.click(screen.getByRole('button', { name: '应用未合入 MR' }))

    const applied = readProbeState()
    expect(applied).toMatchObject({
      view: 'gantt',
      selectedTask: 'task-2',
      compareSet: ['task-1', 'task-2'],
      inspector: true,
      activeAction: 'details',
      appliedFilterId: 'unmerged-mrs',
    })
    expect(applied.filter.hasMergeRequest).toBe(true)
    expect(parseWorkspaceUrl(window.location.href)).toEqual(applied)
  })

  it('keeps a one-item comparison transiently and writes a valid pair to the URL', async () => {
    const user = userEvent.setup()
    render(<WorkspaceProvider storage={new MemoryStorage()}><WorkspaceProbe /></WorkspaceProvider>)

    await user.click(screen.getByRole('button', { name: '比较第一项' }))
    expect(readProbeState().compareSet).toEqual(['task-1'])
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])

    await user.click(screen.getByRole('button', { name: '比较第二项' }))
    expect(readProbeState().compareSet).toEqual(['task-1', 'task-2'])
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2'])
  })
})

describe('responsive workspace shell and saved filters', () => {
  it('uses workspace as the default application view', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    render(<App />)

    expect(await screen.findByRole('heading', { name: '任务工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '任务工作台' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('heading', { name: '执行清单' })).not.toBeInTheDocument()
  })

  it('exposes a labeled global workflow filter and writes it to workspace state', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await user.click(screen.getByText('更多筛选'))
    const workflow = screen.getByRole('combobox', { name: '按工作流' })
    expect(workflow).toHaveValue('all')
    expect(within(workflow).getAllByRole('option').map((option) => option.textContent))
      .toEqual(['全部工作流', '开发流程', '简单流程'])

    await user.selectOptions(workflow, 'development')
    expect(workflow).toHaveValue('development')
    expect(parseWorkspaceUrl(window.location.href).filter).toMatchObject({ templateId: 'development' })
  })

  it('exposes exactly three converged views and keeps export/sync behind an accessible mobile disclosure', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    const navigation = screen.getByRole('navigation', { name: '主导航' })
    for (const label of ['任务工作台', '甘特图', '修改历史']) {
      expect(within(navigation).getByRole('button', { name: label })).toBeVisible()
    }
    expect(within(navigation).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '新建任务' })).toBeVisible()
    const disclosure = screen.getByRole('button', { name: '更多操作' })
    const actionsId = disclosure.getAttribute('aria-controls')
    expect(actionsId).toBeTruthy()
    const secondary = document.getElementById(actionsId!)
    expect(secondary).not.toBeVisible()

    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await user.click(disclosure)
    expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('group', { name: '次要工作台操作' })).toBeVisible()
    expect(screen.getByRole('link', { name: '导出 JSON' })).toBeVisible()
    expect(screen.getByRole('button', { name: '立即同步' })).toBeVisible()
  })

  it('quiets the header sync note while keeping sync status accessible', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')
    expect(screen.queryByText('聚焦窗口时同步 · 每 3 秒自动同步')).not.toBeInTheDocument()
    expect(screen.getByTitle('聚焦窗口时同步 · 每 3 秒自动同步')).toBeInTheDocument()
    expect(screen.getByLabelText('搜索任务')).toBeInTheDocument()
  })

  it('creates, renames, explicitly updates, reloads and deletes an applied custom filter', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    const user = userEvent.setup()
    const firstRender = render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await user.type(screen.getByLabelText('搜索任务'), 'MR-42')
    await user.click(screen.getByText('筛选库：未保存筛选'))
    await user.type(screen.getByLabelText('新筛选名称'), '当前 MR')
    await user.click(screen.getByRole('button', { name: '保存当前筛选' }))

    expect(storedCustomFilters()).toHaveLength(1)
    expect(storedCustomFilters()[0]).toMatchObject({ name: '当前 MR', search: 'MR-42' })
    const customId = storedCustomFilters()[0].id
    expect(parseWorkspaceUrl(window.location.href).appliedFilterId).toBe(customId)

    await user.clear(screen.getByLabelText('筛选名称：当前 MR'))
    await user.type(screen.getByLabelText('筛选名称：当前 MR'), '今日 MR')
    await user.click(screen.getByRole('button', { name: '重命名筛选：当前 MR' }))
    expect(storedCustomFilters()[0].name).toBe('今日 MR')

    await user.clear(screen.getByLabelText('搜索任务'))
    await user.type(screen.getByLabelText('搜索任务'), 'MR-99')
    expect(storedCustomFilters()[0].search).toBe('MR-42')
    await user.click(screen.getByRole('button', { name: '更新已保存筛选：今日 MR' }))
    expect(storedCustomFilters()[0].search).toBe('MR-99')

    firstRender.unmount()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')
    await user.click(screen.getByText('筛选库：今日 MR'))
    await user.click(screen.getByRole('button', { name: '删除筛选：今日 MR' }))

    expect(storedCustomFilters()).toEqual([])
    const afterDelete = parseWorkspaceUrl(window.location.href)
    expect(afterDelete.search).toBe('MR-99')
    expect(afterDelete.appliedFilterId).toBe(customId)
    expect(screen.getByText('筛选库：未保存筛选')).toBeInTheDocument()
  })

  it('preserves basic scroll positions independently for each view', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => currentScroll)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((options?: ScrollToOptions | number) => {
      if (typeof options === 'object' && options?.top !== undefined) currentScroll = options.top
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    currentScroll = 140
    await user.click(screen.getByRole('button', { name: '甘特图' }))
    currentScroll = 220
    await user.click(screen.getByRole('button', { name: '修改历史' }))
    currentScroll = 30
    await user.click(screen.getByRole('button', { name: '甘特图' }))

    expect(scrollTo).toHaveBeenCalledWith({ top: 220, left: 0, behavior: 'auto' })
  })
})

describe('workspace state feedback', () => {
  it('distinguishes initial loading from an empty workspace', async () => {
    const pending = deferred<WorkspaceSnapshot>()
    getSnapshotMock.mockReturnValueOnce(pending.promise)
    render(<App />)

    expect(screen.getByText('正在加载工作台')).toBeInTheDocument()
    expect(screen.getByText(/首次加载任务数据/)).toBeInTheDocument()
    expect(screen.queryByText('工作区为空')).not.toBeInTheDocument()

    await act(async () => {
      pending.resolve({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
      await pending.promise
    })
    expect(await screen.findByText('工作区为空')).toBeInTheDocument()
    expect(screen.queryByText('正在加载工作台')).not.toBeInTheDocument()
  })

  it('distinguishes filter-no-results from a truly empty workspace and clears filters for real', async () => {
    getSnapshotMock.mockResolvedValue(snapshot('可搜索任务'))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await user.type(screen.getByLabelText('搜索任务'), '完全不存在')
    expect(screen.getByText('没有匹配的任务')).toBeInTheDocument()
    expect(screen.queryByText('工作区为空')).not.toBeInTheDocument()

    const noResults = screen.getByRole('status', { name: '没有匹配的任务' })
    await user.click(within(noResults).getByRole('button', { name: '清除搜索和筛选' }))
    expect(screen.queryByText('没有匹配的任务')).not.toBeInTheDocument()
    expect(screen.getByRole('article', { name: '简洁项：可搜索任务' })).toBeInTheDocument()
  })

  it('keeps old data visible after a refresh failure and reports stale data explicitly', async () => {
    getSnapshotMock
      .mockResolvedValueOnce(snapshot('不能丢掉的旧任务'))
      .mockRejectedValueOnce(new Error('网络连接中断'))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('article', { name: '简洁项：不能丢掉的旧任务' })

    await user.click(screen.getByRole('button', { name: '更多操作' }))
    await user.click(screen.getByRole('button', { name: '立即同步' }))

    expect(await screen.findByText('刷新失败，显示旧数据')).toBeInTheDocument()
    expect(screen.getByText('网络连接中断')).toBeInTheDocument()
    expect(screen.getByRole('article', { name: '简洁项：不能丢掉的旧任务' })).toBeInTheDocument()
    expect(screen.queryByText('工作区为空')).not.toBeInTheDocument()
  })

  it('reports offline state independently while retaining loaded data and recovers online', async () => {
    online = false
    getSnapshotMock.mockResolvedValue(snapshot('离线仍可查看'))
    render(<App />)

    expect(await screen.findByText('当前离线')).toBeInTheDocument()
    expect(screen.getByRole('article', { name: '简洁项：离线仍可查看' })).toBeInTheDocument()

    online = true
    fireEvent(window, new Event('online'))
    await waitFor(() => expect(screen.queryByText('当前离线')).not.toBeInTheDocument())
  })

  it('distinguishes command save failure from refresh failure and preserves the draft', async () => {
    getSnapshotMock.mockResolvedValue(snapshot('待编辑任务'))
    executeCommandMock.mockRejectedValue(new Error('服务器拒绝保存'))
    const user = userEvent.setup()
    render(<App />)

    const row = await screen.findByRole('article', { name: '简洁项：待编辑任务' })
    await user.click(row)
    await openCardAction(user, '打开完整编辑器')
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '尚未保存的标题')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(await screen.findByText('保存失败')).toBeInTheDocument()
    expect(screen.getByText('服务器拒绝保存')).toBeInTheDocument()
    expect(screen.queryByText('刷新失败，显示旧数据')).not.toBeInTheDocument()
    expect(title).toHaveValue('尚未保存的标题')
  })

  it('reports preference persistence failure explicitly without claiming the filter was saved', async () => {
    getSnapshotMock.mockResolvedValue(snapshot())
    const user = userEvent.setup()
    render(<App storage={new FailingStorage()} />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await user.click(screen.getByText('筛选库：未保存筛选'))
    await user.type(screen.getByLabelText('新筛选名称'), '无法持久化')
    await user.click(screen.getByRole('button', { name: '保存当前筛选' }))

    expect(await screen.findByText('偏好保存失败')).toBeInTheDocument()
    expect(screen.queryByText('已保存筛选“无法持久化”')).not.toBeInTheDocument()
  })
})
