import type { Operation, TaskCreateInput, TaskPatch } from '../../../shared/commands'
import { PROGRESS_VALUE_ERROR, normalizeProgressPair } from '../../../shared/progress-pair'
import type { RelationType } from '../../view-models/relation-candidates'
import type {
  ChecklistItem,
  CompletionCriterion,
  ExternalRef,
  Priority,
  ProgressMode,
  Task,
  WorkflowId,
  WorkspaceSnapshot,
} from '../../../shared/model'

export interface EditorDraft {
  title: string
  templateId: WorkflowId
  description: string
  nextAction: string
  priority: Priority
  plannedStart: string
  plannedEnd: string
  hardDue: string
  softDue: string
  estimateMinutes: string
  remainingMinutes: string
  progressCurrent: string
  progressTotal: string
  progressMode: ProgressMode
  waitingPerson: string
  waitingSince: string
  waitingNextFollowUp: string
  waitingNote: string
  blockedPeople: string
}

export type CriterionDraft = Pick<CompletionCriterion, 'id' | 'text' | 'required' | 'satisfied'>
export type ChecklistDraft = ChecklistItem

export const editableTaskKeys = [
  'title', 'description', 'nextAction', 'priority',
  'plannedStart', 'plannedEnd', 'hardDue', 'softDue',
  'estimateMinutes', 'remainingMinutes', 'progressCurrent', 'progressTotal', 'progressMode', 'waitingFor', 'blockedPeople',
] as const

export type EditableTaskKey = (typeof editableTaskKeys)[number]

export const PLANNED_RANGE_HINT = '计划开始不能晚于计划结束'

/** The server refuses a planned start that falls after the planned end. */
export function plannedRangeBroken(
  start: string | null | undefined,
  end: string | null | undefined,
): boolean {
  return Boolean(start && end && start > end)
}

export function makeEditorDraft(task: Task | null): EditorDraft {
  return {
    title: task?.title ?? '',
    templateId: task?.templateId ?? 'simple',
    description: task?.description ?? '',
    nextAction: task?.nextAction ?? '',
    priority: task?.priority ?? 'normal',
    plannedStart: task?.plannedStart ?? '',
    plannedEnd: task?.plannedEnd ?? '',
    hardDue: task?.hardDue ?? '',
    softDue: task?.softDue ?? '',
    estimateMinutes: task?.estimateMinutes?.toString() ?? '',
    remainingMinutes: task?.remainingMinutes?.toString() ?? '',
    progressCurrent: task?.progressCurrent?.toString() ?? '',
    progressTotal: task?.progressTotal?.toString() ?? '',
    progressMode: task?.progressMode ?? 'human-report',
    waitingPerson: task?.waitingFor?.person ?? '',
    waitingSince: task?.waitingFor?.since ?? '',
    waitingNextFollowUp: task?.waitingFor?.nextFollowUp ?? '',
    waitingNote: task?.waitingFor?.note ?? '',
    blockedPeople: task?.blockedPeople.join('\n') ?? '',
  }
}

function nullableMinutes(value: string): number | null {
  return value === '' ? null : Number(value)
}

export function hasWaitingInput(draft: EditorDraft): boolean {
  return draft.waitingPerson !== '' || draft.waitingSince !== ''
    || draft.waitingNextFollowUp !== '' || draft.waitingNote !== ''
}

export function validateWaitingDraft(draft: EditorDraft): string | null {
  if (hasWaitingInput(draft) && !draft.waitingPerson.trim()) {
    return '等待对象不能为空，请填写等待对象或清空所有等待字段。'
  }
  if (hasWaitingInput(draft) && !draft.waitingSince) {
    return '等待开始日期无效，请填写有效的 YYYY-MM-DD 日期。'
  }
  return null
}

export function buildEditorFields(draft: EditorDraft): TaskCreateInput {
  const hasWaiting = hasWaitingInput(draft)
  return {
    title: draft.title,
    templateId: draft.templateId,
    description: draft.description,
    nextAction: draft.nextAction,
    priority: draft.priority,
    plannedStart: draft.plannedStart || null,
    plannedEnd: draft.plannedEnd || null,
    hardDue: draft.hardDue || null,
    softDue: draft.softDue || null,
    estimateMinutes: nullableMinutes(draft.estimateMinutes),
    remainingMinutes: nullableMinutes(draft.remainingMinutes),
    ...normalizeProgressPair(nullableMinutes(draft.progressCurrent), nullableMinutes(draft.progressTotal)),
    progressMode: draft.progressMode,
    waitingFor: hasWaiting ? {
      person: draft.waitingPerson,
      since: draft.waitingSince,
      nextFollowUp: draft.waitingNextFollowUp || null,
      note: draft.waitingNote,
    } : null,
    blockedPeople: draft.blockedPeople.split(/\r?\n/).map((person) => person.trim()).filter(Boolean),
  }
}

const WHOLE_NUMBER_INPUT = /^\d+$/

/** A progress field holds text that is not a non-negative whole number. */
export function editorProgressValueError(draft: EditorDraft): string | null {
  const whole = (value: string) => value === '' || WHOLE_NUMBER_INPUT.test(value)
  return whole(draft.progressCurrent) && whole(draft.progressTotal) ? null : PROGRESS_VALUE_ERROR
}

export function buildTaskEditOperations(
  openingTask: Task | null,
  draft: EditorDraft,
  criteria: CriterionDraft[] = openingTask?.criteria ?? [],
  checklist: ChecklistDraft[] = openingTask?.checklist ?? [],
  activeKeys: readonly EditableTaskKey[] = editableTaskKeys,
): Operation[] {
  const fields = buildEditorFields(draft)
  if (!openingTask) return [{ type: 'task.create', input: fields }]

  const operations: Operation[] = []
  const patch: TaskPatch = {}
  for (const key of activeKeys) {
    // A task stored before a nullable field existed has no value there; that
    // is the same as the empty draft, not a change to save.
    if (JSON.stringify(fields[key] ?? null) !== JSON.stringify(openingTask[key] ?? null)) {
      Object.assign(patch, { [key]: fields[key] })
    }
  }
  if (Object.keys(patch).length > 0) {
    operations.push({ type: 'task.update', taskId: openingTask.id, patch })
  }

  for (const criterion of criteria) {
    const original = openingTask.criteria.find((candidate) => candidate.id === criterion.id)
    if (!original || original.text !== criterion.text || original.required !== criterion.required) {
      operations.push({
        type: 'criterion.upsert',
        taskId: openingTask.id,
        criterion: { id: criterion.id, text: criterion.text, required: criterion.required },
      })
    }
    const satisfactionChanged = original
      ? original.satisfied !== criterion.satisfied
      : criterion.satisfied
    if (satisfactionChanged) {
      operations.push({
        type: 'criterion.mark',
        taskId: openingTask.id,
        criterionId: criterion.id,
        satisfied: criterion.satisfied,
        source: 'human-report',
      })
    }
  }

  for (const item of checklist) {
    const original = openingTask.checklist.find((candidate) => candidate.id === item.id)
    if (!original || original.text !== item.text || original.done !== item.done) {
      operations.push({
        type: 'checklist.upsert',
        taskId: openingTask.id,
        item: { id: item.id, text: item.text, done: item.done },
      })
    }
  }
  return operations
}

export function localDateInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function localDateTimeInput(date: Date): string {
  return `${localDateInput(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export interface ProgressInput {
  summary: string
  stageId: string
  moveToStage: boolean
}

export function buildProgressOperation(taskId: string, input: ProgressInput): Operation {
  return {
    type: 'progress.add',
    taskId,
    moveToStage: input.moveToStage,
    entry: {
      kind: 'human-report',
      summary: input.summary,
      observedStageId: input.stageId,
    },
  }
}

export interface EvidenceInput extends ProgressInput {
  label: string
  kind: ExternalRef['kind']
  url: string
  externalId: string
  observedAt: string
}

export function buildEvidenceOperation(taskId: string, input: EvidenceInput): Operation {
  const observedAt = new Date(input.observedAt).toISOString()
  const externalRef: ExternalRef = {
    kind: input.kind,
    label: input.label.trim(),
    ...(input.url.trim() ? { url: input.url.trim() } : {}),
    ...(input.externalId.trim() ? { externalId: input.externalId.trim() } : {}),
  }
  return {
    type: 'progress.add',
    taskId,
    moveToStage: input.moveToStage,
    entry: {
      kind: 'external-evidence',
      summary: input.summary,
      observedStageId: input.stageId,
      externalRef,
      observedAt,
    },
  }
}

export function buildChecklistToggleOperation(task: Task, itemId: string): Operation {
  const item = task.checklist.find((candidate) => candidate.id === itemId)
  if (!item) throw new Error('清单项不存在，请刷新后重试')
  return {
    type: 'checklist.upsert',
    taskId: task.id,
    item: { id: item.id, text: item.text, done: !item.done },
  }
}

export function buildCriterionToggleOperation(
  taskId: string,
  criterionId: string,
  satisfied: boolean,
): Operation {
  return {
    type: 'criterion.mark', taskId, criterionId, satisfied, source: 'human-report',
  }
}

export function buildCompletionOperation(
  taskId: string,
  needsOverride: boolean,
  overrideReason: string,
): Operation {
  return {
    type: 'task.complete',
    taskId,
    ...(needsOverride ? { overrideReason: overrideReason.trim() } : {}),
  }
}

/** One dependency.add: the only command used to link two existing tasks. */
export function buildRelationOperation(taskId: string, otherId: string, type: RelationType): Operation {
  const predecessorId = type === 'depends-on' ? otherId : taskId
  const successorId = type === 'depends-on' ? taskId : otherId
  return {
    type: 'dependency.add',
    predecessorId,
    successorId,
    kind: type === 'related' ? 'related' : 'finish-to-start',
    role: 'manual',
    source: 'human-report',
  }
}

/**
 * One changeset replacing ONE existing edge: remove it, then add the chosen
 * relation to the same other endpoint. A vanished edge yields no operations so
 * the caller can refuse the request without submitting anything.
 */
export function buildRelationAdjustOperations(
  snapshot: WorkspaceSnapshot,
  taskId: string,
  dependencyId: string,
  type: RelationType,
): Operation[] {
  const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
  if (!dependency) return []
  const otherId = dependency.predecessorId === taskId ? dependency.successorId : dependency.predecessorId
  return [
    { type: 'dependency.remove', dependencyId },
    buildRelationOperation(taskId, otherId, type),
  ]
}
