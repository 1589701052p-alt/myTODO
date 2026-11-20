export interface LogicalTaskNavigation {
  taskIds: readonly string[]
  revealTask: (taskId: string) => Promise<HTMLElement | null>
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
