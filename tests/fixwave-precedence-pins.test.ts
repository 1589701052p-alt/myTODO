import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import {
  PARENT_CONFLICT_MESSAGE,
  appendStepsCreatesWaitCycle,
  appendStepsPrecedenceGraph,
  conflictingReparentIds,
  createCreatesWaitCycle,
  createParentConflicts,
  createRelationConflicts,
  createsWaitCycle,
  precedenceGraph,
  relationCreatesWaitCycle,
} from '../src/web/view-models/relation-candidates'
import { makeTask } from './factories'

function snap(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 1 }
}

function entries(graph: ReturnType<typeof precedenceGraph>): Record<string, string[]> {
  return Object.fromEntries([...graph.waitsFor].map(([tail, heads]) => [tail, [...heads].sort()]))
}

describe('the shared precedence graph (tail → head = tail waits for head)', () => {
  it('holds dependency edges with inheritance and ancestor-waits-for-leaf edges', () => {
    const p = makeTask({ id: 'p', title: '上级 P' })
    const v = makeTask({ id: 'v', title: '上级 V' })
    const d = makeTask({ id: 'd', title: '叶子 D', parentId: 'v' })
    const u = makeTask({ id: 'u', title: '外部 U' })
    // u → v makes v wait for u, and the descendant d inherits u; v waits for its leaf d.
    const current = snap([p, v, d, u], [dependency('u-v', 'u', 'v')])
    expect(entries(precedenceGraph(current))).toEqual({ v: ['d', 'u'], d: ['u'] })
  })

  it('keeps a pre-existing cycle out of the change check', () => {
    const p = makeTask({ id: 'p', title: '上级 P' })
    const s = makeTask({ id: 's', title: '步骤 S', parentId: 'p' })
    const w = makeTask({ id: 'w', title: '外部 W' })
    const current = snap([p, s, w], [dependency('p-w', 'p', 'w'), dependency('w-s', 'w', 's')])
    // P → S → W → P is already a cycle; no post-change-only edge means safe.
    expect(entries(precedenceGraph(current))).toEqual({ w: ['p'], s: ['w'], p: ['s'] })
    expect(createsWaitCycle(precedenceGraph(current), precedenceGraph(current))).toBe(false)
  })

  it('is memoised per snapshot object and honours an ignored edge', () => {
    const a = makeTask({ id: 'a' })
    const b = makeTask({ id: 'b' })
    const current = snap([a, b], [dependency('a-b', 'a', 'b')])
    expect(precedenceGraph(current)).toBe(precedenceGraph(current))
    expect(entries(precedenceGraph(current))).toEqual({ b: ['a'] })
    expect(entries(precedenceGraph(current, 'a-b'))).toEqual({})
  })
})

describe('one rule, four entry points', () => {
  it('relation add: refuses an unsafe candidate and keeps the safe direction', () => {
    const a = makeTask({ id: 'a' })
    const b = makeTask({ id: 'b', parentId: 'a' })
    const x = makeTask({ id: 'x' })
    const current = snap([a, b, x], [dependency('a-x', 'a', 'x')])
    expect(relationCreatesWaitCycle(current, 'x', 'b')).toBe(true)   // B 依赖于 X
    expect(relationCreatesWaitCycle(current, 'b', 'x')).toBe(false)  // X 依赖于 B
    const v = makeTask({ id: 'v' })
    const d = makeTask({ id: 'd', parentId: 'v' })
    const u = makeTask({ id: 'u' })
    const inherited = snap([v, d, u], [dependency('d-u', 'd', 'u')])
    expect(relationCreatesWaitCycle(inherited, 'u', 'v')).toBe(true)  // inherited d → u
    expect(relationCreatesWaitCycle(inherited, 'v', 'u')).toBe(false)
  })

  it('create dialog: refuses a deadlocking parent and a deadlocking combination', () => {
    const p = makeTask({ id: 'p' })
    const a = makeTask({ id: 'a' })
    const oneEdge = snap([p, a], [dependency('p-a', 'p', 'a')])
    const selection = { parentId: 'p', dependsOnIds: ['a'], successorIds: [] }
    expect(createCreatesWaitCycle(oneEdge, selection)).toBe(true)
    expect(createParentConflicts(oneEdge, selection).has('p')).toBe(true)
    expect(createCreatesWaitCycle(oneEdge, { ...selection, parentId: null })).toBe(false)

    const z = makeTask({ id: 'z' })
    const twoEdges = snap([p, z, a], [dependency('p-z', 'p', 'z'), dependency('z-a', 'z', 'a')])
    expect(createCreatesWaitCycle(twoEdges, selection)).toBe(true)

    // N5: dependsOn u + successor v where u already waits for v through inheritance.
    const v = makeTask({ id: 'v' })
    const w = makeTask({ id: 'w' })
    const u = makeTask({ id: 'u', parentId: 'w' })
    const n5 = snap([v, w, u, makeTask({ id: 'free' })], [dependency('v-w', 'v', 'w')])
    const half = { parentId: null, dependsOnIds: ['u'], successorIds: [] }
    expect(createCreatesWaitCycle(n5, half)).toBe(false)
    expect(createCreatesWaitCycle(n5, { ...half, successorIds: ['v'] })).toBe(true)
    expect(createRelationConflicts(n5, half, 'successorIds').has('v')).toBe(true)
    // N → w also copies the blocker to w's descendant u (u → N), closing N → u → N.
    expect(createRelationConflicts(n5, half, 'successorIds').has('w')).toBe(true)
    expect(createRelationConflicts(n5, half, 'successorIds').has('free')).toBe(false)
  })

  it('reparent: refuses the transitive deadlock but keeps a clean candidate', () => {
    const x = makeTask({ id: 'x' })
    const y = makeTask({ id: 'y' })
    const q = makeTask({ id: 'q', parentId: 'y' })
    const t = makeTask({ id: 't' })
    const e = makeTask({ id: 'e', parentId: 't' })
    const o = makeTask({ id: 'o' })
    const free = makeTask({ id: 'free' })
    const current = snap([x, y, q, t, e, o, free], [
      dependency('x-y', 'x', 'y'), dependency('e-o', 'e', 'o'), dependency('o-x', 'o', 'x'),
    ])
    const conflicts = conflictingReparentIds(current, 't')
    for (const id of ['q', 'x', 'y']) expect(conflicts.has(id), id).toBe(true)
    expect(conflicts.has('free')).toBe(false)
  })

  it('append steps: skips only the tail that closes a cycle', () => {
    const p = makeTask({ id: 'p' })
    const s = makeTask({ id: 's', parentId: 'p' })
    const safe = makeTask({ id: 'safe', parentId: 'p', order: 1 })
    const w = makeTask({ id: 'w' })
    const current = snap([p, s, safe, w], [dependency('p-w', 'p', 'w'), dependency('w-s', 'w', 's')])
    expect(appendStepsCreatesWaitCycle(current, 'p', ['n1'], ['s'])).toBe(true)
    expect(appendStepsCreatesWaitCycle(current, 'p', ['n1'], ['safe'])).toBe(false)
    expect(appendStepsCreatesWaitCycle(current, 'p', ['n1'], ['safe', 's'])).toBe(true)
    const after = appendStepsPrecedenceGraph(current, 'p', ['n1'], ['safe'])
    expect(after.waitsFor.get('n1')).toEqual(new Set(['safe']))
    expect(after.waitsFor.get('p')?.has('n1')).toBe(true)
  })
})

describe('the shared conflict copy', () => {
  it('hoists the exact message used by both parent guards', () => {
    expect(PARENT_CONFLICT_MESSAGE).toBe('上级不能是它依赖或依赖它的任务（含其下级），请换一个上级或移除这条依赖。')
  })
})
