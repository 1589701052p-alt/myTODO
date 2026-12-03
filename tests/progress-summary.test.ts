import { describe, expect, it } from 'vitest'
import type {
  Dependency,
  ProgressEntry,
  Task,
  WorkspaceSnapshot,
} from '../src/shared/model'
import { summarizeTaskProgress } from '../src/shared/progress-summary'
import { makeTask } from './factories'

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 7, tasks, dependencies, progressEntries }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return {
    id,
    predecessorId,
    successorId,
    kind: 'finish-to-start',
    source: 'human-report',
    revision: 0,
  }
}

function progress(
  id: string,
  taskId: string,
  kind: ProgressEntry['kind'],
  observedAt: string,
  overrides: Partial<ProgressEntry> = {},
): ProgressEntry {
  return {
    id,
    taskId,
    kind,
    summary: id,
    observedStageId: null,
    externalRef: null,
    observedAt,
    createdAt: observedAt,
    conflict: false,
    revision: 1,
    ...overrides,
  }
}

const emptySummary = {
  total: 0,
  done: 0,
  discarded: 0,
  archived: 0,
  stageCounts: {},
  ready: 0,
  waiting: 0,
  blocked: 0,
  latestEvidence: null,
  criteriaSatisfied: 0,
  criteriaRequired: 0,
  nextActionTaskId: null,
}

describe('summarizeTaskProgress', () => {
  it('rolls up ready, waiting, and blocked MRs without inferring the parent stage', () => {
    const parent = makeTask({
      id: 'goal', title: '支付目标', templateId: 'development', stageId: 'implement',
      nextAction: '父项自己的行动', order: 0,
    })
    const waiting = makeTask({
      id: 'waiting-mr', parentId: 'goal', title: 'MR 等待', order: -2,
      templateId: 'development', stageId: 'acceptance', nextAction: '跟进验收人',
      waitingFor: { person: '验收人', since: '2026-11-18', nextFollowUp: null, note: '' },
      criteria: [{ id: 'required-3', text: '验收', required: true, satisfied: true }],
    })
    const blocked = makeTask({
      id: 'blocked-mr', parentId: 'goal', title: 'MR 阻塞', order: -1,
      templateId: 'development', stageId: 'verify', nextAction: '解除前置阻塞',
    })
    const ready = makeTask({
      id: 'ready-mr', parentId: 'goal', title: 'MR 可推进', order: 2,
      templateId: 'development', stageId: 'review', nextAction: '处理检视意见',
      criteria: [
        { id: 'required-1', text: '检视', required: true, satisfied: true },
        { id: 'required-2', text: '验证', required: true, satisfied: false },
        { id: 'optional', text: '可选记录', required: false, satisfied: true },
      ],
    })
    const predecessor = makeTask({ id: 'outside-predecessor', title: '外部前置', nextAction: '完成前置' })
    const input = snapshot(
      [parent, waiting, blocked, ready, predecessor],
      [dependency('confirmed-blocker', 'outside-predecessor', 'blocked-mr')],
      [
        progress('ready-external', 'ready-mr', 'external-evidence', '2026-11-17T09:00:00.000Z', {
          externalRef: { kind: 'merge-request', label: 'MR 可推进来源' },
        }),
        progress('blocked-external', 'blocked-mr', 'external-evidence', '2026-11-18T09:00:00.000Z', {
          externalRef: { kind: 'ci', label: 'CI 流水线' },
        }),
        progress('newer-human', 'ready-mr', 'human-report', '2026-11-19T09:00:00.000Z'),
        progress('newer-ai-note', 'waiting-mr', 'ai-note', '2026-11-19T10:00:00.000Z'),
      ],
    )
    const before = structuredClone(input)

    const summary = summarizeTaskProgress(input, 'goal')

    expect(summary).toEqual({
      total: 3,
      done: 0,
      discarded: 0,
      archived: 0,
      stageCounts: { acceptance: 1, review: 1, verify: 1 },
      ready: 1,
      waiting: 1,
      blocked: 1,
      latestEvidence: progress('blocked-external', 'blocked-mr', 'external-evidence', '2026-11-18T09:00:00.000Z', {
        externalRef: { kind: 'ci', label: 'CI 流水线' },
      }),
      criteriaSatisfied: 2,
      criteriaRequired: 3,
      nextActionTaskId: 'ready-mr',
    })
    expect(summary.latestEvidence?.externalRef?.label).toBe('CI 流水线')
    expect(summary.latestEvidence?.observedAt).toBe('2026-11-18T09:00:00.000Z')
    expect(summary).not.toHaveProperty('stageId')
    expect(Object.keys(summary).join('\n')).not.toMatch(/percent|percentage/i)
    expect(input).toEqual(before)
    expect(input.tasks[0]?.stageId).toBe('implement')
  })

  it('keeps the latest conflicting external observation explicit and ignores human or AI reports', () => {
    const task = makeTask({
      id: 'leaf', templateId: 'development', stageId: 'acceptance', nextAction: '核对证据',
    })
    const entries = [
      progress('older-created-later', 'leaf', 'external-evidence', '2026-11-18T09:00:00.000Z', {
        createdAt: '2026-11-20T09:00:00.000Z',
        externalRef: { kind: 'ci', label: '旧 CI' },
      }),
      progress('latest-conflict', 'leaf', 'external-evidence', '2026-11-19T09:00:00.000Z', {
        createdAt: '2026-11-18T09:00:00.000Z',
        observedStageId: 'implement',
        conflict: true,
        externalRef: { kind: 'ci', label: '新 CI' },
      }),
      progress('human-claim', 'leaf', 'human-report', '2026-11-20T09:00:00.000Z', {
        externalRef: { kind: 'ci', label: '人工转述不是外部来源' },
      }),
      progress('ai-claim', 'leaf', 'ai-note', '2026-11-21T09:00:00.000Z', {
        externalRef: { kind: 'ci', label: 'AI 记录不是外部来源' },
      }),
      progress('invalid-time', 'leaf', 'external-evidence', 'not-a-time', {
        createdAt: '2026-11-22T09:00:00.000Z',
        externalRef: { kind: 'ci', label: '无效时间' },
      }),
    ]

    const summary = summarizeTaskProgress(snapshot([task], [], entries), 'leaf')
    const reversed = summarizeTaskProgress(snapshot([task], [], entries.slice().reverse()), 'leaf')

    expect(summary.latestEvidence).toMatchObject({
      id: 'latest-conflict',
      kind: 'external-evidence',
      observedStageId: 'implement',
      observedAt: '2026-11-19T09:00:00.000Z',
      conflict: true,
      externalRef: { kind: 'ci', label: '新 CI' },
    })
    expect(summary).toEqual(reversed)
    expect(task.stageId).toBe('acceptance')
    expect(summary).not.toHaveProperty('stageId')
  })

  it('rejects impossible calendar timestamps instead of normalizing them into latest evidence', () => {
    const task = makeTask({ id: 'leaf', nextAction: '核对' })
    const entries = [
      progress('valid-offset', 'leaf', 'external-evidence', '2026-03-01T08:00:00+08:00'),
      progress('impossible-day', 'leaf', 'external-evidence', '2026-02-30T00:00:00.000Z'),
    ]

    expect(summarizeTaskProgress(snapshot([task], [], entries), 'leaf').latestEvidence?.id)
      .toBe('valid-offset')
  })

  it('never lets an offset-less observation outrank an explicit UTC observation', () => {
    const task = makeTask({ id: 'leaf', nextAction: '核对' })
    const entries = [
      progress('valid-utc', 'leaf', 'external-evidence', '2026-11-19T05:00:00.000Z'),
      progress('offset-less', 'leaf', 'external-evidence', '2026-11-19T09:00:00'),
    ]

    expect(summarizeTaskProgress(snapshot([task], [], entries), 'leaf').latestEvidence?.id)
      .toBe('valid-utc')
  })

  it('uses creation time and ID as deterministic evidence tie breakers', () => {
    const task = makeTask({ id: 'leaf', nextAction: '核对' })
    const entries = [
      progress('b', 'leaf', 'external-evidence', '2026-11-19T09:00:00.000Z'),
      progress('a', 'leaf', 'external-evidence', '2026-11-19T09:00:00.000Z'),
      progress('later-created', 'leaf', 'external-evidence', '2026-11-19T09:00:00.000Z', {
        createdAt: '2026-11-19T10:00:00.000Z',
      }),
    ]

    expect(summarizeTaskProgress(snapshot([task], [], entries), 'leaf').latestEvidence?.id)
      .toBe('later-created')
    expect(summarizeTaskProgress(snapshot([task], [], entries.slice(0, 2)), 'leaf').latestEvidence?.id)
      .toBe('a')
  })

  it('summarizes a leaf itself while keeping empty required criteria at zero', () => {
    const leaf = makeTask({
      id: 'leaf', title: '叶子 MR', nextAction: '补充外部证据',
      criteria: [{ id: 'optional', text: '可选', required: false, satisfied: true }],
    })

    const summary = summarizeTaskProgress(snapshot([leaf], [], [
      progress('human-only', 'leaf', 'human-report', '2026-11-19T09:00:00.000Z'),
    ]), 'leaf')

    expect(summary).toEqual({
      ...emptySummary,
      total: 1,
      stageCounts: { work: 1 },
      ready: 1,
      nextActionTaskId: 'leaf',
    })
    expect(summary.criteriaSatisfied).toBe(0)
    expect(summary.criteriaRequired).toBe(0)
    expect(summary.latestEvidence).toBeNull()
  })

  it('returns an explicit empty summary for a missing root instead of adopting orphaned references', () => {
    const orphan = makeTask({ id: 'orphan', parentId: 'missing', nextAction: '不应被收养' })

    expect(summarizeTaskProgress(snapshot([orphan]), 'missing')).toEqual(emptySummary)
  })

  it('counts done, discarded, and archived descendants in total but never as actionable work', () => {
    const parent = makeTask({ id: 'parent' })
    const done = makeTask({
      id: 'done', parentId: 'parent', lifecycle: 'done', stageId: 'acceptance',
      order: 0, nextAction: '已完成行动',
    })
    const discarded = makeTask({
      id: 'discarded', parentId: 'parent', lifecycle: 'discarded', order: 1,
      nextAction: '已废弃行动',
    })
    const archived = makeTask({
      id: 'archived', parentId: 'parent', lifecycle: 'archived', order: 2,
      nextAction: '已归档行动',
    })

    expect(summarizeTaskProgress(snapshot([parent, done, discarded, archived]), 'parent')).toEqual({
      ...emptySummary,
      total: 3,
      done: 1,
      discarded: 1,
      archived: 1,
      stageCounts: { acceptance: 1, work: 2 },
    })
  })

  it('keeps a ready blank-next task as real next work without changing its availability', () => {
    const leaf = makeTask({ id: 'blank', nextAction: '  \n' })

    expect(summarizeTaskProgress(snapshot([leaf]), 'blank')).toMatchObject({
      total: 1,
      ready: 1,
      blocked: 0,
      nextActionTaskId: 'blank',
    })
  })

  it('uses agenda order for real next work and never fills the field with inactive or non-ready tasks', () => {
    const parent = makeTask({ id: 'parent' })
    const blocked = makeTask({ id: 'blocked', parentId: 'parent', order: 0, nextAction: '受阻行动' })
    const waiting = makeTask({
      id: 'waiting', parentId: 'parent', order: 1, nextAction: '等待行动',
      waitingFor: { person: '检视人', since: '2026-11-18', nextFollowUp: null, note: '' },
    })
    const done = makeTask({ id: 'done', parentId: 'parent', lifecycle: 'done', order: 2, nextAction: '完成行动' })
    const normal = makeTask({ id: 'normal', parentId: 'parent', order: 3, nextAction: '普通行动' })
    const urgent = makeTask({ id: 'urgent', parentId: 'parent', order: 9, priority: 'urgent', nextAction: '紧急行动' })
    const predecessor = makeTask({ id: 'predecessor', nextAction: '前置行动' })
    const input = snapshot(
      [parent, blocked, waiting, done, normal, urgent, predecessor],
      [dependency('blocker', 'predecessor', 'blocked')],
    )

    expect(summarizeTaskProgress(input, 'parent').nextActionTaskId).toBe('urgent')
    expect(summarizeTaskProgress({ ...input, tasks: input.tasks.slice().reverse() }, 'parent').nextActionTaskId)
      .toBe('urgent')
  })

  it('terminates on parent cycles, excludes the root itself, and still finds a real leaf action', () => {
    const root = makeTask({
      id: 'root', parentId: 'child', templateId: 'development', stageId: 'implement',
      nextAction: '根任务行动',
    })
    const child = makeTask({
      id: 'child', parentId: 'root', templateId: 'development', stageId: 'review',
      nextAction: '容器任务行动',
    })
    const grandchild = makeTask({
      id: 'grandchild', parentId: 'child', templateId: 'development', stageId: 'acceptance',
      nextAction: '叶子验收行动',
    })

    const summary = summarizeTaskProgress(snapshot([root, child, grandchild]), 'root')

    expect(summary).toMatchObject({
      total: 2,
      stageCounts: { acceptance: 1, review: 1 },
      nextActionTaskId: 'grandchild',
    })
    expect(summary.stageCounts).not.toHaveProperty('implement')
  })
})
