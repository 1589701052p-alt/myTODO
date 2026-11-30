import { describe, expect, it } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { getTaskDeletionImpact } from '../src/shared/task-deletion'
import { makeTask } from './factories'

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 9, tasks, dependencies, progressEntries }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  kind: Dependency['kind'] = 'finish-to-start',
  source: Dependency['source'] = 'human-report',
): Dependency {
  return { id, predecessorId, successorId, kind, source, revision: 0 }
}

function progress(id: string, taskId: string): ProgressEntry {
  return {
    id,
    taskId,
    kind: 'human-report',
    summary: id,
    observedStageId: null,
    externalRef: null,
    observedAt: '2026-02-01T10:00:00.000Z',
    createdAt: '2026-02-01T10:00:00.000Z',
    conflict: false,
    revision: 0,
  }
}

function ids<T extends { id: string }>(items: readonly T[]): string[] {
  return items.map((item) => item.id)
}

describe('getTaskDeletionImpact', () => {
  it('collects the root subtree and every affected entity in snapshot order without mutating the snapshot', () => {
    const root = makeTask({ id: 'root', title: 'Root' })
    const child = makeTask({ id: 'child', parentId: 'root', originTaskId: 'root', title: 'Child' })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: 'Grandchild' })
    const externalOrigin = makeTask({ id: 'external-origin', originTaskId: 'grandchild', title: 'External origin' })
    const externalRelated = makeTask({ id: 'external-related', title: 'External related' })
    const externalPredecessor = makeTask({ id: 'external-predecessor', title: 'External predecessor' })
    const externalOriginOther = makeTask({
      id: 'external-origin-other',
      originTaskId: 'external-origin',
      title: 'Origin outside deletion set',
    })
    const unrelated = makeTask({ id: 'unrelated', title: 'Unrelated' })
    const tasks = [
      externalRelated,
      child,
      externalOrigin,
      grandchild,
      root,
      externalOriginOther,
      unrelated,
      externalPredecessor,
    ]
    const dependencies = [
      dependency('dep-external-fs', 'external-related', 'unrelated', 'finish-to-start'),
      dependency('dep-fs-in', 'external-predecessor', 'grandchild', 'finish-to-start', 'ai-suggested'),
      dependency('dep-related-out', 'root', 'external-related', 'related', 'ai-suggested'),
      dependency('dep-internal-fs', 'root', 'child', 'finish-to-start'),
      dependency('dep-related-reverse', 'child', 'external-predecessor', 'related'),
      dependency('dep-external-related', 'external-origin', 'external-origin-other', 'related'),
    ]
    const progressEntries = [
      progress('progress-external', 'external-origin'),
      progress('progress-root-a', 'root'),
      progress('progress-child', 'child'),
      progress('progress-unrelated', 'unrelated'),
      progress('progress-grandchild', 'grandchild'),
      progress('progress-root-b', 'root'),
    ]
    const state = snapshot(tasks, dependencies, progressEntries)
    const before = structuredClone(state)

    const impact = getTaskDeletionImpact(state, 'root')

    expect(impact).not.toBeNull()
    const result = impact!
    expect(result.rootTaskId).toBe('root')
    expect(ids(result.tasks)).toEqual(['child', 'grandchild', 'root'])
    expect(ids(result.dependencies)).toEqual([
      'dep-fs-in',
      'dep-related-out',
      'dep-internal-fs',
      'dep-related-reverse',
    ])
    expect(ids(result.progressEntries)).toEqual([
      'progress-root-a',
      'progress-child',
      'progress-grandchild',
      'progress-root-b',
    ])
    expect(ids(result.originTasksToDetach)).toEqual(['external-origin'])
    expect(state).toEqual(before)
  })

  it('keeps tasks linked only by ordinary relations outside the deletion set', () => {
    const root = makeTask({ id: 'root' })
    const related = makeTask({ id: 'related' })
    const predecessor = makeTask({ id: 'predecessor' })
    const externalOrigin = makeTask({ id: 'origin', originTaskId: 'related' })
    const state = snapshot([root, related, predecessor, externalOrigin], [
      dependency('dep-related', 'root', 'related', 'related'),
      dependency('dep-fs', 'predecessor', 'root', 'finish-to-start'),
      dependency('dep-external-only', 'related', 'predecessor', 'related'),
    ], [
      progress('progress-related', 'related'),
    ])

    const result = getTaskDeletionImpact(state, 'root')!

    expect(ids(result.tasks)).toEqual(['root'])
    expect(ids(result.dependencies)).toEqual(['dep-related', 'dep-fs'])
    expect(ids(result.progressEntries)).toEqual([])
    expect(ids(result.originTasksToDetach)).toEqual([])
  })

  it('returns null when the root task is missing', () => {
    const task = makeTask({ id: 'existing' })
    const state = snapshot([task], [
      dependency('dep', 'missing', 'existing', 'finish-to-start'),
    ], [
      progress('progress', 'existing'),
    ])

    expect(getTaskDeletionImpact(state, 'missing')).toBeNull()
  })

  it('terminates malformed parent cycles and deduplicates repeated entity IDs', () => {
    const rootFirst = makeTask({ id: 'root', parentId: 'child' })
    const childFirst = makeTask({ id: 'child', parentId: 'root' })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child' })
    const rootDuplicate = makeTask({ id: 'root', parentId: 'grandchild' })
    const childDuplicate = makeTask({ id: 'child', parentId: 'grandchild' })
    const externalOrigin = makeTask({ id: 'outside', originTaskId: 'grandchild' })
    const externalOriginDuplicate = makeTask({ id: 'outside', originTaskId: 'root' })
    const state = snapshot([
      rootFirst,
      childFirst,
      grandchild,
      rootDuplicate,
      childDuplicate,
      externalOrigin,
      externalOriginDuplicate,
    ], [
      dependency('dep-repeated', 'root', 'child', 'finish-to-start'),
      dependency('dep-repeated', 'child', 'grandchild', 'related'),
      dependency('dep-external-only', 'outside', 'missing', 'finish-to-start'),
    ], [
      progress('entry-repeated', 'root'),
      progress('entry-repeated', 'grandchild'),
      progress('entry-external', 'outside'),
    ])
    const before = structuredClone(state)

    const result = getTaskDeletionImpact(state, 'root')!

    expect(ids(result.tasks)).toEqual(['root', 'child', 'grandchild'])
    expect(ids(result.dependencies)).toEqual(['dep-repeated'])
    expect(ids(result.progressEntries)).toEqual(['entry-repeated'])
    expect(ids(result.originTasksToDetach)).toEqual(['outside'])
    expect(state).toEqual(before)
  })
})
