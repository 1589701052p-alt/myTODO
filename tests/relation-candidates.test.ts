import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import {
  relatedTaskIds,
  relationOptions,
} from '../src/web/view-models/relation-candidates'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  kind: Dependency['kind'] = 'finish-to-start',
): Dependency {
  return { id, predecessorId, successorId, kind, source: 'human-report', revision: 0 }
}

type Option = ReturnType<typeof relationOptions>[number]

function option(options: Option[], type: Option['type']): Option {
  const found = options.find((candidate) => candidate.type === type)
  if (!found) throw new Error(`Missing relation option: ${type}`)
  return found
}

describe('relation candidate rules', () => {
  it('offers every type for an unrelated open task', () => {
    const current = makeTask({ id: 't', title: '当前任务' })
    const other = makeTask({ id: 'o', title: '无关系的任务' })
    const options = relationOptions(snapshot([current, other]), 't', 'o')
    expect(options.map((candidate) => candidate.type)).toEqual(['depends-on', 'blocks', 'related'])
    expect(options).toEqual([
      { type: 'depends-on', disabled: false, reason: '' },
      { type: 'blocks', disabled: false, reason: '' },
      { type: 'related', disabled: false, reason: '' },
    ])
  })

  it('excludes lineage in both directions', () => {
    const parent = makeTask({ id: 'p', title: '上级' })
    const current = makeTask({ id: 't', title: '当前任务', parentId: 'p' })
    const child = makeTask({ id: 'c', title: '下级', parentId: 't' })
    const snap = snapshot([parent, current, child])
    for (const otherId of ['p', 'c']) {
      const options = relationOptions(snap, 't', otherId)
      expect(option(options, 'depends-on'), otherId).toEqual({
        type: 'depends-on', disabled: true, reason: '上级与下级之间不能建依赖',
      })
      expect(option(options, 'blocks'), otherId).toEqual({
        type: 'blocks', disabled: true, reason: '上级与下级之间不能建依赖',
      })
      expect(option(options, 'related'), otherId).toEqual({ type: 'related', disabled: false, reason: '' })
    }
  })

  it('excludes an effective cycle through inheritance', () => {
    const x = makeTask({ id: 'x', title: '前置' })
    const p = makeTask({ id: 'p', title: '父任务' })
    const c = makeTask({ id: 'c', title: '父任务的子任务', parentId: 'p' })
    // X -> P expands into X -> P and X -> C (every descendant of P).
    const snap = snapshot([x, p, c], [dependency('x-p', 'x', 'p')])
    const fromChild = relationOptions(snap, 'c', 'x')
    expect(option(fromChild, 'depends-on')).toEqual({ type: 'depends-on', disabled: false, reason: '' })
    expect(option(fromChild, 'blocks')).toEqual({ type: 'blocks', disabled: true, reason: '会形成循环' })
    expect(option(fromChild, 'related')).toEqual({ type: 'related', disabled: false, reason: '' })
    const fromParent = relationOptions(snap, 'p', 'c')
    expect(option(fromParent, 'depends-on').reason).toBe('上级与下级之间不能建依赖')
    expect(option(fromParent, 'blocks').reason).toBe('上级与下级之间不能建依赖')
    expect(option(fromParent, 'related').disabled).toBe(false)
  })

  it('excludes an explicit cycle', () => {
    const a = makeTask({ id: 'a', title: '甲' })
    const b = makeTask({ id: 'b', title: '乙' })
    const c = makeTask({ id: 'c', title: '丙' })
    const snap = snapshot([a, b, c], [dependency('a-b', 'a', 'b'), dependency('b-c', 'b', 'c')])
    const options = relationOptions(snap, 'a', 'c')
    expect(option(options, 'blocks')).toEqual({ type: 'blocks', disabled: false, reason: '' })
    expect(option(options, 'depends-on')).toEqual({ type: 'depends-on', disabled: true, reason: '会形成循环' })
    expect(option(options, 'related')).toEqual({ type: 'related', disabled: false, reason: '' })
  })

  it('excludes an archived or discarded predecessor but allows a done one', () => {
    const current = makeTask({ id: 't', title: '当前任务' })
    const archived = makeTask({ id: 'archived', title: '已归档', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', title: '已废弃', lifecycle: 'discarded' })
    const done = makeTask({ id: 'done', title: '已完成', lifecycle: 'done' })
    const snap = snapshot([current, archived, discarded, done])
    for (const otherId of ['archived', 'discarded']) {
      const options = relationOptions(snap, 't', otherId)
      expect(option(options, 'depends-on'), otherId).toEqual({
        type: 'depends-on', disabled: true, reason: '需先恢复',
      })
      expect(option(options, 'blocks'), otherId).toEqual({ type: 'blocks', disabled: false, reason: '' })
      expect(option(options, 'related'), otherId).toEqual({ type: 'related', disabled: false, reason: '' })
    }
    expect(relationOptions(snap, 't', 'done')).toEqual([
      { type: 'depends-on', disabled: false, reason: '' },
      { type: 'blocks', disabled: false, reason: '' },
      { type: 'related', disabled: false, reason: '' },
    ])
  })

  it('ignores the dependency being replaced', () => {
    const a = makeTask({ id: 'a', title: '甲' })
    const b = makeTask({ id: 'b', title: '乙' })
    const snap = snapshot([a, b], [dependency('a-b', 'a', 'b')])
    expect(option(relationOptions(snap, 'b', 'a'), 'blocks')).toEqual({
      type: 'blocks', disabled: true, reason: '会形成循环',
    })
    const ignoring = relationOptions(snap, 'b', 'a', 'a-b')
    expect(option(ignoring, 'blocks')).toEqual({ type: 'blocks', disabled: false, reason: '' })
    expect(option(ignoring, 'depends-on')).toEqual({ type: 'depends-on', disabled: false, reason: '' })
    expect(option(ignoring, 'related')).toEqual({ type: 'related', disabled: false, reason: '' })
  })

  it('keeps related available when both dependency types are blocked and no related edge exists', () => {
    const current = makeTask({ id: 't', title: '当前任务' })
    const other = makeTask({ id: 'o', title: '上游' })
    const snap = snapshot([current, other], [dependency('o-t', 'o', 't')])
    const options = relationOptions(snap, 't', 'o')
    expect(option(options, 'depends-on')).toEqual({
      type: 'depends-on', disabled: true, reason: '已有同样的关系',
    })
    expect(option(options, 'blocks')).toEqual({ type: 'blocks', disabled: true, reason: '会形成循环' })
    expect(option(options, 'related')).toEqual({ type: 'related', disabled: false, reason: '' })
  })

  // Historical self-loops cannot be replaced: the server rejects every type.
  it('disables every type for a historical self-loop', () => {
    const current = makeTask({ id: 't', title: '当前任务' })
    const snap = snapshot([current], [dependency('self', 't', 't')])
    const blocked = [
      { type: 'depends-on', disabled: true, reason: '不能关联自身' },
      { type: 'blocks', disabled: true, reason: '不能关联自身' },
      { type: 'related', disabled: true, reason: '不能关联自身' },
    ]
    expect(relationOptions(snap, 't', 't')).toEqual(blocked)
    expect(relationOptions(snap, 't', 't', 'self')).toEqual(blocked)
  })

  it('disables a type that already exists between the pair after ignoring one edge', () => {
    const a = makeTask({ id: 'a', title: '甲' })
    const b = makeTask({ id: 'b', title: '乙' })
    const snap = snapshot([a, b], [
      dependency('a-b', 'a', 'b'),
      dependency('a-b-related', 'a', 'b', 'related'),
    ])
    const ignoringDependency = relationOptions(snap, 'b', 'a', 'a-b')
    expect(option(ignoringDependency, 'related')).toEqual({
      type: 'related', disabled: true, reason: '已有同样的关系',
    })
    expect(option(ignoringDependency, 'depends-on')).toEqual({
      type: 'depends-on', disabled: false, reason: '',
    })
    const ignoringRelated = relationOptions(snap, 'b', 'a', 'a-b-related')
    expect(option(ignoringRelated, 'depends-on')).toEqual({
      type: 'depends-on', disabled: true, reason: '已有同样的关系',
    })
    expect(option(ignoringRelated, 'blocks')).toEqual({
      type: 'blocks', disabled: true, reason: '会形成循环',
    })
    expect(option(ignoringRelated, 'related')).toEqual({ type: 'related', disabled: false, reason: '' })
  })
  it('G1 refuses a second relation that closes a wait-for cycle through parent completion', () => {
    // A › B (leaf), X; "X 依赖于 A" is the pre-existing edge A → X.
    // "B 依赖于 X" would give B → X → A → B (A waits for its leaf B).
    const a = makeTask({ id: 'a', title: '上级 A' })
    const b = makeTask({ id: 'b', title: '叶子 B', parentId: 'a' })
    const x = makeTask({ id: 'x', title: '外部 X' })
    const snap = snapshot([a, b, x], [dependency('a-x', 'a', 'x')])
    expect(option(relationOptions(snap, 'b', 'x'), 'depends-on')).toEqual({
      type: 'depends-on', disabled: true, reason: '会形成循环',
    })
    // The reverse edge (B → X) is genuinely safe: B has no blockers, so it can
    // finish first, then A, then X. The rule must not grey it out.
    expect(option(relationOptions(snap, 'b', 'x'), 'blocks')).toEqual({
      type: 'blocks', disabled: false, reason: '',
    })
    expect(option(relationOptions(snap, 'b', 'x'), 'related')).toEqual({
      type: 'related', disabled: false, reason: '',
    })
    // The same unsafe edge is unsafe from the other endpoint's point of view too.
    expect(option(relationOptions(snap, 'x', 'b'), 'blocks')).toEqual({
      type: 'blocks', disabled: true, reason: '会形成循环',
    })
    expect(option(relationOptions(snap, 'x', 'b'), 'depends-on')).toEqual({
      type: 'depends-on', disabled: false, reason: '',
    })
  })

  it('G2 refuses a relation whose INHERITED copy closes a wait-for cycle', () => {
    // v › d, u; pre-existing edge d → u. "v 依赖于 u" (u → v) also gives
    // d → u (inherited), while d already waits for u: the whole thing deadlocks.
    const v = makeTask({ id: 'v', title: '上级 v' })
    const d = makeTask({ id: 'd', title: '子步骤 d', parentId: 'v' })
    const u = makeTask({ id: 'u', title: '外部 u' })
    const snap = snapshot([v, d, u], [dependency('d-u', 'd', 'u')])
    expect(option(relationOptions(snap, 'v', 'u'), 'depends-on')).toEqual({
      type: 'depends-on', disabled: true, reason: '会形成循环',
    })
    // v → u alone is safe: v can finish after its leaf d, and u after v.
    expect(option(relationOptions(snap, 'v', 'u'), 'blocks')).toEqual({
      type: 'blocks', disabled: false, reason: '',
    })
    expect(option(relationOptions(snap, 'v', 'u'), 'related')).toEqual({
      type: 'related', disabled: false, reason: '',
    })
    expect(option(relationOptions(snap, 'u', 'v'), 'blocks')).toEqual({
      type: 'blocks', disabled: true, reason: '会形成循环',
    })
    expect(option(relationOptions(snap, 'u', 'v'), 'depends-on')).toEqual({
      type: 'depends-on', disabled: false, reason: '',
    })
  })

  it('does not grey out unrelated candidates because of a cycle elsewhere in the snapshot', () => {
    // Historical data can hold an explicit cycle; the guard only looks at
    // post-change-only edges, so a clean pair stays fully selectable.
    const a = makeTask({ id: 'a', title: '环 A' })
    const b = makeTask({ id: 'b', title: '环 B' })
    const t = makeTask({ id: 't', title: '当前任务' })
    const o = makeTask({ id: 'o', title: '无关任务' })
    const snap = snapshot([a, b, t, o], [dependency('a-b', 'a', 'b'), dependency('b-a', 'b', 'a')])
    expect(relationOptions(snap, 't', 'o')).toEqual([
      { type: 'depends-on', disabled: false, reason: '' },
      { type: 'blocks', disabled: false, reason: '' },
      { type: 'related', disabled: false, reason: '' },
    ])
    expect(relationOptions(snap, 't', 'a')).toEqual([
      { type: 'depends-on', disabled: false, reason: '' },
      { type: 'blocks', disabled: false, reason: '' },
      { type: 'related', disabled: false, reason: '' },
    ])
  })
})

describe('relation candidate helpers', () => {
  it('lists every task already related to this one in either direction and kind', () => {
    const current = makeTask({ id: 't', title: '当前任务' })
    const up = makeTask({ id: 'up', title: '上游' })
    const down = makeTask({ id: 'down', title: '下游' })
    const linked = makeTask({ id: 'linked', title: '关联任务' })
    const free = makeTask({ id: 'free', title: '无关任务' })
    const snap = snapshot([current, up, down, linked, free], [
      dependency('up-t', 'up', 't'),
      dependency('t-down', 't', 'down'),
      dependency('linked-t', 'linked', 't', 'related'),
    ])
    expect(relatedTaskIds(snap, 't')).toEqual(new Set(['up', 'down', 'linked']))
  })
  // REMOVED: the two pins on dependencyLinkedTaskIds / conflictingParentIds.
  // The final precedence guard replaces both helpers (and their call sites), so
  // those pins pinned a deleted API; the equivalent behaviour is now pinned in
  // fixwave-precedence-pins.test.ts, the dialog / Inspector suites and the e2e
  // journeys.
})
