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
  | 'estimateMinutes' | 'remainingMinutes' | 'progressMode'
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
      source: 'human-report' | 'ai-suggested' }
  | { type: 'dependency.remove'; dependencyId: string }
  | { type: 'progress.add'; taskId: string; moveToStage?: boolean
      entry: { kind: ProgressKind; summary: string; observedStageId?: string
        externalRef?: ExternalRef; observedAt?: string } }
  | { type: 'changeset.undo'; changeSetId: string }

export interface CommandEnvelope {
  expectedRevision: number; reason?: string; operations: Operation[]
}
export interface CommandResult {
  revision: number; changeSetId: string; changedTaskIds: string[]
}
export interface EntityChange {
  entityType: 'task' | 'dependency' | 'progress-entry'; entityId: string
  before: Task | Dependency | ProgressEntry | null
  after: Task | Dependency | ProgressEntry | null
}
export interface ChangeSet {
  id: string; workspaceRevision: number; actor: Actor; reason?: string
  operations: Operation[]; changes: EntityChange[]; createdAt: string; undoOf?: string
}
