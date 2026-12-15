import { beforeEach, describe, expect, it } from 'vitest'
import type { ChangeSet, EntityChange } from '../src/shared/commands'
import type { Task } from '../src/shared/model'
import {
  ancestorPath,
  buildDailyCompletions,
  completionTimes,
  effectiveChangeSets,
  levelLabel,
  summarizeRecentDays,
  taskLevel,
  type DailyCompletionDay,
} from '../src/web/view-models/daily-completions'
import { makeTask } from './factories'

let revision = 0

beforeEach(() => {
  revision = 0
})

function taskChange(before: Task | null, after: Task | null, operationIndexes?: number[]): EntityChange {
  return {
    entityType: 'task',
    entityId: (after ?? before)!.id,
    before,
    after,
    ...(operationIndexes ? { operationIndexes } : {}),
  }
}

interface ChangeSetInput {
  id: string
  createdAt: string
  changes: EntityChange[]
  undoOf?: string
  undoOperationIndex?: number
}

/** Local timestamps (no offset) keep the calendar day independent of the test runner's zone. */
function changeSet(input: ChangeSetInput): ChangeSet {
  revision += 1
  return {
    id: input.id,
    workspaceRevision: revision,
    actor: { type: 'human', id: 'owner' },
    reason: input.id,
    operations: [],
    changes: input.changes,
    createdAt: input.createdAt,
    ...(input.undoOf ? { undoOf: input.undoOf } : {}),
    ...(input.undoOperationIndex !== undefined ? { undoOperationIndex: input.undoOperationIndex } : {}),
  }
}

function withLifecycle(task: Task, lifecycle: Task['lifecycle']): Task {
  return { ...task, lifecycle }
}

describe('daily completions', () => {
  it('counts only tasks that are done now', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done' })
    const b = makeTask({ id: 'b', title: 'B' })
    const c = makeTask({ id: 'c', title: 'C', lifecycle: 'archived' })
    const d = makeTask({ id: 'd', title: 'D', lifecycle: 'discarded' })
    const changes = [
      changeSet({
        id: 'cs1',
        createdAt: '2026-12-10T10:00:00',
        changes: [
          taskChange(withLifecycle(a, 'active'), a),
          taskChange(b, withLifecycle(b, 'done')),
          taskChange(withLifecycle(c, 'active'), withLifecycle(c, 'done')),
        ],
      }),
      changeSet({
        id: 'cs2',
        createdAt: '2026-12-11T10:00:00',
        changes: [
          taskChange(withLifecycle(b, 'done'), b),
          taskChange(withLifecycle(c, 'done'), c),
          taskChange(withLifecycle(d, 'active'), withLifecycle(d, 'done')),
        ],
      }),
      changeSet({ id: 'cs3', createdAt: '2026-12-12T10:00:00', changes: [taskChange(withLifecycle(d, 'done'), d)] }),
    ]

    const days = buildDailyCompletions([a, b, c, d], changes)

    expect(days.map((day) => day.date)).toEqual(['2026-12-10'])
    expect(days[0].tasks.map((entry) => entry.task.id)).toEqual(['a'])
    expect(days[0].total).toBe(1)
    expect(days[0].tasks[0].completedAt).toBe('2026-12-10T10:00:00')
  })

  it('dates a task by its latest effective transition to done, not by later edits', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done', updatedAt: '2026-12-13T09:00:00' })
    const changes = [
      changeSet({ id: 'cs1', createdAt: '2026-12-10T10:00:00', changes: [taskChange(withLifecycle(a, 'active'), a)] }),
      changeSet({ id: 'cs2', createdAt: '2026-12-12T10:00:00', changes: [taskChange(a, { ...a, title: 'A 改' })] }),
      changeSet({ id: 'cs3', createdAt: '2026-12-13T09:00:00', changes: [taskChange(a, { ...a, title: 'A 改', order: 3 })] }),
    ]

    expect(completionTimes([a], changes).get('a')).toBe('2026-12-10T10:00:00')
    expect(buildDailyCompletions([a], changes).map((day) => day.date)).toEqual(['2026-12-10'])
  })

  it('ignores transitions in undone changesets', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done' })
    const complete = changeSet({ id: 'cs1', createdAt: '2026-12-10T10:00:00', changes: [taskChange(withLifecycle(a, 'active'), a)] })
    const undo = changeSet({ id: 'cs2', createdAt: '2026-12-11T10:00:00', undoOf: 'cs1', changes: [taskChange(a, withLifecycle(a, 'active'))] })
    const redo = changeSet({ id: 'cs3', createdAt: '2026-12-12T10:00:00', undoOf: 'cs2', changes: [taskChange(withLifecycle(a, 'active'), a)] })

    expect(effectiveChangeSets([complete, undo, redo]).map((entry) => entry.id)).toEqual(['cs1', 'cs3'])
    // The redo put the task back to done on 12-12: that is the completion that counts.
    expect(buildDailyCompletions([a], [complete, undo, redo]).map((day) => day.date)).toEqual(['2026-12-12'])
    // Without the redo the task is active again, so it is not counted at all.
    expect(buildDailyCompletions([withLifecycle(a, 'active')], [complete, undo])).toEqual([])
  })

  it('keeps the completion a per-operation undo did not revert', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done' })
    const b = makeTask({ id: 'b', title: 'B' })
    const batch = changeSet({
      id: 'cs1',
      createdAt: '2026-12-10T10:00:00',
      changes: [
        taskChange(withLifecycle(a, 'active'), a, [0]),
        taskChange(b, withLifecycle(b, 'done'), [1]),
      ],
    })
    const undoSecond = changeSet({
      id: 'cs2',
      createdAt: '2026-12-11T10:00:00',
      undoOf: 'cs1',
      undoOperationIndex: 1,
      changes: [taskChange(withLifecycle(b, 'done'), b, [1])],
    })

    const times = completionTimes([a, b], [batch, undoSecond])
    expect(times.get('a')).toBe('2026-12-10T10:00:00')
    expect(times.has('b')).toBe(false)
    expect(buildDailyCompletions([a, b], [batch, undoSecond])[0].tasks.map((entry) => entry.task.id)).toEqual(['a'])
  })

  it('keeps the completion day when a permanent delete is undone', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done' })
    const changes = [
      changeSet({ id: 'cs1', createdAt: '2026-12-10T10:00:00', changes: [taskChange(withLifecycle(a, 'active'), a)] }),
      changeSet({ id: 'cs2', createdAt: '2026-12-11T10:00:00', changes: [taskChange(a, null)] }),
      // Undoing the delete puts the task record back; it did not become done on this day.
      changeSet({ id: 'cs3', createdAt: '2026-12-12T10:00:00', undoOf: 'cs2', changes: [taskChange(null, a)] }),
    ]

    expect(completionTimes([a], changes).get('a')).toBe('2026-12-10T10:00:00')
    expect(buildDailyCompletions([a], changes).map((day) => day.date)).toEqual(['2026-12-10'])
  })

  it('uses the newest completion after a reopen', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done' })
    const changes = [
      changeSet({ id: 'cs1', createdAt: '2026-12-10T10:00:00', changes: [taskChange(withLifecycle(a, 'active'), a)] }),
      changeSet({ id: 'cs2', createdAt: '2026-12-11T10:00:00', changes: [taskChange(a, withLifecycle(a, 'active'))] }),
      changeSet({ id: 'cs3', createdAt: '2026-12-12T10:00:00', changes: [taskChange(withLifecycle(a, 'active'), a)] }),
    ]

    expect(buildDailyCompletions([a], changes).map((day) => day.date)).toEqual(['2026-12-12'])
  })

  it('falls back to updatedAt when history has no completion record', () => {
    const a = makeTask({ id: 'a', title: 'A', lifecycle: 'done', updatedAt: '2026-12-09T08:00:00' })
    const other = makeTask({ id: 'b', title: 'B', lifecycle: 'done', updatedAt: '2026-12-09T08:00:00' })
    const unrelated = changeSet({ id: 'cs1', createdAt: '2026-12-10T10:00:00', changes: [taskChange(withLifecycle(other, 'active'), other)] })

    expect(completionTimes([a], []).get('a')).toBe('2026-12-09T08:00:00')
    expect(buildDailyCompletions([a], [unrelated]).map((day) => day.date)).toEqual(['2026-12-09'])
    expect(buildDailyCompletions([a], []).map((day) => day.date)).toEqual(['2026-12-09'])
  })

  it('computes levels and ancestor paths', () => {
    const root = makeTask({ id: 'root', title: '根' })
    const child = makeTask({ id: 'child', parentId: 'root', title: '子' })
    const grand = makeTask({ id: 'grand', parentId: 'child', title: '孙' })
    const great = makeTask({ id: 'great', parentId: 'grand', title: '曾' })
    const orphan = makeTask({ id: 'orphan', parentId: 'missing', title: '孤' })
    const x = makeTask({ id: 'x', parentId: 'y', title: '环甲' })
    const y = makeTask({ id: 'y', parentId: 'x', title: '环乙' })
    const tasks = [root, child, grand, great, orphan, x, y]

    expect(taskLevel(tasks, 'root')).toBe(1)
    expect(taskLevel(tasks, 'child')).toBe(2)
    expect(taskLevel(tasks, 'grand')).toBe(3)
    expect(taskLevel(tasks, 'great')).toBe(4)
    expect(ancestorPath(tasks, 'great')).toEqual(['根', '子', '孙'])
    expect(ancestorPath(tasks, 'root')).toEqual([])
    expect(taskLevel(tasks, 'orphan')).toBe(1)
    expect(ancestorPath(tasks, 'orphan')).toEqual([])
    expect(taskLevel(tasks, 'x')).toBe(2)
    expect(ancestorPath(tasks, 'x')).toEqual(['环乙'])
    expect(taskLevel(tasks, 'nobody')).toBe(1)
  })

  it('orders a day by ancestor chain so children follow their parent', () => {
    const at = '2026-12-10T10:00:00'
    const other = makeTask({ id: 'other', title: '别的', order: 5, lifecycle: 'done', updatedAt: at })
    const root = makeTask({ id: 'root', title: '根', order: 0, lifecycle: 'done', updatedAt: at })
    const a = makeTask({ id: 'a', parentId: 'root', title: '甲', order: 0, lifecycle: 'done', updatedAt: at })
    const b = makeTask({ id: 'b', parentId: 'root', title: '乙', order: 1, lifecycle: 'done', updatedAt: at })
    const b1 = makeTask({ id: 'b1', parentId: 'b', title: '乙一', order: 0, lifecycle: 'done', updatedAt: at })

    const days = buildDailyCompletions([b1, other, b, root, a], [])

    expect(days[0].tasks.map((entry) => entry.task.id)).toEqual(['root', 'a', 'b', 'b1', 'other'])
    expect(days[0].tasks.map((entry) => entry.level)).toEqual([1, 2, 2, 3, 1])
  })

  it('lists only levels that have completions and folds five and deeper', () => {
    const at = '2026-12-10T10:00:00'
    const task = (id: string, parentId: string | null, lifecycle: Task['lifecycle'] = 'active') =>
      makeTask({ id, parentId, title: id, lifecycle, updatedAt: at })
    // Completed leaves sit at levels 2, 2, 3, 5 and 6; their ancestors are still open.
    const tasks = [
      task('p-1', null), task('p-2', 'p-1', 'done'),
      task('q-1', null), task('q-2', 'q-1', 'done'),
      task('r-1', null), task('r-2', 'r-1'), task('r-3', 'r-2', 'done'),
      task('s-1', null), task('s-2', 's-1'), task('s-3', 's-2'), task('s-4', 's-3'), task('s-5', 's-4', 'done'),
      task('t-1', null), task('t-2', 't-1'), task('t-3', 't-2'), task('t-4', 't-3'), task('t-5', 't-4'), task('t-6', 't-5', 'done'),
    ]

    const days = buildDailyCompletions(tasks, [])

    expect(days[0].total).toBe(5)
    expect(days[0].levels).toEqual([
      { level: 2, count: 2 },
      { level: 3, count: 1 },
      { level: 5, count: 2 },
    ])
  })

  it('summarizes the last 14 days', () => {
    const day = (date: string, levels: number[]): DailyCompletionDay => ({
      date,
      tasks: levels.map((level, index) => ({
        task: makeTask({ id: `${date}-${index}`, title: 't', lifecycle: 'done' }),
        level,
        path: [],
        completedAt: `${date}T10:00:00`,
      })),
      total: levels.length,
      levels: [...new Set(levels)].sort((left, right) => left - right).map((level) => ({
        level,
        count: levels.filter((value) => value === level).length,
      })),
    })
    const days = [
      day('2026-12-01', [1, 2, 2, 3, 3]),
      day('2026-12-10', [2, 2, 3]),
      day('2026-12-12', [1, 2, 2, 3]),
      day('2026-12-14', [2, 3]),
      day('2026-12-15', [2, 2, 3]),
    ]

    const summary = summarizeRecentDays(days, new Date(2026, 11, 15))

    expect(summary.dates).toHaveLength(14)
    expect(summary.dates[0]).toBe('2026-12-02')
    expect(summary.dates[13]).toBe('2026-12-15')
    expect(summary.counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 4, 0, 2, 3])
    expect(summary.total).toBe(12)
    expect(summary.levels).toEqual([
      { level: 1, count: 1 },
      { level: 2, count: 7 },
      { level: 3, count: 4 },
    ])
  })

  it('labels levels in Chinese numerals', () => {
    expect(levelLabel(1)).toBe('一级')
    expect(levelLabel(3)).toBe('三级')
    expect(levelLabel(10)).toBe('十级')
    expect(levelLabel(12)).toBe('十二级')
    expect(levelLabel(20)).toBe('二十级')
  })
})
