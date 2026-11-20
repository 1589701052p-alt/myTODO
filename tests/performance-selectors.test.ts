import { describe, expect, it } from 'vitest'
import { getAvailability } from '../src/shared/availability'
import { summarizeTaskProgress } from '../src/shared/progress-summary'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { scaleSnapshot } from '../e2e/seed-scale'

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

  it('does not mutate full-domain references when a visible-row projection changes', () => {
    const selectors = getSnapshotPerformanceSelectors(scaleSnapshot)
    const originalDependencies = scaleSnapshot.dependencies
    const originalProgress = scaleSnapshot.progressEntries
    const visibleIds = new Set(['scale-task-120'])
    const visibleRows = selectors.agenda.blocked.filter((item) => visibleIds.has(item.task.id))

    expect(visibleRows.map((item) => item.task.id)).toEqual(['scale-task-120'])
    expect(selectors.agenda.blocked.length).toBeGreaterThan(1)
    expect(scaleSnapshot.dependencies).toBe(originalDependencies)
    expect(scaleSnapshot.progressEntries).toBe(originalProgress)
    expect(scaleSnapshot.dependencies).toHaveLength(200)
    expect(scaleSnapshot.progressEntries).toHaveLength(600)
  })
})
