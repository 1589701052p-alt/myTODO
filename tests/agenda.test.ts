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

describe('buildAgenda eligibility', () => {
  it('keeps actionable leaves in exclusive sections and ignores AI-suggested dependencies', () => {
    const parent = makeTask({
      id: 'parent', title: '父任务', waitingFor: {
        person: 'Parent reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '叶子任务' })
    const predecessor = makeTask({ id: 'predecessor', title: '前置任务' })
    const blocked = makeTask({ id: 'blocked', title: '受阻任务' })
    const suggested = makeTask({ id: 'suggested', title: '建议依赖不阻塞' })
    const waiting = makeTask({
      id: 'waiting', title: '等待任务', waitingFor: {
        person: 'Reviewer', since: '2026-11-01', nextFollowUp: null, note: '',
      },
    })
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived', lifecycle: 'archived' })

    const agenda = buildAgenda(snapshot(
      [parent, child, predecessor, blocked, suggested, waiting, done, archived],
      [
        dependency('confirmed', 'predecessor', 'blocked'),
        dependency('suggestion', 'predecessor', 'suggested', 'ai-suggested'),
      ],
    ))

    expect(agenda.ready.map((item) => item.task.id).sort()).toEqual([
      'child', 'predecessor', 'suggested',
    ])
    expect(agenda.waiting.map((item) => item.task.id)).toEqual(['waiting'])
    expect(agenda.waiting[0]?.reasons).toContain('Waiting for Reviewer')
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['blocked'])
    expect(agenda.blocked[0]?.reasons).toContain('Predecessor predecessor is not complete')
    expect([...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id))
      .not.toContain('parent')
    expect([...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id))
      .not.toEqual(expect.arrayContaining(['done', 'archived']))
  })
})

describe('buildAgenda ordering and explanations', () => {
  it('sorts by priority, hard deadline, transitive unlock count, then sibling order', () => {
    const tasks = [
      makeTask({ id: 'low', priority: 'low', hardDue: '2026-11-01', order: 0 }),
      makeTask({ id: 'normal-no-unlock', order: 0 }),
      makeTask({ id: 'normal-unlock-1', order: 1 }),
      makeTask({ id: 'normal-unlock-2', order: 2 }),
      makeTask({ id: 'normal-date', hardDue: '2026-11-19', order: 3 }),
      makeTask({ id: 'high-no-date', priority: 'high', order: 0 }),
      makeTask({ id: 'high-later', priority: 'high', hardDue: '2026-11-21', order: 0 }),
      makeTask({ id: 'high-early', priority: 'high', hardDue: '2026-11-20', order: 9 }),
      makeTask({ id: 'urgent', priority: 'urgent', order: 9 }),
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
    const first = makeTask({ id: 'first', hardDue: '2026-11-20' })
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
      '完成后可解锁 2 项工作',
    ])
    expect(agenda.blocked.find((item) => item.task.id === 'middle')?.reasons)
      .toContain('完成后可解锁 1 项工作')
  })

  it('does not count work beyond an already completed dependency link', () => {
    const first = makeTask({ id: 'first' })
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const alreadyReady = makeTask({ id: 'already-ready' })
    const agenda = buildAgenda(snapshot([first, done, alreadyReady], [
      dependency('first-done', 'first', 'done'),
      dependency('done-ready', 'done', 'already-ready'),
    ]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['already-ready', 'first'])
    expect(agenda.ready.find((item) => item.task.id === 'first')?.reasons)
      .not.toContain('完成后可解锁 1 项工作')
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
      expect(item.reasons).toContain('完成后可解锁 1 项工作')
      expect(item.reasons).not.toContain('完成后可解锁 2 项工作')
    }
  })
})
