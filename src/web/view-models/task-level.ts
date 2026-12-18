import type { Task } from '../../shared/model'

/** Ancestors from the top-most known parent down to the direct parent; stops at a missing parent or a cycle. */
export function ancestorTasks(tasks: readonly Task[], taskId: string): Task[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const chain: Task[] = []
  const visited = new Set<string>([taskId])
  let current = byId.get(taskId)?.parentId ?? null
  while (current && !visited.has(current)) {
    const parent = byId.get(current)
    if (!parent) break
    visited.add(current)
    chain.unshift(parent)
    current = parent.parentId
  }
  return chain
}

/** 1 for a task with no known parent, 2 for its child, and so on. */
export function taskLevel(tasks: readonly Task[], taskId: string): number {
  return ancestorTasks(tasks, taskId).length + 1
}

export function ancestorPath(tasks: readonly Task[], taskId: string): string[] {
  return ancestorTasks(tasks, taskId).map((task) => task.title)
}

const DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']

function chineseNumber(value: number): string {
  if (value <= 10) return value === 10 ? '十' : DIGITS[value]
  if (value < 20) return `十${DIGITS[value - 10]}`
  if (value < 100) {
    const ones = value % 10
    return `${DIGITS[Math.floor(value / 10)]}十${ones ? DIGITS[ones] : ''}`
  }
  return String(value)
}

/** 一级, 二级, … 十级, 十一级. */
export function levelLabel(level: number): string {
  return `${chineseNumber(Math.max(1, Math.floor(level)))}级`
}
