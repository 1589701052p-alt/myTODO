import { describe, expect, it } from 'vitest'
import { getAvailability, type AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId = 'successor'): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function expectNoRawEnglishReason(availability: AvailabilityInfo): void {
  expect(availability.reasons.join('\n')).not.toMatch(/Waiting for|Predecessor|is not complete/)
}

describe('Chinese availability reasons', () => {
  it('explains who the task is waiting for without raw English copy', () => {
    const waiting = makeTask({
      id: 'waiting',
      waitingFor: { person: 'Reviewer', since: '2026-01-01', nextFollowUp: null, note: '' },
    })

    const availability = getAvailability(snapshot([waiting]), waiting.id)

    expect(availability).toEqual({
      status: 'waiting', reasons: ['等待 Reviewer'], blockingDependencyIds: [],
    })
    expectNoRawEnglishReason(availability)
  })

  it('explains unfinished, archived, discarded, and missing predecessors in Chinese', () => {
    const unfinished = makeTask({ id: 'unfinished' })
    const archived = makeTask({ id: 'archived', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', lifecycle: 'discarded' })
    const successor = makeTask({ id: 'successor' })

    const availability = getAvailability(snapshot(
      [unfinished, archived, discarded, successor],
      [
        dependency('unfinished-edge', unfinished.id),
        dependency('archived-edge', archived.id),
        dependency('discarded-edge', discarded.id),
        dependency('missing-edge', 'absent'),
      ],
    ), successor.id)

    expect(availability).toEqual({
      status: 'blocked',
      reasons: [
        '前置任务 archived 已归档但未完成，请解决此冲突',
        '前置任务 discarded 已废弃但未完成，请解决此冲突',
        '前置任务 absent 缺失，请解决此冲突',
        '前置任务 unfinished 尚未完成（当前：进行中）',
      ],
      blockingDependencyIds: ['archived-edge', 'discarded-edge', 'missing-edge', 'unfinished-edge'],
    })
    expect(availability.reasons.every((reason) => reason.includes('前置任务'))).toBe(true)
    expectNoRawEnglishReason(availability)
  })

  it('localizes inactive and missing-task reasons while preserving their status', () => {
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', lifecycle: 'discarded' })

    expect(getAvailability(snapshot([done]), done.id)).toEqual({
      status: 'inactive', reasons: ['任务已完成'], blockingDependencyIds: [],
    })
    expect(getAvailability(snapshot([archived]), archived.id)).toEqual({
      status: 'inactive', reasons: ['任务已归档'], blockingDependencyIds: [],
    })
    expect(getAvailability(snapshot([discarded]), discarded.id)).toEqual({
      status: 'inactive', reasons: ['任务已废弃'], blockingDependencyIds: [],
    })
    expect(getAvailability(snapshot([]), 'absent')).toEqual({
      status: 'inactive', reasons: ['未找到任务：absent'], blockingDependencyIds: [],
    })
  })
})
