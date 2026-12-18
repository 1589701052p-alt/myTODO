import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildGantt } from '../src/shared/gantt'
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

function conflicts(projection: ReturnType<typeof buildGantt>, kind: string) {
  return projection.conflicts.filter((conflict) => conflict.kind === kind)
}

describe('buildGantt explicit dates and conflicts', () => {
  it('uses inclusive UTC calendar days across leap day without consulting estimates', () => {
    const projection = buildGantt(snapshot([
      makeTask({ id: 'leap', plannedStart: '2028-02-28', plannedEnd: '2028-03-01', estimateMinutes: 1 }),
      makeTask({ id: 'single', plannedStart: '2026-11-18', plannedEnd: '2026-11-18', estimateMinutes: 9999 }),
    ]))

    expect(projection.rows.map((row) => ({ id: row.task.id, days: row.durationDays }))).toEqual([
      { id: 'single', days: 1 },
      { id: 'leap', days: 3 },
    ])
    expect(projection.unscheduled).toEqual([])
    expect(projection.conflicts).toEqual([])
    expect(projection.criticalPathTaskIds).toEqual(['leap'])
  })

  it('lists either missing date under unscheduled reasons and never invents dates from estimates', () => {
    const tasks = [
      makeTask({ id: 'neither', estimateMinutes: 480, remainingMinutes: 240 }),
      makeTask({ id: 'start-only', plannedStart: '2026-11-18', estimateMinutes: 120 }),
      makeTask({ id: 'end-only', plannedEnd: '2026-11-20', estimateMinutes: 120 }),
      makeTask({ id: 'scheduled', plannedStart: '2026-11-18', plannedEnd: '2026-11-18' }),
    ]
    const projection = buildGantt(snapshot(tasks))

    expect(projection.rows.map((row) => row.task.id)).toEqual(['scheduled'])
    expect(projection.unscheduled.map((entry) => ({ id: entry.task.id, reasons: entry.reasons }))).toEqual([
      { id: 'neither', reasons: ['缺少计划开始日期', '缺少计划结束日期'] },
      { id: 'start-only', reasons: ['缺少计划结束日期'] },
      { id: 'end-only', reasons: ['缺少计划开始日期'] },
    ])
    expect(tasks.map((task) => [task.plannedStart, task.plannedEnd])).toEqual([
      [null, null], ['2026-11-18', null], [null, '2026-11-20'], ['2026-11-18', '2026-11-18'],
    ])
  })

  it('keeps malformed and reversed legacy plans visible as unscheduled conflicts', () => {
    const projection = buildGantt(snapshot([
      makeTask({ id: 'bad-start', plannedStart: '2026-02-30', plannedEnd: '2026-03-02' }),
      makeTask({ id: 'bad-format', plannedStart: '2026-2-03', plannedEnd: '2026-03-02' }),
      makeTask({ id: 'bad-end', plannedStart: '2026-04-01', plannedEnd: '2026-04-31' }),
      makeTask({ id: 'reversed', plannedStart: '2026-05-10', plannedEnd: '2026-05-01' }),
      makeTask({ id: 'bad-due', plannedStart: '2026-06-01', plannedEnd: '2026-06-02', hardDue: '2026-13-01' }),
    ]))

    expect(projection.rows.map((row) => row.task.id)).toEqual(['bad-due'])
    expect(projection.unscheduled.map((entry) => entry.task.id)).toEqual([
      'bad-start', 'bad-format', 'bad-end', 'reversed',
    ])
    expect(projection.unscheduled.find((entry) => entry.task.id === 'reversed')?.reasons)
      .toContain('计划开始日期晚于计划结束日期')
    expect(conflicts(projection, 'invalid-date').map((conflict) => conflict.taskIds)).toEqual([
      ['bad-start'], ['bad-format'], ['bad-end'], ['bad-due'],
    ])
    expect(conflicts(projection, 'date-order')).toEqual([
      expect.objectContaining({ taskIds: ['reversed'] }),
    ])
    expect(projection.rows.every((row) => Number.isFinite(row.durationDays) && row.durationDays > 0)).toBe(true)
  })

  it('flags only a planned end later than a valid hard deadline', () => {
    const projection = buildGantt(snapshot([
      makeTask({ id: 'overrun', plannedStart: '2026-11-18', plannedEnd: '2026-11-22', hardDue: '2026-11-21' }),
      makeTask({ id: 'on-deadline', plannedStart: '2026-11-20', plannedEnd: '2026-11-21', hardDue: '2026-11-21' }),
      makeTask({ id: 'soft-only', plannedStart: '2026-11-20', plannedEnd: '2026-11-30', softDue: '2026-11-21' }),
    ]))

    expect(conflicts(projection, 'deadline-overrun')).toEqual([
      expect.objectContaining({ taskIds: ['overrun'], message: expect.stringContaining('计划结束 11月22日 晚于截止 11月21日') }),
    ])
    expect(projection.rows.map((row) => row.task.id)).toEqual(['overrun', 'on-deadline', 'soft-only'])
  })

  it('rejects successors starting on or before confirmed inclusive predecessor ends, but not suggestions', () => {
    const projection = buildGantt(snapshot([
      makeTask({ id: 'predecessor', plannedStart: '2026-11-01', plannedEnd: '2026-11-10' }),
      makeTask({ id: 'same-day', plannedStart: '2026-11-10', plannedEnd: '2026-11-11' }),
      makeTask({ id: 'before', plannedStart: '2026-11-09', plannedEnd: '2026-11-12' }),
      makeTask({ id: 'after', plannedStart: '2026-11-11', plannedEnd: '2026-11-12' }),
      makeTask({ id: 'suggested', plannedStart: '2026-11-01', plannedEnd: '2026-11-02' }),
      makeTask({ id: 'unscheduled-successor' }),
    ], [
      dependency('same', 'predecessor', 'same-day'),
      dependency('before', 'predecessor', 'before'),
      dependency('after', 'predecessor', 'after'),
      dependency('suggestion', 'predecessor', 'suggested', 'ai-suggested'),
      dependency('missing-dates', 'predecessor', 'unscheduled-successor'),
    ]))

    expect(conflicts(projection, 'dependency-order').map((conflict) => conflict.taskIds)).toEqual([
      ['predecessor', 'before'], ['predecessor', 'same-day'],
    ])
    expect(projection.unscheduled.map((entry) => entry.task.id)).toEqual(['unscheduled-successor'])
  })
})

describe('buildGantt critical path and determinism', () => {
  it('includes every task on all tied longest confirmed scheduled paths', () => {
    const projection = buildGantt(snapshot([
      makeTask({ id: 'root', plannedStart: '2026-11-01', plannedEnd: '2026-11-02' }),
      makeTask({ id: 'left', plannedStart: '2026-11-03', plannedEnd: '2026-11-05' }),
      makeTask({ id: 'right', plannedStart: '2026-11-03', plannedEnd: '2026-11-05' }),
      makeTask({ id: 'finish', plannedStart: '2026-11-06', plannedEnd: '2026-11-09' }),
      makeTask({ id: 'short', plannedStart: '2026-11-01', plannedEnd: '2026-11-01' }),
      makeTask({ id: 'unscheduled-long-estimate', estimateMinutes: 100000 }),
    ], [
      dependency('root-left', 'root', 'left'),
      dependency('root-right', 'root', 'right'),
      dependency('left-finish', 'left', 'finish'),
      dependency('right-finish', 'right', 'finish'),
    ]))

    expect(projection.rows.find((row) => row.task.id === 'root')?.durationDays).toBe(2)
    expect(projection.criticalPathTaskIds).toEqual(['root', 'left', 'right', 'finish'])
    expect(projection.rows.filter((row) => row.critical).map((row) => row.task.id))
      .toEqual(['root', 'left', 'right', 'finish'])
  })

  it('handles duplicate edges and legacy cycles without recursion or fabricated critical work', () => {
    const input = snapshot([
      makeTask({ id: 'cycle-a', plannedStart: '2026-11-01', plannedEnd: '2026-11-01' }),
      makeTask({ id: 'cycle-b', plannedStart: '2026-11-02', plannedEnd: '2026-11-02' }),
      makeTask({ id: 'safe-a', plannedStart: '2026-11-01', plannedEnd: '2026-11-02' }),
      makeTask({ id: 'safe-b', plannedStart: '2026-11-03', plannedEnd: '2026-11-03' }),
    ], [
      dependency('cycle-ab', 'cycle-a', 'cycle-b'),
      dependency('cycle-ba', 'cycle-b', 'cycle-a'),
      dependency('safe-duplicate-1', 'safe-a', 'safe-b'),
      dependency('safe-duplicate-2', 'safe-a', 'safe-b'),
    ])

    expect(() => buildGantt(input)).not.toThrow()
    const projection = buildGantt(input)
    expect(projection.criticalPathTaskIds).toEqual(['safe-a', 'safe-b'])
    expect(projection.rows).toHaveLength(4)
  })

  it('returns identical leap-day math under distant timezone offsets', () => {
    const moduleUrl = pathToFileURL(`${process.cwd()}/src/shared/gantt.ts`).href
    const program = `
      import { buildGantt } from ${JSON.stringify(moduleUrl)};
      const task = {
        id: 'leap', parentId: null, originTaskId: null, order: 0, title: 'Leap',
        description: '', outcome: '', nextAction: '', templateId: 'simple', stageId: 'work',
        lifecycle: 'active', criteria: [], checklist: [], priority: 'normal',
        plannedStart: '2024-02-28', plannedEnd: '2024-03-01', hardDue: null, softDue: null,
        estimateMinutes: null, remainingMinutes: null, progressMode: 'human-report',
        allowAiStageAdvance: false, waitingFor: null, blockedPeople: [], externalRefs: [],
        revision: 0, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z'
      };
      const result = buildGantt({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] });
      process.stdout.write(JSON.stringify({ days: result.rows[0]?.durationDays, start: task.plannedStart, end: task.plannedEnd }));
    `
    const run = (timezone: string) => execFileSync(process.execPath, [
      '--import', 'tsx', '--input-type=module', '--eval', program,
    ], { encoding: 'utf8', env: { ...process.env, TZ: timezone } })

    expect(run('Pacific/Kiritimati')).toBe('{"days":3,"start":"2024-02-28","end":"2024-03-01"}')
    expect(run('America/Adak')).toBe('{"days":3,"start":"2024-02-28","end":"2024-03-01"}')
  })
})
