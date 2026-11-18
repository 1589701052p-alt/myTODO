// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { AgendaView } from '../src/web/views/AgendaView'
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
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('AgendaView', () => {
  it('shows ready, waiting, and blocked leaves in three explained sections', () => {
    const ready = makeTask({
      id: 'ready', title: '现在推进', nextAction: '编写验收用例', hardDue: '2026-11-20',
    })
    const waiting = makeTask({
      id: 'waiting', title: '等待检视', waitingFor: {
        person: 'Reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const blocked = makeTask({ id: 'blocked', title: '等待前置' })
    const input = snapshot([ready, waiting, blocked], [
      dependency('ready-blocked', 'ready', 'blocked'),
    ])

    render(<AgendaView snapshot={input} />)

    const readySection = screen.getByRole('region', { name: '可推进工作' })
    const waitingSection = screen.getByRole('region', { name: '等待中的工作' })
    const blockedSection = screen.getByRole('region', { name: '受阻工作' })
    expect(within(readySection).getByRole('heading', { name: '可推进（1）' })).toBeInTheDocument()
    expect(within(readySection).getByRole('article', { name: '执行项：现在推进' }))
      .toHaveTextContent('下一行动：编写验收用例')
    expect(within(readySection).getByText('硬截止：2026-11-20')).toBeInTheDocument()
    expect(within(readySection).getByText('完成后可解锁 1 项工作')).toBeInTheDocument()
    expect(within(waitingSection).getByRole('article', { name: '执行项：等待检视' }))
      .toHaveTextContent('Waiting for Reviewer')
    expect(within(blockedSection).getByRole('article', { name: '执行项：等待前置' }))
      .toHaveTextContent('Predecessor ready is not complete')
  })

  it('persists the WIP preference and warns without hiding or reordering ready work', () => {
    const input = snapshot([
      makeTask({ id: 'c', title: '第三项', order: 3, nextAction: '执行第三项' }),
      makeTask({ id: 'a', title: '第一项', order: 1, nextAction: '执行第一项' }),
      makeTask({ id: 'b', title: '第二项', order: 2, nextAction: '执行第二项' }),
    ])
    const view = render(<AgendaView snapshot={input} />)
    const readySection = () => screen.getByRole('region', { name: '可推进工作' })
    const readyIds = () => Array.from(readySection().querySelectorAll('[data-task-id]'))
      .map((element) => element.getAttribute('data-task-id'))
    expect(readyIds()).toEqual(['a', 'b', 'c'])

    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '2' } })
    expect(screen.getByRole('alert')).toHaveTextContent('当前可推进工作为 3 项，超过 WIP 上限 2 项')
    expect(screen.getByRole('alert')).toHaveTextContent('不会自动隐藏或重排任务')
    expect(readyIds()).toEqual(['a', 'b', 'c'])

    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '5' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    view.unmount()
    render(<AgendaView snapshot={input} />)
    expect(screen.getByLabelText('WIP 上限')).toHaveValue(5)
    expect(readyIds()).toEqual(['a', 'b', 'c'])
  })

  it('is integrated into the application navigation and existing task editor', async () => {
    getSnapshotMock.mockResolvedValue(snapshot([
      makeTask({ id: 'integrated', title: '集成任务', nextAction: '执行集成行动' }),
    ]))
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：0，共 1 项任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '执行清单' }))
    const readySection = screen.getByRole('region', { name: '可推进工作' })
    expect(within(readySection).getByRole('article', { name: '执行项：集成任务' })).toBeInTheDocument()
    expect(screen.queryByText('现在可以推进、正在等待和受到阻塞的工作将在这里展示。'))
      .not.toBeInTheDocument()

    await user.click(within(readySection).getByRole('button', { name: '编辑任务：集成任务' }))
    expect(screen.getByRole('region', { name: '编辑任务：集成任务' })).toBeInTheDocument()
  })
})
