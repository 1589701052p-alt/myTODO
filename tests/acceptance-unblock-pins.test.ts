import { describe, expect, it } from 'vitest'
import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildExecutionRow } from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { formatAvailabilityReasons } from '../src/web/view-models/task-display'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return {
    id, predecessorId, successorId,
    kind: 'finish-to-start', source: 'human-report', revision: 0,
  }
}

describe('acceptance-stage handoff unblocks downstream', () => {
  it.each([
    { template: 'simple', templateId: 'simple', stageId: 'acceptance' },
    { template: 'development', templateId: 'development', stageId: 'acceptance' },
  ] as const)('unblocks the successor when a $template predecessor reaches acceptance with unsatisfied criteria', ({ templateId, stageId }) => {
    const predecessor = makeTask({
      id: 'prepare-1', templateId, stageId,
      criteria: [{ id: 'must', text: '所有者验收证据', required: true, satisfied: false }],
    })
    const successor = makeTask({ id: 'prepare-2' })

    expect(getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    )).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
  })

  it('hands off from a non-closed inbox lifecycle at the acceptance gate too', () => {
    const predecessor = makeTask({ id: 'prepare-1', stageId: 'acceptance', lifecycle: 'inbox' })
    const successor = makeTask({ id: 'prepare-2' })

    expect(getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    )).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
  })

  it('names the work-stage predecessor stage in the blocked reason', () => {
    const predecessor = makeTask({ id: 'prepare-1', templateId: 'simple', stageId: 'work' })
    const successor = makeTask({ id: 'prepare-2' })

    expect(getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    )).toEqual({
      status: 'blocked',
      reasons: ['前置任务 prepare-1 尚未完成（当前：进行中）'],
      blockingDependencyIds: ['sequence'],
    })
  })

  it.each([
    ['clarify', '明确目标与拆分'],
    ['implement', '实现'],
    ['verify', '合入后验证'],
  ] as const)('uses the development workflow label %s in the blocked reason', (stageId, stageLabel) => {
    const predecessor = makeTask({ id: 'prepare-1', templateId: 'development', stageId })
    const successor = makeTask({ id: 'prepare-2' })

    expect(getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    ).reasons).toEqual([`前置任务 prepare-1 尚未完成（当前：${stageLabel}）`])
  })

  it('falls back to the plain reason when the predecessor stage lookup fails', () => {
    const predecessor = makeTask({ id: 'prepare-1', stageId: 'not-a-stage' })
    const successor = makeTask({ id: 'prepare-2' })

    const availability = getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    )
    expect(availability.status).toBe('blocked')
    expect(availability.reasons).toEqual(['前置任务 prepare-1 尚未完成'])
    expect(availability.reasons[0]).not.toContain('（当前：')
  })

  it('keeps done handoff and archived/discarded/missing conflicts verbatim', () => {
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', lifecycle: 'discarded' })
    const successor = makeTask({ id: 'successor' })
    const edges = [
      dependency('a-archived', archived.id, successor.id),
      dependency('b-discarded', discarded.id, successor.id),
      dependency('c-missing', 'absent', successor.id),
      dependency('d-done', done.id, successor.id),
    ]

    expect(getAvailability(snapshot([done, archived, discarded, successor], edges), successor.id)).toEqual({
      status: 'blocked',
      reasons: [
        '前置任务 archived 已归档但未完成，请解决此冲突',
        '前置任务 discarded 已废弃但未完成，请解决此冲突',
        '前置任务 absent 缺失，请解决此冲突',
      ],
      blockingDependencyIds: ['a-archived', 'b-discarded', 'c-missing'],
    })
  })

  it('keeps waiting precedence and reason text when an acceptance predecessor no longer blocks', () => {
    const predecessor = makeTask({ id: 'prepare-1', stageId: 'acceptance' })
    const successor = makeTask({
      id: 'prepare-2',
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '' },
    })

    expect(getAvailability(
      snapshot([predecessor, successor], [dependency('sequence', predecessor.id, successor.id)]),
      successor.id,
    )).toEqual({ status: 'waiting', reasons: ['等待 王检视'], blockingDependencyIds: [] })
  })

  it('leaves AI-suggested and related predecessors non-blocking regardless of stage', () => {
    const acceptance = makeTask({ id: 'acceptance', stageId: 'acceptance' })
    const work = makeTask({ id: 'work' })
    const successor = makeTask({ id: 'successor' })
    const input = snapshot([acceptance, work, successor], [
      { ...dependency('suggested', acceptance.id, successor.id), source: 'ai-suggested' },
      { ...dependency('confirmed', work.id, successor.id), kind: 'related' },
    ])

    expect(getAvailability(input, successor.id)).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
  })
})

describe('agenda unlock simulation follows the shared handoff decision', () => {
  it('counts an acceptance handoff chain and exposes the renamed impact label to the row view-model', () => {
    const origin = makeTask({ id: 'origin', title: '起点', nextAction: '完成起点' })
    const accepting = makeTask({ id: 'accepting', title: '待验收前置', stageId: 'acceptance' })
    const middle = makeTask({ id: 'middle', title: '汇合点' })
    const last = makeTask({ id: 'last', title: '末端' })
    const input = snapshot([origin, accepting, middle, last], [
      dependency('origin-middle', origin.id, middle.id),
      dependency('acceptance-middle', accepting.id, middle.id),
      dependency('middle-last', middle.id, last.id),
    ])

    const agenda = buildAgenda(input)
    const originItem = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .find((item) => item.task.id === origin.id)!
    // Converging-chain guard: BOTH counted successors really are currently blocked.
    expect(getAvailability(input, middle.id).status).toBe('blocked')
    expect(getAvailability(input, last.id).status).toBe('blocked')
    expect(originItem.reasons).toContain('验收或完成后可解锁 2 项工作')
    expect(originItem.reasons.some((reason) => reason.startsWith('完成后可解锁 '))).toBe(false)

    const row = buildExecutionRow(
      input, getSnapshotPerformanceSelectors(input), originItem, new Date('2026-11-19T12:00:00.000Z'),
    )
    expect(row.impactLabel).toBe('验收或完成后可解锁 2 项工作')
    expect(row.availability.status).toBe('ready')
  })

  it('does not count an already-ready successor of an acceptance-stage origin', () => {
    const accepting = makeTask({ id: 'accepting', stageId: 'acceptance', nextAction: '等待所有者验收' })
    const successor = makeTask({ id: 'successor', nextAction: '开始后续' })
    const input = snapshot([accepting, successor], [
      dependency('sequence', accepting.id, successor.id),
    ])

    expect(getAvailability(input, successor.id).status).toBe('ready')
    const agenda = buildAgenda(input)
    const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .find((candidate) => candidate.task.id === accepting.id)!
    expect(item.reasons.some((reason) => reason.includes('可解锁'))).toBe(false)
    const row = buildExecutionRow(
      input, getSnapshotPerformanceSelectors(input), item, new Date('2026-11-19T12:00:00.000Z'),
    )
    expect(row.impactLabel).toBeNull()
  })

  it('stops propagation through a ready acceptance-handoff successor', () => {
    const origin = makeTask({ id: 'origin', nextAction: '完成起点' })
    const handingOff = makeTask({ id: 'handing-off', stageId: 'acceptance' })
    const ready = makeTask({ id: 'ready', nextAction: '开始后续' })
    const input = snapshot([origin, handingOff, ready], [
      dependency('origin-p', origin.id, handingOff.id),
      dependency('p-s', handingOff.id, ready.id),
    ])

    expect(getAvailability(input, handingOff.id).status).toBe('blocked')
    expect(getAvailability(input, ready.id).status).toBe('ready')
    const agenda = buildAgenda(input)
    const originItem = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .find((candidate) => candidate.task.id === origin.id)!
    expect(originItem.reasons).toContain('验收或完成后可解锁 1 项工作')
    expect(originItem.reasons).not.toContain('验收或完成后可解锁 2 项工作')
    const row = buildExecutionRow(
      input, getSnapshotPerformanceSelectors(input), originItem, new Date('2026-11-19T12:00:00.000Z'),
    )
    expect(row.impactLabel).toBe('验收或完成后可解锁 1 项工作')
  })

  it('does not let a stale acceptance unlock count outrank a real blocked unlock', () => {
    const accepting = makeTask({ id: 'accepting', stageId: 'acceptance', order: 0, nextAction: '等待验收' })
    const readySuccessor = makeTask({ id: 'ready-successor', order: 1, nextAction: '开始后续' })
    const working = makeTask({ id: 'working', order: 2, nextAction: '推进工作' })
    const blockedSuccessor = makeTask({ id: 'blocked-successor', order: 3, nextAction: '等待解锁' })
    const input = snapshot([accepting, readySuccessor, working, blockedSuccessor], [
      dependency('accepting-ready', accepting.id, readySuccessor.id),
      dependency('working-blocked', working.id, blockedSuccessor.id),
    ])

    const agenda = buildAgenda(input)
    expect(agenda.ready.map((item) => item.task.id)).toEqual([
      'working', 'accepting', 'ready-successor',
    ])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['blocked-successor'])
  })

  it('keeps agenda sections aligned with getAvailability for an acceptance predecessor', () => {
    const accepting = makeTask({ id: 'accepting', stageId: 'acceptance', nextAction: '等待所有者验收' })
    const successor = makeTask({ id: 'successor', nextAction: '开始后续' })
    const agenda = buildAgenda(snapshot([accepting, successor], [
      dependency('sequence', accepting.id, successor.id),
    ]))

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['accepting', 'successor'])
    expect(agenda.blocked).toEqual([])
  })
})

describe('stage-aware blocking reasons remain safely localizable', () => {
  it('replaces IDs with titles containing spaces and ID-like text without touching the parenthetical', () => {
    const short = makeTask({ id: 'task-1', title: '准备接口 一' })
    const long = makeTask({ id: 'task-10', title: '包含 task-1 文本的前置十' })
    const successor = makeTask({ id: 'successor' })
    const input = snapshot([short, long, successor], [
      dependency('a-short', short.id, successor.id),
      dependency('b-long', long.id, successor.id),
    ])

    expect(formatAvailabilityReasons(input, successor.id)).toEqual([
      '前置任务 准备接口 一 尚未完成（当前：进行中）',
      '前置任务 包含 task-1 文本的前置十 尚未完成（当前：进行中）',
    ])
  })

  it('inserts titles containing replacement metacharacters literally before the stage parenthesis', () => {
    const title = "预算 $$100 $& $` $'"
    const predecessor = makeTask({ id: 'predecessor', title })
    const successor = makeTask({ id: 'successor' })
    const input = snapshot([predecessor, successor], [dependency('edge', predecessor.id, successor.id)])

    expect(formatAvailabilityReasons(input, successor.id)).toEqual([
      `前置任务 ${title} 尚未完成（当前：进行中）`,
    ])
  })
})
