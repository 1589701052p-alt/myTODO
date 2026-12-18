import type {
  Dependency,
  ExternalRef,
  ProgressEntry,
  Task,
  WorkspaceSnapshot,
} from '../shared/model'

function copyExternalRef(ref: ExternalRef): ExternalRef {
  return {
    kind: ref.kind,
    label: ref.label,
    url: ref.url,
    externalId: ref.externalId,
  }
}

function copyTask(task: Task): Task {
  return {
    id: task.id,
    parentId: task.parentId,
    originTaskId: task.originTaskId,
    order: task.order,
    title: task.title,
    description: task.description,
    outcome: task.outcome,
    nextAction: task.nextAction,
    templateId: task.templateId,
    stageId: task.stageId,
    lifecycle: task.lifecycle,
    criteria: task.criteria.map((criterion) => ({
      id: criterion.id,
      text: criterion.text,
      required: criterion.required,
      satisfied: criterion.satisfied,
      source: criterion.source,
      satisfiedAt: criterion.satisfiedAt,
    })),
    checklist: task.checklist.map((item) => ({
      id: item.id,
      text: item.text,
      done: item.done,
    })),
    priority: task.priority,
    plannedStart: task.plannedStart,
    plannedEnd: task.plannedEnd,
    hardDue: task.hardDue,
    softDue: task.softDue,
    estimateMinutes: task.estimateMinutes,
    remainingMinutes: task.remainingMinutes,
    progressCurrent: task.progressCurrent,
    progressTotal: task.progressTotal,
    progressMode: task.progressMode,
    allowAiStageAdvance: task.allowAiStageAdvance,
    waitingFor: task.waitingFor ? {
      person: task.waitingFor.person,
      since: task.waitingFor.since,
      nextFollowUp: task.waitingFor.nextFollowUp,
      note: task.waitingFor.note,
    } : null,
    blockedPeople: [...task.blockedPeople],
    externalRefs: task.externalRefs.map(copyExternalRef),
    revision: task.revision,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function copyDependency(dependency: Dependency): Dependency {
  return {
    id: dependency.id,
    predecessorId: dependency.predecessorId,
    successorId: dependency.successorId,
    kind: dependency.kind,
    ...(dependency.role ? { role: dependency.role } : {}),
    source: dependency.source,
    revision: dependency.revision,
  }
}

function copyProgressEntry(entry: ProgressEntry): ProgressEntry {
  return {
    id: entry.id,
    taskId: entry.taskId,
    kind: entry.kind,
    summary: entry.summary,
    observedStageId: entry.observedStageId,
    externalRef: entry.externalRef ? copyExternalRef(entry.externalRef) : null,
    observedAt: entry.observedAt,
    createdAt: entry.createdAt,
    conflict: entry.conflict,
    revision: entry.revision,
  }
}

export function exportJson(snapshot: WorkspaceSnapshot): string {
  return JSON.stringify({
    schemaVersion: 1,
    revision: snapshot.revision,
    tasks: snapshot.tasks.map(copyTask),
    dependencies: snapshot.dependencies.map(copyDependency),
    progressEntries: snapshot.progressEntries.map(copyProgressEntry),
  }, null, 2)
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/#/g, '\\#')
    .replace(/\r\n|\r|\n/g, ' ')
}

function inlineCode(value: string): string {
  return `\`${value.replace(/`/g, '&#96;')}\``
}

function hierarchy(tasks: Task[]): Array<{ task: Task; depth: number }> {
  const sortedTasks = [...tasks].sort((left, right) => {
    return left.order - right.order || compareIds(left.id, right.id)
  })
  const taskIds = new Set(tasks.map((task) => task.id))
  const children = new Map<string | null, Task[]>()
  for (const task of sortedTasks) {
    const parentId = task.parentId !== null && taskIds.has(task.parentId) ? task.parentId : null
    const siblings = children.get(parentId) ?? []
    siblings.push(task)
    children.set(parentId, siblings)
  }

  const result: Array<{ task: Task; depth: number }> = []
  const visited = new Set<string>()
  const visit = (task: Task, depth: number) => {
    if (visited.has(task.id)) return
    visited.add(task.id)
    result.push({ task, depth })
    for (const child of children.get(task.id) ?? []) visit(child, depth + 1)
  }
  for (const root of children.get(null) ?? []) visit(root, 0)
  for (const task of sortedTasks) visit(task, 0)
  return result
}

export function exportMarkdown(snapshot: WorkspaceSnapshot): string {
  const tasks = snapshot.tasks.map(copyTask)
  const dependencies = snapshot.dependencies.map(copyDependency)
  const dependenciesBySuccessor = new Map<string, Dependency[]>()
  const relatedByTask = new Map<string, Dependency[]>()
  const addRelated = (taskId: string, dependency: Dependency) => {
    const taskRelations = relatedByTask.get(taskId) ?? []
    taskRelations.push(dependency)
    relatedByTask.set(taskId, taskRelations)
  }
  for (const dependency of dependencies) {
    if (dependency.kind === 'related') {
      addRelated(dependency.predecessorId, dependency)
      addRelated(dependency.successorId, dependency)
      continue
    }
    const taskDependencies = dependenciesBySuccessor.get(dependency.successorId) ?? []
    taskDependencies.push(dependency)
    dependenciesBySuccessor.set(dependency.successorId, taskDependencies)
  }
  for (const taskDependencies of dependenciesBySuccessor.values()) {
    taskDependencies.sort((left, right) => compareIds(left.id, right.id))
  }
  for (const taskRelations of relatedByTask.values()) {
    taskRelations.sort((left, right) => compareIds(left.id, right.id))
  }

  const lines = ['# Local Workbench Export', '', `- Revision: ${snapshot.revision}`, '']
  for (const { task, depth } of hierarchy(tasks)) {
    const heading = '#'.repeat(Math.min(depth + 2, 6))
    lines.push(`${heading} ${escapeMarkdown(task.title)} (${inlineCode(task.id)})`)
    lines.push(`- Stage: ${task.stageId}`)
    lines.push(`- Lifecycle: ${task.lifecycle}`)
    if (task.plannedStart !== null && task.plannedEnd !== null) {
      lines.push(`- Planned: ${task.plannedStart} → ${task.plannedEnd}`)
    } else if (task.plannedStart !== null) {
      lines.push(`- Planned start: ${task.plannedStart}`)
    } else if (task.plannedEnd !== null) {
      lines.push(`- Planned end: ${task.plannedEnd}`)
    }
    for (const dependency of dependenciesBySuccessor.get(task.id) ?? []) {
      lines.push(`- Depends on: ${escapeMarkdown(dependency.predecessorId)}`)
    }
    for (const dependency of relatedByTask.get(task.id) ?? []) {
      const relatedId = dependency.predecessorId === task.id ? dependency.successorId : dependency.predecessorId
      lines.push(`- Related to: ${escapeMarkdown(relatedId)}`)
    }
    if (task.criteria.length > 0) {
      lines.push('', '**Completion criteria**')
      for (const criterion of task.criteria) {
        const required = criterion.required ? ' (required)' : ''
        const source = criterion.source ? ` — source: ${criterion.source}` : ''
        lines.push(`- [${criterion.satisfied ? 'x' : ' '}] ${escapeMarkdown(criterion.text)}${required}${source}`)
      }
    }
    if (task.checklist.length > 0) {
      lines.push('', '**Checklist**')
      for (const item of task.checklist) {
        lines.push(`- [${item.done ? 'x' : ' '}] ${escapeMarkdown(item.text)}`)
      }
    }
    lines.push('')
  }
  return `${lines.join('\n').trimEnd()}\n`
}
