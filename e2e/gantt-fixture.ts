import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

const base = populatedExecutionSnapshot.tasks[0]

function task(overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task {
  return {
    ...base,
    parentId: null,
    originTaskId: null,
    lifecycle: 'active',
    templateId: 'development',
    stageId: 'implement',
    nextAction: '完成计划内工作',
    waitingFor: null,
    blockedPeople: [],
    criteria: [{ id: `${overrides.id}-criterion`, text: '真实验收条件', required: true, satisfied: false }],
    checklist: [],
    plannedStart: null,
    plannedEnd: null,
    hardDue: null,
    estimateMinutes: null,
    ...overrides,
  }
}

const predecessor = task({ id: 'gantt-predecessor', title: '鉴权前置 MR', plannedStart: '2026-11-01', plannedEnd: '2026-11-03' })
const successor = task({ id: 'gantt-successor', title: '集成后续 MR', stageId: 'review', plannedStart: '2026-11-03', plannedEnd: '2026-11-06' })
const independent = task({
  id: 'gantt-independent', title: '独立验收任务', stageId: 'acceptance',
  plannedStart: '2026-11-05', plannedEnd: '2026-11-10', hardDue: '2026-11-09',
})
const suggestedSource = task({
  id: 'gantt-suggested-source', title: '体验建议来源', templateId: 'simple', stageId: 'work',
  plannedStart: '2026-11-02', plannedEnd: '2026-11-04',
})
const suggestedTarget = task({
  id: 'gantt-suggested-target', title: '体验建议后续', templateId: 'simple', stageId: 'work',
  plannedStart: '2026-11-05', plannedEnd: '2026-11-07',
})
const waiting = task({
  id: 'gantt-waiting', title: '等待检视任务', stageId: 'review',
  plannedStart: '2026-11-08', plannedEnd: '2026-11-12',
  waitingFor: { person: '王检视', since: '2026-11-07', nextFollowUp: '2026-11-20', note: '等待第二轮意见' },
})

const extraPlans = [
  ['gantt-api-01', '接口 01：批量查询', '2026-11-10', '2026-11-12'],
  ['gantt-api-02', '接口 02：订单写入', '2026-11-12', '2026-11-13'],
  ['gantt-api-03', '接口 03：库存校验', '2026-11-14', '2026-11-18'],
  ['gantt-api-04', '接口 04：支付回调', '2026-11-17', '2026-11-20'],
  ['gantt-api-05', '接口 05：权限同步', '2026-11-20', '2026-11-24'],
  ['gantt-api-06', '接口 06：记录导出', '2026-11-23', '2026-11-25'],
  ['gantt-api-07', '接口 07：失败重试', '2026-11-26', '2026-11-30'],
  ['gantt-api-08', '接口 08：审计查询', '2026-11-29', '2026-12-03'],
  ['gantt-api-09', '接口 09：通知投递', '2026-12-04', '2026-12-08'],
  ['gantt-api-10', '接口 10：验收汇总', '2026-12-09', '2026-12-15'],
] as const

const extras = extraPlans.map(([id, title, plannedStart, plannedEnd], index) => task({
  id, title, plannedStart, plannedEnd, order: index + 10,
  stageId: index % 3 === 0 ? 'verify' : index % 2 === 0 ? 'review' : 'implement',
}))

const missing = task({ id: 'gantt-missing', title: '缺少日期的任务', estimateMinutes: 600 })
const startOnly = task({ id: 'gantt-start-only', title: '仅有开始日期的任务', plannedStart: '2026-12-01' })
const invalid = task({ id: 'gantt-invalid', title: '无效日期任务', plannedStart: '2026-02-30', plannedEnd: '2026-03-01' })

export const populatedGanttSnapshot: WorkspaceSnapshot = {
  revision: 61,
  tasks: [predecessor, successor, independent, suggestedSource, suggestedTarget, waiting, ...extras, missing, startOnly, invalid],
  dependencies: [
    {
      id: 'gantt-confirmed-relation', predecessorId: predecessor.id, successorId: successor.id,
      kind: 'finish-to-start', source: 'human-report', revision: 0,
    },
    {
      id: 'gantt-suggested-relation', predecessorId: suggestedSource.id, successorId: suggestedTarget.id,
      kind: 'finish-to-start', source: 'ai-suggested', revision: 0,
    },
  ],
  progressEntries: [],
}
