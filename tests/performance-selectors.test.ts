import { describe, expect, it } from 'vitest'
import { getAvailability } from '../src/shared/availability'
import { buildAgenda } from '../src/shared/agenda'
import type { Dependency, ProgressEntry, WorkspaceSnapshot } from '../src/shared/model'
import { summarizeTaskProgress } from '../src/shared/progress-summary'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { scaleSnapshot } from '../e2e/seed-scale'
import { makeTask } from './factories'

// These tests fail if row rendering goes back to rebuilding agenda/descendant/evidence
// projections independently, or if caching changes any task truth at snapshot boundaries.
describe('snapshot-level performance selectors', () => {
  it('matches direct readiness and progress semantics on the real 120/200/600 scene', () => {
    const selectors = getSnapshotPerformanceSelectors(scaleSnapshot)

    expect(scaleSnapshot.tasks).toHaveLength(120)
    expect(scaleSnapshot.dependencies).toHaveLength(200)
    expect(scaleSnapshot.progressEntries).toHaveLength(600)
    expect(selectors.agenda.ready.length + selectors.agenda.waiting.length + selectors.agenda.blocked.length).toBeGreaterThan(60)
    expect(selectors.agenda.ready.length).toBeGreaterThanOrEqual(12)
    expect(selectors.agenda.waiting.length).toBeGreaterThan(0)
    expect(selectors.agenda.blocked.length).toBeGreaterThan(0)

    for (const task of scaleSnapshot.tasks) {
      expect(selectors.availabilityById.get(task.id)).toEqual(getAvailability(scaleSnapshot, task.id))
    }
    for (const taskId of ['scale-task-001', 'scale-task-060', 'scale-task-061', 'scale-task-120']) {
      expect(selectors.summaryById.get(taskId)).toEqual(summarizeTaskProgress(scaleSnapshot, taskId))
    }
    expect(selectors.summaryById.get('scale-task-001')?.latestEvidence?.observedAt).toBe('2026-11-19T12:00:00.000Z')
  })

  it('reuses the complete selector object only for the identical immutable snapshot', () => {
    const first = getSnapshotPerformanceSelectors(scaleSnapshot)
    const second = getSnapshotPerformanceSelectors(scaleSnapshot)
    expect(second).toBe(first)
    expect(second.summaryById).toBe(first.summaryById)
    expect(second.availabilityById).toBe(first.availabilityById)

    const changed = {
      ...scaleSnapshot,
      revision: scaleSnapshot.revision + 1,
      tasks: scaleSnapshot.tasks.map((task, index) => index === 0 ? { ...task, lifecycle: 'done' as const } : task),
    }
    const next = getSnapshotPerformanceSelectors(changed)
    expect(next).not.toBe(first)
    expect(next.availabilityById.get('scale-task-001')?.status).toBe('inactive')
    expect(next.summaryById.get('scale-task-001')?.done).toBe(1)
    expect(getAvailability(changed, 'scale-task-061').status).toBe(next.availabilityById.get('scale-task-061')?.status)
    expect(getSnapshotPerformanceSelectors(scaleSnapshot)).toBe(first)
  })

  it('picks a ready blank-next leaf as the parent next action', () => {
    const goal = makeTask({ id: 'goal', title: '目标', nextAction: '' })
    const blank = makeTask({ id: 'blank-step', parentId: 'goal', title: '空白下一步', nextAction: '' })
    const input: WorkspaceSnapshot = {
      revision: 1, tasks: [goal, blank], dependencies: [], progressEntries: [],
    }

    const selectors = getSnapshotPerformanceSelectors(input)

    expect(selectors.agenda.ready.map((item) => item.task.id)).toEqual(['blank-step'])
    expect(selectors.agenda.blocked.map((item) => item.task.id)).toEqual([])
    expect(selectors.agenda.ready[0]?.reasons).toContain('下一行动可选：可稍后补一句')
    expect(selectors.summaryById.get('goal')?.nextActionTaskId).toBe('blank-step')
  })

  it('inherits blocking dependencies from parents and grandparents exactly like the shared projection', () => {
    const tasks = [
      makeTask({ id: 'root', title: '总目标' }),
      makeTask({ id: 'parent', parentId: 'root', title: '父任务' }),
      makeTask({ id: 'leaf', parentId: 'parent', title: '叶子步骤' }),
      makeTask({ id: 'before-parent', title: '父任务前置' }),
      makeTask({ id: 'before-root', title: '祖父任务前置' }),
    ]
    const dependencies: Dependency[] = [
      { id: 'block-parent', predecessorId: 'before-parent', successorId: 'parent', kind: 'finish-to-start', source: 'human-report', revision: 0 },
      { id: 'block-root', predecessorId: 'before-root', successorId: 'root', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    ]
    const input: WorkspaceSnapshot = { revision: 1, tasks, dependencies, progressEntries: [] }

    const selectors = getSnapshotPerformanceSelectors(input)

    expect(selectors.availabilityById.get('leaf')).toEqual(getAvailability(input, 'leaf'))
    expect(selectors.availabilityById.get('leaf')?.status).toBe('blocked')
    expect(selectors.availabilityById.get('leaf')?.blockingDependencyIds).toEqual(['block-parent', 'block-root'])
    expect(selectors.agenda).toEqual(buildAgenda(input))

    // MIGRATED (1a, equal-or-stronger): with only the grandparent edge left,
    // the agenda maps must mirror the SAME ancestor walk as getAvailability and
    // count all three container levels, not just the direct successor. BASE
    // counted 1 here; the parity assertion above alone cannot detect that gap.
    const rootOnly: WorkspaceSnapshot = {
      ...input,
      dependencies: dependencies.filter((edge) => edge.id === 'block-root'),
    }
    for (const taskId of ['root', 'parent', 'leaf']) {
      expect(getAvailability(rootOnly, taskId).status).toBe('blocked')
    }
    const rootOnlyAgenda = buildAgenda(rootOnly)
    const origin = [...rootOnlyAgenda.ready, ...rootOnlyAgenda.waiting, ...rootOnlyAgenda.blocked]
      .find((item) => item.task.id === 'before-root')!
    expect(origin.reasons).toContain('验收或完成后可解锁 3 项工作')
    expect(getSnapshotPerformanceSelectors(rootOnly).agenda).toEqual(rootOnlyAgenda)
  })

  it('matches all direct semantics for adversarial hierarchy, dependency, timestamp and cache-boundary fixtures', () => {
    const tasks = [
      makeTask({ id: 'root', title: '根容器', nextAction: '' }),
      makeTask({ id: 'child', parentId: 'root', title: '中间容器', nextAction: '' }),
      makeTask({ id: 'leaf', parentId: 'child', title: '叶任务', nextAction: '推进叶任务' }),
      makeTask({ id: 'cycle-a', parentId: 'cycle-b', title: '循环 A', nextAction: '处理循环 A' }),
      makeTask({ id: 'cycle-b', parentId: 'cycle-a', title: '循环 B', nextAction: '处理循环 B' }),
      makeTask({ id: 'orphan', parentId: 'missing-parent', title: '缺失父任务', nextAction: '处理孤儿任务' }),
      makeTask({ id: 'predecessor', title: '重复依赖前置', nextAction: '完成前置' }),
    ]
    const dependency = (id: string, predecessorId: string, successorId: string): Dependency => ({
      id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0,
    })
    const dependencies = [
      dependency('z-duplicate', 'predecessor', 'leaf'),
      dependency('a-duplicate', 'predecessor', 'leaf'),
      dependency('missing-predecessor', 'deleted-task', 'orphan'),
    ]
    const evidence = (
      id: string,
      observedAt: string,
      createdAt: string,
      taskId = 'leaf',
    ): ProgressEntry => ({
      id,
      taskId,
      kind: 'external-evidence',
      summary: id,
      observedStageId: 'implement',
      externalRef: { kind: 'ci', label: id, externalId: id },
      observedAt,
      createdAt,
      conflict: false,
      revision: 0,
    })
    const progressEntries = [
      evidence('tied-b', '2026-11-19T12:00:00.000Z', '2026-11-19T12:01:00.000Z'),
      evidence('tied-a', '2026-11-19T12:00:00.000Z', '2026-11-19T12:01:00.000Z'),
      evidence('invalid-observed', '2026-11-19T12:00:00', '2026-11-19T13:00:00.000Z'),
      evidence('invalid-created', '2026-11-19T11:00:00.000Z', 'not-a-time'),
      evidence('older-child', '2026-11-18T12:00:00.000Z', '2026-11-18T12:01:00.000Z', 'child'),
    ]
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks, dependencies, progressEntries }
    const expectParity = (input: WorkspaceSnapshot) => {
      const selectors = getSnapshotPerformanceSelectors(input)
      expect(selectors.agenda).toEqual(buildAgenda(input))
      for (const task of input.tasks) {
        expect(selectors.availabilityById.get(task.id), `availability ${task.id}`).toEqual(getAvailability(input, task.id))
        expect(selectors.summaryById.get(task.id), `summary ${task.id}`).toEqual(summarizeTaskProgress(input, task.id))
      }
      return selectors
    }

    const first = expectParity(snapshot)
    expect(first.summaryById.get('root')?.latestEvidence?.id).toBe('tied-a')
    expect(first.availabilityById.get('leaf')?.blockingDependencyIds).toEqual(['a-duplicate', 'z-duplicate'])
    expect(first.summaryById.get('cycle-a')?.total).toBe(1)
    expect(first.summaryById.get('orphan')?.total).toBe(1)

    const evidenceChanged: WorkspaceSnapshot = {
      ...snapshot,
      revision: 2,
      progressEntries: [...progressEntries, evidence('newest', '2026-11-20T12:00:00.000Z', '2026-11-20T12:01:00.000Z')],
    }
    const nextEvidence = expectParity(evidenceChanged)
    expect(nextEvidence).not.toBe(first)
    expect(nextEvidence.summaryById.get('root')?.latestEvidence?.id).toBe('newest')

    const dependencyChanged: WorkspaceSnapshot = {
      ...evidenceChanged,
      revision: 3,
      tasks: tasks.map((task) => task.id === 'predecessor' ? { ...task, lifecycle: 'done' as const } : task),
      dependencies: dependencies.slice(1),
    }
    const nextDependency = expectParity(dependencyChanged)
    expect(nextDependency.availabilityById.get('leaf')?.blockingDependencyIds).toEqual([])
    expect(getSnapshotPerformanceSelectors(snapshot)).toBe(first)
  })
})
