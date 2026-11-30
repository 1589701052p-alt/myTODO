export const DEPENDENCY_GRAPH_STORAGE_KEY = 'local-workbench.dependency-graph.v1'

export interface DependencyGraphScene {
  version: 1
  mode: 'stages' | 'dependencies'
  scale: number
  pan: { x: number; y: number }
  transformSaved: boolean
}

const defaultScene: DependencyGraphScene = {
  version: 1,
  mode: 'stages',
  scale: 1,
  pan: { x: 0, y: 0 },
  transformSaved: false,
}

function storageOrNull(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try { return window.sessionStorage } catch { return null }
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function loadDependencyGraphScene(storage?: Storage | null): DependencyGraphScene | null {
  const target = storageOrNull(storage)
  if (!target) return null
  try {
    const parsed = JSON.parse(target.getItem(DEPENDENCY_GRAPH_STORAGE_KEY) ?? 'null') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = parsed as Record<string, unknown>
    if (value.version !== 1 || (value.mode !== 'stages' && value.mode !== 'dependencies')) return null
    const pan = typeof value.pan === 'object' && value.pan !== null ? value.pan as Record<string, unknown> : {}
    return {
      version: 1,
      mode: value.mode,
      scale: Math.min(2.5, Math.max(0.02, finite(value.scale, 1))),
      pan: { x: finite(pan.x, 0), y: finite(pan.y, 0) },
      transformSaved: value.transformSaved === true,
    }
  } catch {
    return null
  }
}

export function saveDependencyGraphScene(
  patch: Partial<Pick<DependencyGraphScene, 'mode' | 'scale' | 'pan'>>,
  storage?: Storage | null,
): void {
  const target = storageOrNull(storage)
  if (!target) return
  const next = { ...(loadDependencyGraphScene(target) ?? defaultScene), ...patch, version: 1 as const }
  next.transformSaved = next.transformSaved || patch.scale !== undefined || patch.pan !== undefined
  try { target.setItem(DEPENDENCY_GRAPH_STORAGE_KEY, JSON.stringify(next)) } catch { /* Session persistence is optional. */ }
}
