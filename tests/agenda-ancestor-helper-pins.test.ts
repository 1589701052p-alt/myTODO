import { describe, expect, it, vi } from 'vitest'
import type { AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

type AncestorHelper = (snapshot: WorkspaceSnapshot, task: Task) => ReadonlySet<string>

const state = vi.hoisted(() => ({
  calls: [] as string[],
  realHelper: null as AncestorHelper | null,
}))

// Wrap the shared helper so we can prove buildAgenda actually derives BOTH of
// its maps from the same ancestor walk getAvailability uses. On BASE the export
// does not exist, so the call-count pin fails without any import-time crash.
vi.mock('../src/shared/availability', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const helper = (actual.getDependencyTargetIds ?? null) as AncestorHelper | null
  state.realHelper = helper
  return {
    ...actual,
    getDependencyTargetIds: (input: WorkspaceSnapshot, task: Task): ReadonlySet<string> => {
      state.calls.push(task.id)
      return helper ? helper(input, task) : new Set<string>()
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

function reasonsFor(agenda: ReturnType<typeof buildAgenda>, taskId: string): string[] {
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  if (!item) throw new Error(`Missing agenda item: ${taskId}`)
  return item.reasons
}

describe('one shared ancestor-chain source for availability and agenda', () => {
  it('exports the exact finite ancestor walk used by getAvailability', () => {
    expect(state.realHelper).toBeTypeOf('function')
    const helper = state.realHelper!
    const root = makeTask({ id: 'root' })
    const middle = makeTask({ id: 'middle', parentId: 'root' })
    const leaf = makeTask({ id: 'leaf', parentId: 'middle' })
    const orphan = makeTask({ id: 'orphan', parentId: 'missing-parent' })
    const self = makeTask({ id: 'self', parentId: 'self' })
    const cycleA = makeTask({ id: 'cycle-a', parentId: 'cycle-b' })
    const cycleB = makeTask({ id: 'cycle-b', parentId: 'cycle-a' })
    const input = snapshot([root, middle, leaf, orphan, self, cycleA, cycleB])

    expect(helper(input, leaf)).toEqual(new Set(['leaf', 'middle', 'root']))
    expect(helper(input, middle)).toEqual(new Set(['middle', 'root']))
    expect(helper(input, root)).toEqual(new Set(['root']))
    expect(helper(input, orphan)).toEqual(new Set(['orphan']))
    expect(helper(input, self)).toEqual(new Set(['self']))
    expect(helper(input, cycleA)).toEqual(new Set(['cycle-a', 'cycle-b']))
    expect(helper(input, cycleB)).toEqual(new Set(['cycle-b', 'cycle-a']))
    expect(getAvailability(input, leaf.id).status).toBe('ready')
  })

  it('builds both agenda maps from the shared helper, once per task', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])
    const availabilityById = new Map<string, AvailabilityInfo>()
    for (const task of input.tasks) availabilityById.set(task.id, getAvailability(input, task.id))

    state.calls.length = 0
    const agenda = buildAgenda(input, availabilityById)
    expect(state.calls).toHaveLength(input.tasks.length)
    expect(new Set(state.calls)).toEqual(new Set(['x', 'g', 'c']))
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 2 项工作')
  })
})
