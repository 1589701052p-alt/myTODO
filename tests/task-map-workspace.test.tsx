// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'
import { openCardAction } from './card-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function task(overrides: Partial<Task>): Task {
  return makeTask({
    outcome: '可验证结果',
    nextAction: '推进任务',
    criteria: [{ id: `${overrides.id ?? 'task'}-required`, text: '必需验收', required: true, satisfied: false }],
    ...overrides,
  })
}

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
): WorkspaceSnapshot {
  return { revision: 8, tasks, dependencies, progressEntries: [] }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'] = 'human-report',
): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

function searchFixture() {
  const goal = task({ id: 'search-goal', title: '支付交付目标', order: 0 })
  const branch = task({ id: 'search-branch', parentId: goal.id, title: '支付接口组', order: 0 })
  const mergeRequest = task({
    id: 'search-mr', parentId: branch.id, title: '支付接口', order: 0,
    externalRefs: [{ kind: 'merge-request', label: '支付 MR !581', externalId: 'MR-581' }],
  })
  const external = task({
    id: 'search-external', parentId: branch.id, title: '订单接口', order: 1,
    externalRefs: [{ kind: 'repository', label: '订单仓库外部参考', externalId: 'REPO-ORDER-77' }],
  })
  const unrelated = task({ id: 'search-unrelated', title: '无关目标', order: 1 })
  return {
    input: snapshot([goal, branch, mergeRequest, external, unrelated]),
    goal,
    branch,
    mergeRequest,
    external,
    unrelated,
  }
}

function graphNode(taskId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-graph-target="${taskId}"]`)
}

function conciseRow(taskId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.concise-row[data-task-id="${taskId}"]`)
}

async function openConciseEditor(user: ReturnType<typeof userEvent.setup>, title: string): Promise<HTMLElement> {
  const row = screen.getByRole('article', { name: `简洁项：${title}` })
  row.focus()
  await user.keyboard('{Enter}')
  if (!screen.queryByLabelText('任务标题')) {
    await openCardAction(user, '打开完整编辑器')
  }
  return row
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('workspace graph and concise-list integration', () => {
  it('finds MR and external-reference matches in both workspace panes', async () => {
    const { input } = searchFixture()
    getSnapshotMock.mockResolvedValue(input)
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 5 项任务')

    await user.type(screen.getByLabelText('搜索任务'), 'MR-581')
    expect(await screen.findByRole('article', { name: '简洁项：支付接口' })).toBeInTheDocument()
    expect(graphNode('search-mr')).toBeInTheDocument()
    expect(graphNode('search-external')).toBeNull()
    expect(screen.queryByRole('article', { name: '简洁项：订单接口' })).not.toBeInTheDocument()
    expect(screen.queryByRole('article', { name: '简洁项：无关目标' })).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText('搜索任务'))
    await user.type(screen.getByLabelText('搜索任务'), 'REPO-ORDER-77')
    expect(await screen.findByRole('article', { name: '简洁项：订单接口' })).toBeInTheDocument()
    expect(graphNode('search-external')).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: '简洁项：支付接口' })).not.toBeInTheDocument()
  })

  it('never shows discarded tasks and hides done tasks with the explicit hide flag in both panes', async () => {
    const visible = task({ id: 'map-visible', title: '可见任务', order: 0 })
    const done = task({ id: 'map-done', title: '完成任务', order: 1, lifecycle: 'done' })
    const discarded = task({ id: 'map-discarded', title: '废弃任务', order: 2, lifecycle: 'discarded' })
    getSnapshotMock.mockResolvedValue(snapshot([visible, done, discarded]))
    // MIGRATED (归档移出工作台): discarded tasks never return to either pane;
    // the hide flag now only removes done rows and nodes.
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 3 项任务')

    expect(conciseRow('map-visible')).toBeInTheDocument()
    expect(conciseRow('map-done')).toBeInTheDocument()
    expect(graphNode('map-done')).toBeInTheDocument()
    expect(conciseRow('map-discarded')).toBeNull()
    expect(graphNode('map-discarded')).toBeNull()

    await user.click(screen.getByText('更多筛选'))
    const hide = screen.getByRole('checkbox', { name: '隐藏已完成' })
    expect(hide).not.toBeChecked()
    await user.click(hide)
    await waitFor(() => expect(conciseRow('map-done')).toBeNull())
    expect(graphNode('map-done')).toBeNull()
    expect(conciseRow('map-visible')).toBeInTheDocument()
    expect(conciseRow('map-discarded')).toBeNull()
    expect(graphNode('map-discarded')).toBeNull()

    await user.click(hide)
    await waitFor(() => expect(conciseRow('map-done')).toBeInTheDocument())
    expect(graphNode('map-done')).toBeInTheDocument()
    expect(conciseRow('map-discarded')).toBeNull()
    expect(graphNode('map-discarded')).toBeNull()
  })

  it('traces sibling selection in both workspace panes', async () => {
    const goal = task({ id: 'shared-goal', title: '共享目标', order: 0 })
    const branch = task({ id: 'shared-branch', parentId: goal.id, title: '共享分支', order: 0 })
    const siblingA = task({ id: 'sibling-a', parentId: branch.id, title: '兄弟甲', order: 0 })
    const siblingB = task({ id: 'sibling-b', parentId: branch.id, title: '兄弟乙', order: 1 })
    const trigger = task({ id: 'sibling-trigger', title: '外部导航入口', order: 1 })
    const input = snapshot(
      [goal, branch, siblingA, siblingB, trigger],
      [dependency('sibling-navigation', siblingB.id, trigger.id)],
    )
    getSnapshotMock.mockResolvedValue(input)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?selected=sibling-a')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    expect(graphNode('sibling-a')).toHaveClass('is-selected')
    expect(conciseRow('sibling-a')).toHaveClass('is-selected')
    await user.click(screen.getByRole('button', { name: /图节点：兄弟乙/ }))

    await waitFor(() => expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'sibling-b' }))
    expect(graphNode('sibling-b')).toHaveClass('is-selected')
    expect(conciseRow('sibling-b')).toHaveClass('is-selected')
    expect(graphNode('sibling-a')).not.toHaveClass('is-selected')
  })

  it('jumps through graph relations, opens the real target, and clears selection when its card closes', async () => {
    const goalA = task({ id: 'goal-a', title: '目标甲', order: 0 })
    const successor = task({ id: 'successor', parentId: goalA.id, title: '受阻接口 MR', order: 0 })
    const goalB = task({ id: 'goal-b', title: '目标乙', order: 1 })
    const branchB = task({ id: 'branch-b', parentId: goalB.id, title: '鉴权组', order: 0 })
    const predecessor = task({ id: 'predecessor', parentId: branchB.id, title: '鉴权前置 MR', order: 0 })
    const suggested = task({ id: 'suggested', title: '体验设计建议', order: 2 })
    const input = snapshot(
      [goalA, successor, goalB, branchB, predecessor, suggested],
      [
        dependency('confirmed-relation', predecessor.id, successor.id),
        dependency('suggested-relation', suggested.id, successor.id, 'ai-suggested'),
      ],
    )
    getSnapshotMock.mockResolvedValue(input)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?selected=successor')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    expect(screen.getByRole('button', { name: '依赖于：鉴权前置 MR' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 建议前置任务：体验设计建议（不阻塞）' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开阻塞前置：鉴权前置 MR' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '依赖于：鉴权前置 MR' }))
    await waitFor(() => expect(graphNode('predecessor')).toHaveClass('is-selected'))
    await user.click(screen.getByRole('button', { name: '打开所选任务详情' }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await user.keyboard('2')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('gantt')
    await user.keyboard('1')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ view: 'workspace', selectedTask: null })
    expect(graphNode('predecessor')).not.toHaveClass('is-selected')
  })

  it('uses the existing dirty-selection guard and restores focus to the originating concise row', async () => {
    const first = task({ id: 'map-a', title: '地图任务甲', order: 0 })
    const second = task({ id: 'map-b', title: '地图任务乙', order: 1 })
    getSnapshotMock.mockResolvedValue(snapshot([first, second]))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 2 项任务')

    const originRow = await openConciseEditor(user, '地图任务甲')
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '尚未保存的地图任务甲')
    const targetRow = screen.getByRole('article', { name: '简洁项：地图任务乙' })
    await user.click(targetRow)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(title).toHaveValue('尚未保存的地图任务甲')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'map-a', activeAction: 'details' })

    confirm.mockReturnValue(true)
    await user.click(targetRow)
    if (!screen.queryByLabelText('任务标题')) {
      await openCardAction(user, '打开完整编辑器')
    }
    expect(await screen.findByLabelText('任务标题')).toHaveValue('地图任务乙')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(originRow).toHaveFocus())
  })

  // I1 pins: an EXPLICIT details request opens the full editor; cold opens stay clean.
  it('opens the full editor from 打开所选任务详情 while a cold node click stays clean', async () => {
    const goal = task({ id: 'details-goal', title: '详情目标', order: 0 })
    const child = task({ id: 'details-child', parentId: goal.id, title: '详情子任务', order: 0 })
    getSnapshotMock.mockResolvedValue(snapshot([goal, child]))
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 2 项任务')

    await user.click(screen.getByRole('button', { name: /^图节点：详情目标/ }))
    await waitFor(() => expect(screen.getByRole('complementary', { name: '任务检查器：详情目标' })).toBeInTheDocument())
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBeNull()
    expect(screen.queryByRole('region', { name: '编辑任务：详情目标' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '打开所选任务详情' }))
    expect(await screen.findByRole('region', { name: '编辑任务：详情目标' }, { timeout: 5000 })).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')
  })

  it('opens the full editor from the graph node Enter/详情 path', async () => {
    const goal = task({ id: 'enter-goal', title: 'Enter 目标', order: 0 })
    const child = task({ id: 'enter-child', parentId: goal.id, title: 'Enter 子任务', order: 0 })
    getSnapshotMock.mockResolvedValue(snapshot([goal, child]))
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 2 项任务')

    // The app focuses the first task row ASYNCHRONOUSLY after the snapshot
    // lands. Wait for that load-time pass before simulating the user: under the
    // parallel full suite it can otherwise run between focus() and the keydown
    // and move focus onto the row, so Enter opens the card cold (no editor).
    await waitFor(() => expect(screen.getByRole('article', { name: '简洁项：Enter 目标' })).toHaveFocus())
    const node = screen.getByRole('button', { name: /^图节点：Enter 目标/ })
    node.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('region', { name: '编辑任务：Enter 目标' }, { timeout: 5000 })).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')
  })
})
