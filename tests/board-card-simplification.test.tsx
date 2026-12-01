// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ValidationError } from '../src/server/command-service'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildSequenceReorderOperations } from '../src/web/components/create/create-operations'
import { BoardView } from '../src/web/views/BoardView'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

function snapshot(tasks: Task[], dependencies: Dependency[] = [], progressEntries: ProgressEntry[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries }
}

function relation(id: string, predecessorId: string, successorId: string, kind: Dependency['kind'] = 'finish-to-start', role: Dependency['role'] = 'manual'): Dependency {
  return { id, predecessorId, successorId, kind, role, source: 'human-report', revision: 0 }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('quiet general task cards', () => {
  it('omits empty, duplicate and advanced fields from a newly created task', () => {
    const task = makeTask({ id: 'milk', title: '买牛奶', nextAction: '买牛奶' })
    render(<BoardView snapshot={snapshot([task])} submitCommand={vi.fn()} />)

    const card = screen.getByRole('article', { name: '任务卡片：买牛奶' })
    expect(within(card).queryByText('目标：独立任务')).not.toBeInTheDocument()
    expect(within(card).queryByText('下一行动：买牛奶')).not.toBeInTheDocument()
    expect(within(card).queryByText('买牛奶', { selector: '.board-card-next' })).not.toBeInTheDocument()
    expect(within(card).queryByText(/截止：未设置/)).not.toBeInTheDocument()
    expect(within(card).queryByText(/暂无外部证据/)).not.toBeInTheDocument()
    expect(within(card).queryByText('完整信息')).not.toBeInTheDocument()
    expect(within(card).queryByText(/执行清单/)).not.toBeInTheDocument()
    expect(within(card).queryByText('完成条件：0/0')).not.toBeInTheDocument()
    expect(within(card).queryByText('执行', { selector: '.board-stage-badge' })).not.toBeInTheDocument()
    expect(within(card).getByLabelText('调整阶段：买牛奶')).toHaveValue('work')
    expect(within(card).queryByText('拖动')).not.toBeInTheDocument()
    expect(card.querySelector('.board-card-dot')).not.toBeNull()
  })

  it('offers a single useful prompt when no first action exists', () => {
    const task = makeTask({ id: 'unclear', title: '整理旅行资料', nextAction: '' })
    render(<BoardView snapshot={snapshot([task])} submitCommand={vi.fn()} onEditTask={vi.fn()} />)
    const card = screen.getByRole('article', { name: '任务卡片：整理旅行资料' })
    expect(within(card).getByRole('button', { name: '规划第一步：整理旅行资料' })).toBeInTheDocument()
    expect(card).not.toHaveTextContent('下一行动：尚未填写')
  })

  it('shows only real interventions and makes every relationship navigable', async () => {
    const current = makeTask({
      id: 'current', title: '准备装备', nextAction: '检查帐篷', hardDue: '2026-12-01',
      waitingFor: { person: '同行伙伴', since: '2026-11-20', nextFollowUp: null, note: '' },
      criteria: [{ id: 'criterion', text: '装备齐全', required: true, satisfied: false }],
      checklist: [{ id: 'check', text: '检查睡袋', done: false }],
    })
    const before = makeTask({ id: 'before', title: '确认日期' })
    const after = makeTask({ id: 'after', title: '装车出发' })
    const related = makeTask({ id: 'related', title: '露营清单' })
    const evidence: ProgressEntry = {
      id: 'evidence', taskId: current.id, kind: 'external-evidence', summary: '装备照片待核对',
      observedStageId: 'work', externalRef: { kind: 'other', label: '装备照片' },
      observedAt: '2026-11-20T08:00:00.000Z', createdAt: '2026-11-20T08:00:00.000Z', conflict: true, revision: 1,
    }
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    render(<BoardView
      snapshot={snapshot([current, before, after, related], [
        relation('before-current', 'before', 'current'),
        relation('current-after', 'current', 'after'),
        relation('current-related', 'current', 'related', 'related'),
      ], [evidence])}
      submitCommand={vi.fn()}
      onEditTask={onEditTask}
    />)

    const card = screen.getByRole('article', { name: '任务卡片：准备装备' })
    expect(within(card).getByText('检查帐篷')).toBeInTheDocument()
    expect(within(card).queryByText('下一行动：检查帐篷')).not.toBeInTheDocument()
    expect(within(card).getByText(/硬截止：2026-12-01/)).toBeInTheDocument()
    expect(within(card).getByText(/等待对象：同行伙伴/)).toBeInTheDocument()
    expect(within(card).getByText('证据存在冲突，需人工核对')).toBeInTheDocument()
    expect(within(card).getByText(/完成条件/)).toBeInTheDocument()
    expect(within(card).getByText('执行清单（0/1 项完成）')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: '该任务依赖于：确认日期' }))
    await user.click(within(card).getByRole('button', { name: '装车出发 依赖于该任务' }))
    await user.click(within(card).getByRole('button', { name: '关联任务：露营清单' }))
    expect(onEditTask.mock.calls).toEqual([['before'], ['after'], ['related']])
  })

  it('labels AI-suggested card links as non-blocking instead of confirmed dependencies', () => {
    const current = makeTask({ id: 'current', title: '准备装备' })
    const suggestion = makeTask({ id: 'suggestion', title: '确认日期' })
    render(<BoardView
      snapshot={snapshot([current, suggestion], [{
        ...relation('suggested', 'suggestion', 'current'), source: 'ai-suggested',
      }])}
      submitCommand={vi.fn()}
      onEditTask={vi.fn()}
    />)

    const card = screen.getByRole('article', { name: '任务卡片：准备装备' })
    expect(card).toHaveTextContent('可推进')
    expect(card).not.toHaveTextContent('执行状态：')
    expect(within(card).getByRole('button', { name: 'AI 建议前置任务：确认日期（不阻塞）' })).toBeInTheDocument()
    expect(within(card).queryByText('该任务依赖于：确认日期')).not.toBeInTheDocument()
  })

  it('reuses guided creation for a successor and a related task', async () => {
    const current = makeTask({ id: 'current', title: '确认日期' })
    const onCreateRelated = vi.fn()
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([current])} submitCommand={vi.fn()} onCreateRelated={onCreateRelated} />)
    const card = screen.getByRole('article', { name: '任务卡片：确认日期' })

    await user.click(within(card).getByText('添加关系'))
    await user.click(within(card).getByRole('button', { name: '新建后续任务' }))
    await user.click(within(card).getByRole('button', { name: '新建关联任务' }))
    expect(onCreateRelated.mock.calls).toEqual([['successor', 'current'], ['related', 'current']])
  })
})

describe('parent acceptance guidance', () => {
  it('says all steps await owner acceptance and disables new unfinished work under a completed parent', async () => {
    const activeParent = makeTask({ id: 'active-parent', title: '准备露营' })
    const doneChild = makeTask({ id: 'done-child', parentId: activeParent.id, title: '准备装备', lifecycle: 'done', stageId: 'acceptance' })
    const doneParent = makeTask({ id: 'done-parent', title: '已结束目标', lifecycle: 'done', stageId: 'acceptance' })
    const doneParentChild = makeTask({ id: 'done-parent-child', parentId: doneParent.id, title: '旧步骤', lifecycle: 'done', stageId: 'acceptance' })
    const user = userEvent.setup()
    render(<BoardView
      snapshot={snapshot([activeParent, doneChild, doneParent, doneParentChild])}
      submitCommand={vi.fn()}
      onCreateRelated={vi.fn()}
    />)

    expect(screen.getByRole('region', { name: '目标汇总：准备露营' })).toHaveTextContent('所有步骤已完成，待确认完成')
    const completedRollup = screen.getByRole('region', { name: '目标汇总：已结束目标' })
    expect(within(completedRollup).getByRole('button', { name: '新建子任务' })).toBeDisabled()
    await user.click(within(completedRollup).getByText('步骤顺序（1 项）'))
    expect(within(completedRollup).getByRole('button', { name: '下移步骤：旧步骤' })).toBeDisabled()
  })
})

describe('blocked forward movement', () => {
  it('asks before an exceptional forward stage change but never blocks rework', async () => {
    const predecessor = makeTask({ id: 'before', title: '确认日期' })
    const current = makeTask({ id: 'current', title: '准备装备', stageId: 'work' })
    const blockedSnapshot = snapshot([predecessor, current], [relation('before-current', 'before', 'current')])
    const submitCommand = vi.fn().mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    const view = render(<BoardView snapshot={blockedSnapshot} submitCommand={submitCommand} />)

    await user.selectOptions(screen.getByLabelText('调整阶段：准备装备'), 'acceptance')
    expect(submitCommand).not.toHaveBeenCalled()
    await user.selectOptions(screen.getByLabelText('调整阶段：准备装备'), 'acceptance')
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)

    const atAcceptance = { ...current, stageId: 'acceptance' }
    view.rerender(<BoardView snapshot={snapshot([predecessor, atAcceptance], [relation('before-current', 'before', 'current')])} submitCommand={submitCommand} />)
    await user.selectOptions(screen.getByLabelText('调整阶段：准备装备'), 'work')
    expect(submitCommand).toHaveBeenCalledTimes(2)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})

describe('sequence step ordering', () => {
  it('atomically rewires only sequence edges when steps move', async () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const a = makeTask({ id: 'a', parentId: 'parent', title: '确认日期', order: 0 })
    const b = makeTask({ id: 'b', parentId: 'parent', title: '准备装备', order: 1 })
    const c = makeTask({ id: 'c', parentId: 'parent', title: '采购食物', order: 2 })
    const outside = makeTask({ id: 'outside', title: '请假获批' })
    const submitCommand = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<BoardView
      snapshot={snapshot([parent, a, b, c, outside], [
        relation('sequence-ab', 'a', 'b', 'finish-to-start', 'sequence'),
        relation('sequence-bc', 'b', 'c', 'finish-to-start', 'sequence'),
        relation('manual', 'outside', 'a'),
        relation('related', 'a', 'b', 'related'),
      ])}
      submitCommand={submitCommand}
    />)

    await user.click(screen.getByText('步骤顺序（3 项）'))
    await user.click(screen.getByRole('button', { name: '下移步骤：确认日期' }))
    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
      { type: 'dependency.remove', dependencyId: 'sequence-ab' },
      { type: 'dependency.remove', dependencyId: 'sequence-bc' },
      { type: 'dependency.add', predecessorId: 'b', successorId: 'a', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ], '调整步骤顺序')
    expect(submitCommand.mock.calls[0][0]).not.toContainEqual({ type: 'dependency.remove', dependencyId: 'manual' })
    expect(submitCommand.mock.calls[0][0]).not.toContainEqual({ type: 'dependency.remove', dependencyId: 'related' })
  })

  it('rolls back the complete reorder when a manual dependency would form a cycle', () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const tasks = [
      parent,
      makeTask({ id: 'a', parentId: 'parent', order: 0 }),
      makeTask({ id: 'b', parentId: 'parent', order: 1 }),
      makeTask({ id: 'c', parentId: 'parent', order: 2 }),
    ]
    const harness = createCommandHarness(tasks)
    harness.execute([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ])
    const before = harness.store.read()
    const operations = buildSequenceReorderOperations(before, 'parent', ['c', 'b', 'a'])

    expect(() => harness.execute(operations)).toThrow(ValidationError)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toHaveLength(1)
  })
})
