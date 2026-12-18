import { getAvailability, type Availability } from '../../shared/availability'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'
import { formatShortDateTime } from '../../shared/date-display'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../../shared/model'
import type { ProgressSummary } from '../../shared/progress-summary'
import { getWorkflow } from '../../shared/workflows'

const DAY_MS = 86_400_000

const availabilityLabels: Record<Availability, string> = {
  ready: '可推进',
  waiting: '等待中',
  blocked: '阻塞',
  inactive: '已结束',
}

export function formatTaskTitle(task: Pick<Task, 'title'> | null | undefined): string {
  return task?.title.trim() || '未命名任务'
}

export function formatTaskReference(snapshot: WorkspaceSnapshot, taskId: string): string {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
  return task ? formatTaskTitle(task) : '未知任务'
}

export function formatTaskStage(task: Pick<Task, 'templateId' | 'stageId'>): string {
  return getWorkflow(task.templateId)?.stages.find((stage) => stage.id === task.stageId)?.label
    ?? '未知阶段'
}

export function formatAvailabilityStatus(status: Availability): string {
  return availabilityLabels[status]
}

interface TaskReplacement {
  id: string
  title: string
}

function replaceTaskIds(reason: string, replacements: TaskReplacement[]): string {
  const tokens = replacements.map((_, index) => `\u0000${index}\u0000`)
  let result = reason
  replacements.forEach((replacement, index) => {
    result = result.replaceAll(` ${replacement.id} `, ` ${tokens[index]} `)
  })
  replacements.forEach((replacement, index) => {
    result = result.replaceAll(tokens[index], () => replacement.title)
  })
  return result
}

function blockingReplacements(snapshot: WorkspaceSnapshot, taskId: string): TaskReplacement[] {
  const availability = getAvailability(snapshot, taskId)
  return availability.blockingDependencyIds.map((dependencyId) => {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    if (!dependency) return { id: dependencyId, title: '未知依赖' }
    return {
      id: dependency.predecessorId,
      title: formatTaskReference(snapshot, dependency.predecessorId),
    }
  })
}

export function formatAvailabilityReasons(snapshot: WorkspaceSnapshot, taskId: string): string[] {
  const availability = getAvailability(snapshot, taskId)
  if (!snapshot.tasks.some((task) => task.id === taskId)) return ['未找到任务']
  const replacements = blockingReplacements(snapshot, taskId)
  return availability.reasons.map((reason) => replaceTaskIds(reason, replacements))
}

export function formatBlockingDependencyTitles(snapshot: WorkspaceSnapshot, taskId: string): string[] {
  return getAvailability(snapshot, taskId).blockingDependencyIds.map((dependencyId) => {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    return dependency ? formatTaskReference(snapshot, dependency.predecessorId) : '未知依赖'
  })
}

export function formatEvidenceAge(observedAt: string | null | undefined, now: Date): string {
  if (observedAt === null || observedAt === undefined) return '暂无进展记录'
  const observedTime = parseStrictIsoTimestamp(observedAt)
  const currentTime = now.getTime()
  if (observedTime === null || !Number.isFinite(currentTime)) return '进展记录时间无效'
  const elapsed = currentTime - observedTime
  if (elapsed < 0) return '进展记录时间晚于当前时间'
  return `${Math.floor(elapsed / DAY_MS)} 天前`
}

export function formatLatestEvidence(entry: ProgressEntry | null | undefined, now: Date): string {
  if (!entry || entry.kind !== 'external-evidence') return '最近进展记录：暂无进展记录'
  const source = entry.externalRef?.label.trim() || '未注明来源'
  const conflict = entry.conflict ? '；进展记录存在冲突，需人工核对' : ''
  return `最近进展记录：${source}；观察时间：${formatShortDateTime(entry.observedAt)}；${formatEvidenceAge(entry.observedAt, now)}${conflict}`
}

export function formatCriteriaProgress(
  summary: Pick<ProgressSummary, 'criteriaSatisfied' | 'criteriaRequired'>,
): string {
  if (summary.criteriaRequired === 0) return '必需完成条件：未设置（0/0）'
  return `必需完成条件：${summary.criteriaSatisfied}/${summary.criteriaRequired} 项已满足`
}

export function formatNextAction(task: Pick<Task, 'nextAction'>): string {
  const nextAction = task.nextAction.trim()
  return nextAction ? `下一步：${nextAction}` : ''
}
