import { describe, expect, it } from 'vitest'
import { buildAgenda, type Agenda } from '../src/shared/agenda'
import { getAvailability, type AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { makeTask } from './factories'

/**
 * Task 3 RED pins: buildAgenda already computes unlockCounts for EVERY task, but
 * its sections skip parent goals and finishSection strips the number, so the
 * card cannot reach a parent goal's projection. Expose the SAME map once.
 * The optional cast keeps these pins typechecking on BASE (where the field does
 * not exist) and failing at runtime instead of at compile time.
 */
type AgendaWithCounts = Agenda & { unlockCountById?: ReadonlyMap<string, number> }

function counts(agenda: Agenda): ReadonlyMap<string, number> {
  const exposed = (agenda as AgendaWithCounts).unlockCountById
  expect(exposed, 'buildAgenda must expose unlockCountById once').toBeInstanceOf(Map)
  return exposed!
}

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function sectionItems(agenda: Agenda): Array<{ task: Task; reasons: string[] }> {
  return [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
}

/** The simulation's only public output: the reason derived from the same unlockCounts. */
function reasonCount(agenda: Agenda, taskId: string): number {
  const item = sectionItems(agenda).find((candidate) => candidate.task.id === taskId)
  const reason = item?.reasons.find((candidate) => /^验收或完成后可解锁 \d+ 项工作$/.test(candidate))
  return reason ? Number(reason.match(/\d+/)![0]) : 0
}

/**
 * X -> G (parent of C), G -> Z (parent of ZC). getDependencyTargetIds makes an
 * edge on a parent block (and later unlock) the whole container chain, so X's
 * projection is 4: G, C, Z, ZC. G and Z are skipped by all agenda sections.
 */
function containerChain(gPatch: Partial<Task> = {}): WorkspaceSnapshot {
  const x = makeTask({ id: 'x', title: '起点', nextAction: '完成起点' })
  const g = makeTask({ id: 'g', title: '第一层父目标', ...gPatch })
  const c = makeTask({ id: 'c', parentId: 'g', title: '第一层子步骤' })
  const z = makeTask({ id: 'z', title: '第二层父目标' })
  const zc = makeTask({ id: 'zc', parentId: 'z', title: '第二层子步骤' })
  return snapshot([x, g, c, z, zc], [
    dependency('x-g', 'x', 'g'),
    dependency('g-z', 'g', 'z'),
  ])
}

describe('Agenda exposes unlockCountById as the single source of unlock projections', () => {
  it('covers EVERY task incl. parent/container tasks the sections skip, and matches the simulation reasons', () => {
    const input = containerChain()
    const agenda = buildAgenda(input)
    const byId = counts(agenda)

    expect([...byId.keys()].sort()).toEqual(['c', 'g', 'x', 'z', 'zc'])
    const sectionIds = new Set(sectionItems(agenda).map((item) => item.task.id))
    expect(sectionIds.has('g')).toBe(false)
    expect(sectionIds.has('z')).toBe(false)
    expect(sectionIds).toEqual(new Set(['x', 'c', 'zc']))

    // INVARIANT: every successor counted for X is CURRENTLY blocked.
    for (const id of ['g', 'c', 'z', 'zc']) expect(getAvailability(input, id).status).toBe('blocked')
    expect(reasonCount(agenda, 'x')).toBe(4)
    expect(byId.get('x')).toBe(4)
    // The parent goal never appears in a section, yet its own projection is reachable.
    expect(byId.get('g')).toBe(2)
    expect(byId.get('z')).toBe(0)
    for (const item of sectionItems(agenda)) {
      expect(byId.get(item.task.id), `section parity ${item.task.id}`).toBe(reasonCount(agenda, item.task.id))
    }
  })

  it('exposes the identical once-computed map through the cached snapshot selectors and map reuse', () => {
    const input = containerChain()
    const selectors = getSnapshotPerformanceSelectors(input)
    const cached = getSnapshotPerformanceSelectors(input)
    expect(cached, 'snapshot selectors stay WeakMap-cached').toBe(selectors)

    const exposed = counts(selectors.agenda)
    expect(exposed.get('x')).toBe(4)
    expect(exposed.get('g')).toBe(2)
    expect(exposed).toEqual(counts(buildAgenda(input)))

    const availabilityById = new Map<string, AvailabilityInfo>()
    for (const task of input.tasks) availabilityById.set(task.id, getAvailability(input, task.id))
    expect(counts(buildAgenda(input, availabilityById))).toEqual(exposed)
    expect(counts(buildAgenda(input, selectors.availabilityById))).toEqual(exposed)
  })

  it('follows the counted⇒blocked boundary when a container parent hands off at 待验收', () => {
    const input = containerChain({ stageId: 'acceptance' })
    const agenda = buildAgenda(input)
    const byId = counts(agenda)

    // G's acceptance already makes Z and ZC ready: neither can be newly unlocked.
    expect(getAvailability(input, 'z').status).toBe('ready')
    expect(getAvailability(input, 'zc').status).toBe('ready')
    expect(byId.get('g')).toBe(0)
    expect(byId.get('z')).toBe(0)
    expect(reasonCount(agenda, 'x')).toBe(2)
    expect(byId.get('x')).toBe(2)
  })
})
