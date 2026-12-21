import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { ganttLevels, scopeSnapshotToLevel } from '../src/web/view-models/gantt-level'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 7, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

describe('ganttLevels', () => {
  it('lists only levels that have eligible tasks, ascending', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A' }),
      makeTask({ id: 'b', parentId: 'a', title: 'B' }),
      makeTask({ id: 'c', parentId: 'b', title: 'C' }),
    ])

    expect(ganttLevels(input)).toEqual([1, 2, 3])
    expect(ganttLevels(input, new Set(['a', 'b']))).toEqual([1, 2])
    expect(ganttLevels(input, new Set())).toEqual([])
  })

  it('treats a task whose parent is missing as level one', () => {
    const input = snapshot([makeTask({ id: 'orphan', parentId: 'ghost', title: '孤儿' })])

    expect(ganttLevels(input)).toEqual([1])
  })

  it('leaves closed tasks out of the levels', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A' }),
      makeTask({ id: 'b', parentId: 'a', title: 'B', lifecycle: 'done' }),
      makeTask({ id: 'c', parentId: 'a', title: 'C', lifecycle: 'archived' }),
      makeTask({ id: 'd', parentId: 'a', title: 'D', lifecycle: 'discarded' }),
    ])
    expect(ganttLevels(input)).toEqual([1])
  })

  it('never loops on a parent cycle', () => {
    const input = snapshot([
      makeTask({ id: 'x', parentId: 'y', title: 'X' }),
      makeTask({ id: 'y', parentId: 'x', title: 'Y' }),
    ])

    expect(ganttLevels(input)).toEqual([2])
  })
})

describe('scopeSnapshotToLevel', () => {
  it('scopes tasks and same-level dependencies to one level', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A' }),
      makeTask({ id: 'b1', parentId: 'a', title: 'B1' }),
      makeTask({ id: 'b2', parentId: 'a', title: 'B2' }),
    ], [
      dependency('a-b1', 'a', 'b1'),
      dependency('b1-b2', 'b1', 'b2'),
    ])

    const levelOne = scopeSnapshotToLevel(input, 1)
    expect(levelOne.tasks.map((task) => task.id)).toEqual(['a'])
    expect(levelOne.dependencies).toEqual([])
    expect(levelOne.revision).toBe(input.revision)
    expect(levelOne.progressEntries).toBe(input.progressEntries)

    const levelTwo = scopeSnapshotToLevel(input, 2)
    expect(levelTwo.tasks.map((task) => task.id)).toEqual(['b1', 'b2'])
    expect(levelTwo.dependencies.map((candidate) => candidate.id)).toEqual(['b1-b2'])
    // The source snapshot is never mutated.
    expect(input.tasks).toHaveLength(3)
    expect(input.dependencies).toHaveLength(2)
  })

  it('keeps an open child of a closed parent on its own level', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A', lifecycle: 'done' }),
      makeTask({ id: 'b', parentId: 'a', title: 'B' }),
    ])
    expect(ganttLevels(input)).toEqual([2])
    expect(scopeSnapshotToLevel(input, 2).tasks.map((task) => task.id)).toEqual(['b'])
    expect(scopeSnapshotToLevel(input, 1).tasks).toEqual([])
  })

  it('drops tasks outside the visible set', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A' }),
      makeTask({ id: 'b1', parentId: 'a', title: 'B1' }),
      makeTask({ id: 'b2', parentId: 'a', title: 'B2' }),
    ], [dependency('b1-b2', 'b1', 'b2')])

    const scoped = scopeSnapshotToLevel(input, 2, new Set(['b1']))

    expect(scoped.tasks.map((task) => task.id)).toEqual(['b1'])
    expect(scoped.dependencies).toEqual([])
  })
})
