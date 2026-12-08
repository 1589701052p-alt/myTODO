import { describe, expect, it, vi } from 'vitest'
import type { AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

type AncestorHelper = (
  snapshot: WorkspaceSnapshot,
  task: Task,
  tasksById?: ReadonlyMap<string, Task>,
) => ReadonlySet<string>

const state = vi.hoisted(() => ({
  calls: [] as string[],
  indexedCalls: [] as string[],
  realHelper: null as AncestorHelper | null,
}))

// Mock the OWN module both consumers import. getAvailability and buildAgenda
// both resolve THIS mocked binding, so an inline duplicated walk in either one
// shows up as a missing call. Mocking availability.ts instead only ever saw
// agenda's import-side calls (T1-M1).
vi.mock('../src/shared/dependency-targets', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const helper = (actual.getDependencyTargetIds ?? null) as AncestorHelper | null
  state.realHelper = helper
  return {
    ...actual,
    getDependencyTargetIds: (
      input: WorkspaceSnapshot,
      task: Task,
      tasksById?: ReadonlyMap<string, Task>,
    ): ReadonlySet<string> => {
      state.calls.push(task.id)
      if (tasksById) state.indexedCalls.push(task.id)
      return helper ? helper(input, task, tasksById) : new Set<string>()
    },
  }
})

import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function availabilityMap(input: WorkspaceSnapshot): Map<string, AvailabilityInfo> {
  const map = new Map<string, AvailabilityInfo>()
  for (const task of input.tasks) map.set(task.id, getAvailability(input, task.id))
  return map
}

function reasonsFor(agenda: ReturnType<typeof buildAgenda>, taskId: string): string[] {
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  if (!item) throw new Error(`Missing agenda item: ${taskId}`)
  return item.reasons
}

function resetCalls(): void {
  state.calls.length = 0
  state.indexedCalls.length = 0
}

/** Six levels deep, so a per-level `snapshot.tasks.find` would be visible. */
function deepHierarchy(): Task[] {
  const levels = ['root', 'l1', 'l2', 'l3', 'l4', 'leaf']
  return levels.map((id, index) => makeTask({
    id, parentId: index === 0 ? null : levels[index - 1],
    title: `层级 ${index}`, nextAction: `推进 ${id}`,
  }))
}

describe('one shared ancestor-chain source for availability and agenda', () => {
  it('exports the exact finite ancestor walk used by getAvailability, with or without an index', () => {
    expect(state.realHelper).toBeTypeOf('function')
    const helper = state.realHelper!
    const root = makeTask({ id: 'root' })
    const middle = makeTask({ id: 'middle', parentId: 'root' })
    const leaf = makeTask({ id: 'leaf', parentId: 'middle' })
    const orphan = makeTask({ id: 'orphan', parentId: 'missing-parent' })
    const self = makeTask({ id: 'self', parentId: 'self' })
    const cycleA = makeTask({ id: 'cycle-a', parentId: 'cycle-b' })
    const cycleB = makeTask({ id: 'cycle-b', parentId: 'cycle-a' })
    const tasks = [root, middle, leaf, orphan, self, cycleA, cycleB]
    const input = snapshot(tasks)

    expect(helper(input, leaf)).toEqual(new Set(['leaf', 'middle', 'root']))
    expect(helper(input, middle)).toEqual(new Set(['middle', 'root']))
    expect(helper(input, root)).toEqual(new Set(['root']))
    expect(helper(input, orphan)).toEqual(new Set(['orphan']))
    expect(helper(input, self)).toEqual(new Set(['self']))
    expect(helper(input, cycleA)).toEqual(new Set(['cycle-a', 'cycle-b']))
    expect(helper(input, cycleB)).toEqual(new Set(['cycle-b', 'cycle-a']))
    expect(getAvailability(input, leaf.id).status).toBe('ready')

    // The optional first-match index is a lookup optimization ONLY: identical sets.
    const index = new Map(tasks.map((task) => [task.id, task] as const))
    for (const task of tasks) {
      expect(helper(input, task, index), `indexed ${task.id}`).toEqual(helper(input, task))
    }
  })

  it('getAvailability consults the shared helper (a duplicated walk would be invisible)', () => {
    const tasks = deepHierarchy()
    const input = snapshot(tasks, [dependency('x-leaf', 'x', 'leaf')])
    resetCalls()

    const availability = getAvailability(input, 'leaf')
    expect(availability.status).toBe('blocked')
    expect(state.calls).toContain('leaf')
    expect(state.calls.length).toBeGreaterThanOrEqual(1)
  })

  it('buildAgenda consults the shared helper for EVERY task (set coverage, not an exact count)', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])
    const availabilityById = availabilityMap(input)
    resetCalls()

    const agenda = buildAgenda(input, availabilityById)
    // Relaxed: an optimization may skip some tasks, but no task may be missed
    // entirely and every walk must use the index agenda already has (T1-M1/M2).
    expect(state.calls.length).toBeGreaterThanOrEqual(input.tasks.length)
    for (const task of input.tasks) expect(state.calls).toContain(task.id)
    expect(state.indexedCalls.length).toBeGreaterThanOrEqual(input.tasks.length)
    for (const task of input.tasks) expect(state.indexedCalls).toContain(task.id)
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 2 项工作')
  })

  it('does NO ancestor walking when the snapshot has no confirmed edges', () => {
    const tasks = deepHierarchy()
    const input = snapshot(tasks)
    const availabilityById = availabilityMap(input)
    resetCalls()

    const agenda = buildAgenda(input, availabilityById)
    expect(state.calls).toEqual([])
    expect([...agenda.unlockCountById.values()].every((count) => count === 0)).toBe(true)
    expect(agenda.unlockCountById.size).toBe(tasks.length)
    expect(agenda.ready.map((item) => item.task.id)).toEqual(['leaf'])
    for (const item of [...agenda.ready, ...agenda.waiting, ...agenda.blocked]) {
      expect(item.reasons.some((reason) => reason.includes('可解锁'))).toBe(false)
    }
  })

  it('with-map and no-map paths agree on a deep hierarchy with inherited edges', () => {
    const hierarchy = deepHierarchy()
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const y = makeTask({ id: 'y', nextAction: '完成第二前置' })
    const leafSuccessor = makeTask({ id: 'leaf-successor', nextAction: '末端工作' })
    const tasks = [...hierarchy, x, y, leafSuccessor]
    const input = snapshot(tasks, [
      dependency('x-root', 'x', 'root'),
      dependency('y-leaf', 'y', 'leaf'),
      dependency('leaf-downstream', 'leaf', 'leaf-successor'),
    ])

    const withMap = buildAgenda(input, availabilityMap(input))
    const withoutMap = buildAgenda(input)

    expect(withMap).toEqual(withoutMap)
    expect(withMap.unlockCountById).toEqual(withoutMap.unlockCountById)
    expect(withMap.ready.map((item) => item.task.id)).toEqual(withoutMap.ready.map((item) => item.task.id))
    expect(withMap.waiting.map((item) => item.task.id)).toEqual(withoutMap.waiting.map((item) => item.task.id))
    expect(withMap.blocked.map((item) => item.task.id)).toEqual(withoutMap.blocked.map((item) => item.task.id))
    for (const item of [...withMap.ready, ...withMap.waiting, ...withMap.blocked]) {
      expect(item.reasons).toEqual(reasonsFor(withoutMap, item.task.id))
    }
    // The inherited edge really reaches the deep leaf through the ancestor chain.
    expect(getAvailability(input, 'leaf').status).toBe('blocked')
    expect(withMap.unlockCountById.get('x')).toBeGreaterThan(0)
  })
})
