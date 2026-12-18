export type WorkflowId = 'development' | 'simple'
export type Lifecycle = 'inbox' | 'active' | 'done' | 'archived' | 'discarded'
export type ClosedLifecycle = 'done' | 'archived' | 'discarded'

export function isClosedLifecycle(lifecycle: Lifecycle): lifecycle is ClosedLifecycle {
  return lifecycle === 'done' || lifecycle === 'archived' || lifecycle === 'discarded'
}
export type ProgressMode = 'human-report' | 'ai-verify' | 'hybrid'
export type Priority = 'low' | 'normal' | 'high' | 'urgent'
export type ProgressKind = 'human-report' | 'ai-note' | 'external-evidence' | 'system'
export type Actor = { type: 'human' | 'ai'; id: string; sessionId?: string }
export const HUMAN_ACTOR: Actor = { type: 'human', id: 'local-owner' }

export interface CompletionCriterion {
  id: string; text: string; required: boolean
  satisfied: boolean; source?: ProgressKind; satisfiedAt?: string
}
export interface ChecklistItem { id: string; text: string; done: boolean }
export interface WaitingRecord {
  person: string; since: string; nextFollowUp: string | null; note: string
}
export interface ExternalRef {
  kind: 'repository' | 'merge-request' | 'ci' | 'other'
  label: string; url?: string; externalId?: string
}
export interface Task {
  id: string; parentId: string | null; originTaskId: string | null; order: number
  title: string; description: string; outcome: string; nextAction: string
  templateId: WorkflowId; stageId: string; lifecycle: Lifecycle
  criteria: CompletionCriterion[]; checklist: ChecklistItem[]; priority: Priority
  plannedStart: string | null; plannedEnd: string | null
  hardDue: string | null; softDue: string | null
  estimateMinutes: number | null; remainingMinutes: number | null
  /** User-entered progress (current / total); both null when the task has none. */
  progressCurrent: number | null; progressTotal: number | null
  progressMode: ProgressMode; allowAiStageAdvance: boolean
  waitingFor: WaitingRecord | null; blockedPeople: string[]; externalRefs: ExternalRef[]
  revision: number; createdAt: string; updatedAt: string
}
export interface Dependency {
  id: string; predecessorId: string; successorId: string
  kind: 'finish-to-start' | 'related'
  role?: 'sequence' | 'manual'
  source: 'human-report' | 'ai-suggested'; revision: number
}
export interface ProgressEntry {
  id: string; taskId: string; kind: ProgressKind; summary: string
  observedStageId: string | null; externalRef: ExternalRef | null
  observedAt: string; createdAt: string; conflict: boolean; revision: number
}
export interface WorkspaceSnapshot {
  revision: number; tasks: Task[]; dependencies: Dependency[]
  progressEntries: ProgressEntry[]
}
