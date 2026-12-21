import { describe, expect, it } from 'vitest'
import { ValidationError } from '../src/server/command-service'
import { getAvailability } from '../src/shared/availability'
import type { Actor, Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant' }

function snapshot(tasks: Task[], dependencies: Dependency[]): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(
  predecessorId: string,
  successorId: string,
  overrides: Partial<Dependency> = {},
): Dependency {
  return {
    id: `dependency-${predecessorId}-${successorId}`,
    predecessorId,
    successorId,
    kind: 'finish-to-start',
    source: 'human-report',
    revision: 0,
    ...overrides,
  }
}

describe('dependency commands', () => {
  it('stores a confirmed finish-to-start dependency and removes it explicitly', () => {
    const predecessor = makeTask({ id: 'predecessor' })
    const successor = makeTask({ id: 'successor' })
    const harness = createCommandHarness([predecessor, successor])

    const result = harness.execute([{
      type: 'dependency.add', predecessorId: predecessor.id, successorId: successor.id,
      source: 'human-report',
    }])

    expect(result).toEqual({ revision: 1, changeSetId: 'change-set-1', changedTaskIds: [], undoState: expect.any(Object) })
    expect(harness.store.read().dependencies).toEqual([{
      id: 'dependency-1', predecessorId: 'predecessor', successorId: 'successor',
      kind: 'finish-to-start', source: 'human-report', revision: 1,
    }])
    expect(harness.store.getChangeSet(result.changeSetId)?.changes).toEqual([{
      entityType: 'dependency', entityId: 'dependency-1', before: null,
      after: harness.store.read().dependencies[0], operationIndexes: [0],
    }])

    harness.execute([{ type: 'dependency.remove', dependencyId: 'dependency-1' }])
    expect(harness.store.read().dependencies).toEqual([])
    expect(harness.store.getChangeSet('change-set-2')?.changes).toEqual([{
      entityType: 'dependency', entityId: 'dependency-1',
      before: expect.objectContaining({ id: 'dependency-1' }), after: null,
      operationIndexes: [0],
    }])
  })

  it.each([
    {
      label: 'self-reference',
      operation: {
        type: 'dependency.add', predecessorId: 'first', successorId: 'first',
        source: 'human-report',
      } as const,
    },
    {
      label: 'missing endpoint',
      operation: {
        type: 'dependency.add', predecessorId: 'first', successorId: 'missing',
        source: 'human-report',
      } as const,
    },
  ])('rejects a $label atomically', ({ operation }) => {
    const first = makeTask({ id: 'first', outcome: 'Before' })
    const harness = createCommandHarness([first])

    expect(() => harness.execute([
      { type: 'task.update', taskId: 'first', patch: { outcome: 'After' } },
      operation,
    ])).toThrow(ValidationError)
    expect(harness.store.read()).toEqual(snapshot([first], []))
    expect(harness.store.listChangeSets()).toEqual([])
    expect(harness.store.commitCount).toBe(0)
  })

  it('rejects duplicate edges regardless of source without a partial write', () => {
    const first = makeTask({ id: 'first' })
    const second = makeTask({ id: 'second' })
    const harness = createCommandHarness([first, second])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'first', successorId: 'second',
      source: 'human-report',
    }])
    const before = harness.store.read()

    expect(() => harness.execute([
      { type: 'task.update', taskId: 'first', patch: { outcome: 'Should not persist' } },
      {
        type: 'dependency.add', predecessorId: 'first', successorId: 'second',
        source: 'ai-suggested',
      },
    ])).toThrow(ValidationError)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.commitCount).toBe(1)
  })

  it('rejects a cycle across confirmed and suggested edges atomically', () => {
    const tasks = ['a', 'b', 'c'].map((id) => makeTask({ id }))
    const harness = createCommandHarness(tasks)
    harness.execute([
      {
        type: 'dependency.add', predecessorId: 'a', successorId: 'b',
        source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'b', successorId: 'c',
        source: 'ai-suggested',
      },
    ])
    const before = harness.store.read()

    expect(() => harness.execute([
      { type: 'task.update', taskId: 'a', patch: { title: 'Should not persist' } },
      {
        type: 'dependency.add', predecessorId: 'c', successorId: 'a',
        source: 'human-report',
      },
    ])).toThrow(ValidationError)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.commitCount).toBe(1)
  })

  it('allows AI transcription of an owner-confirmed dependency', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'predecessor' }), makeTask({ id: 'successor' }),
    ])

    harness.execute([{
      type: 'dependency.add', predecessorId: 'predecessor', successorId: 'successor',
      source: 'human-report',
    }], AI_ACTOR)

    expect(harness.store.read().dependencies[0]).toMatchObject({ source: 'human-report' })
    expect(getAvailability(harness.store.read(), 'successor').status).toBe('blocked')
  })
})

describe('task availability', () => {
  it('blocks on confirmed unfinished predecessors but not AI suggestions', () => {
    const predecessor = makeTask({ id: 'predecessor' })
    const successor = makeTask({ id: 'successor' })
    const confirmed = dependency('predecessor', 'successor', { id: 'confirmed' })
    const suggested = dependency('predecessor', 'successor', {
      id: 'suggested', source: 'ai-suggested',
    })

    expect(getAvailability(snapshot([predecessor, successor], [confirmed]), successor.id)).toEqual({
      status: 'blocked',
      reasons: ['前置任务 predecessor 尚未完成（当前：进行中）'],
      blockingDependencyIds: ['confirmed'],
    })
    expect(getAvailability(snapshot([predecessor, successor], [suggested]), successor.id)).toEqual({
      status: 'ready', reasons: [], blockingDependencyIds: [],
    })

    const donePredecessor = makeTask({ id: 'predecessor', lifecycle: 'done' })
    expect(getAvailability(
      snapshot([donePredecessor, successor], [confirmed]), successor.id,
    )).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
  })

  it('keeps an archived unfinished predecessor as an explicit blocking conflict', () => {
    const predecessor = makeTask({ id: 'predecessor', lifecycle: 'archived' })
    const successor = makeTask({ id: 'successor' })
    const archivedEdge = dependency('predecessor', 'successor', { id: 'archived-edge' })

    const availability = getAvailability(
      snapshot([predecessor, successor], [archivedEdge]), successor.id,
    )

    expect(availability.status).toBe('blocked')
    expect(availability.blockingDependencyIds).toEqual(['archived-edge'])
    expect(availability.reasons).toEqual([
      '前置任务 predecessor 已归档但未完成，请解决此冲突',
    ])
  })

  it('derives waiting and inactive states from records and lifecycle', () => {
    const waiting = makeTask({
      id: 'waiting',
      waitingFor: { person: 'Reviewer', since: '2026-01-01', nextFollowUp: null, note: 'Review' },
      blockedPeople: ['Downstream owner'],
    })
    expect(getAvailability(snapshot([waiting], []), waiting.id)).toEqual({
      status: 'waiting', reasons: ['等待 Reviewer'], blockingDependencyIds: [],
    })

    for (const lifecycle of ['done', 'archived'] as const) {
      const task = makeTask({
        id: lifecycle,
        lifecycle,
        waitingFor: waiting.waitingFor,
      })
      const unfinished = makeTask({ id: `${lifecycle}-predecessor` })
      expect(getAvailability(snapshot([
        task, unfinished,
      ], [dependency(`${lifecycle}-predecessor`, lifecycle)]), task.id)).toEqual({
        status: 'inactive', reasons: [lifecycle === 'done' ? '任务已完成' : '任务已归档'], blockingDependencyIds: [],
      })
    }
  })
})
