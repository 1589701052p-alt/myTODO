import { describe, expect, it } from 'vitest'
import type { Task } from '../src/shared/model'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

// 并行子任务自动排序在命令层的表现。设计：docs/superpowers/specs/2026-12-15-parallel-sibling-auto-order-design.md

type Harness = ReturnType<typeof createCommandHarness>

const parent = () => makeTask({ id: 'parent', title: '上级' })
const child = (id: string, order: number, overrides: Partial<Task> = {}) =>
  makeTask({ id, parentId: 'parent', order, stageId: 'acceptance', ...overrides })

function sequence(harness: Harness, parentId = 'parent'): string[] {
  return harness.store.read().tasks
    .filter((task) => task.parentId === parentId)
    .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((task) => task.id)
}

function lifecycle(harness: Harness, taskId: string): Task['lifecycle'] {
  return harness.store.read().tasks.find((task) => task.id === taskId)!.lifecycle
}

describe('parallel sibling auto-order', () => {
  it('sinks a completed parallel child below its siblings', () => {
    const harness = createCommandHarness([parent(), child('a', 0), child('b', 1), child('c', 2)])

    harness.execute([{ type: 'task.complete', taskId: 'b' }])

    expect(sequence(harness)).toEqual(['a', 'c', 'b'])
    expect(lifecycle(harness, 'b')).toBe('done')
  })

  it('leaves a sequential step where it is', () => {
    const harness = createCommandHarness([parent(), child('s1', 0), child('s2', 1)])
    harness.execute([{
      type: 'dependency.add', predecessorId: 's1', successorId: 's2',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    }])

    harness.execute([{ type: 'task.complete', taskId: 's1' }])

    expect(sequence(harness)).toEqual(['s1', 's2'])
    expect(lifecycle(harness, 's1')).toBe('done')
  })

  it('creates a new child above the completed ones', () => {
    const harness = createCommandHarness([
      parent(), child('a', 0), child('c', 1), child('b', 2, { lifecycle: 'done' }),
    ])

    harness.execute([{ type: 'task.create', input: { title: '新步骤', parentId: 'parent' } }])

    expect(sequence(harness)).toEqual(['a', 'c', 'task-1', 'b'])
  })

  it('creates a new child after the last open one without moving a done sibling above it', () => {
    const harness = createCommandHarness([
      parent(), child('a', 0), child('b', 1, { lifecycle: 'done' }), child('c', 2),
    ])

    harness.execute([{ type: 'task.create', input: { title: '新步骤', parentId: 'parent' } }])

    expect(sequence(harness)).toEqual(['a', 'b', 'c', 'task-1'])
  })

  it('reopens a done child to the bottom of the open ones', () => {
    const harness = createCommandHarness([
      parent(), child('a', 0), child('b', 1, { lifecycle: 'done' }), child('c', 2),
    ])

    harness.execute([{ type: 'task.reopen', taskId: 'b' }])

    expect(sequence(harness)).toEqual(['a', 'c', 'b'])
    expect(lifecycle(harness, 'b')).toBe('active')
  })

  it('leaves a reopened sequential step where it is', () => {
    const harness = createCommandHarness([
      parent(), child('s1', 0, { lifecycle: 'done' }), child('s2', 1),
    ])
    harness.execute([{
      type: 'dependency.add', predecessorId: 's1', successorId: 's2',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    }])

    harness.execute([{ type: 'task.reopen', taskId: 's1' }])

    // A chain keeps its order: the predecessor stays ahead of its successor.
    expect(sequence(harness)).toEqual(['s1', 's2'])
    expect(lifecycle(harness, 's1')).toBe('active')
  })

  it('never moves what the user moved', () => {
    const harness = createCommandHarness([parent(), child('a', 0), child('b', 1), child('c', 2)])
    // The user drags a below c: b, c, a.
    harness.execute([{ type: 'task.move', taskId: 'a', parentId: 'parent', order: 3 }])
    expect(sequence(harness)).toEqual(['b', 'c', 'a'])

    harness.execute([{ type: 'task.complete', taskId: 'b' }])

    expect(sequence(harness)).toEqual(['c', 'a', 'b'])
  })

  it('does not disturb a done sibling the user dragged above open ones', () => {
    const harness = createCommandHarness([
      parent(), child('a', 0), child('b', 1, { lifecycle: 'done' }), child('c', 2),
    ])
    harness.execute([
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
    ])
    expect(sequence(harness)).toEqual(['b', 'a', 'c'])

    harness.execute([{ type: 'task.create', input: { title: '新步骤', parentId: 'parent' } }])

    expect(sequence(harness)).toEqual(['b', 'a', 'c', 'task-1'])
  })

  it('undoes completion and the sink together, and redo sinks again', () => {
    const harness = createCommandHarness([parent(), child('a', 0), child('b', 1), child('c', 2)])
    const completion = harness.execute([{ type: 'task.complete', taskId: 'b' }])
    expect(sequence(harness)).toEqual(['a', 'c', 'b'])

    harness.execute([{ type: 'changeset.undo', changeSetId: completion.changeSetId }])
    expect(sequence(harness)).toEqual(['a', 'b', 'c'])
    expect(lifecycle(harness, 'b')).toBe('active')

    const undoSet = harness.store.listChangeSets().at(-1)!
    harness.execute([{ type: 'changeset.undo', changeSetId: undoSet.id }])
    expect(sequence(harness)).toEqual(['a', 'c', 'b'])
    expect(lifecycle(harness, 'b')).toBe('done')
  })

  it('attributes the sink to the completing operation', () => {
    const harness = createCommandHarness([parent(), child('a', 0), child('b', 1), child('c', 2)])

    const result = harness.execute([
      { type: 'task.complete', taskId: 'b' },
      { type: 'task.complete', taskId: 'c' },
    ])
    const changeSet = harness.store.getChangeSet(result.changeSetId)!
    const bChange = changeSet.changes.find((change) => change.entityType === 'task' && change.entityId === 'b')!
    expect(bChange.operationIndexes).toEqual([0])
    expect(sequence(harness)).toEqual(['a', 'b', 'c'])

    harness.execute([{ type: 'changeset.undo', changeSetId: result.changeSetId, operationIndex: 0 }])
    expect(sequence(harness)).toEqual(['a', 'b', 'c'])
    expect(lifecycle(harness, 'b')).toBe('active')
    expect(lifecycle(harness, 'c')).toBe('done')
  })

  it('touches only the completing task and the siblings it must shift', () => {
    const harness = createCommandHarness([
      parent(), child('a', 0), child('b', 1), child('c', 2),
      makeTask({ id: 'other-parent' }), makeTask({ id: 'x', parentId: 'other-parent', order: 0 }),
    ])

    const completion = harness.execute([{ type: 'task.complete', taskId: 'b' }])
    expect(completion.changedTaskIds).toEqual(['b'])

    const creation = harness.execute([{ type: 'task.create', input: { title: '新步骤', parentId: 'parent' } }])
    expect([...creation.changedTaskIds].sort()).toEqual(['b', 'task-1'])
    expect(sequence(harness, 'other-parent')).toEqual(['x'])
  })

  it('leaves roots and archived siblings alone', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'root-a', order: 0, stageId: 'acceptance' }),
      makeTask({ id: 'root-b', order: 1 }),
      parent(), child('a', 0), child('archived', 1, { lifecycle: 'archived' }),
    ])

    harness.execute([{ type: 'task.complete', taskId: 'root-a' }])
    expect(harness.store.read().tasks.filter((task) => task.parentId === null).map((task) => [task.id, task.order]))
      .toEqual([['root-a', 0], ['root-b', 1], ['parent', 0]])

    harness.execute([{ type: 'task.create', input: { title: '新步骤', parentId: 'parent' } }])
    expect(sequence(harness)).toEqual(['a', 'archived', 'task-1'])
  })
})
