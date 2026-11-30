import { describe, expect, it } from 'vitest'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

describe('completed parent command rules', () => {
  it.each([
    { lifecycle: 'done', pattern: /已结束的目标.*已完成.*明确重开/ },
    { lifecycle: 'archived', pattern: /已结束的目标.*已归档.*恢复/ },
    { lifecycle: 'discarded', pattern: /已结束的目标.*已废弃.*恢复/ },
  ] as const)('rejects a new unfinished child beneath a $lifecycle parent with actionable Chinese feedback', ({ lifecycle, pattern }) => {
    const parent = makeTask({ id: 'parent', title: '已结束的目标', lifecycle })
    const harness = createCommandHarness([parent])
    const before = harness.store.read()

    expect(() => harness.execute([{
      type: 'task.create', input: { id: 'child', parentId: 'parent', title: '新的未完成步骤' },
    }])).toThrow(pattern)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toHaveLength(0)
  })

  it.each([
    { lifecycle: 'done', title: '已经验收', pattern: /已经验收.*已完成.*明确重开/ },
    { lifecycle: 'archived', title: '已经收起', pattern: /已经收起.*已归档.*恢复/ },
    { lifecycle: 'discarded', title: '已经放弃', pattern: /已经放弃.*已废弃.*恢复/ },
  ] as const)('rejects moving unfinished work into a $lifecycle parent but still allows display-only sibling reordering', ({ lifecycle, title, pattern }) => {
    const closedParent = makeTask({ id: 'closed-parent', title, lifecycle })
    const activeParent = makeTask({ id: 'active-parent', title: '活动目标' })
    const first = makeTask({ id: 'first', parentId: 'closed-parent', title: '既有步骤一', order: 0 })
    const second = makeTask({ id: 'second', parentId: 'closed-parent', title: '既有步骤二', order: 1 })
    const outside = makeTask({ id: 'outside', parentId: 'active-parent', title: '待移入工作' })
    const harness = createCommandHarness([closedParent, activeParent, first, second, outside])
    const before = harness.store.read()

    expect(() => harness.execute([{
      type: 'task.move', taskId: 'outside', parentId: 'closed-parent', order: 2,
    }])).toThrow(pattern)
    expect(harness.store.read()).toEqual(before)

    expect(() => harness.execute([{
      type: 'task.move', taskId: 'second', parentId: 'closed-parent', order: 0,
    }])).not.toThrow()
  })

  it.each(['done', 'archived', 'discarded'] as const)('allows display-only re-parenting of a %s task itself', (lifecycle) => {
    const closed = makeTask({ id: 'closed', title: '已结束任务', lifecycle })
    const target = makeTask({ id: 'target', title: '活动目标' })
    const harness = createCommandHarness([closed, target])

    expect(() => harness.execute([{
      type: 'task.move', taskId: 'closed', parentId: 'target', order: 0,
    }])).not.toThrow()
    expect(harness.store.read().tasks.find((task) => task.id === 'closed')).toMatchObject({
      parentId: 'target', lifecycle,
    })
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
