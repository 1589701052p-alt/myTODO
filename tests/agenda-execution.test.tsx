// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { AgendaView } from '../src/web/views/AgendaView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = [], progressEntries: ProgressEntry[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function evidence(taskId: string): ProgressEntry {
  const observedAt = new Date().toISOString()
  return {
    id: `evidence-${taskId}`,
    taskId,
    kind: 'external-evidence',
    summary: '流水线已通过',
    observedStageId: 'implement',
    externalRef: { kind: 'ci', label: 'CI 构建 #88', externalId: '88' },
    observedAt,
    createdAt: observedAt,
    conflict: false,
    revision: 0,
  }
}

function renderAgenda(input: WorkspaceSnapshot) {
  return render(<WorkspaceProvider><AgendaView snapshot={input} /></WorkspaceProvider>)
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('dense execution workspace', () => {
  it('groups real availability and clarification while showing Chinese execution facts', async () => {
    const user = userEvent.setup()
    const goal = makeTask({ id: 'goal', title: '开发者工作台交付' })
    const ready = makeTask({
      id: 'ready', parentId: 'goal', title: '实现查询接口', nextAction: '编写接口测试',
      templateId: 'development', stageId: 'implement', hardDue: '2999-12-31',
      criteria: [{ id: 'criterion', text: '接口测试通过', required: true, satisfied: true }],
    })
    const predecessor = makeTask({
      id: 'predecessor', parentId: 'goal', title: '实现鉴权接口', nextAction: '完成鉴权',
    })
    const blocked = makeTask({
      id: 'blocked', parentId: 'goal', title: '联调受保护接口', nextAction: '发起联调',
    })
    const waiting = makeTask({
      id: 'waiting', parentId: 'goal', title: '等待检视意见', nextAction: '处理检视意见',
      waitingFor: { person: '王检视', since: '2026-01-01', nextFollowUp: null, note: '' },
    })
    const clarification = makeTask({ id: 'clarification', parentId: 'goal', title: '澄清报表需求', nextAction: '' })
    const future = makeTask({
      id: 'future', parentId: 'goal', title: '后续性能压测', nextAction: '准备压测数据', plannedStart: '2999-01-01',
    })
    const input = snapshot(
      [goal, ready, predecessor, blocked, waiting, clarification, future],
      [dependency('auth-before-integration', 'predecessor', 'blocked')],
      [evidence('ready')],
    )

    renderAgenda(input)

    const intervention = screen.getByRole('region', { name: '需要干预的工作' })
    const blockedRow = within(intervention).getByRole('article', { name: '执行项：联调受保护接口' })
    expect(within(blockedRow).getByRole('button', { name: '前置任务：实现鉴权接口' })).toBeInTheDocument()
    expect(blockedRow).not.toHaveTextContent('predecessor')

    const readyRow = within(screen.getByRole('region', { name: '可推进工作' }))
      .getByRole('article', { name: '执行项：实现查询接口' })
    expect(readyRow).toHaveTextContent('目标：开发者工作台交付')
    expect(readyRow).toHaveTextContent('实现')
    expect(readyRow).toHaveTextContent('下一行动：编写接口测试')
    expect(readyRow).toHaveTextContent('CI 构建 #88')
    expect(readyRow).toHaveTextContent('硬截止：2999-12-31')
    expect(readyRow).toHaveTextContent('必需完成条件：1/1 项已满足')

    const clarificationRow = within(screen.getByRole('region', { name: '需要澄清的工作' }))
      .getByRole('article', { name: '执行项：澄清报表需求' })
    expect(clarificationRow).toHaveTextContent('需要澄清：请先补充具体行动')
    expect(within(clarificationRow).queryByRole('button', { name: '记录进展：澄清报表需求' })).not.toBeInTheDocument()
    expect(within(clarificationRow).getByRole('button', { name: '补充下一行动：澄清报表需求' })).toBeInTheDocument()

    const waitingSection = screen.getByRole('region', { name: '等待与受阻工作' })
    await user.click(within(waitingSection).getByText('等待与受阻（1）'))
    expect(within(waitingSection).getByRole('article', { name: '执行项：等待检视意见' })).toBeVisible()
    expect(within(waitingSection).getByText('等待 王检视')).toBeInTheDocument()

    const futureSection = screen.getByRole('region', { name: '未来工作' })
    await user.click(within(futureSection).getByText('未来工作（1）'))
    expect(within(futureSection).getByRole('article', { name: '执行项：后续性能压测' })).toBeVisible()
    expect(screen.queryByRole('article', { name: '执行项：开发者工作台交付' })).not.toBeInTheDocument()
  })

  it('omits empty placeholder facts from quiet rows', () => {
    const task = makeTask({ id: 'plain', title: '普通任务', nextAction: '推进' })
    renderAgenda(snapshot([task]))
    const row = screen.getByRole('article', { name: '执行项：普通任务' })
    expect(row).not.toHaveTextContent('截止：未设置')
    expect(row).not.toHaveTextContent('暂无外部证据')
    expect(row).not.toHaveTextContent('目标：独立任务')
    expect(row).not.toHaveTextContent('必需完成条件：未设置')
  })

  it('persists focus through provider remounts and warns without hiding nonfocused work', async () => {
    const user = userEvent.setup()
    const input = snapshot(['一', '二', '三', '四'].map((label, index) => makeTask({
      id: `task-${index + 1}`, title: `第${label}项`, order: index, nextAction: `执行第${label}项`,
    })))
    const first = renderAgenda(input)

    await user.click(screen.getByRole('button', { name: '加入聚焦：第一项' }))
    await user.click(screen.getByRole('button', { name: '加入聚焦：第二项' }))
    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '1' } })

    expect(screen.getByRole('alert')).toHaveTextContent('当前聚焦为 2 项，超过 WIP 上限 1 项')
    expect(within(screen.getByRole('region', { name: '当前聚焦工作' })).getAllByRole('article')).toHaveLength(2)
    expect(within(screen.getByRole('region', { name: '可推进工作' })).getAllByRole('article')).toHaveLength(2)
    expect(screen.getAllByRole('article', { name: /执行项：/ })).toHaveLength(4)
    expect(window.location.search).not.toContain('task-1')
    expect(window.localStorage.getItem('local-workbench.workspace-preferences.v1')).toContain('task-1')

    first.unmount()
    renderAgenda(input)
    expect(within(screen.getByRole('region', { name: '当前聚焦工作' })).getAllByRole('article')).toHaveLength(2)
    expect(screen.getByRole('button', { name: '取消聚焦：第一项' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('WIP 上限')).toHaveValue(1)
  })

  it('restores keyboard focus to the equivalent toggle after its row regroups', async () => {
    const user = userEvent.setup()
    const task = makeTask({ id: 'keyboard-focus', title: '键盘聚焦任务', nextAction: '验证焦点恢复' })
    renderAgenda(snapshot([task]))
    const originalToggle = screen.getByRole('button', { name: '加入聚焦：键盘聚焦任务' })
    originalToggle.focus()
    expect(originalToggle).toHaveFocus()

    await user.keyboard('{Enter}')

    const movedToggle = within(screen.getByRole('region', { name: '当前聚焦工作' }))
      .getByRole('button', { name: '取消聚焦：键盘聚焦任务' })
    expect(movedToggle).toHaveFocus()
    expect(movedToggle).toHaveAttribute('aria-pressed', 'true')
  })

  it.each([
    {
      destination: 'waiting',
      regionLabel: '等待与受阻工作',
      unrelatedRegionLabel: '未来工作',
      task: makeTask({
        id: 'focused-waiting', title: '聚焦等待任务', nextAction: '处理回复',
        waitingFor: { person: '王检视', since: '2026-01-01', nextFollowUp: null, note: '' },
      }),
      unrelatedTask: makeTask({
        id: 'unrelated-future', title: '无关未来任务', nextAction: '准备未来工作', plannedStart: '2999-01-01',
      }),
    },
    {
      destination: 'future',
      regionLabel: '未来工作',
      unrelatedRegionLabel: '等待与受阻工作',
      task: makeTask({
        id: 'focused-future', title: '聚焦未来任务', nextAction: '准备未来工作', plannedStart: '2999-01-01',
      }),
      unrelatedTask: makeTask({
        id: 'unrelated-waiting', title: '无关等待任务', nextAction: '处理回复',
        waitingFor: { person: '王检视', since: '2026-01-01', nextFollowUp: null, note: '' },
      }),
    },
  ])('opens the closed $destination destination before restoring keyboard focus', async ({
    destination: destinationName, regionLabel, unrelatedRegionLabel, task, unrelatedTask,
  }) => {
    const user = userEvent.setup()
    window.localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({
      version: 1, focusTaskIds: [task.id], savedFilters: [],
    }))
    renderAgenda(snapshot([task, unrelatedTask]))
    const originalToggle = within(screen.getByRole('region', { name: '当前聚焦工作' }))
      .getByRole('button', { name: `取消聚焦：${task.title}` })
    originalToggle.focus()
    expect(originalToggle).toHaveFocus()
    const unrelatedDetails = screen.getByRole('region', { name: unrelatedRegionLabel }).querySelector('details')
    expect(unrelatedDetails).not.toBeNull()
    expect(unrelatedDetails).not.toHaveAttribute('open')

    await user.keyboard('{Enter}')

    const destination = screen.getByRole('region', { name: regionLabel })
    const movedRow = destination.querySelector<HTMLElement>(`.execution-row[data-task-id="${task.id}"]`)
    const destinationDetails = movedRow?.closest('details')
    const movedToggle = movedRow?.querySelector<HTMLElement>('.focus-toggle')
    console.log(`Closed ${destinationName} disclosure restoration:`, JSON.stringify({
      detailsOpen: destinationDetails?.open ?? null,
      activeToggleLabel: document.activeElement?.getAttribute('aria-label') ?? null,
      rowVisible: movedRow ? movedRow.closest('details:not([open])') === null : false,
      unrelatedDetailsOpen: unrelatedDetails?.open ?? null,
    }))
    expect.soft(destinationDetails?.open).toBe(true)
    expect.soft(movedToggle).toHaveFocus()
    expect.soft(movedToggle).toHaveAttribute('aria-pressed', 'false')
    expect.soft(movedRow).toBeVisible()
    expect.soft(unrelatedDetails).not.toHaveAttribute('open')
  })

  it('opens the exact existing action for progress, evidence, waiting, details and dependencies', async () => {
    const user = userEvent.setup()
    const predecessor = makeTask({ id: 'predecessor', title: '前置开发', nextAction: '完成开发' })
    const task = makeTask({ id: 'successor', title: '后续联调', nextAction: '开始联调' })
    renderAgenda(snapshot([predecessor, task], [dependency('dependency', 'predecessor', 'successor')]))

    const actions = [
      ['记录进展：前置开发', 'progress'],
      ['添加证据：前置开发', 'evidence'],
      ['设置等待：前置开发', 'waiting'],
      ['查看详情：前置开发', 'details'],
    ] as const
    for (const [name, activeAction] of actions) {
      await user.click(screen.getByRole('button', { name }))
      expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
        selectedTask: 'predecessor', inspector: true, activeAction,
      })
    }

    await user.click(screen.getByRole('button', { name: '前置任务：前置开发' }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      selectedTask: 'predecessor', inspector: true, activeAction: 'details',
    })
  })

  it('supports direct and keyboard comparison from one transient item through the four-item limit', async () => {
    const user = userEvent.setup()
    const input = snapshot([1, 2, 3, 4, 5].map((number) => makeTask({
      id: `task-${number}`, title: `任务 ${number}`, order: number, nextAction: `行动 ${number}`,
    })))
    renderAgenda(input)

    await user.click(screen.getByRole('button', { name: '加入比较：任务 1' }))
    expect(screen.getByRole('complementary', { name: '比较选择' })).toHaveTextContent('已选 1 项')
    expect(screen.getByRole('complementary', { name: '比较选择' })).toHaveTextContent('任务 1')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])

    const secondRow = screen.getByRole('article', { name: '执行项：任务 2' })
    secondRow.focus()
    await user.keyboard('x')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2'])

    await user.click(screen.getByLabelText('WIP 上限'))
    await user.keyboard('x')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2'])

    for (const number of [3, 4]) {
      const row = screen.getByRole('article', { name: `执行项：任务 ${number}` })
      row.focus()
      await user.keyboard('x')
    }
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2', 'task-3', 'task-4'])

    const fifthRow = screen.getByRole('article', { name: '执行项：任务 5' })
    fifthRow.focus()
    await user.keyboard('x')
    expect(screen.getByRole('button', { name: '加入比较：任务 5' })).toHaveAttribute('aria-pressed', 'false')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2', 'task-3', 'task-4'])

    secondRow.focus()
    await user.keyboard('x')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-3', 'task-4'])
    await user.click(screen.getByRole('button', { name: '清除比较选择' }))
    expect(screen.queryByRole('complementary', { name: '比较选择' })).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])
  })

  it('renders a populated queue as execution rows rather than recursive goal cards', () => {
    const goal = makeTask({ id: 'goal', title: '目标容器' })
    const tasks = Array.from({ length: 16 }, (_, index) => makeTask({
      id: `leaf-${index + 1}`,
      parentId: 'goal',
      title: `执行接口 ${index + 1}`,
      order: index,
      nextAction: `推进行动 ${index + 1}`,
    }))
    renderAgenda(snapshot([goal, ...tasks]))

    expect(screen.getAllByRole('article', { name: /执行项：执行接口/ })).toHaveLength(16)
    expect(document.querySelectorAll('.execution-row')).toHaveLength(16)
    expect(screen.queryByRole('article', { name: '执行项：目标容器' })).not.toBeInTheDocument()
  })
})
