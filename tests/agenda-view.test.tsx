// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'
import { expandCardSection } from './card-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('App workspace integration', () => {
  it('is integrated into the converged application navigation and existing task editor', async () => {
    getSnapshotMock.mockResolvedValue(snapshot([
      makeTask({ id: 'integrated', title: '集成任务', nextAction: '执行集成行动' }),
    ]))
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：0，共 1 项任务')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '任务工作台' })).toBeInTheDocument()
    const list = screen.getByRole('region', { name: '工作台清单' })
    expect(within(list).getByRole('article', { name: '简洁项：集成任务' })).toBeInTheDocument()
    expect(screen.queryByText('现在可以推进、正在等待和受到阻塞的工作将在这里展示。'))
      .not.toBeInTheDocument()

    // The app focuses the first task row ASYNCHRONOUSLY after the snapshot
    // lands. Wait for that load-time pass before simulating the user: under the
    // parallel full suite it can otherwise run between focus() and the keydown
    // and move focus onto the row, so Enter opens the card cold (no editor).
    await waitFor(() => expect(screen.getByRole('article', { name: '简洁项：集成任务' })).toHaveFocus())
    const node = screen.getByRole('button', { name: /图节点：集成任务/ })
    node.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('complementary', { name: '任务检查器：集成任务' })).toBeInTheDocument()
    // Node Enter is the explicit 详情 affordance: it opens the full editor,
    // while a plain node/row click stays on the clean card.
    expect(await screen.findByRole('region', { name: '编辑任务：集成任务' }, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '卡片更多操作' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('resolves a filtered-out parent goal from the full snapshot in the inspector', async () => {
    const goal = makeTask({ id: 'goal', title: '筛选外的真实目标' })
    const child = makeTask({
      id: 'child', parentId: 'goal', title: '仅子任务可见', nextAction: '推进子任务',
    })
    getSnapshotMock.mockResolvedValue(snapshot([goal, child]))
    window.history.replaceState(null, '', '/?q=仅子任务可见')
    const user = userEvent.setup()
    render(<App />)

    const row = await screen.findByRole('article', { name: '简洁项：仅子任务可见' })
    await user.click(row)
    // MIGRATED: relation jumps live in the visible 关系 section, not behind ⋯.
    expandCardSection('关系')
    const inspector = screen.getByRole('complementary', { name: '任务检查器：仅子任务可见' })
    expect(within(inspector).getByRole('button', { name: '上级任务：筛选外的真实目标' })).toBeInTheDocument()
    expect(inspector).not.toHaveTextContent('目标：未知任务')
  })

  it('keeps a filtered-out incomplete predecessor jump working from read-only relations', async () => {
    const predecessor = makeTask({ id: 'predecessor', title: '筛选外前置', nextAction: '完成前置' })
    const successor = makeTask({ id: 'successor', title: '仅后续可见', nextAction: '开始后续' })
    getSnapshotMock.mockResolvedValue(snapshot(
      [predecessor, successor],
      [dependency('filtered-predecessor', 'predecessor', 'successor')],
    ))
    window.history.replaceState(null, '', '/?q=仅后续可见')
    const user = userEvent.setup()
    render(<App />)

    const row = await screen.findByRole('article', { name: '简洁项：仅后续可见' })
    await user.click(row)
    expandCardSection('关系')
    const jump = screen.getByRole('button', { name: '该任务依赖于：筛选外前置' })
    await user.click(jump)
    expect(await screen.findByRole('complementary', { name: '任务检查器：筛选外前置' })).toBeInTheDocument()
  })

  it('uses a filtered-out done predecessor to keep its successor ready', async () => {
    const predecessor = makeTask({ id: 'done-predecessor', title: '已完成前置', lifecycle: 'done' })
    const successor = makeTask({ id: 'ready-successor', title: '仅就绪后续可见', nextAction: '推进后续' })
    getSnapshotMock.mockResolvedValue(snapshot(
      [predecessor, successor],
      [dependency('done-predecessor-dependency', 'done-predecessor', 'ready-successor')],
    ))
    window.history.replaceState(null, '', '/?q=仅就绪后续可见')
    render(<App />)

    const row = await screen.findByRole('article', { name: '简洁项：仅就绪后续可见' })
    expect(row).toHaveTextContent('状态：可推进')
    expect(row).not.toHaveTextContent('阻塞')
    expect(within(screen.getByRole('region', { name: '工作台清单' })).getByRole('article', {
      name: '简洁项：仅就绪后续可见',
    })).toBe(row)
  })

  it('retains real titles for compared tasks excluded by the current filter', async () => {
    const compared = makeTask({ id: 'compared', title: '筛选外已比较任务', nextAction: '已比较行动' })
    const visible = makeTask({ id: 'visible', title: '筛选内可见任务', nextAction: '可见行动' })
    getSnapshotMock.mockResolvedValue(snapshot([compared, visible]))
    window.history.replaceState(null, '', '/?q=筛选内可见任务&compare=compared&compare=visible')
    render(<App />)

    await screen.findByRole('article', { name: '简洁项：筛选内可见任务' })
    const comparison = screen.getByRole('list', { name: '待比较任务' })
    expect(comparison).toHaveTextContent('筛选外已比较任务')
    expect(comparison).toHaveTextContent('筛选内可见任务')
    expect(comparison).not.toHaveTextContent('未知任务')
  })
})
