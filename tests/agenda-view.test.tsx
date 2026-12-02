// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { AgendaView } from '../src/web/views/AgendaView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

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

describe('AgendaView', () => {
  it('shows ready, waiting, and blocked leaves in explained execution sections', () => {
    const ready = makeTask({
      id: 'ready', title: '现在推进', nextAction: '编写验收用例', hardDue: '2999-12-31',
    })
    const waiting = makeTask({
      id: 'waiting', title: '等待检视', nextAction: '处理检视意见', waitingFor: {
        person: 'Reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const blocked = makeTask({ id: 'blocked', title: '等待前置', nextAction: '开始后续工作' })
    const input = snapshot([ready, waiting, blocked], [
      dependency('ready-blocked', 'ready', 'blocked'),
    ])

    render(<WorkspaceProvider><AgendaView snapshot={input} /></WorkspaceProvider>)

    const readySection = screen.getByRole('region', { name: '可推进工作' })
    const waitingSection = screen.getByRole('region', { name: '等待与受阻工作' })
    const blockedSection = screen.getByRole('region', { name: '需要干预的工作' })
    expect(within(readySection).getByRole('heading', { name: '可推进（1）' })).toBeInTheDocument()
    expect(within(readySection).getByRole('article', { name: '执行项：现在推进' }))
      .toHaveTextContent('下一行动：编写验收用例')
    expect(within(readySection).getByText('硬截止：2999-12-31')).toBeInTheDocument()
    expect(within(readySection).getByText('完成后可解锁 1 项工作')).toBeInTheDocument()
    fireEvent.click(within(waitingSection).getByText('等待与受阻（1）'))
    expect(within(waitingSection).getByRole('article', { name: '执行项：等待检视' }))
      .toHaveTextContent('等待 Reviewer')
    const blockedRow = within(blockedSection).getByRole('article', { name: '执行项：等待前置' })
    expect(within(blockedRow).getByRole('button', { name: '前置任务：现在推进' })).toBeInTheDocument()
    expect(blockedRow).not.toHaveTextContent('前置任务 ready')
  })

  it('persists WIP and focus preferences and warns without hiding or reordering work', () => {
    const input = snapshot([
      makeTask({ id: 'c', title: '第三项', order: 3, nextAction: '执行第三项' }),
      makeTask({ id: 'a', title: '第一项', order: 1, nextAction: '执行第一项' }),
      makeTask({ id: 'b', title: '第二项', order: 2, nextAction: '执行第二项' }),
    ])
    const view = render(<WorkspaceProvider><AgendaView snapshot={input} /></WorkspaceProvider>)
    const readySection = () => screen.getByRole('region', { name: '可推进工作' })
    const readyIds = () => Array.from(readySection().querySelectorAll('[data-task-id]'))
      .map((element) => element.getAttribute('data-task-id'))
    expect(readyIds()).toEqual(['a', 'b', 'c'])

    for (const title of ['第一项', '第二项', '第三项']) {
      fireEvent.click(screen.getByRole('button', { name: `加入聚焦：${title}` }))
    }
    const focusedIds = () => Array.from(screen.getByRole('region', { name: '当前聚焦工作' }).querySelectorAll('[data-task-id]'))
      .map((element) => element.getAttribute('data-task-id'))
    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '2' } })
    expect(screen.getByRole('alert')).toHaveTextContent('当前聚焦为 3 项，超过 WIP 上限 2 项')
    expect(screen.getByRole('alert')).toHaveTextContent('其他工作仍保留在下方清单中')
    expect(focusedIds()).toEqual(['a', 'b', 'c'])
    expect(screen.getAllByRole('article', { name: /执行项：/ })).toHaveLength(3)

    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '5' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    view.unmount()
    render(<WorkspaceProvider><AgendaView snapshot={input} /></WorkspaceProvider>)
    expect(screen.getByLabelText('WIP 上限')).toHaveValue(5)
    expect(focusedIds()).toEqual(['a', 'b', 'c'])
  })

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

    const node = screen.getByRole('button', { name: /图节点：集成任务/ })
    node.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('region', { name: '编辑任务：集成任务' })).toBeInTheDocument()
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
    expect(row).not.toHaveTextContent('已阻塞')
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
