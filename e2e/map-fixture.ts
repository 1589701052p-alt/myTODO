import type { ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

const base = populatedExecutionSnapshot.tasks[0]

function task(overrides: Partial<Task>): Task {
  return {
    ...base,
    parentId: null,
    originTaskId: null,
    order: 0,
    criteria: [{ id: `${overrides.id ?? 'task'}-criterion`, text: '必需验收', required: true, satisfied: false }],
    checklist: [],
    waitingFor: null,
    blockedPeople: [],
    externalRefs: [],
    lifecycle: 'active',
    ...overrides,
  }
}

const goalA = task({
  id: 'map-goal-a', title: '工作台交付目标', order: 0,
  templateId: 'development', stageId: 'clarify', outcome: '工作台可交付', nextAction: '',
})
const branchA = task({
  id: 'map-branch-a', parentId: goalA.id, title: '后端接口组', order: 0,
  templateId: 'development', stageId: 'implement', nextAction: '',
})
const ready = task({
  id: 'map-ready', parentId: branchA.id, title: '支付接口 MR', order: 0,
  templateId: 'development', stageId: 'implement', nextAction: '提交支付接口检视',
  externalRefs: [{ kind: 'merge-request', label: '支付 MR !581', externalId: 'MR-581' }],
  criteria: [{ id: 'ready-criterion', text: '支付验收', required: true, satisfied: true }],
})
const waiting = task({
  id: 'map-waiting', parentId: branchA.id, title: '订单接口 MR', order: 1,
  templateId: 'development', stageId: 'review', nextAction: '跟进订单接口检视',
  waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '等待第二轮意见' },
  externalRefs: [{ kind: 'repository', label: '订单仓库外部参考', externalId: 'REPO-ORDER-77' }],
})
const blocked = task({
  id: 'map-blocked', parentId: branchA.id, title: '库存接口 MR', order: 2,
  templateId: 'development', stageId: 'verify', nextAction: '解除鉴权前置阻塞',
  blockedPeople: ['发布负责人'],
})
const done = task({
  id: 'map-done', parentId: branchA.id, title: '历史接口 MR', order: 3,
  templateId: 'development', stageId: 'acceptance', lifecycle: 'done', nextAction: '已完成验收',
  criteria: [{ id: 'done-criterion', text: '历史验收', required: true, satisfied: true }],
})
const goalB = task({
  id: 'map-goal-b', title: '发布与验证目标', order: 5,
  templateId: 'development', stageId: 'clarify', nextAction: '',
})
const branchB = task({
  id: 'map-branch-b', parentId: goalB.id, title: '鉴权前置组', order: 0,
  templateId: 'development', stageId: 'implement', nextAction: '',
})
const predecessor = task({
  id: 'map-predecessor', parentId: branchB.id, title: '鉴权前置 MR', order: 0,
  templateId: 'development', stageId: 'review', nextAction: '完成鉴权前置检视',
  externalRefs: [{ kind: 'merge-request', label: '鉴权 MR !590', externalId: 'MR-590' }],
})
const suggested = task({
  id: 'map-suggested', title: '体验设计建议', order: 6,
  templateId: 'simple', stageId: 'work', nextAction: '确认体验设计建议',
})
const orphan = task({
  id: 'map-orphan', parentId: 'map-missing-parent', title: '缺失父级的独立任务', order: 7,
  templateId: 'simple', stageId: 'work', nextAction: '补充真实父级或保留独立',
})

const progressEntries: ProgressEntry[] = [
  {
    id: 'map-evidence-ready', taskId: ready.id, kind: 'external-evidence', summary: '支付流水线记录',
    observedStageId: 'implement', externalRef: { kind: 'ci', label: 'CI 支付 #88' },
    observedAt: '2026-11-09T08:00:00.000Z', createdAt: '2026-11-09T08:00:00.000Z', conflict: false, revision: 0,
  },
  {
    id: 'map-evidence-blocked', taskId: blocked.id, kind: 'external-evidence', summary: '库存验证存在冲突',
    observedStageId: 'verify', externalRef: { kind: 'ci', label: 'CI 库存 #90' },
    observedAt: '2026-11-10T08:00:00.000Z', createdAt: '2026-11-10T08:00:00.000Z', conflict: true, revision: 0,
  },
]

export const populatedMapSnapshot: WorkspaceSnapshot = {
  revision: 52,
  tasks: [goalA, branchA, ready, waiting, blocked, done, goalB, branchB, predecessor, suggested, orphan],
  dependencies: [
    {
      id: 'map-confirmed-blocker', predecessorId: predecessor.id, successorId: blocked.id,
      kind: 'finish-to-start', source: 'human-report', revision: 0,
    },
    {
      id: 'map-suggested-relation', predecessorId: suggested.id, successorId: ready.id,
      kind: 'finish-to-start', source: 'ai-suggested', revision: 0,
    },
  ],
  progressEntries,
}
