import type { WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

const fixture = structuredClone(populatedExecutionSnapshot)
fixture.revision = 77

const ready = fixture.tasks.find((task) => task.id === 'layout-task-1')!
Object.assign(ready, {
  title: 'MR !101：批量查询接口',
  nextAction: '补充批量查询测试',
  stageId: 'implement',
  hardDue: null,
  softDue: null,
  waitingFor: null,
  blockedPeople: [],
  remainingMinutes: 45,
  criteria: [{ id: 'compare-ready-criterion', text: '批量查询测试通过', required: true, satisfied: false }],
  externalRefs: [{ kind: 'merge-request', label: 'MR !101：批量查询接口', externalId: '!101' }],
})

const waiting = fixture.tasks.find((task) => task.id === 'layout-task-2')!
Object.assign(waiting, {
  title: 'MR !102：权限检视',
  nextAction: '处理权限检视意见',
  stageId: 'review',
  hardDue: null,
  softDue: '2026-12-03',
  waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-11-19', note: '等待第二轮意见' },
  blockedPeople: [],
  remainingMinutes: 45,
  criteria: [{ id: 'compare-waiting-criterion', text: '权限测试通过', required: true, satisfied: true }],
  externalRefs: [{ kind: 'merge-request', label: 'MR !102：权限检视', externalId: '!102' }],
})

const blocked = fixture.tasks.find((task) => task.id === 'layout-task-3')!
Object.assign(blocked, {
  title: 'MR !103：受保护接口联调',
  nextAction: '',
  stageId: 'acceptance',
  hardDue: null,
  softDue: null,
  waitingFor: null,
  blockedPeople: ['鉴权负责人'],
  remainingMinutes: 45,
  criteria: [],
  externalRefs: [{ kind: 'merge-request', label: 'MR !103：受保护接口联调', externalId: '!103' }],
})

fixture.dependencies.push({
  id: 'comparison-auth-before-mr',
  predecessorId: 'layout-task-4',
  successorId: blocked.id,
  kind: 'finish-to-start',
  source: 'human-report',
  revision: 0,
})
fixture.progressEntries = fixture.progressEntries.filter((entry) => entry.taskId !== blocked.id)
const readyEvidence = fixture.progressEntries.find((entry) => entry.taskId === ready.id)
if (readyEvidence?.externalRef) readyEvidence.externalRef.label = 'CI 就绪 #101'
const waitingEvidence = fixture.progressEntries.find((entry) => entry.taskId === waiting.id)
if (waitingEvidence?.externalRef) waitingEvidence.externalRef.label = 'CI 等待 #102'

for (const [index, task] of fixture.tasks.entries()) {
  if (task.id === 'layout-goal') continue
  task.plannedStart = `2026-11-${String(18 + (index % 3)).padStart(2, '0')}`
  task.plannedEnd = `2026-11-${String(20 + (index % 3)).padStart(2, '0')}`
  task.remainingMinutes ??= 30 + index * 5
  if (!comparedMrIdsFixture(task.id)) {
    task.externalRefs = [{ kind: 'repository', label: `其他外部引用 ${9000 + index}`, externalId: String(9000 + index) }]
  }
}

function comparedMrIdsFixture(taskId: string): boolean {
  return taskId === ready.id || taskId === waiting.id || taskId === blocked.id
}

export const comparisonBrowserSnapshot: WorkspaceSnapshot = fixture
export const comparedMrIds = [ready.id, waiting.id, blocked.id] as const
