import { z } from 'zod'
import type {
  Actor,
  Dependency,
  ExternalRef,
  ProgressEntry,
  ProgressKind,
  Task,
  WorkflowId,
} from './model'

export type EditableTaskKey =
  | 'title' | 'description' | 'outcome' | 'nextAction' | 'priority'
  | 'plannedStart' | 'plannedEnd' | 'hardDue' | 'softDue'
  | 'estimateMinutes' | 'remainingMinutes' | 'progressCurrent' | 'progressTotal' | 'progressMode'
  | 'allowAiStageAdvance' | 'waitingFor' | 'blockedPeople' | 'externalRefs'
export type TaskPatch = Partial<Pick<Task, EditableTaskKey>>
export type TaskCreateInput = TaskPatch & {
  id?: string; title: string; templateId?: WorkflowId
  parentId?: string | null; originTaskId?: string | null
}
export type Operation =
  | { type: 'task.create'; input: TaskCreateInput }
  | { type: 'task.update'; taskId: string; patch: TaskPatch }
  | { type: 'task.move'; taskId: string; parentId: string | null; order: number }
  | { type: 'task.archive'; taskId: string }
  | { type: 'task.discard'; taskId: string; reason?: string }
  | { type: 'task.restore'; taskId: string }
  | { type: 'task.reopen'; taskId: string }
  | { type: 'task.delete'; taskId: string; confirmation: '永久删除' }
  | { type: 'task.stage.change'; taskId: string; stageId: string
      source: ProgressKind; summary: string }
  | { type: 'task.complete'; taskId: string; overrideReason?: string }
  | { type: 'criterion.upsert'; taskId: string
      criterion: { id?: string; text: string; required: boolean } }
  | { type: 'criterion.remove'; taskId: string; criterionId: string }
  | { type: 'criterion.mark'; taskId: string; criterionId: string
      satisfied: boolean; source: ProgressKind }
  | { type: 'checklist.upsert'; taskId: string
      item: { id?: string; text: string; done: boolean } }
  | { type: 'checklist.remove'; taskId: string; itemId: string }
  | { type: 'dependency.add'; predecessorId: string; successorId: string
      kind?: 'finish-to-start' | 'related'; role?: 'sequence' | 'manual'
      source: 'human-report' | 'ai-suggested' }
  | { type: 'dependency.remove'; dependencyId: string }
  | { type: 'progress.add'; taskId: string; moveToStage?: boolean
      entry: { kind: ProgressKind; summary: string; observedStageId?: string
        externalRef?: ExternalRef; observedAt?: string } }
  | { type: 'changeset.undo'; changeSetId: string; operationIndex?: number; fromStack?: 'undo' | 'redo' }

export interface CommandEnvelope {
  expectedRevision: number; reason?: string
  /** Edits of one typing burst share a key and are merged into one undo step. */
  coalesceKey?: string
  operations: Operation[]
}
/** One end of the persistent undo or redo stack. */
export interface UndoStep {
  changeSetId: string
  reason: string
  operationCount: number
  /** Distinct operation types in first-appearance order. */
  operationTypes: string[]
}

export interface UndoState {
  undo: UndoStep | null
  redo: UndoStep | null
}

/** A stack undo targeted a step that is no longer the top of its stack. */
export const STALE_UNDO_MESSAGE = '撤销记录已变化，请再按一次'

export interface CommandResult {
  revision: number; changeSetId: string; changedTaskIds: string[]
  /** The stack tops after this command, so the client never has to ask again. */
  undoState: UndoState
}
export interface EntityChange {
  entityType: 'task' | 'dependency' | 'progress-entry'; entityId: string
  before: Task | Dependency | ProgressEntry | null
  after: Task | Dependency | ProgressEntry | null
  /** Operation indexes in the submitting batch that touched this entity; absent on legacy records. */
  operationIndexes?: number[]
}
export interface ChangeSet {
  id: string; workspaceRevision: number; actor: Actor; reason?: string
  operations: Operation[]; changes: EntityChange[]; createdAt: string; undoOf?: string
  /** Set when this changeset compensated exactly one operation of the original batch. */
  undoOperationIndex?: number
  /** Edits of one typing burst share a key and are merged into one undo step. */
  coalesceKey?: string
  /** When a merged step last grew. */
  updatedAt?: string
}

const entityIdSchema = z.string().min(1)
const progressKindSchema = z.enum(['human-report', 'ai-note', 'external-evidence', 'system'])
const externalRefSchema = z.object({
  kind: z.enum(['repository', 'merge-request', 'ci', 'other']),
  label: z.string(),
  url: z.string().optional(),
  externalId: z.string().optional(),
}).strict()

export const isoCalendarDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected an ISO calendar date (YYYY-MM-DD)')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(`${value}T00:00:00.000Z`)
    return !Number.isNaN(date.getTime())
      && date.getUTCFullYear() === year
      && date.getUTCMonth() + 1 === month
      && date.getUTCDate() === day
  }, 'Expected a real ISO calendar date')

const nullableDateSchema = isoCalendarDateSchema.nullable()
const nullableMinutesSchema = z.number().int().nonnegative().nullable()
const nullableCountSchema = z.number().int().nonnegative().nullable()

export const taskPatchSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  outcome: z.string().optional(),
  nextAction: z.string().optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  plannedStart: nullableDateSchema.optional(),
  plannedEnd: nullableDateSchema.optional(),
  hardDue: nullableDateSchema.optional(),
  softDue: nullableDateSchema.optional(),
  estimateMinutes: nullableMinutesSchema.optional(),
  remainingMinutes: nullableMinutesSchema.optional(),
  progressCurrent: nullableCountSchema.optional(),
  progressTotal: nullableCountSchema.optional(),
  progressMode: z.enum(['human-report', 'ai-verify', 'hybrid']).optional(),
  allowAiStageAdvance: z.boolean().optional(),
  waitingFor: z.object({
    person: z.string().min(1).refine((value) => value.trim().length > 0, 'Waiting person is required'),
    since: isoCalendarDateSchema,
    nextFollowUp: nullableDateSchema,
    note: z.string(),
  }).strict().nullable().optional(),
  blockedPeople: z.array(z.string()).optional(),
  externalRefs: z.array(externalRefSchema).optional(),
}).strict()

export const taskCreateInputSchema = taskPatchSchema.extend({
  id: entityIdSchema.optional(),
  title: z.string(),
  templateId: z.enum(['development', 'simple']).optional(),
  parentId: entityIdSchema.nullable().optional(),
  originTaskId: entityIdSchema.nullable().optional(),
}).strict()

export const operationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task.create'), input: taskCreateInputSchema }).strict(),
  z.object({
    type: z.literal('task.update'), taskId: entityIdSchema, patch: taskPatchSchema,
  }).strict(),
  z.object({
    type: z.literal('task.move'), taskId: entityIdSchema,
    parentId: entityIdSchema.nullable(), order: z.number().int().nonnegative(),
  }).strict(),
  z.object({ type: z.literal('task.archive'), taskId: entityIdSchema }).strict(),
  z.object({
    type: z.literal('task.discard'), taskId: entityIdSchema,
    reason: z.string().optional(),
  }).strict(),
  z.object({ type: z.literal('task.restore'), taskId: entityIdSchema }).strict(),
  z.object({ type: z.literal('task.reopen'), taskId: entityIdSchema }).strict(),
  z.object({
    type: z.literal('task.delete'), taskId: entityIdSchema,
    confirmation: z.literal('永久删除'),
  }).strict(),
  z.object({
    type: z.literal('task.stage.change'), taskId: entityIdSchema, stageId: entityIdSchema,
    source: progressKindSchema, summary: z.string(),
  }).strict(),
  z.object({
    type: z.literal('task.complete'), taskId: entityIdSchema,
    overrideReason: z.string().optional(),
  }).strict(),
  z.object({
    type: z.literal('criterion.upsert'), taskId: entityIdSchema,
    criterion: z.object({
      id: entityIdSchema.optional(), text: z.string(), required: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal('criterion.remove'), taskId: entityIdSchema, criterionId: entityIdSchema,
  }).strict(),
  z.object({
    type: z.literal('criterion.mark'), taskId: entityIdSchema, criterionId: entityIdSchema,
    satisfied: z.boolean(), source: progressKindSchema,
  }).strict(),
  z.object({
    type: z.literal('checklist.upsert'), taskId: entityIdSchema,
    item: z.object({
      id: entityIdSchema.optional(), text: z.string(), done: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal('checklist.remove'), taskId: entityIdSchema, itemId: entityIdSchema,
  }).strict(),
  z.object({
    type: z.literal('dependency.add'), predecessorId: entityIdSchema,
    successorId: entityIdSchema, kind: z.enum(['finish-to-start', 'related']).optional(),
    role: z.enum(['sequence', 'manual']).optional(),
    source: z.enum(['human-report', 'ai-suggested']),
  }).strict(),
  z.object({
    type: z.literal('dependency.remove'), dependencyId: entityIdSchema,
  }).strict(),
  z.object({
    type: z.literal('progress.add'), taskId: entityIdSchema,
    moveToStage: z.boolean().optional(),
    entry: z.object({
      kind: progressKindSchema,
      summary: z.string(),
      observedStageId: entityIdSchema.optional(),
      externalRef: externalRefSchema.optional(),
      observedAt: z.string().optional(),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal('changeset.undo'), changeSetId: entityIdSchema,
    operationIndex: z.number().int().nonnegative().optional(),
    /** Ctrl+Z / Ctrl+Y: the target must still be the top of this stack. */
    fromStack: z.enum(['undo', 'redo']).optional(),
  }).strict(),
])

export const commandEnvelopeSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  reason: z.string().optional(),
  /** Edits of one typing burst share a key and are merged into one undo step. */
  coalesceKey: z.string().min(1).max(120).optional(),
  operations: z.array(operationSchema).min(1),
}).strict()
