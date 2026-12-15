import { describe, expect, it } from 'vitest'
import type {
  ProgressEntry,
  Task,
  WorkspaceSnapshot,
} from '../src/shared/model'
import { makeTask } from './factories'
import { BUILT_IN_FILTERS } from '../src/web/workspace/built-in-filters'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import {
  DEFAULT_FILTER_STATE,
  type FilterState,
} from '../src/web/workspace/types'

const now = new Date('2026-11-19T12:00:00.000Z')

function makeSnapshot(tasks: Task[], progressEntries: ProgressEntry[] = []): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies: [], progressEntries }
}

function progress(id: string, taskId: string, observedAt: string, kind: ProgressEntry['kind'] = 'external-evidence'): ProgressEntry {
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
  }
}

function query(snapshot: WorkspaceSnapshot, search: string, overrides: Partial<FilterState> = {}): Task[] {
  return applyTaskFilter(snapshot, {
    search,
    filter: { ...DEFAULT_FILTER_STATE, ...overrides },
  }, now)
}

describe('task search and filters', () => {
  it.each([
    ['标题', makeTask({ title: '修复 Billing 回调' }), 'billing'],
    ['MR 编号', makeTask({ externalRefs: [{ kind: 'merge-request', label: '支付 MR', externalId: 'MR-481' }] }), 'mr-481'],
    ['外部引用 URL', makeTask({ externalRefs: [{ kind: 'repository', label: '代码库', url: 'https://git.example/repo-7' }] }), 'repo-7'],
    ['下一行动', makeTask({ nextAction: '联系发布经理确认窗口' }), '发布经理'],
    ['等待对象', makeTask({ waitingFor: { person: '张伟', since: '2026-11-18', nextFollowUp: null, note: '' } }), '张伟'],
  ])('搜索覆盖%s', (_field, task, search) => {
    const other = makeTask({ id: 'other', title: '无关任务' })

    expect(query(makeSnapshot([task, other]), search).map((item) => item.id)).toEqual([task.id])
  })

  it('搜索覆盖任务所属目标而不是内部目标 ID', () => {
    const goal = makeTask({ id: 'goal', title: '提升结算稳定性', nextAction: '规划' })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '修复重试', nextAction: '提交补丁' })
    const other = makeTask({ id: 'other', title: '其他目标', nextAction: '规划' })

    expect(query(makeSnapshot([goal, child, other]), '结算稳定性').map((task) => task.id)).toEqual(['goal', 'child'])
    expect(query(makeSnapshot([goal, child]), 'goal').map((task) => task.id)).toEqual([])
  })

  it('目标筛选包含后代且保持快照顺序', () => {
    const goal = makeTask({ id: 'goal', title: '目标' })
    const child = makeTask({ id: 'child', parentId: 'goal' })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child' })
    const other = makeTask({ id: 'other' })
    const snapshot = makeSnapshot([grandchild, other, child, goal])

    const result = query(snapshot, '', { goalId: 'goal' })

    expect(result.map((task) => task.id)).toEqual(['grandchild', 'child', 'goal'])
    expect(snapshot.tasks.map((task) => task.id)).toEqual(['grandchild', 'other', 'child', 'goal'])
  })

  it('全局工作流筛选只保留所选流程的任务', () => {
    const development = makeTask({ id: 'development', templateId: 'development' })
    const simple = makeTask({ id: 'simple', templateId: 'simple' })
    const snapshot = makeSnapshot([development, simple])

    expect(query(snapshot, '', { templateId: 'development' }).map((task) => task.id))
      .toEqual(['development'])
  })

  it('截止筛选区分已逾期、今天和本周，并同时检查软硬截止', () => {
    const overdue = makeTask({ id: 'overdue', hardDue: '2026-11-18' })
    const today = makeTask({ id: 'today', softDue: '2026-11-19' })
    const weekend = makeTask({ id: 'weekend', hardDue: '2026-11-22' })
    const nextWeek = makeTask({ id: 'next-week', hardDue: '2026-11-23' })
    const unscheduled = makeTask({ id: 'unscheduled' })
    const snapshot = makeSnapshot([overdue, today, weekend, nextWeek, unscheduled])

    expect(query(snapshot, '', { deadline: 'overdue' }).map((task) => task.id)).toEqual(['overdue'])
    expect(query(snapshot, '', { deadline: 'today' }).map((task) => task.id)).toEqual(['today'])
    expect(query(snapshot, '', { deadline: 'this-week' }).map((task) => task.id)).toEqual(['overdue', 'today', 'weekend'])
  })

  it('证据年龄使用最新外部证据，新人工汇报不会伪装成新证据', () => {
    const stale = makeTask({ id: 'stale' })
    const fresh = makeTask({ id: 'fresh' })
    const noEvidence = makeTask({ id: 'none' })
    const humanOnly = makeTask({ id: 'human-only' })
    const snapshot = makeSnapshot(
      [stale, fresh, noEvidence, humanOnly],
      [
        // Exactly 3 days and 1 minute old: stale at three days, fresh at four.
        progress('stale-external', 'stale', '2026-11-16T11:59:00.000Z'),
        progress('fresh-external', 'fresh', '2026-11-18T12:00:00.000Z'),
        progress('stale-human', 'stale', '2026-11-19T11:00:00.000Z', 'human-report'),
        progress('human-only', 'human-only', '2026-11-19T11:00:00.000Z', 'human-report'),
      ],
    )

    expect(query(snapshot, '', { evidenceOlderThanDays: 3 }).map((task) => task.id)).toEqual(['stale', 'none', 'human-only'])
    expect(query(snapshot, '', { evidenceOlderThanDays: 4 }).map((task) => task.id)).toEqual(['none', 'human-only'])
  })

  it.each([
    ['无时区偏移的新鲜证据', '2026-11-19T11:00:00'],
    ['仅有日期的新鲜证据', '2026-11-19'],
    ['真实日历中不存在的新鲜证据', '2026-11-31T11:00:00.000Z'],
    ['被 JavaScript 归一化的无效日历证据', '2026-02-30T11:00:00.000Z'],
  ])('%s不能阻止任务出现在过期证据筛选中', (_label, observedAt) => {
    const task = makeTask({ id: 'unreliable-fresh' })
    const snapshot = makeSnapshot([task], [progress('unreliable-entry', task.id, observedAt)])

    expect(query(snapshot, '', { evidenceOlderThanDays: 3 }).map((item) => item.id)).toEqual([task.id])
  })

  it('较新的无效证据不会掩盖较旧的有效证据', () => {
    const task = makeTask({ id: 'mixed-evidence' })
    const snapshot = makeSnapshot([task], [
      progress('older-valid', task.id, '2026-11-14T11:00:00.000Z'),
      progress('later-invalid', task.id, '2026-11-31T11:00:00.000Z'),
    ])

    expect(query(snapshot, '', { evidenceOlderThanDays: 3 }).map((item) => item.id)).toEqual([task.id])
  })

  it('UTC 与等价偏移证据的新鲜度和阈值边界保持时区无关', () => {
    const utc = makeTask({ id: 'utc-fresh' })
    const offset = makeTask({ id: 'offset-fresh' })
    const exactThreshold = makeTask({ id: 'exact-threshold' })
    const beyondThreshold = makeTask({ id: 'beyond-threshold' })
    const missing = makeTask({ id: 'missing' })
    const humanOnly = makeTask({ id: 'human-only' })
    const snapshot = makeSnapshot(
      [utc, offset, exactThreshold, beyondThreshold, missing, humanOnly],
      [
        progress('utc-entry', utc.id, '2026-11-19T11:00:00.000Z'),
        progress('offset-entry', offset.id, '2026-11-19T19:00:00+08:00'),
        progress('threshold-entry', exactThreshold.id, '2026-11-16T12:00:00.000Z'),
        progress('beyond-entry', beyondThreshold.id, '2026-11-16T11:59:59.999Z'),
        progress('human-entry', humanOnly.id, '2026-11-19T11:00:00.000Z', 'human-report'),
      ],
    )

    expect(query(snapshot, '', { evidenceOlderThanDays: 3 }).map((item) => item.id)).toEqual([
      'beyond-threshold', 'missing', 'human-only',
    ])
  })

  it('筛选缺下一行动、活动 MR 和等待超期', () => {
    const missing = makeTask({ id: 'missing', nextAction: '  ' })
    const mergeRequest = makeTask({ id: 'mr', nextAction: '评审', externalRefs: [{ kind: 'merge-request', label: 'MR 9' }] })
    const overdueWaiting = makeTask({ id: 'waiting', nextAction: '跟进', waitingFor: { person: '李雷', since: '2026-11-10', nextFollowUp: '2026-11-19T11:00:00', note: '' } })
    const futureWaiting = makeTask({ id: 'future', nextAction: '跟进', waitingFor: { person: '韩梅', since: '2026-11-10', nextFollowUp: '2026-11-20T11:00:00', note: '' } })
    const snapshot = makeSnapshot([missing, mergeRequest, overdueWaiting, futureWaiting])

    expect(query(snapshot, '', { missingNextAction: true }).map((task) => task.id)).toEqual(['missing'])
    expect(query(snapshot, '', { hasMergeRequest: true }).map((task) => task.id)).toEqual(['mr'])
    expect(query(snapshot, '', { waitingOverdue: true }).map((task) => task.id)).toEqual(['waiting'])
  })

  it('never returns archived or discarded tasks, whatever the filter says', () => {
    const active = makeTask({ id: 'active', title: '进行中任务' })
    const done = makeTask({ id: 'done', title: '已完成任务', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived', title: '归档任务', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'discarded', title: '废弃任务', lifecycle: 'discarded' })
    const snapshot = makeSnapshot([active, done, archived, discarded])

    const results = [
      query(snapshot, ''),
      query(snapshot, '', { includeCompleted: false }),
      query(snapshot, '', { includeCompleted: true }),
      query(snapshot, '归档任务'),
      query(snapshot, '废弃任务'),
      query(snapshot, '', { goalId: 'archived' }),
      query(snapshot, '', { goalId: 'discarded' }),
    ]

    for (const result of results) {
      expect(result.map((task) => task.id)).not.toContain('archived')
      expect(result.map((task) => task.id)).not.toContain('discarded')
    }
    expect(query(snapshot, '归档任务').map((task) => task.id)).toEqual([])
    expect(query(snapshot, '废弃任务').map((task) => task.id)).toEqual([])
  })

  it('hides done tasks only when includeCompleted is false', () => {
    const active = makeTask({ id: 'active' })
    const done = makeTask({ id: 'done', lifecycle: 'done' })
    const snapshot = makeSnapshot([active, done])

    expect(query(snapshot, '').map((task) => task.id)).toEqual(['active', 'done'])
    expect(query(snapshot, '', { includeCompleted: true }).map((task) => task.id)).toEqual(['active', 'done'])
    expect(query(snapshot, '', { includeCompleted: false }).map((task) => task.id)).toEqual(['active'])
  })

  it('内置预设可以组合当前搜索并产生对应结果', () => {
    const activeMr = makeTask({ id: 'mr', nextAction: '评审', hardDue: '2026-11-20', externalRefs: [{ kind: 'merge-request', label: '支付 MR-1' }] })
    const waiting = makeTask({ id: 'waiting', nextAction: '跟进', waitingFor: { person: '张伟', since: '2026-11-01', nextFollowUp: '2026-11-18', note: '' } })
    const stale = makeTask({ id: 'stale', nextAction: '补证据' })
    const missing = makeTask({ id: 'missing', nextAction: '' })
    const snapshot = makeSnapshot(
      [activeMr, waiting, stale, missing],
      [progress('old-evidence', 'stale', '2026-11-01')],
    )

    const idsFor = (id: string, search = '') => {
      const saved = BUILT_IN_FILTERS.find((filter) => filter.id === id)!
      return applyTaskFilter(snapshot, { search, filter: saved.filter }, now).map((task) => task.id)
    }

    expect(idsFor('unmerged-mrs')).toEqual(['mr'])
    expect(idsFor('due-this-week')).toEqual(['mr'])
    expect(idsFor('waiting-overdue')).toEqual(['waiting'])
    expect(idsFor('stale-evidence-3-days')).toEqual(['mr', 'waiting', 'stale', 'missing'])
    expect(idsFor('missing-next-action')).toEqual(['missing'])
    expect(idsFor('unmerged-mrs', '支付')).toEqual(['mr'])
    expect(idsFor('unmerged-mrs', '不存在')).toEqual([])
  })

  it('目标链损坏时确定性回退且不会循环', () => {
    const first = makeTask({ id: 'first', parentId: 'second', title: '第一项' })
    const second = makeTask({ id: 'second', parentId: 'first', title: '第二项' })

    expect(query(makeSnapshot([first, second]), '', { goalId: 'first' }).map((task) => task.id)).toEqual(['first'])
    expect(query(makeSnapshot([first, second]), '不存在').map((task) => task.id)).toEqual([])
  })
})
