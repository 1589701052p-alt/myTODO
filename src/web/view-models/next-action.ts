import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { formatTaskTitle } from './task-display'

export interface DerivedNextAction {
  label: string
  auto: boolean
  stepId: string | null
}

/** Canonical step order shared by the goal step list and derived next actions. */
export function orderedSteps(snapshot: WorkspaceSnapshot, parentId: string): Task[] {
  return snapshot.tasks
    .filter((candidate) => candidate.parentId === parentId)
    .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

/** The plain-language next-action display shared by the concise list and comparison view. */
export function nextActionDisplayText(label: string, auto: boolean, missing: boolean): string {
  if (missing) return '下一行动：可选补一句'
  if (!label) return '下一行动：—'
  return `下一行动：${label}${auto ? '（自动取自步骤）' : ''}`
}

export function deriveNextAction(snapshot: WorkspaceSnapshot, task: Task): DerivedNextAction {
  const steps = orderedSteps(snapshot, task.id)
  if (steps.length > 0) {
    const nextStep = steps.find((step) => step.lifecycle !== 'done')
    return nextStep
      ? { label: formatTaskTitle(nextStep), auto: true, stepId: nextStep.id }
      : { label: '', auto: true, stepId: null }
  }
  return { label: task.nextAction.trim(), auto: false, stepId: null }
}
