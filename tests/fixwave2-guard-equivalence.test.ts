import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import {
  appendStepsCreatesWaitCycle,
  appendStepsPrecedenceGraph,
  conflictingReparentIds,
  createParentConflicts,
  createPrecedenceGraph,
  createRelationConflicts,
  createsWaitCycle,
  cycleInPatch,
  precedenceGraph,
  reparentPrecedenceGraph,
  type CreateRelationSelection,
  type PrecedenceGraph,
  type PrecedencePatch,
} from '../src/web/view-models/relation-candidates'
import { makeTask } from './factories'

/** Seeded PRNG: every failure is reproducible from a single number. */
function prng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)]!
}

/** Forests of several roots, depth 0–6, random cross-level edges, parents and leaves. */
function randomSnapshot(rng: () => number): WorkspaceSnapshot {
  const count = 4 + Math.floor(rng() * 14)
  const tasks: Task[] = []
  const depth = new Map<string, number>()
  for (let index = 0; index < count; index += 1) {
    const shallow = tasks.filter((task) => (depth.get(task.id) ?? 0) < 6)
    const parentId = tasks.length === 0 || rng() < 0.28 || shallow.length === 0
      ? null : pick(rng, shallow).id
    const task = makeTask({ id: `t${index}`, title: `任务 ${index}`, parentId })
    tasks.push(task)
    depth.set(task.id, parentId === null ? 0 : (depth.get(parentId) ?? 0) + 1)
  }
  const dependencies: Dependency[] = []
  const edgeCount = Math.floor(rng() * (count * 1.6))
  for (let index = 0; index < edgeCount; index += 1) {
    const predecessorId = pick(rng, tasks).id
    const successorId = pick(rng, tasks).id
    dependencies.push({
      id: `d${index}`, predecessorId, successorId,
      kind: rng() < 0.22 ? 'related' : 'finish-to-start',
      source: rng() < 0.8 ? 'human-report' : 'ai-suggested',
      revision: 1,
    })
  }
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

function subset(rng: () => number, tasks: readonly Task[], max: number): string[] {
  const chosen = new Set<string>()
  if (tasks.length === 0) return []
  const size = Math.floor(rng() * (max + 1))
  for (let index = 0; index < size; index += 1) chosen.add(pick(rng, tasks).id)
  return [...chosen]
}

function sameSet(fast: ReadonlySet<string>, reference: ReadonlySet<string>): void {
  expect([...fast].sort()).toEqual([...reference].sort())
}

function hierarchyOf(snapshot: WorkspaceSnapshot) {
  const children = new Map<string, string[]>()
  for (const task of snapshot.tasks) {
    if (task.parentId) children.set(task.parentId, [...(children.get(task.parentId) ?? []), task.id])
  }
  return children
}

/** Reference for the dialog parent select: one full graph per candidate. */
function dialogReference(snapshot: WorkspaceSnapshot, relations: CreateRelationSelection): Set<string> {
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    const after = createPrecedenceGraph(snapshot, { ...relations, parentId: task.id })
    if (createsWaitCycle(precedenceGraph(snapshot), after)) conflicts.add(task.id)
  }
  return conflicts
}

/** Reference for the N5 pickers: one full graph per option, parent neutralised. */
function pickerReference(
  snapshot: WorkspaceSnapshot,
  relations: CreateRelationSelection,
  key: 'dependsOnIds' | 'successorIds',
): Set<string> {
  const selected = key === 'dependsOnIds' ? relations.dependsOnIds : relations.successorIds
  const own: CreateRelationSelection = { ...relations, parentId: null }
  const before = createPrecedenceGraph(snapshot, own)
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (selected.includes(task.id)) continue
    const after = createPrecedenceGraph(snapshot, { ...own, [key]: [...selected, task.id] })
    if (createsWaitCycle(before, after)) conflicts.add(task.id)
  }
  return conflicts
}

/** Reference for 更改上级: one full graph per candidate. */
function reparentReference(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const children = hierarchyOf(snapshot)
  const excluded = new Set<string>([taskId])
  let grew = true
  while (grew) {
    grew = false
    for (const [parentId, ids] of children) {
      if (!excluded.has(parentId)) continue
      for (const id of ids) if (!excluded.has(id)) { excluded.add(id); grew = true }
    }
  }
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (excluded.has(task.id)) continue
    if (createsWaitCycle(precedenceGraph(snapshot), reparentPrecedenceGraph(snapshot, taskId, task.id))) {
      conflicts.add(task.id)
    }
  }
  return conflicts
}

function appendReference(
  snapshot: WorkspaceSnapshot, parentId: string, newStepIds: string[], tailIds: string[],
): boolean {
  return createsWaitCycle(
    precedenceGraph(snapshot),
    appendStepsPrecedenceGraph(snapshot, parentId, newStepIds, tailIds),
  )
}

function graphFrom(entries: Record<string, string[]>): PrecedenceGraph {
  return { waitsFor: new Map(Object.entries(entries).map(([tail, heads]) => [tail, new Set(heads)])) }
}

describe('incremental wait-for guard equals the validated reference', () => {
  it('cycleInPatch matches createsWaitCycle on hand-built graphs (including disappearing edges)', () => {
    const before = graphFrom({ a: ['b'], b: ['c'], c: ['a'], d: ['b'] })
    const noPatch: PrecedencePatch = new Map()
    expect(cycleInPatch(before, noPatch)).toBe(false)
    expect(cycleInPatch(before, new Map([['x', new Set(['a'])]]))).toBe(false)
    // c → x is post-only; head x reaches tail c only over the patched graph.
    expect(cycleInPatch(before, new Map([['c', new Set(['x'])], ['x', new Set(['a'])]]))).toBe(true)
    // A self-loop counts, even with no other patch edges.
    expect(cycleInPatch(before, new Map([['n', new Set(['n'])]]))).toBe(true)
    // An edge that already exists in before is not post-only.
    expect(cycleInPatch(before, new Map([['c', new Set(['a'])]]))).toBe(false)
    // Removals are honoured exactly like the reference's disappearing edges:
    // x → a → b → c is the only path back to c, and removing a → b breaks it.
    const patch: PrecedencePatch = new Map([['c', new Set(['x'])], ['x', new Set(['a'])]])
    expect(cycleInPatch(before, patch)).toBe(true)
    expect(cycleInPatch(before, patch, new Map([['a', new Set(['b'])]]))).toBe(false)
  })

  it('dialog parent conflicts: 3000 seeded random snapshots', () => {
    const rng = prng(0x5eed0001)
    for (let index = 0; index < 3000; index += 1) {
      const snapshot = randomSnapshot(rng)
      const relations: CreateRelationSelection = {
        parentId: rng() < 0.2 ? null : pick(rng, snapshot.tasks).id,
        dependsOnIds: subset(rng, snapshot.tasks, 2),
        successorIds: subset(rng, snapshot.tasks, 2),
      }
      sameSet(createParentConflicts(snapshot, relations), dialogReference(snapshot, relations))
    }
  })

  it('dialog picker conflicts: 3000 seeded random snapshots (both keys)', () => {
    const rng = prng(0x5eed0002)
    for (let index = 0; index < 3000; index += 1) {
      const snapshot = randomSnapshot(rng)
      const relations: CreateRelationSelection = {
        parentId: rng() < 0.3 ? null : pick(rng, snapshot.tasks).id,
        dependsOnIds: subset(rng, snapshot.tasks, 2),
        successorIds: subset(rng, snapshot.tasks, 2),
      }
      for (const key of ['dependsOnIds', 'successorIds'] as const) {
        sameSet(createRelationConflicts(snapshot, relations, key), pickerReference(snapshot, relations, key))
      }
    }
  })

  it('reparent conflicts: 3000 seeded random snapshots', () => {
    const rng = prng(0x5eed0003)
    for (let index = 0; index < 3000; index += 1) {
      const snapshot = randomSnapshot(rng)
      const taskId = pick(rng, snapshot.tasks).id
      sameSet(conflictingReparentIds(snapshot, taskId), reparentReference(snapshot, taskId))
    }
  })

  it('reparent conflicts with a pre-existing parentId cycle fall back to the reference', () => {
    const rng = prng(0x5eed0005)
    let mismatches = 0
    for (let index = 0; index < 3000; index += 1) {
      const snapshot = randomSnapshot(rng)
      // Two tasks adopt each other as parent: only direct DB edits can produce this.
      const first = snapshot.tasks[0]!
      const second = snapshot.tasks[1]!
      snapshot.tasks = snapshot.tasks.map((task) => task.id === first.id
        ? { ...task, parentId: second.id }
        : task.id === second.id ? { ...task, parentId: first.id } : task)
      const taskId = pick(rng, snapshot.tasks).id
      try {
        sameSet(conflictingReparentIds(snapshot, taskId), reparentReference(snapshot, taskId))
      } catch {
        mismatches += 1
      }
    }
    expect(mismatches).toBe(0)
  })

  it('terminates on a self-parented task (only direct DB edits can produce one)', () => {
    const snapshot = randomSnapshot(prng(0x5eed0006))
    const task = snapshot.tasks[1]!
    const other = snapshot.tasks[0]!
    snapshot.tasks = snapshot.tasks.map((candidate) => candidate.id === task.id
      ? { ...candidate, parentId: task.id } : candidate)
    snapshot.dependencies = [...snapshot.dependencies, {
      id: 'self-parent', predecessorId: other.id, successorId: task.id,
      kind: 'finish-to-start', source: 'human-report', revision: 1,
    }]
    const graph = precedenceGraph(snapshot)
    expect(graph.waitsFor.get(task.id)?.has(other.id)).toBe(true)
  })

  it('append-step guard: 3000 seeded random snapshots (several tail batches each)', () => {
    const rng = prng(0x5eed0004)
    for (let index = 0; index < 3000; index += 1) {
      const snapshot = randomSnapshot(rng)
      const parentId = pick(rng, snapshot.tasks).id
      const newStepIds = rng() < 0.4 ? ['\0n1'] : ['\0n1', '\0n2']
      const siblings = hierarchyOf(snapshot).get(parentId) ?? []
      const tails = subset(rng, snapshot.tasks.filter((task) => siblings.includes(task.id)), 2)
      expect(appendStepsCreatesWaitCycle(snapshot, parentId, newStepIds, tails))
        .toBe(appendReference(snapshot, parentId, newStepIds, tails))
      expect(appendStepsCreatesWaitCycle(snapshot, parentId, newStepIds, []))
        .toBe(appendReference(snapshot, parentId, newStepIds, []))
    }
  })
})
