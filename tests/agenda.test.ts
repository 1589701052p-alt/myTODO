import { describe, expect, it } from 'vitest'
import { buildAgenda } from '../src/shared/agenda'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'] = 'human-report',
): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

/**
 * MIGRATED IMPACT PIN: the renamed label contains the old phrase as a substring,
 * so an exact-membership negative assertion alone would pass vacuously if the
 * legacy label came back. This guard keeps the rename honest.
 */
function expectNoLegacyUnlockLabel(reasons: string[] | undefined): void {
  expect(reasons?.some((reason) => reason.startsWith('完成后可解锁 ')) ?? false).toBe(false)
}

describe('buildAgenda eligibility', () => {
  it('keeps actionable leaves in exclusive sections and ignores AI-suggested dependencies', () => {
    const parent = makeTask({
      id: 'parent', title: '父任务', waitingFor: {
        person: 'Parent reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '叶子任务', nextAction: '执行子任务' })
    const predecessor = makeTask({ id: 'predecessor', title: '前置任务', nextAction: '完成前置' })
    const blocked = makeTask({ id: 'blocked', title: '受阻任务' })
    const suggested = makeTask({ id: 'suggested', title: '建议依赖不阻塞', nextAction: '执行建议支线' })
    const waiting = makeTask({
      id: 'waiting', title: '等待任务', waitingFor: {
        person: 'Reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', lifecycle: 'discarded' })

    const agenda = buildAgenda(snapshot(
      [parent, child, predecessor, blocked, suggested, waiting, done, archived, discarded],
      [
        dependency('confirmed', 'predecessor', 'blocked'),
        dependency('suggestion', 'predecessor', 'suggested', 'ai-suggested'),
      ],
    ))

    expect(agenda.ready.map((item) => item.task.id).sort()).toEqual([
      'child', 'predecessor', 'suggested',
    ])
    expect(agenda.waiting.map((item) => item.task.id)).toEqual(['waiting'])
    expect(agenda.waiting[0]?.reasons).toContain('等待 Reviewer')
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['blocked'])
    expect(agenda.blocked[0]?.reasons).toContain('前置任务 predecessor 尚未完成（当前：执行）')
    const visibleIds = [...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id)
    expect(visibleIds).not.toContain('parent')
    expect(visibleIds).not.toContain('done')
    expect(visibleIds).not.toContain('archived')
    expect(visibleIds).not.toContain('discarded')
  })
})

describe('buildAgenda ordering and explanations', () => {
  it('does not count a converging successor while another confirmed predecessor is unfinished', () => {
    const first = makeTask({ id: 'a', title: 'A', nextAction: '完成 A' })
    const unrelated = makeTask({ id: 'b', title: 'B', nextAction: '完成 B' })
    const converging = makeTask({ id: 'c', title: 'C', nextAction: '完成 C' })

    const agenda = buildAgenda(snapshot([first, unrelated, converging], [
      dependency('a-c', 'a', 'c'),
      dependency('b-c', 'b', 'c'),
    ]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['a', 'b'])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['c'])
    expect(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
      .not.toContain('验收或完成后可解锁 1 项工作')
    expect(agenda.ready.find((item) => item.task.id === 'b')?.reasons)
      .not.toContain('验收或完成后可解锁 1 项工作')
    for (const item of agenda.ready) expectNoLegacyUnlockLabel(item.reasons)
  })

  it('does not treat archived predecessors as satisfied converging links', () => {
    const first = makeTask({ id: 'a', title: 'A', nextAction: '完成 A' })
    const direct = makeTask({ id: 'd', title: 'D', nextAction: '完成 D' })
    const archived = makeTask({ id: 'b', title: 'B', lifecycle: 'archived' })
    const converging = makeTask({ id: 'c', title: 'C', nextAction: '完成 C' })

    const agenda = buildAgenda(snapshot([first, direct, archived, converging], [
      dependency('a-d', 'a', 'd'),
      dependency('a-b', 'a', 'b'),
      dependency('b-c', 'b', 'c'),
      dependency('d-c', 'd', 'c'),
    ]))

    expect(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
      .toContain('验收或完成后可解锁 1 项工作')
    expect(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
      .not.toContain('验收或完成后可解锁 2 项工作')
    expectNoLegacyUnlockLabel(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
    expect(agenda.blocked.find((item) => item.task.id === 'c')?.reasons)
      .toContain('前置任务 b 已归档但未完成，请解决此冲突')
  })

  it('does not treat discarded predecessors as satisfied converging links', () => {
    const first = makeTask({ id: 'a', title: 'A', nextAction: '完成 A' })
    const direct = makeTask({ id: 'd', title: 'D', nextAction: '完成 D' })
    const discarded = makeTask({ id: 'b', title: 'B', lifecycle: 'discarded' })
    const converging = makeTask({ id: 'c', title: 'C', nextAction: '完成 C' })

    const agenda = buildAgenda(snapshot([first, direct, discarded, converging], [
      dependency('a-d', 'a', 'd'),
      dependency('a-b', 'a', 'b'),
      dependency('b-c', 'b', 'c'),
      dependency('d-c', 'd', 'c'),
    ]))

    expect(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
      .toContain('验收或完成后可解锁 1 项工作')
    expect(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
      .not.toContain('验收或完成后可解锁 2 项工作')
    expectNoLegacyUnlockLabel(agenda.ready.find((item) => item.task.id === 'a')?.reasons)
    expect(agenda.blocked.find((item) => item.task.id === 'c')?.reasons)
      .toContain('前置任务 b 已废弃但未完成，请解决此冲突')
    expect([...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id))
      .not.toContain('b')
  })

  it('keeps a ready leaf with a blank next action in ready with a neutral optional hint', () => {
    const blank = makeTask({ id: 'blank', title: '待澄清', nextAction: '  \n' })
    const actionable = makeTask({ id: 'actionable', title: '可执行', nextAction: '编写测试' })

    const agenda = buildAgenda(snapshot([blank, actionable]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['actionable', 'blank'])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual([])
    expect(agenda.ready.find((item) => item.task.id === 'blank')?.reasons)
      .toContain('下一行动可选：可稍后补一句')
    expect(agenda.ready.find((item) => item.task.id === 'actionable')?.reasons)
      .not.toContain('下一行动可选：可稍后补一句')
  })

  it('sorts by priority, hard deadline, transitive unlock count, then sibling order', () => {
    const tasks = [
      makeTask({ id: 'low', priority: 'low', hardDue: '2026-11-01', order: 0, nextAction: '执行低优先级' }),
      makeTask({ id: 'normal-no-unlock', order: 0, nextAction: '执行普通任务' }),
      makeTask({ id: 'normal-unlock-1', order: 1, nextAction: '解锁一项' }),
      makeTask({ id: 'normal-unlock-2', order: 2, nextAction: '解锁两项' }),
      makeTask({ id: 'normal-date', hardDue: '2026-11-19', order: 3, nextAction: '执行 dated 任务' }),
      makeTask({ id: 'high-no-date', priority: 'high', order: 0, nextAction: '执行高优先级' }),
      makeTask({ id: 'high-later', priority: 'high', hardDue: '2026-11-21', order: 0, nextAction: '执行 later 任务' }),
      makeTask({ id: 'high-early', priority: 'high', hardDue: '2026-11-20', order: 9, nextAction: '执行 early 任务' }),
      makeTask({ id: 'urgent', priority: 'urgent', order: 9, nextAction: '执行紧急任务' }),
      makeTask({ id: 'unlock-2-child' }),
      makeTask({ id: 'unlock-2-grandchild' }),
      makeTask({ id: 'unlock-1-child' }),
    ]
    const agenda = buildAgenda(snapshot(tasks, [
      dependency('unlock-2-first', 'normal-unlock-2', 'unlock-2-child'),
      dependency('unlock-2-second', 'unlock-2-child', 'unlock-2-grandchild'),
      dependency('unlock-1-first', 'normal-unlock-1', 'unlock-1-child'),
    ]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual([
      'urgent',
      'high-early',
      'high-later',
      'high-no-date',
      'normal-date',
      'normal-unlock-2',
      'normal-unlock-1',
      'normal-no-unlock',
      'low',
    ])
  })

  it('deduplicates transitive confirmed successors and emits deadline and unlock reasons', () => {
    const first = makeTask({ id: 'first', hardDue: '2026-11-20', nextAction: '完成首个任务' })
    const middle = makeTask({ id: 'middle' })
    const last = makeTask({ id: 'last' })
    const done = makeTask({ id: 'done', lifecycle: 'done' })

    const agenda = buildAgenda(snapshot([first, middle, last, done], [
      dependency('first-middle-a', 'first', 'middle'),
      dependency('first-middle-b', 'first', 'middle'),
      dependency('middle-last', 'middle', 'last'),
      dependency('first-done', 'first', 'done'),
      dependency('first-suggested', 'first', 'last', 'ai-suggested'),
    ]))

    expect(agenda.ready).toHaveLength(1)
    expect(agenda.ready[0]?.task.id).toBe('first')
    expect(agenda.ready[0]?.reasons).toEqual([
      '硬截止：2026-11-20',
      '验收或完成后可解锁 2 项工作',
    ])
    expectNoLegacyUnlockLabel(agenda.ready[0]?.reasons)
    expect(agenda.blocked.find((item) => item.task.id === 'middle')?.reasons)
      .toContain('验收或完成后可解锁 1 项工作')
  })

  it('does not count work beyond an already completed dependency link', () => {
    const first = makeTask({ id: 'first', nextAction: '完成首个任务' })
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const alreadyReady = makeTask({ id: 'already-ready', nextAction: '执行已就绪任务' })
    const agenda = buildAgenda(snapshot([first, done, alreadyReady], [
      dependency('first-done', 'first', 'done'),
      dependency('done-ready', 'done', 'already-ready'),
    ]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['already-ready', 'first'])
    expect(agenda.ready.find((item) => item.task.id === 'first')?.reasons)
      .not.toContain('验收或完成后可解锁 1 项工作')
    expectNoLegacyUnlockLabel(agenda.ready.find((item) => item.task.id === 'first')?.reasons)
  })

  it('handles duplicate and cyclic edges without double-counting or depending on input order', () => {
    const first = makeTask({ id: 'a', order: 0 })
    const second = makeTask({ id: 'b', order: 0 })
    const dependencies = [
      dependency('a-b-1', 'a', 'b'),
      dependency('a-b-2', 'a', 'b'),
      dependency('b-a-1', 'b', 'a'),
      dependency('b-a-2', 'b', 'a'),
    ]

    const agenda = buildAgenda(snapshot([second, first], dependencies))
    const reversed = buildAgenda(snapshot([first, second], dependencies.slice().reverse()))

    expect(agenda).toEqual(reversed)
    expect(agenda.ready).toEqual([])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['a', 'b'])
    for (const item of agenda.blocked) {
      expect(item.reasons).toContain('验收或完成后可解锁 1 项工作')
      expect(item.reasons).not.toContain('验收或完成后可解锁 2 项工作')
      expectNoLegacyUnlockLabel(item.reasons)
    }
  })
})
