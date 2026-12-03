import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildExecutionRow, classifyExecutionRow } from '../src/web/view-models/execution-row'
import { deriveNextAction } from '../src/web/view-models/next-action'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { makeTask } from './factories'

const NOW = new Date(2026, 11, 3, 12)

function snapshotOf(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function rowOf(snapshot: WorkspaceSnapshot, taskId: string) {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)!
  return buildExecutionRow(
    snapshot,
    getSnapshotPerformanceSelectors(snapshot),
    { task, reasons: [] },
    NOW,
  )
}

describe('deriveNextAction', () => {
  it('derives the first unfinished step in canonical step order for a goal', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '手写的下一步' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-3', parentId: 'goal', order: 3, title: '第三步' }),
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步' }),
    ])

    expect(deriveNextAction(snapshot, goal)).toEqual({ label: '第二步', auto: true, stepId: 'step-2' })
  })

  it('breaks equal step order by task id', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-b', parentId: 'goal', order: 0, title: '乙步骤' }),
      makeTask({ id: 'step-a', parentId: 'goal', order: 0, title: '甲步骤' }),
    ])

    expect(deriveNextAction(snapshot, goal)).toEqual({ label: '甲步骤', auto: true, stepId: 'step-a' })
  })

  it('returns an empty automatic label when every step is done', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '手写的下一步' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步', lifecycle: 'done' }),
    ])

    expect(deriveNextAction(snapshot, goal)).toEqual({ label: '', auto: true, stepId: null })
  })

  it('counts an archived step as unfinished because only done completes a step', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'archived', parentId: 'goal', order: 1, title: '归档步骤', lifecycle: 'archived' }),
      makeTask({ id: 'active', parentId: 'goal', order: 2, title: '进行中步骤' }),
    ])

    expect(deriveNextAction(snapshot, goal)).toEqual({ label: '归档步骤', auto: true, stepId: 'archived' })
  })

  it('returns the trimmed manual next action for a leaf', () => {
    const leaf = makeTask({ id: 'leaf', title: '叶子任务', nextAction: '  联系 王检视  ' })

    expect(deriveNextAction(snapshotOf([leaf]), leaf)).toEqual({
      label: '联系 王检视', auto: false, stepId: null,
    })
  })

  it('returns an empty non-auto label for a leaf with no next action', () => {
    const leaf = makeTask({ id: 'leaf', title: '叶子任务', nextAction: '   ' })

    expect(deriveNextAction(snapshotOf([leaf]), leaf)).toEqual({
      label: '', auto: false, stepId: null,
    })
  })
})

describe('buildExecutionRow next-action and status fields', () => {
  it.each([
    ['ready', '可推进'],
    ['waiting', '等待中'],
    ['blocked', '阻塞'],
    ['inactive', '已结束'],
  ] as const)('labels %s availability as the real %s status', (taskId, label) => {
    const snapshot = snapshotOf([
      makeTask({ id: 'ready', title: '可推进任务', nextAction: '推进' }),
      makeTask({
        id: 'waiting', title: '等待任务', nextAction: '等待反馈',
        waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' },
      }),
      makeTask({ id: 'predecessor', title: '前置任务', nextAction: '推进' }),
      makeTask({ id: 'blocked', title: '受阻任务', nextAction: '联调' }),
      makeTask({ id: 'inactive', title: '已完成任务', nextAction: '', lifecycle: 'done' }),
    ], [dependency('blocking-edge', 'predecessor', 'blocked')])

    expect(rowOf(snapshot, taskId).statusLabel).toBe(label)
  })

  it('keeps a future planned start as a date hint on the due line instead of a status', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'future', title: '未来任务', nextAction: '推进', plannedStart: '2999-01-01' }),
    ])
    const row = rowOf(snapshot, 'future')

    expect(row.statusLabel).toBe('可推进')
    expect(row.future).toBe(true)
    expect(row.dueLabel).toBe('未来 · 计划开始：2999-01-01')
  })

  it('marks only an open leaf with a missing next action without changing its status', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'leaf', title: '缺下一步任务', nextAction: '  ' }),
    ])
    const row = rowOf(snapshot, 'leaf')

    expect(row).toMatchObject({
      statusLabel: '可推进',
      missingNextAction: true,
      nextActionLabel: '',
      nextIsAuto: false,
    })
    expect(classifyExecutionRow(row, [])).toBe('ready')
  })

  it('derives the goal next action into the row without a missing-next-action hint', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步' }),
    ])
    const row = rowOf(snapshot, 'goal')

    expect(row).toMatchObject({
      statusLabel: '可推进',
      missingNextAction: false,
      nextActionLabel: '第二步',
      nextIsAuto: true,
    })
  })
})
