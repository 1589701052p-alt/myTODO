import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  applySavedFilter as applySavedFilterToState,
  deleteSavedFilter as deleteSavedFilterFromPreferences,
  loadPreferences,
  renameSavedFilter as renameSavedFilterInPreferences,
  saveCurrentFilter as saveCurrentFilterInPreferences,
  savePreferences,
  setTaskFocused as setTaskFocusedInPreferences,
  updateSavedFilter as updateSavedFilterInPreferences,
} from './preferences'
import { parseWorkspaceUrl, serializeWorkspaceUrl } from './url-state'
import {
  DEFAULT_FILTER_STATE,
  DEFAULT_WORKSPACE_VIEW_STATE,
  normalizeFilterState,
  type FilterState,
  type WorkspaceAction,
  type WorkspacePreferences,
  type WorkspaceView,
  type WorkspaceViewState,
} from './types'

const PREFERENCE_SAVE_ERROR = '偏好保存失败，当前修改仅在本次页面有效。请检查浏览器存储权限后重试。'

type WorkspaceStateUpdate = Partial<WorkspaceViewState>
  | ((current: WorkspaceViewState) => WorkspaceViewState)

interface UpdateOptions {
  replace?: boolean
  guardSelection?: boolean
}

export type WorkspaceSelectionGuard = (
  next: WorkspaceViewState,
  current: WorkspaceViewState,
) => boolean

export interface SelectTaskOptions {
  inspector?: boolean
  action?: WorkspaceAction | null
}

export interface SaveCurrentFilterResult {
  id: string
  persisted: boolean
}

export interface WorkspaceContextValue {
  state: WorkspaceViewState
  preferences: WorkspacePreferences
  preferenceError: string | null
  updateState: (update: WorkspaceStateUpdate, options?: UpdateOptions) => void
  registerSelectionGuard: (guard: WorkspaceSelectionGuard) => () => void
  setView: (view: WorkspaceView) => void
  setSearch: (search: string) => void
  setFilter: (filter: Partial<FilterState>) => void
  clearFilters: () => void
  selectTask: (taskId: string | null, options?: SelectTaskOptions) => void
  closeInspector: () => void
  setCompareSet: (taskIds: string[]) => void
  toggleCompareTask: (taskId: string) => void
  setTaskFocused: (taskId: string, focused: boolean) => boolean
  applySavedFilter: (id: string) => void
  saveCurrentFilter: (name: string) => SaveCurrentFilterResult
  renameSavedFilter: (id: string, name: string) => boolean
  updateSavedFilter: (id: string) => boolean
  deleteSavedFilter: (id: string) => boolean
  clearPreferenceError: () => void
}

export interface WorkspaceProviderProps {
  children: ReactNode
  storage?: Storage | null
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)
let generatedFilterSequence = 0

function initialWorkspaceState(): WorkspaceViewState {
  if (typeof window === 'undefined') {
    return {
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      filter: { ...DEFAULT_FILTER_STATE },
      compareSet: [],
    }
  }
  return parseWorkspaceUrl(window.location.href)
}

function currentRelativeUrl(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

function normalizeCompareSet(taskIds: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const candidate of taskIds) {
    const id = candidate.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length === 4) break
  }
  return result
}

function createSavedFilterId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `saved-${globalThis.crypto.randomUUID()}`
  }
  generatedFilterSequence += 1
  return `saved-${Date.now()}-${generatedFilterSequence}`
}

export function WorkspaceProvider({ children, storage }: WorkspaceProviderProps) {
  const [state, setState] = useState<WorkspaceViewState>(initialWorkspaceState)
  const [preferences, setPreferences] = useState<WorkspacePreferences>(() => loadPreferences(storage))
  const [preferenceError, setPreferenceError] = useState<string | null>(null)
  const stateRef = useRef(state)
  const preferencesRef = useRef(preferences)
  const selectionGuardRef = useRef<WorkspaceSelectionGuard | null>(null)

  const updateState = useCallback((update: WorkspaceStateUpdate, options: UpdateOptions = {}) => {
    const current = stateRef.current
    const next = typeof update === 'function' ? update(current) : { ...current, ...update }
    const replacesSelection = current.inspector && (
      current.selectedTask !== next.selectedTask
      || current.inspector !== next.inspector
      || current.activeAction !== next.activeAction
    )
    if (options.guardSelection && replacesSelection && selectionGuardRef.current
      && !selectionGuardRef.current(next, current)) return
    stateRef.current = next
    setState(next)

    if (typeof window === 'undefined') return
    const currentUrl = currentRelativeUrl()
    const nextUrl = serializeWorkspaceUrl(next, currentUrl)
    if (nextUrl === currentUrl) return
    const method = options.replace ? 'replaceState' : 'pushState'
    window.history[method](null, '', nextUrl)
  }, [])

  const registerSelectionGuard = useCallback((guard: WorkspaceSelectionGuard) => {
    selectionGuardRef.current = guard
    return () => {
      if (selectionGuardRef.current === guard) selectionGuardRef.current = null
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const currentUrl = currentRelativeUrl()
    const canonicalUrl = serializeWorkspaceUrl(stateRef.current, currentUrl)
    if (canonicalUrl !== currentUrl) window.history.replaceState(null, '', canonicalUrl)

    const restoreFromUrl = () => {
      const next = parseWorkspaceUrl(window.location.href)
      stateRef.current = next
      setState(next)
      const restoredUrl = currentRelativeUrl()
      const canonicalRestoredUrl = serializeWorkspaceUrl(next, restoredUrl)
      if (canonicalRestoredUrl !== restoredUrl) {
        window.history.replaceState(null, '', canonicalRestoredUrl)
      }
    }
    window.addEventListener('popstate', restoreFromUrl)
    return () => window.removeEventListener('popstate', restoreFromUrl)
  }, [])

  const setView = useCallback((view: WorkspaceView) => {
    updateState((current) => ({ ...current, view }))
  }, [updateState])

  const setSearch = useCallback((search: string) => {
    updateState((current) => ({ ...current, search }), { replace: true })
  }, [updateState])

  const setFilter = useCallback((filter: Partial<FilterState>) => {
    updateState((current) => ({
      ...current,
      filter: normalizeFilterState({ ...current.filter, ...filter }),
    }), { replace: true })
  }, [updateState])

  const clearFilters = useCallback(() => {
    updateState((current) => ({
      ...current,
      search: '',
      filter: { ...DEFAULT_FILTER_STATE },
      appliedFilterId: null,
    }), { replace: true })
  }, [updateState])

  const selectTask = useCallback((taskId: string | null, options: SelectTaskOptions = {}) => {
    const selectedTask = taskId?.trim() || null
    const inspector = selectedTask !== null && (options.inspector ?? true)
    updateState((current) => ({
      ...current,
      selectedTask,
      inspector,
      activeAction: inspector ? options.action ?? null : null,
    }), { guardSelection: true })
  }, [updateState])

  const closeInspector = useCallback(() => {
    updateState((current) => ({ ...current, inspector: false, activeAction: null }), { replace: true })
  }, [updateState])

  const setCompareSet = useCallback((taskIds: string[]) => {
    const compareSet = normalizeCompareSet(taskIds)
    updateState((current) => ({ ...current, compareSet }))
  }, [updateState])

  const toggleCompareTask = useCallback((taskId: string) => {
    const id = taskId.trim()
    if (!id) return
    updateState((current) => {
      if (current.compareSet.includes(id)) {
        return { ...current, compareSet: current.compareSet.filter((candidate) => candidate !== id) }
      }
      if (current.compareSet.length >= 4) return current
      return { ...current, compareSet: [...current.compareSet, id] }
    })
  }, [updateState])

  const commitPreferences = useCallback((
    mutate: (current: WorkspacePreferences) => WorkspacePreferences,
  ): boolean => {
    const next = mutate(preferencesRef.current)
    preferencesRef.current = next
    setPreferences(next)
    const persisted = savePreferences(next, storage)
    setPreferenceError(persisted ? null : PREFERENCE_SAVE_ERROR)
    return persisted
  }, [storage])

  const setTaskFocused = useCallback((taskId: string, focused: boolean): boolean => {
    return commitPreferences((current) => setTaskFocusedInPreferences(current, taskId, focused))
  }, [commitPreferences])

  const applySavedFilter = useCallback((id: string) => {
    const savedFilter = preferencesRef.current.savedFilters.find((filter) => filter.id === id)
    if (!savedFilter) throw new Error('保存的筛选不存在')
    updateState((current) => applySavedFilterToState(current, savedFilter))
  }, [updateState])

  const saveCurrentFilter = useCallback((name: string): SaveCurrentFilterResult => {
    const id = createSavedFilterId()
    const current = stateRef.current
    const persisted = commitPreferences((preferences) => saveCurrentFilterInPreferences(preferences, {
      id,
      name,
      search: current.search,
      filter: current.filter,
    }))
    updateState((workspace) => ({ ...workspace, appliedFilterId: id }), { replace: true })
    return { id, persisted }
  }, [commitPreferences, updateState])

  const renameSavedFilter = useCallback((id: string, name: string): boolean => {
    return commitPreferences((current) => renameSavedFilterInPreferences(current, id, name))
  }, [commitPreferences])

  const updateSavedFilter = useCallback((id: string): boolean => {
    const current = stateRef.current
    return commitPreferences((preferences) => updateSavedFilterInPreferences(preferences, id, {
      search: current.search,
      filter: current.filter,
    }))
  }, [commitPreferences])

  const deleteSavedFilter = useCallback((id: string): boolean => {
    return commitPreferences((current) => deleteSavedFilterFromPreferences(current, id))
  }, [commitPreferences])

  const clearPreferenceError = useCallback(() => setPreferenceError(null), [])

  const value = useMemo<WorkspaceContextValue>(() => ({
    state,
    preferences,
    preferenceError,
    updateState,
    registerSelectionGuard,
    setView,
    setSearch,
    setFilter,
    clearFilters,
    selectTask,
    closeInspector,
    setCompareSet,
    toggleCompareTask,
    setTaskFocused,
    applySavedFilter,
    saveCurrentFilter,
    renameSavedFilter,
    updateSavedFilter,
    deleteSavedFilter,
    clearPreferenceError,
  }), [
    state,
    preferences,
    preferenceError,
    updateState,
    registerSelectionGuard,
    setView,
    setSearch,
    setFilter,
    clearFilters,
    selectTask,
    closeInspector,
    setCompareSet,
    toggleCompareTask,
    setTaskFocused,
    applySavedFilter,
    saveCurrentFilter,
    renameSavedFilter,
    updateSavedFilter,
    deleteSavedFilter,
    clearPreferenceError,
  ])

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

export function useWorkspace(): WorkspaceContextValue {
  const workspace = useContext(WorkspaceContext)
  if (!workspace) throw new Error('useWorkspace 必须在 WorkspaceProvider 内使用')
  return workspace
}
