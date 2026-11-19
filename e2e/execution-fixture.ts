import type { ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'

const goal: Task = {
  id: 'layout-goal',
  parentId: null,
  originTaskId: null,
  order: 0,
  title: '开发者工作台交付',
  description: '真实浏览器密度夹具',
  outcome: '完成可扫描的执行队列',
  nextAction: '',
  templateId: 'development',
  stageId: 'implement',
  lifecycle: 'active',
  criteria: [],
  checklist: [],
  priority: 'high',
  plannedStart: null,
  plannedEnd: null,
  hardDue: null,
  softDue: null,
  estimateMinutes: null,
  remainingMinutes: null,
  progressMode: 'human-report',
  allowAiStageAdvance: false,
  waitingFor: null,
  blockedPeople: [],
  externalRefs: [],
  revision: 0,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-19T00:00:00.000Z',
}

const leaves: Task[] = Array.from({ length: 18 }, (_, index) => ({
  ...goal,
  id: `layout-task-${index + 1}`,
  parentId: goal.id,
  order: index + 1,
  title: `接口 ${String(index + 1).padStart(2, '0')}：实现批量查询`,
  description: '',
  outcome: '接口验收通过',
  nextAction: `完成第 ${index + 1} 个接口的自动化验收`,
  stageId: index % 3 === 0 ? 'review' : 'implement',
  priority: 'normal',
  hardDue: index % 4 === 0 ? '2999-12-31' : null,
  criteria: [{ id: `criterion-${index + 1}`, text: '自动化验收通过', required: true, satisfied: index % 2 === 0 }],
  externalRefs: [{ kind: 'merge-request', label: `MR !${100 + index}` }],
}))

const progressEntries: ProgressEntry[] = leaves.map((task, index) => ({
  id: `layout-evidence-${index + 1}`,
  taskId: task.id,
  kind: 'external-evidence',
  summary: '流水线完成',
  observedStageId: task.stageId,
  externalRef: { kind: 'ci', label: `CI #${800 + index}`, externalId: String(800 + index) },
  observedAt: '2026-11-19T08:00:00.000Z',
  createdAt: '2026-11-19T08:00:00.000Z',
  conflict: false,
  revision: 0,
}))

export const populatedExecutionSnapshot: WorkspaceSnapshot = {
  revision: 42,
  tasks: [goal, ...leaves],
  dependencies: [],
  progressEntries,
}
