import { WORKSPACE_VIEWS, type WorkspaceView } from './types'

export const WORKSPACE_SCROLL_STORAGE_KEY = 'local-workbench.workspace-scroll.v1'
const WORKSPACE_VIEW_IDS: ReadonlySet<string> = new Set(WORKSPACE_VIEWS)

export interface ScrollOffset {
  top: number
  left: number
}

export interface ViewScrollScene {
  window: ScrollOffset
  scrollers: Record<string, ScrollOffset>
}

export interface WorkspaceScrollMemory {
  version: 1
  views: Partial<Record<WorkspaceView, ViewScrollScene>>
}

function emptyMemory(): WorkspaceScrollMemory {
  return { version: 1, views: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function offset(value: unknown): ScrollOffset | null {
  if (!isRecord(value)) return null
  const top = value.top
  const left = value.left
  if (typeof top !== 'number' || !Number.isFinite(top) || top < 0
    || typeof left !== 'number' || !Number.isFinite(left) || left < 0) return null
  return { top, left }
}

function defaultSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function loadScrollMemory(storage?: Storage | null): WorkspaceScrollMemory {
  const target = storage === undefined ? defaultSessionStorage() : storage
  if (!target) return emptyMemory()
  try {
    const raw = target.getItem(WORKSPACE_SCROLL_STORAGE_KEY)
    if (!raw) return emptyMemory()
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.views)) return emptyMemory()
    const result = emptyMemory()
    for (const [view, value] of Object.entries(parsed.views)) {
      if (!WORKSPACE_VIEW_IDS.has(view) || !isRecord(value)) continue
      const windowOffset = offset(value.window)
      if (!windowOffset || !isRecord(value.scrollers)) continue
      const scrollers: Record<string, ScrollOffset> = {}
      for (const [key, candidate] of Object.entries(value.scrollers)) {
        if (!key || key.length > 160) continue
        const normalized = offset(candidate)
        if (normalized) scrollers[key] = normalized
      }
      result.views[view as WorkspaceView] = { window: windowOffset, scrollers }
    }
    return result
  } catch {
    return emptyMemory()
  }
}

export function saveScrollMemory(memory: WorkspaceScrollMemory, storage?: Storage | null): boolean {
  const target = storage === undefined ? defaultSessionStorage() : storage
  if (!target) return false
  try {
    target.setItem(WORKSPACE_SCROLL_STORAGE_KEY, JSON.stringify({ version: 1, views: memory.views }))
    return true
  } catch {
    return false
  }
}

export function emptyScrollScene(): ViewScrollScene {
  return { window: { top: 0, left: 0 }, scrollers: {} }
}

export function captureViewScroll(root: ParentNode = document): ViewScrollScene {
  const scene = emptyScrollScene()
  if (typeof window !== 'undefined') {
    scene.window = {
      top: Number.isFinite(window.scrollY) ? Math.max(0, window.scrollY) : 0,
      left: Number.isFinite(window.scrollX) ? Math.max(0, window.scrollX) : 0,
    }
  }
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('[data-workspace-scroller]'))) {
    const key = element.dataset.workspaceScroller?.trim()
    if (!key) continue
    scene.scrollers[key] = {
      top: Math.max(0, element.scrollTop),
      left: Math.max(0, element.scrollLeft),
    }
  }
  return scene
}

export function restoreViewScroll(
  memory: WorkspaceScrollMemory,
  view: WorkspaceView,
  root: ParentNode = document,
): boolean {
  const scene = memory.views[view]
  if (!scene) return false
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('[data-workspace-scroller]'))) {
    const key = element.dataset.workspaceScroller?.trim()
    const saved = key ? scene.scrollers[key] : undefined
    if (!saved) continue
    element.scrollTop = saved.top
    element.scrollLeft = saved.left
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function'
    && (scene.window.top !== window.scrollY || scene.window.left !== window.scrollX)) {
    const options: ScrollToOptions = { top: scene.window.top, left: scene.window.left, behavior: 'auto' }
    window.scrollTo(options)
  }
  return true
}

/**
 * True when every saved offset of the view can be reached right now. A
 * document or scroller that is still laying out is too short, so the browser
 * clamps the scroll: that is a "not yet reachable" scene, not a lost one.
 * An unmeasurable layout (no layout engine, `scrollHeight === 0`) counts as
 * reachable so the retry never spins where it cannot tell.
 */
export function viewScrollReachable(
  memory: WorkspaceScrollMemory,
  view: WorkspaceView,
  root: ParentNode = document,
): boolean {
  const scene = memory.views[view]
  if (!scene) return true
  if (typeof window !== 'undefined' && root instanceof Document) {
    const documentElement = root.documentElement
    if (documentElement.scrollHeight > 0
      && documentElement.scrollHeight - window.innerHeight < scene.window.top - 1) return false
    if (documentElement.scrollWidth > 0
      && documentElement.scrollWidth - window.innerWidth < scene.window.left - 1) return false
  }
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('[data-workspace-scroller]'))) {
    const key = element.dataset.workspaceScroller?.trim()
    const saved = key ? scene.scrollers[key] : undefined
    if (!saved) continue
    if (element.scrollHeight > 0 && element.scrollHeight - element.clientHeight < saved.top - 1) return false
    if (element.scrollWidth > 0 && element.scrollWidth - element.clientWidth < saved.left - 1) return false
  }
  return true
}

export interface ScrollRestoreRetry {
  /** Applies the saved scene once. */
  apply: () => void
  /** False while the saved offsets are still out of reach. */
  reachable: () => boolean
  requestFrame: (callback: () => void) => number
  cancelFrame: (handle: number) => void
  now?: () => number
  /** Called when the retries end on their own (reached, or budget spent). */
  onSettled?: () => void
}

export const SCROLL_RESTORE_MAX_FRAMES = 60
export const SCROLL_RESTORE_BUDGET_MS = 2000

/**
 * Re-applies a scroll scene on following frames for as long as it is not yet
 * reachable, bounded by frames and time. Returns a cancel function; cancelling
 * does not call `onSettled`.
 */
export function retryScrollRestore(
  retry: ScrollRestoreRetry,
  options: { maxFrames?: number; budgetMs?: number } = {},
): () => void {
  const maxFrames = options.maxFrames ?? SCROLL_RESTORE_MAX_FRAMES
  const budgetMs = options.budgetMs ?? SCROLL_RESTORE_BUDGET_MS
  const now = retry.now ?? (() => Date.now())
  const startedAt = now()
  let frames = 0
  let handle: number | null = null
  let ended = false
  const step = () => {
    handle = null
    if (ended) return
    retry.apply()
    frames += 1
    if (retry.reachable() || frames >= maxFrames || now() - startedAt >= budgetMs) {
      ended = true
      retry.onSettled?.()
      return
    }
    handle = retry.requestFrame(step)
  }
  handle = retry.requestFrame(step)
  return () => {
    if (ended) return
    ended = true
    if (handle !== null) retry.cancelFrame(handle)
    handle = null
  }
}
