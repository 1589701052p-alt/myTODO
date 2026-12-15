import type { WorkspaceAction, WorkspaceView } from './types'

export interface WorkspaceShortcutContext {
  inspectorOpen: boolean
  activeAction: WorkspaceAction | null
}

export type WorkspaceShortcut =
  | { type: 'focus-search' }
  | { type: 'move-focus'; direction: 'next' | 'previous' }
  | { type: 'open-inspector' }
  | { type: 'switch-view'; view: WorkspaceView }
  | { type: 'save-section' }
  | { type: 'inspector-escape' }

const VIEW_KEYS: Record<string, WorkspaceView> = {
  '1': 'workspace',
  '2': 'gantt',
  '3': 'daily',
  '4': 'history',
  '5': 'archive',
}

export function isEditedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  // The read-only description display is a selection surface, not an editor:
  // global shortcuts (including Ctrl+Z) must still work while it has focus.
  return target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]:not([aria-readonly="true"]), [data-workspace-editable]') !== null
}

export function resolveWorkspaceShortcut(
  event: KeyboardEvent,
  context: WorkspaceShortcutContext,
): WorkspaceShortcut | null {
  const key = event.key
  if (event.isComposing) return null
  if ((key === 'Escape' || key === 'Esc') && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (context.inspectorOpen) return { type: 'inspector-escape' }
    return null
  }
  if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 's' && !event.altKey) {
    return context.inspectorOpen && context.activeAction
      ? { type: 'save-section' }
      : null
  }
  if (event.ctrlKey || event.metaKey || event.altKey || isEditedTarget(event.target)) return null
  if (key === '/') return { type: 'focus-search' }
  const view = VIEW_KEYS[key]
  if (view) return { type: 'switch-view', view }
  if (key === 'j') return { type: 'move-focus', direction: 'next' }
  if (key === 'k') return { type: 'move-focus', direction: 'previous' }
  if (key === 'Enter') return { type: 'open-inspector' }
  return null
}

function isVisiblePrimaryTarget(element: HTMLElement): boolean {
  if (element.closest('[hidden], [aria-hidden="true"]')) return false
  if (element.closest('details:not([open])')) return false
  if (element.closest('.task-inspector')) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

export function getPrimaryTaskTargets(root: ParentNode = document): HTMLElement[] {
  const scope = root instanceof Document
    ? root.querySelector('.workspace-view') ?? root
    : root
  const result: HTMLElement[] = []
  const seen = new Set<string>()
  for (const element of Array.from(scope.querySelectorAll<HTMLElement>('[data-primary-task]'))) {
    const taskId = element.dataset.primaryTask?.trim()
    if (!taskId || seen.has(taskId) || !isVisiblePrimaryTarget(element)) continue
    seen.add(taskId)
    result.push(element)
  }
  return result
}

export function activePrimaryTaskTarget(root: ParentNode = document): HTMLElement | null {
  const active = root instanceof Document ? root.activeElement : document.activeElement
  if (!(active instanceof HTMLElement)) return null
  const target = active.closest<HTMLElement>('[data-primary-task]')
  if (!target?.dataset.primaryTask || !isVisiblePrimaryTarget(target)) return null
  return target
}

export function focusPrimaryTask(
  direction: 'next' | 'previous',
  options: { selectedTaskId?: string | null; currentTaskId?: string | null } = {},
): HTMLElement | null {
  const targets = getPrimaryTaskTargets()
  if (targets.length === 0) return null
  const active = activePrimaryTaskTarget()
  const activeIndex = active ? targets.indexOf(active) : -1
  if (activeIndex >= 0) {
    const nextIndex = direction === 'next'
      ? Math.min(targets.length - 1, activeIndex + 1)
      : Math.max(0, activeIndex - 1)
    targets[nextIndex].focus({ preventScroll: true })
    targets[nextIndex].scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return targets[nextIndex]
  }
  const candidates = [options.currentTaskId, options.selectedTaskId]
  const currentIndex = candidates.findIndex((taskId) => taskId && targets.some((target) => target.dataset.primaryTask === taskId))
  if (currentIndex >= 0) {
    const taskId = candidates[currentIndex]
    const target = targets.find((candidate) => candidate.dataset.primaryTask === taskId)!
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return target
  }
  const target = direction === 'next' ? targets[0] : targets[targets.length - 1]
  target.focus({ preventScroll: true })
  target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  return target
}

export function isNativeInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a, input, textarea, select, summary, [role="button"], [contenteditable]:not([contenteditable="false"])') !== null
}

/** While a task menu is open its keys (Esc, arrows, Ctrl+Z) belong to the menu, not to the workspace. */
export function isMenuTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('.task-menu') !== null) return true
  // A closed trigger is an ordinary button: workspace shortcuts work on it again.
  return target.closest('.task-menu-trigger[aria-expanded="true"]') !== null
}
