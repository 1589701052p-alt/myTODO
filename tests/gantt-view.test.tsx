// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { GanttView } from '../src/web/views/GanttView'
import { activePrimaryTaskTarget, getPrimaryTaskTargets } from '../src/web/workspace/keyboard'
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

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'] = 'human-report',
): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
})

afterEach(cleanup)

describe('GanttView', () => {
  it('renders inclusive read-only bars, integrated unscheduled reasons, and visible conflict explanations', async () => {
    const user = userEvent.setup()
    render(<GanttView snapshot={snapshot([
      makeTask({
        id: 'scheduled', title: '按期任务', plannedStart: '2026-11-18', plannedEnd: '2026-11-19', estimateMinutes: 120,
      }),
      makeTask({
        id: 'overrun', title: '超期任务', plannedStart: '2026-11-20', plannedEnd: '2026-11-22', hardDue: '2026-11-21',
      }),
      makeTask({ id: 'missing', title: '缺日期任务', estimateMinutes: 600 }),
      makeTask({ id: 'invalid', title: '坏日期任务', plannedStart: '2026-02-30', plannedEnd: '2026-03-01' }),
      makeTask({ id: 'reversed', title: '反向日期任务', plannedStart: '2026-05-10', plannedEnd: '2026-05-01' }),
    ])} />)

    expect(screen.getByRole('group', { name: '甘特时间轴' })).toBeInTheDocument()
    const scheduled = screen.getByRole('listitem', { name: '甘特任务：按期任务' })
    expect(scheduled).toHaveTextContent('2026-11-18 → 2026-11-19（2 天）')
    expect(scheduled).toHaveTextContent('预估：120 分钟')
    expect(screen.getByRole('group', { name: '甘特时间轴' }).querySelector('[data-bar-task-id="scheduled"]'))
      .toHaveAttribute('aria-label', expect.stringContaining('2 天'))

    const taskList = screen.getByRole('list', { name: '甘特任务列表' })
    expect(within(taskList).getByRole('listitem', { name: '甘特任务：缺日期任务' }))
      .toHaveTextContent('缺少计划开始日期')
    expect(within(taskList).getByRole('listitem', { name: '甘特任务：缺日期任务' }))
      .toHaveTextContent('缺少计划结束日期')
    expect(within(taskList).getByRole('listitem', { name: '甘特任务：坏日期任务' }))
      .toHaveTextContent('计划开始日期无效：2026-02-30')
    expect(within(taskList).getByRole('listitem', { name: '甘特任务：反向日期任务' }))
      .toHaveTextContent('计划开始日期晚于计划结束日期')

    await user.click(screen.getByText(/依赖与冲突导航/))
    const conflicts = screen.getByRole('region', { name: '排期冲突' })
    expect(within(conflicts).getByText(/计划结束 2026-11-22 晚于硬截止 2026-11-21/)).toBeInTheDocument()
    expect(within(conflicts).getByText(/2026-02-30/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
  })

  it('draws suggested dependencies as distinct non-blocking dashed links', () => {
    render(<GanttView snapshot={snapshot([
      makeTask({ id: 'first', title: '前置', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
      makeTask({ id: 'confirmed', title: '确认后续', plannedStart: '2026-11-19', plannedEnd: '2026-11-19' }),
      makeTask({ id: 'suggested', title: '建议后续', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
    ], [
      dependency('confirmed-link', 'first', 'confirmed'),
      dependency('suggested-link', 'first', 'suggested', 'ai-suggested'),
    ])} />)

    const timeline = screen.getByRole('group', { name: '甘特时间轴' })
    expect(timeline.querySelector('[data-dependency-id="confirmed-link"]')).toHaveClass('gantt-dependency', 'confirmed')
    expect(timeline.querySelector('[data-dependency-id="suggested-link"]')).toHaveClass('gantt-dependency', 'suggested')
    expect(timeline.querySelector('[data-dependency-id="suggested-link"]')).toHaveAttribute('stroke-dasharray')
    expect(screen.getByText('虚线：AI 建议依赖（不阻塞）')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '排期冲突' })).not.toBeInTheDocument()
  })

  it('keeps related links out of directional Gantt dependencies and draws no dependency arrow for them', async () => {
    const input = snapshot([
      makeTask({ id: 'first', title: '露营任务', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
      makeTask({ id: 'second', title: '后续任务', plannedStart: '2026-11-19', plannedEnd: '2026-11-19' }),
      makeTask({ id: 'reference', title: '装备清单', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
    ], [
      dependency('confirmed-link', 'first', 'second'),
      { id: 'related-link', predecessorId: 'first', successorId: 'reference', kind: 'related', role: 'manual', source: 'human-report', revision: 0 },
    ])
    const user = userEvent.setup()
    render(<GanttView snapshot={input} />)

    expect(document.querySelector('[data-dependency-id="related-link"]')).toBeNull()
    await user.click(screen.getByText(/依赖与冲突导航/))
    const related = screen.getByRole('region', { name: '关联关系' })
    expect(related).toHaveTextContent('关联（不阻塞）')
    expect(related).not.toHaveTextContent('已确认依赖')
    expect(within(related).getByRole('button', { name: '打开关联任务：露营任务' })).toBeInTheDocument()
    expect(within(related).getByRole('button', { name: '打开关联任务：装备清单' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '依赖关系' }).querySelectorAll('[data-dependency-reference]')).toHaveLength(1)
  })

  it('collapses a large critical report by default and lists every tied and disconnected title on disclosure', async () => {
    const user = userEvent.setup()
    render(<GanttView snapshot={snapshot([
      makeTask({ id: 'root', title: '根任务', plannedStart: '2026-11-01', plannedEnd: '2026-11-02' }),
      makeTask({ id: 'left', title: '左分支', plannedStart: '2026-11-03', plannedEnd: '2026-11-05' }),
      makeTask({ id: 'right', title: '右分支', plannedStart: '2026-11-03', plannedEnd: '2026-11-05' }),
      makeTask({ id: 'finish', title: '收尾任务', plannedStart: '2026-11-06', plannedEnd: '2026-11-09' }),
      makeTask({ id: 'independent', title: '独立任务', plannedStart: '2026-11-01', plannedEnd: '2026-11-09' }),
    ], [
      dependency('root-left', 'root', 'left'),
      dependency('root-right', 'root', 'right'),
      dependency('left-finish', 'left', 'finish'),
      dependency('right-finish', 'right', 'finish'),
    ])} />)

    const disclosure = document.querySelector<HTMLDetailsElement>('details.gantt-critical-summary')
    expect(disclosure).not.toBeNull()
    expect(disclosure).not.toHaveAttribute('open')
    await user.click(disclosure!.querySelector('summary')!)
    const criticalTasks = screen.getByRole('list', { name: '关键路径任务' })
    expect(within(criticalTasks).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '根任务', '独立任务', '左分支', '右分支', '收尾任务',
    ])
    expect(criticalTasks).not.toHaveTextContent('→')
  })

  it('gives native scheduled and unscheduled bars logical identity without duplicate primary targets', () => {
    render(<GanttView snapshot={snapshot([
      makeTask({ id: 'scheduled', title: '排期任务', plannedStart: '2026-11-18', plannedEnd: '2026-11-19' }),
      makeTask({ id: 'unscheduled', title: '未排期任务', plannedStart: null, plannedEnd: null }),
    ])} />)

    const scheduled = document.querySelector<HTMLButtonElement>('[data-bar-task-id="scheduled"]')!
    const unscheduled = document.querySelector<HTMLButtonElement>('[data-timeline-task-id="unscheduled"] .gantt-unscheduled-open')!
    expect(scheduled).toHaveAttribute('data-primary-task', 'scheduled')
    expect(unscheduled).toHaveAttribute('data-primary-task', 'unscheduled')
    scheduled.focus()
    expect(activePrimaryTaskTarget()).toBe(scheduled)
    expect(getPrimaryTaskTargets().map((target) => target.dataset.primaryTask)).toEqual(['scheduled', 'unscheduled'])
    unscheduled.focus()
    expect(activePrimaryTaskTarget()).toBe(unscheduled)
    expect(getPrimaryTaskTargets()).toHaveLength(2)
  })

  it('is integrated into application navigation and opens the existing date editor', async () => {
    getSnapshotMock.mockResolvedValue(snapshot([
      makeTask({ id: 'integrated', title: '集成排期', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
    ]))
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByText('当前快照版本：0，共 1 项任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '甘特图' }))
    const scheduled = screen.getByRole('listitem', { name: '甘特任务：集成排期' })
    expect(scheduled).toHaveTextContent('2026-11-18 → 2026-11-18（1 天）')
    expect(screen.queryByText('已有排期和依赖冲突将在这里展示。')).not.toBeInTheDocument()

    await user.click(within(scheduled).getByRole('button', { name: /^打开任务：集成排期/ }))
    const card = screen.getByRole('complementary', { name: '任务检查器：集成排期' })
    // Cold selection is the clean card; the full editor is an explicit ⋯ action.
    expect(within(card).queryByRole('region', { name: '编辑任务：集成排期' })).not.toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: '卡片更多操作' }))
    await user.click(within(card).getByRole('button', { name: '打开完整编辑器' }))
    const editor = await screen.findByRole('region', { name: '编辑任务：集成排期' }, { timeout: 5000 })
    expect(within(editor).getByLabelText('计划开始')).toHaveValue('2026-11-18')
    expect(within(editor).getByLabelText('计划结束')).toHaveValue('2026-11-18')
  })
})
