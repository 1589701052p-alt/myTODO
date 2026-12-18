import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'

export const SCALE_CLOCK = '2026-11-19T12:00:00.000Z'
export const SCALE_TASK_COUNT = 120
export const SCALE_DEPENDENCY_COUNT = 200
export const SCALE_PROGRESS_COUNT = 600

function task(index: number): Task {
  const number = index + 1
  const id = `scale-task-${String(number).padStart(3, '0')}`
  const longTitle = number % 9 === 0
    ? '：跨仓库权限、检索、灰度发布与回滚联调的超长接口交付标题用于验证完整文本访问，并覆盖多团队评审、证据核验和最终验收场景'
    : ''
  const waiting = number % 11 === 0
  const future = number % 17 === 0
  const scheduled = number % 10 !== 0
  const startDay = 1 + (index % 24)
  const endDay = Math.min(28, startDay + 1 + (index % 3))
  const date = (day: number) => `2026-11-${String(day).padStart(2, '0')}`
  return {
    id,
    parentId: null,
    originTaskId: null,
    order: index,
    title: `规模任务 ${String(number).padStart(3, '0')}：${number % 3 === 0 ? '批量查询' : number % 3 === 1 ? '权限检视' : '灰度联调'}${longTitle}`,
    description: `真实只读规模夹具 ${number}，用于验证筛选、虚拟化与可访问性。`,
    outcome: `接口 ${number} 的真实验收条件全部满足`,
    nextAction: number % 19 === 0 ? '' : `${number % 2 === 0 ? '等待评审' : '补充'}第 ${number} 个接口的自动化验收`,
    templateId: 'development',
    stageId: ['implement', 'review', 'acceptance'][index % 3],
    lifecycle: 'active',
    criteria: [{ id: `scale-criterion-${number}`, text: `接口 ${number} 自动化验收通过`, required: true, satisfied: number % 2 === 0 }],
    checklist: [{ id: `scale-check-${number}`, text: '核对真实 CI 证据', done: number % 2 === 0 }],
    priority: 'normal',
    plannedStart: future ? '2027-01-10' : scheduled ? date(startDay) : null,
    plannedEnd: future ? '2027-01-12' : scheduled ? date(endDay) : null,
    hardDue: null,
    softDue: number % 23 === 0 ? '2026-11-19' : null,
    estimateMinutes: 60 + index,
    remainingMinutes: 30 + index,
    progressCurrent: null,
    progressTotal: null,
    progressMode: 'human-report',
    allowAiStageAdvance: false,
    waitingFor: waiting ? { person: `检视人 ${number}`, since: '2026-11-18', nextFollowUp: '2026-11-20', note: '等待真实评审意见' } : null,
    blockedPeople: number % 13 === 0 ? [`负责人 ${number}`] : [],
    externalRefs: [{
      kind: number % 4 === 0 ? 'repository' : 'merge-request',
      label: number % 4 === 0 ? `仓库 scale/repository-${number}` : `MR !${1000 + number}：规模接口 ${number}`,
      externalId: number % 4 === 0 ? `repository-${number}` : `!${1000 + number}`,
      url: `https://example.test/scale/${number}`,
    }],
    revision: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-18T00:00:00.000Z',
  }
}

const tasks = Array.from({ length: SCALE_TASK_COUNT }, (_, index) => task(index))

function dependencies(): Dependency[] {
  const result: Dependency[] = []
  const seen = new Set<string>()
  const add = (predecessorId: string, successorId: string, source: Dependency['source']) => {
    const pair = `${predecessorId}->${successorId}`
    if (predecessorId === successorId || seen.has(pair)) return
    seen.add(pair)
    result.push({
      id: `scale-dependency-${String(result.length + 1).padStart(3, '0')}`,
      predecessorId,
      successorId,
      kind: 'finish-to-start',
      source,
      revision: 0,
    })
  }
  for (let index = 0; index < 120; index += 1) {
    add(tasks[index % 60].id, tasks[60 + Math.floor(index / 2)].id, 'human-report')
  }
  for (let index = 0; result.length < SCALE_DEPENDENCY_COUNT; index += 1) {
    add(tasks[(index * 13) % tasks.length].id, tasks[(index * 13 + 37) % tasks.length].id, 'ai-suggested')
  }
  if (result.length !== SCALE_DEPENDENCY_COUNT) throw new Error(`Scale fixture generated ${result.length} dependencies`)
  return result
}

const progressEntries: ProgressEntry[] = tasks.flatMap((item, taskIndex) => (
  Array.from({ length: 5 }, (_, entryIndex) => {
    const observedAt = new Date(Date.parse(SCALE_CLOCK) - (taskIndex * 5 + entryIndex) * 60_000).toISOString()
    return {
      id: `scale-progress-${String(taskIndex * 5 + entryIndex + 1).padStart(3, '0')}`,
      taskId: item.id,
      kind: 'external-evidence',
      summary: `CI 验收记录 ${entryIndex + 1}：真实构建与自动化结果已核对`,
      observedStageId: item.stageId,
      externalRef: { kind: 'ci', label: `CI #${5000 + taskIndex * 5 + entryIndex}`, externalId: String(5000 + taskIndex * 5 + entryIndex), url: `https://example.test/ci/${taskIndex + 1}/${entryIndex + 1}` },
      observedAt,
      createdAt: observedAt,
      conflict: (taskIndex * 5 + entryIndex + 1) % 97 === 0,
      revision: 0,
    }
  })
))

export const scaleSnapshot: WorkspaceSnapshot = {
  revision: 120200600,
  tasks,
  dependencies: dependencies(),
  progressEntries,
}

export function assertScaleFixture(snapshot: WorkspaceSnapshot = scaleSnapshot): void {
  if (snapshot.tasks.length !== SCALE_TASK_COUNT) throw new Error('Expected exactly 120 tasks')
  if (snapshot.dependencies.length !== SCALE_DEPENDENCY_COUNT) throw new Error('Expected exactly 200 dependencies')
  if (snapshot.progressEntries.length !== SCALE_PROGRESS_COUNT) throw new Error('Expected exactly 600 progress entries')
  if (!snapshot.dependencies.some((dependency) => dependency.source === 'human-report')) throw new Error('Missing confirmed dependencies')
  if (!snapshot.dependencies.some((dependency) => dependency.source === 'ai-suggested')) throw new Error('Missing AI-suggested dependencies')
  if (!snapshot.tasks.some((item) => item.waitingFor !== null)) throw new Error('Missing waiting tasks')
  if (!snapshot.tasks.some((item) => item.blockedPeople.length > 0)) throw new Error('Missing blocked tasks')
  if (!snapshot.tasks.some((item) => item.title.length > 60)) throw new Error('Missing long titles')
  if (!snapshot.tasks.some((item) => item.externalRefs.some((reference) => reference.kind === 'merge-request'))) throw new Error('Missing MR references')
  if (!snapshot.progressEntries.every((entry) => entry.kind === 'external-evidence' && !Number.isNaN(Date.parse(entry.observedAt)))) {
    throw new Error('Missing strict valid evidence')
  }
}

assertScaleFixture()
