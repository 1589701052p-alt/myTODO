export interface LogicalTaskNavigation {
  taskIds: readonly string[]
  revealTask: (taskId: string) => Promise<HTMLElement | null>
  /**
   * The row is in the list but hidden under collapsed parents: expand them.
   * Returns false only when the task is not in the list at all.
   */
  expandTask?: (taskId: string) => boolean
}

export type RegisterTaskNavigation = (navigation: LogicalTaskNavigation | null) => void

export function afterVirtualMount(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    } else {
      setTimeout(resolve, 0)
    }
  })
}
