import { describe, expect, it } from 'vitest'
import { ValidationError } from '../src/server/command-service'
import { getAvailability } from '../src/shared/availability'
import { getTaskMap } from '../src/shared/task-map'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

describe('general task relations', () => {
  it('stores related tasks as a non-blocking unordered relation without hiding dependency validation', () => {
    const tasks = ['a', 'b', 'c'].map((id) => makeTask({ id, title: id.toUpperCase() }))
    const harness = createCommandHarness(tasks)

    harness.execute([{
      type: 'dependency.add', predecessorId: 'a', successorId: 'b',
      kind: 'related', source: 'human-report',
    }])

    expect(harness.store.read().dependencies[0]).toMatchObject({
      predecessorId: 'a', successorId: 'b', kind: 'related', source: 'human-report',
    })
    expect(getAvailability(harness.store.read(), 'a').status).toBe('ready')
    expect(getAvailability(harness.store.read(), 'b').status).toBe('ready')

    expect(() => harness.execute([{
      type: 'dependency.add', predecessorId: 'b', successorId: 'a',
      kind: 'related', source: 'human-report',
    }])).toThrow(ValidationError)

    harness.execute([
      {
        type: 'dependency.add', predecessorId: 'b', successorId: 'c',
        kind: 'related', source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'c', successorId: 'a',
        kind: 'related', source: 'human-report',
      },
    ])
    expect(harness.store.read().dependencies).toHaveLength(3)
    expect(getAvailability(harness.store.read(), 'c').status).toBe('ready')
  })

  it('inherits a parent successor dependency into its unfinished descendants until the acceptance handoff', () => {
    const parent = makeTask({ id: 'parent', title: '准备旅行', stageId: 'acceptance' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '购买车票', stageId: 'acceptance' })
    // MIGRATED: acceptance now unblocks by design, so this inheritance pin keeps
    // its original blocked setup with a genuine work-stage predecessor.
    const predecessor = makeTask({ id: 'predecessor', title: '确认假期', stageId: 'work' })
    const harness = createCommandHarness([parent, child, predecessor])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'predecessor', successorId: 'parent', source: 'human-report',
    }])

    expect(getAvailability(harness.store.read(), 'child')).toMatchObject({
      status: 'blocked', blockingDependencyIds: ['dependency-1'],
    })

    harness.execute([{
      type: 'task.stage.change', taskId: 'predecessor', stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    }])
    expect(harness.store.read().tasks.find((task) => task.id === 'predecessor')?.stageId).toBe('acceptance')
    expect(getAvailability(harness.store.read(), 'child')).toEqual({
      status: 'ready', reasons: [], blockingDependencyIds: [],
    })

    harness.execute([{ type: 'task.complete', taskId: 'predecessor' }])
    expect(getAvailability(harness.store.read(), 'child').status).toBe('ready')
  })

  it('keeps a parent active for explicit completion after its last leaf completes', () => {
    const parent = makeTask({ id: 'parent', title: '准备旅行', stageId: 'acceptance' })
    const first = makeTask({ id: 'first', parentId: 'parent', title: '确认日期', stageId: 'acceptance' })
    const second = makeTask({ id: 'second', parentId: 'parent', title: '购买车票', stageId: 'acceptance' })
    const harness = createCommandHarness([parent, first, second])

    expect(() => harness.execute([{ type: 'task.complete', taskId: 'parent' }])).toThrow(ValidationError)
    harness.execute([{ type: 'task.complete', taskId: 'first' }])
    expect(harness.store.read().tasks.find((task) => task.id === 'parent')?.lifecycle).toBe('active')
    harness.execute([{ type: 'task.complete', taskId: 'second' }])

    expect(harness.store.read().tasks.find((task) => task.id === 'parent')?.lifecycle).toBe('active')
    harness.execute([{ type: 'task.complete', taskId: 'parent' }])
    expect(harness.store.read().tasks.find((task) => task.id === 'parent')?.lifecycle).toBe('done')
  })

  it('unlocks a parent successor at the acceptance gate while the parent still needs explicit owner completion', () => {
    const parent = makeTask({ id: 'parent', title: '准备旅行', stageId: 'acceptance' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '购买车票', stageId: 'acceptance' })
    const successor = makeTask({ id: 'successor', title: '出发', stageId: 'acceptance' })
    const harness = createCommandHarness([parent, child, successor])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'parent', successorId: 'successor', source: 'human-report',
    }])
    harness.execute([{ type: 'task.complete', taskId: 'child' }])

    const afterChild = harness.store.read()
    expect(afterChild.tasks.find((task) => task.id === 'parent')?.lifecycle).toBe('active')
    // MIGRATED: the approved handoff semantics unlock the successor at 待验收;
    // owner completion is still an explicit command and keeps the successor ready.
    expect(getAvailability(afterChild, 'successor')).toEqual({
      status: 'ready', reasons: [], blockingDependencyIds: [],
    })
    harness.execute([{ type: 'task.complete', taskId: 'parent' }])
    const afterParent = harness.store.read()
    expect(afterParent.tasks.find((task) => task.id === 'parent')?.lifecycle).toBe('done')
    expect(getAvailability(afterParent, 'successor').status).toBe('ready')
  })

  it('does not treat an empty legacy outcome as a task-map defect', () => {
    const task = makeTask({ id: 'ordinary', title: '买牛奶', outcome: '', nextAction: '买牛奶' })
    expect(getTaskMap({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })[0].badges)
      .not.toContain('missing-outcome')
  })
})
