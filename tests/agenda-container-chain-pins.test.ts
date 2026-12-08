import { describe, expect, it } from 'vitest'
import { buildAgenda, type Agenda } from '../src/shared/agenda'
import { getAvailability, type AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function reasonsFor(agenda: Agenda, taskId: string): string[] {
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  if (!item) throw new Error(`Missing agenda item: ${taskId}`)
  return item.reasons
}

function expectNoLegacyUnlockLabel(reasons: string[]): void {
  expect(reasons.some((reason) => reason.startsWith('完成后可解锁 '))).toBe(false)
}

/**
 * 1a RED pins. getAvailability walks the ANCESTOR chain into dependencyTargets,
 * so an edge X->G on a parent goal blocks G and every descendant. The agenda
 * unlock simulation must mirror that inheritance in BOTH maps, otherwise a
 * container chain is undercounted.
 */
describe('agenda unlock simulation inherits dependency edges through container chains', () => {
  it('counts the parent AND its child when a dependency targets the parent goal', () => {
    const x = makeTask({ id: 'x', title: '起点', nextAction: '完成起点' })
    const g = makeTask({ id: 'g', title: '父目标', nextAction: '推进父目标' })
    const c = makeTask({ id: 'c', parentId: 'g', title: '子步骤', nextAction: '推进子步骤' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])

    expect(getAvailability(input, 'g')).toMatchObject({
      status: 'blocked', blockingDependencyIds: ['x-g'],
    })
    expect(getAvailability(input, 'c')).toMatchObject({
      status: 'blocked', blockingDependencyIds: ['x-g'],
    })

    const agenda = buildAgenda(input)
    expect(agenda.ready.map((item) => item.task.id)).toEqual(['x'])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['c'])
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 2 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 1 项工作')
    expectNoLegacyUnlockLabel(reasonsFor(agenda, 'x'))
  })

  it('keeps the inherited count when a precomputed availability map is reused', () => {
    const x = makeTask({ id: 'x', title: '起点', nextAction: '完成起点' })
    const g = makeTask({ id: 'g', title: '父目标' })
    const c = makeTask({ id: 'c', parentId: 'g', title: '子步骤' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])
    const availabilityById = new Map<string, AvailabilityInfo>()
    for (const task of input.tasks) availabilityById.set(task.id, getAvailability(input, task.id))

    const withMap = buildAgenda(input, availabilityById)
    expect(withMap).toEqual(buildAgenda(input))
    expect(reasonsFor(withMap, 'x')).toContain('验收或完成后可解锁 2 项工作')
  })

  it('is independent of task and dependency input order', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const d = makeTask({ id: 'd', parentId: 'c' })
    const edges = [dependency('x-g', 'x', 'g')]

    expect(buildAgenda(snapshot([x, g, c, d], edges)))
      .toEqual(buildAgenda(snapshot([d, c, g, x], edges.slice().reverse())))
  })

  it.each([
    ['done', { lifecycle: 'done' as const }],
    ['acceptance', { stageId: 'acceptance' }],
  ])('hands off to BOTH parent and child once the predecessor is %s', (_case, patch) => {
    const x = makeTask({ id: 'x', title: '起点', nextAction: '完成起点', ...patch })
    const g = makeTask({ id: 'g', title: '父目标' })
    const c = makeTask({ id: 'c', parentId: 'g', title: '子步骤' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])

    expect(getAvailability(input, 'g')).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    expect(getAvailability(input, 'c')).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    const agenda = buildAgenda(input)
    for (const item of [...agenda.ready, ...agenda.waiting, ...agenda.blocked]) {
      expect(item.reasons.some((reason) => reason.includes('可解锁'))).toBe(false)
    }
  })

  it('projects the whole inherited descendant chain, not just the direct successor', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const r = makeTask({ id: 'r' })
    const g = makeTask({ id: 'g', parentId: 'r' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const d = makeTask({ id: 'd', parentId: 'c' })
    const input = snapshot([x, r, g, c, d], [dependency('x-r', 'x', 'r')])

    // INVARIANT: every counted successor is CURRENTLY blocked.
    for (const id of ['r', 'g', 'c', 'd']) {
      expect(getAvailability(input, id).status).toBe('blocked')
      expect(getAvailability(input, id).blockingDependencyIds).toEqual(['x-r'])
    }
    const agenda = buildAgenda(input)
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 4 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 1 项工作')

    // The boundary: an inherited descendant with a second, still-live predecessor
    // cannot be unlocked by x alone, so it is neither counted nor traversed.
    const y = makeTask({ id: 'y', nextAction: '另一个前置' })
    const withExtra = snapshot(
      [x, r, g, c, d, y],
      [dependency('x-r', 'x', 'r'), dependency('y-d', 'y', 'd')],
    )
    for (const id of ['r', 'g', 'c', 'd']) expect(getAvailability(withExtra, id).status).toBe('blocked')
    expect(reasonsFor(buildAgenda(withExtra), 'x')).toContain('验收或完成后可解锁 3 项工作')
    expect(reasonsFor(buildAgenda(withExtra), 'x')).not.toContain('验收或完成后可解锁 4 项工作')
  })

  it('cascades through an inherited intermediate into that intermediate\'s own successors', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const d = makeTask({ id: 'd', parentId: 'c' })
    const e = makeTask({ id: 'e', nextAction: '末端工作' })
    const input = snapshot([x, g, c, d, e], [
      dependency('x-g', 'x', 'g'),
      dependency('c-e', 'c', 'e'),
    ])

    for (const id of ['g', 'c', 'd', 'e']) expect(getAvailability(input, id).status).toBe('blocked')
    const agenda = buildAgenda(input)
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 4 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 1 项工作')
    expectNoLegacyUnlockLabel(reasonsFor(agenda, 'x'))
  })

  it('deduplicates repeated edges and direct-plus-inherited successors', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const d = makeTask({ id: 'd', parentId: 'c' })
    const edges = [
      dependency('x-g-1', 'x', 'g'),
      dependency('x-g-2', 'x', 'g'),
      dependency('x-g-3', 'x', 'g'),
      dependency('x-c-1', 'x', 'c'),
      dependency('x-c-2', 'x', 'c'),
    ]
    const input = snapshot([x, g, c, d], edges)

    for (const id of ['g', 'c', 'd']) expect(getAvailability(input, id).status).toBe('blocked')
    const agenda = buildAgenda(input)
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 3 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 5 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 6 项工作')
    expect(buildAgenda(snapshot([d, c, g, x], edges.slice().reverse()))).toEqual(agenda)
  })

  it('terminates on a cyclic container chain and counts each container once', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const g = makeTask({ id: 'g', parentId: 'c' })
    const c = makeTask({ id: 'c', parentId: 'g' })
    const input = snapshot([x, g, c], [dependency('x-g', 'x', 'g')])

    expect(getAvailability(input, 'g').status).toBe('blocked')
    expect(getAvailability(input, 'c').status).toBe('blocked')
    const agenda = buildAgenda(input)
    expect(reasonsFor(agenda, 'x')).toContain('验收或完成后可解锁 2 项工作')
    expect(reasonsFor(agenda, 'x')).not.toContain('验收或完成后可解锁 3 项工作')
    expect(buildAgenda(snapshot([c, g, x], [dependency('x-g', 'x', 'g')]))).toEqual(agenda)
  })

  it('stays finite when container cycles combine with dependency cycles', () => {
    const x = makeTask({ id: 'x', nextAction: '完成起点' })
    const a = makeTask({ id: 'a', parentId: 'b' })
    const b = makeTask({ id: 'b', parentId: 'c' })
    const c = makeTask({ id: 'c', parentId: 'a' })
    const edges = [
      dependency('x-a', 'x', 'a'),
      dependency('a-b', 'a', 'b'),
      dependency('b-c', 'b', 'c'),
      dependency('c-a', 'c', 'a'),
    ]
    const agenda = buildAgenda(snapshot([x, a, b, c], edges))

    expect([...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id)).toEqual(['x'])
    expect(buildAgenda(snapshot([c, b, a, x], edges.slice().reverse()))).toEqual(agenda)
  })
})
