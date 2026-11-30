import { describe, expect, it } from 'vitest'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

describe('completed parent command rules', () => {
  it.each(['done', 'archived'] as const)('rejects a new unfinished child beneath a %s parent with actionable Chinese feedback', (lifecycle) => {
    const parent = makeTask({ id: 'parent', title: '已结束的目标', lifecycle })
    const harness = createCommandHarness([parent])
    const before = harness.store.read()

    expect(() => harness.execute([{
      type: 'task.create', input: { id: 'child', parentId: 'parent', title: '新的未完成步骤' },
    }])).toThrow(/已结束的目标.*已完成或已归档.*重开/)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toHaveLength(0)
  })

  it('rejects moving unfinished work into a completed parent but still allows display-only sibling reordering', () => {
    const doneParent = makeTask({ id: 'done-parent', title: '已经验收', lifecycle: 'done' })
    const activeParent = makeTask({ id: 'active-parent', title: '活动目标' })
    const first = makeTask({ id: 'first', parentId: 'done-parent', title: '既有步骤一', order: 0 })
    const second = makeTask({ id: 'second', parentId: 'done-parent', title: '既有步骤二', order: 1 })
    const outside = makeTask({ id: 'outside', parentId: 'active-parent', title: '待移入工作' })
    const harness = createCommandHarness([doneParent, activeParent, first, second, outside])
    const before = harness.store.read()

    expect(() => harness.execute([{
      type: 'task.move', taskId: 'outside', parentId: 'done-parent', order: 2,
    }])).toThrow(/已经验收.*重开/)
    expect(harness.store.read()).toEqual(before)

    expect(() => harness.execute([{
      type: 'task.move', taskId: 'second', parentId: 'done-parent', order: 0,
    }])).not.toThrow()
  })
})

describe('task-level relationship validation feedback', () => {
  it('names both tasks when a directional dependency is duplicated', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'before', title: '确认日期' }),
      makeTask({ id: 'after', title: '准备装备' }),
    ])
    const operation = {
      type: 'dependency.add' as const, predecessorId: 'before', successorId: 'after',
      kind: 'finish-to-start' as const, role: 'manual' as const, source: 'human-report' as const,
    }
    harness.execute([operation])
    const before = harness.store.read()

    expect(() => harness.execute([operation])).toThrow(/准备装备.*依赖于.*确认日期.*已经存在.*重复/)
    expect(harness.store.read()).toEqual(before)
  })

  it('names both tasks when an unordered related link is duplicated in reverse', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'a', title: '露营任务' }),
      makeTask({ id: 'b', title: '装备清单' }),
    ])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'a', successorId: 'b', kind: 'related', source: 'human-report',
    }])

    expect(() => harness.execute([{
      type: 'dependency.add', predecessorId: 'b', successorId: 'a', kind: 'related', source: 'human-report',
    }])).toThrow(/露营任务.*装备清单.*已经关联.*重复/)
  })

  it('explains a cycle with task titles and preserves the whole snapshot', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'a', title: '确认日期' }),
      makeTask({ id: 'b', title: '准备装备' }),
    ])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report',
    }])
    const before = harness.store.read()

    expect(() => harness.execute([{
      type: 'dependency.add', predecessorId: 'b', successorId: 'a', kind: 'finish-to-start', source: 'human-report',
    }])).toThrow(/循环.*确认日期.*准备装备.*移除/)
    expect(harness.store.read()).toEqual(before)
  })

  it('rejects self-links and stale selected tasks in Chinese', () => {
    const harness = createCommandHarness([makeTask({ id: 'a', title: '露营任务' })])

    expect(() => harness.execute([{
      type: 'dependency.add', predecessorId: 'a', successorId: 'a', kind: 'related', source: 'human-report',
    }])).toThrow(/露营任务.*自身.*移除/)
    expect(() => harness.execute([{
      type: 'dependency.add', predecessorId: 'a', successorId: 'deleted', kind: 'finish-to-start', source: 'human-report',
    }])).toThrow(/关系任务.*不存在.*刷新.*重新选择/)
  })
})
