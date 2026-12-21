import { describe, expect, it } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatBlockingDependencyTitles,
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskReference,
  formatTaskStage,
  formatTaskTitle,
} from '../src/web/view-models/task-display'
import { makeTask } from './factories'

const NOW = new Date('2026-11-19T12:00:00.000Z')

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string): Dependency {
  return {
    id,
    predecessorId,
    successorId: 'successor',
    kind: 'finish-to-start',
    source: 'human-report',
    revision: 0,
  }
}

function evidence(overrides: Partial<ProgressEntry> = {}): ProgressEntry {
  return {
    id: 'evidence',
    taskId: 'leaf',
    kind: 'external-evidence',
    summary: 'CI 验证结果',
    observedStageId: 'implement',
    externalRef: { kind: 'ci', label: 'CI 流水线' },
    observedAt: '2026-11-16T11:59:00.000Z',
    createdAt: '2026-11-16T12:00:00.000Z',
    conflict: false,
    revision: 1,
    ...overrides,
  }
}

describe('Chinese task display helpers', () => {
  it('uses workflow stage labels without leaking raw or unknown English stage IDs', () => {
    expect(formatTaskStage(makeTask({ templateId: 'development', stageId: 'review' }))).toBe('他人检视')
    expect(formatTaskStage(makeTask({ templateId: 'simple', stageId: 'acceptance' }))).toBe('待验收')
    expect(formatTaskStage(makeTask({ stageId: 'not-a-stage' }))).toBe('未知阶段')
  })

  it('uses task titles and explicit fallbacks instead of internal IDs', () => {
    const named = makeTask({ id: 'internal-id', title: '  支付 MR  ' })
    const unnamed = makeTask({ id: 'blank-title', title: '  ' })
    const input = snapshot([named, unnamed])

    expect(formatTaskTitle(named)).toBe('支付 MR')
    expect(formatTaskTitle(unnamed)).toBe('未命名任务')
    expect(formatTaskReference(input, 'internal-id')).toBe('支付 MR')
    expect(formatTaskReference(input, 'absent-id')).toBe('未知任务')
    expect(formatTaskReference(input, 'absent-id')).not.toContain('absent-id')
  })

  it('shares availability labels and localizes dependency reasons with task titles', () => {
    const predecessor = makeTask({ id: 'predecessor', title: '准备接口' })
    const archived = makeTask({ id: 'archived', title: '', lifecycle: 'archived' })
    const successor = makeTask({
      id: 'successor',
      waitingFor: { person: 'Reviewer', since: '2026-11-18', nextFollowUp: null, note: '' },
    })
    const input = snapshot(
      [predecessor, archived, successor],
      [
        dependency('a-unfinished', 'predecessor'),
        dependency('b-archived', 'archived'),
        dependency('c-missing', 'absent'),
      ],
    )

    expect(formatAvailabilityStatus('ready')).toBe('可推进')
    expect(formatAvailabilityStatus('waiting')).toBe('等待中')
    expect(formatAvailabilityStatus('blocked')).toBe('阻塞')
    expect(formatAvailabilityStatus('inactive')).toBe('已结束')
    expect(formatAvailabilityReasons(input, 'successor')).toEqual([
      '前置任务 准备接口 尚未完成（当前：进行中）',
      '前置任务 未命名任务 已归档但未完成，请解决此冲突',
      '前置任务 未知任务 缺失，请解决此冲突',
      '等待 Reviewer',
    ])
    expect(formatBlockingDependencyTitles(input, 'successor')).toEqual([
      '准备接口', '未命名任务', '未知任务',
    ])
    expect(formatAvailabilityReasons(input, 'successor').join('\n')).not.toMatch(
      /Waiting for|Predecessor|is not complete|predecessor|archived|absent/,
    )
  })

  it('does not replace one predecessor ID inside another ID or inside an inserted title', () => {
    const short = makeTask({ id: 'task-1', title: '前置一' })
    const long = makeTask({ id: 'task-10', title: '包含 task-1 文本的前置十' })
    const successor = makeTask({ id: 'successor' })
    const input = snapshot(
      [short, long, successor],
      [dependency('a-short', 'task-1'), dependency('b-long', 'task-10')],
    )

    expect(formatAvailabilityReasons(input, 'successor')).toEqual([
      '前置任务 前置一 尚未完成（当前：进行中）',
      '前置任务 包含 task-1 文本的前置十 尚未完成（当前：进行中）',
    ])
  })

  it('inserts titles containing replacement metacharacters literally', () => {
    const title = "预算 $$100 $& $` $'"
    const predecessor = makeTask({ id: 'predecessor', title })
    const successor = makeTask({ id: 'successor' })
    const input = snapshot(
      [predecessor, successor],
      [dependency('dependency', 'predecessor')],
    )

    expect(formatAvailabilityReasons(input, 'successor')).toEqual([
      `前置任务 ${title} 尚未完成（当前：进行中）`,
    ])
  })

  it.each([
    [null, '暂无进展记录'],
    [undefined, '暂无进展记录'],
    ['not-a-time', '进展记录时间无效'],
    ['2026-02-30T00:00:00.000Z', '进展记录时间无效'],
    ['2026-11-19T09:00:00', '进展记录时间无效'],
    ['2023-02-29T00:00:00.000Z', '进展记录时间无效'],
    ['2026-13-01T00:00:00.000Z', '进展记录时间无效'],
    ['2026-11-19T24:00:00.000Z', '进展记录时间无效'],
    ['2026-11-19T12:00:00.000+24:00', '进展记录时间无效'],
    ['2026-11-19T12:00:00.000+08:60', '进展记录时间无效'],
    ['2026-11-19T12:00:00.001Z', '进展记录时间晚于当前时间'],
    ['2026-11-19T12:00:00.000Z', '0 天前'],
    ['2026-11-19T20:00:00+08:00', '0 天前'],
    ['2026-11-16T11:59:00.000Z', '3 天前'],
  ])('formats evidence age for %s without timezone-dependent fixtures', (observedAt, expected) => {
    expect(formatEvidenceAge(observedAt, NOW)).toBe(expected)
  })

  it('accepts a real leap day without normalizing a non-leap-year date', () => {
    const leapNow = new Date('2024-03-01T12:00:00.000Z')

    expect(formatEvidenceAge('2024-02-29T12:00:00.000Z', leapNow)).toBe('1 天前')
  })

  it('does not invent an evidence age when the injected current time is invalid', () => {
    expect(formatEvidenceAge('2026-11-19T12:00:00.000Z', new Date('invalid'))).toBe('进展记录时间无效')
  })

  it('preserves external source, observation time, age, and conflict in the latest-evidence display', () => {
    const observed = new Date('2026-11-16T11:59:00.000Z')
    const observedText = `${observed.getMonth() + 1}月${observed.getDate()}日 ${String(observed.getHours()).padStart(2, '0')}:${String(observed.getMinutes()).padStart(2, '0')}`
    expect(formatLatestEvidence(evidence({ conflict: true }), NOW)).toBe(
      `最近进展记录：CI 流水线；观察时间：${observedText}；3 天前；进展记录存在冲突，需人工核对`,
    )
    expect(formatLatestEvidence(null, NOW)).toBe('最近进展记录：暂无进展记录')
    expect(formatLatestEvidence(evidence({ kind: 'human-report' }), NOW)).toBe('最近进展记录：暂无进展记录')
    expect(formatLatestEvidence(evidence({ kind: 'ai-note' }), NOW)).toBe('最近进展记录：暂无进展记录')
  })

  it('formats required criteria and next actions without fake completion or percentages', () => {
    expect(formatCriteriaProgress({ criteriaSatisfied: 0, criteriaRequired: 0 })).toBe('必需完成条件：未设置（0/0）')
    expect(formatCriteriaProgress({ criteriaSatisfied: 2, criteriaRequired: 3 })).toBe('必需完成条件：2/3 项已满足')
    expect(formatNextAction(makeTask({ nextAction: '  处理检视意见  ' }))).toBe('下一步：处理检视意见')
    expect(formatNextAction(makeTask({ nextAction: '  ' }))).toBe('')
    expect([
      formatCriteriaProgress({ criteriaSatisfied: 0, criteriaRequired: 0 }),
      formatCriteriaProgress({ criteriaSatisfied: 2, criteriaRequired: 3 }),
    ].join('\n')).not.toContain('%')
  })
})
