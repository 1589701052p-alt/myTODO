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
const HISTORY_INDEX_KEY = '__workbenchHistoryIndex'
const HISTORY_ENTRY_ID_KEY = '__workbenchHistoryEntryId'

interface PendingHistoryCompensation {
  destinationIndex: number | null
  destinationEntryId: string | null
  destinationUrl: string
  direction: 1 | -1
  attemptedDelta: number | null
  attemptId: number
  timeoutId: number | null
}

function readHistoryIndex(value: unknown): number | null {
  if (typeof value !== 'object' || value === null) return null
  const index = (value as Record<string, unknown>)[HISTORY_INDEX_KEY]
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null
}

function readHistoryEntryId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const id = (value as Record<string, unknown>)[HISTORY_ENTRY_ID_KEY]
  return typeof id === 'string' && id.length > 0 ? id : null
}

let generatedHistoryEntrySequence = 0

function createHistoryEntryId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `entry-${globalThis.crypto.randomUUID()}`
  }
  generatedHistoryEntrySequence += 1
  return `entry-${Date.now()}-${generatedHistoryEntrySequence}`
}

interface BrowserNavigation {
  currentEntry: { index: number } | null
}

function readBrowserNavigationIndex(): number | null {
  if (typeof window === 'undefined') return null
  const navigation = (window as unknown as { navigation?: BrowserNavigation }).navigation
  const index = navigation?.currentEntry?.index
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null
}

function withHistoryIndex(index: number | null, value: unknown): Record<string, unknown> {
  const current = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  if (index === null) {
    const { [HISTORY_INDEX_KEY]: _discarded, ...preserved } = current
    return preserved
  }
  return { ...current, [HISTORY_INDEX_KEY]: index }
}

function withHistoryEntry(index: number | null, id: string, value: unknown): Record<string, unknown> {
  return { ...withHistoryIndex(index, value), [HISTORY_ENTRY_ID_KEY]: id }
}

type HistoryUrlIndices = Map<string, number[]>

function rememberHistoryUrl(registry: HistoryUrlIndices, url: string, index: number): void {
  const indices = registry.get(url) ?? []
  if (indices.includes(index)) return
  registry.set(url, [...indices, index].sort((left, right) => left - right))
}

function registeredHistoryIndices(registry: HistoryUrlIndices, urls: string[]): number[] {
  const indices = new Set<number>()
  for (const url of new Set(urls)) {
    for (const index of registry.get(url) ?? []) indices.add(index)
  }
  return [...indices].sort((left, right) => left - right)
}

function initialHistoryCompensationDelta(
  registry: HistoryUrlIndices,
  urls: string[],
  currentIndex: number | null,
): number {
  if (currentIndex === null) return 1
  return registeredHistoryIndices(registry, urls)
    .map((index) => currentIndex - index)
    .find((delta) => delta !== 0) ?? 1
}

type WorkspaceStateUpdate = Partial<WorkspaceViewState>
  | ((current: WorkspaceViewState) => WorkspaceViewState)

interface UpdateOptions {
  replace?: boolean
  guardSelection?: boolean
}

function replacesInspectorSelection(current: WorkspaceViewState, next: WorkspaceViewState): boolean {
  return current.inspector && (
    current.selectedTask !== next.selectedTask
    || current.inspector !== next.inspector
    || current.activeAction !== next.activeAction
  )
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
  /** One-shot confirmation marker shared by the URL selection guard and the card's prop-change guard. */
  consumeConfirmedActionChange: (taskId: string | null, action: WorkspaceAction | null) => boolean
  markConfirmedActionChange: (taskId: string | null, action: WorkspaceAction | null) => void
  clearConfirmedActionChange: () => void
  setView: (view: WorkspaceView) => void
  setSearch: (search: string) => void
  setFilter: (filter: Partial<FilterState>) => void
  clearFilters: () => void
  selectTask: (taskId: string | null, options?: SelectTaskOptions) => void
  closeInspector: () => void
  setCompareSet: (taskIds: string[]) => void
  toggleCompareTask: (taskId: string) => void
  setTaskFocused: (taskId: string, focused: boolean) => boolean
  removeDeletedTasksFromWorkspace: (taskIds: readonly string[]) => void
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
  // One-shot marker shared by the URL selection guard and the card's prop-change guard:
  // whichever confirms first marks the transition, the other consumes it and skips.
  const confirmedActionChangeRef = useRef<{
    taskId: string | null
    action: WorkspaceAction | null
  } | null>(null)
  const consumeConfirmedActionChange = useCallback((taskId: string | null, action: WorkspaceAction | null) => {
    const pending = confirmedActionChangeRef.current
    if (!pending || pending.taskId !== taskId || pending.action !== action) return false
    confirmedActionChangeRef.current = null
    return true
  }, [])
  const markConfirmedActionChange = useCallback((taskId: string | null, action: WorkspaceAction | null) => {
    confirmedActionChangeRef.current = { taskId, action }
  }, [])
  const clearConfirmedActionChange = useCallback(() => {
    confirmedActionChangeRef.current = null
  }, [])
  const historyIndexRef = useRef<number | null>(null)
  const historyEntryIdRef = useRef<string | null>(null)
  const browserNavigationIndexRef = useRef<number | null>(null)
  const currentHistoryUrlRef = useRef('')
  const historyCompensationRef = useRef<PendingHistoryCompensation | null>(null)
  const historyUrlIndicesRef = useRef<HistoryUrlIndices>(new Map())

  const updateState = useCallback((update: WorkspaceStateUpdate, options: UpdateOptions = {}) => {
    if (historyCompensationRef.current) return
    const current = stateRef.current
    const next = typeof update === 'function' ? update(current) : { ...current, ...update }
    // A marker is only valid for the transition it was confirmed for. Clearing the
    // selection unmounts the card, so no later prop change can consume it.
    if (next.selectedTask === null || next.inspector === false) clearConfirmedActionChange()
    const replacesSelection = replacesInspectorSelection(current, next)
    const actionChanged = current.activeAction !== next.activeAction
    if (options.guardSelection && replacesSelection && actionChanged) {
      // The card may have already confirmed this exact action change. Only the
      // selection guard itself marks a transition, and only when it really prompted.
      const alreadyConfirmed = consumeConfirmedActionChange(next.selectedTask, next.activeAction)
      if (!alreadyConfirmed && selectionGuardRef.current
        && !selectionGuardRef.current(next, current)) return
    } else if (options.guardSelection && replacesSelection && selectionGuardRef.current
      && !selectionGuardRef.current(next, current)) return
    stateRef.current = next
    setState(next)

    if (typeof window === 'undefined') return
    const currentUrl = currentRelativeUrl()
    const nextUrl = serializeWorkspaceUrl(next, currentUrl)
    if (nextUrl === currentUrl) return
    const method = options.replace ? 'replaceState' : 'pushState'
    const browserIndex = readBrowserNavigationIndex()
    const nextIndex = options.replace
      ? browserIndex ?? historyIndexRef.current
      : browserIndex !== null
        ? browserIndex + 1
        : historyIndexRef.current === null ? null : historyIndexRef.current + 1
    const nextEntryId = options.replace
      ? historyEntryIdRef.current ?? readHistoryEntryId(window.history.state) ?? createHistoryEntryId()
      : createHistoryEntryId()
    window.history[method](withHistoryEntry(nextIndex, nextEntryId, method === 'replaceState' ? window.history.state : null), '', nextUrl)
    historyIndexRef.current = nextIndex
    historyEntryIdRef.current = nextEntryId
    browserNavigationIndexRef.current = readBrowserNavigationIndex()
    currentHistoryUrlRef.current = nextUrl
    if (nextIndex !== null) rememberHistoryUrl(historyUrlIndicesRef.current, nextUrl, nextIndex)
  }, [clearConfirmedActionChange, consumeConfirmedActionChange])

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
    const initialIndex = readHistoryIndex(window.history.state) ?? readBrowserNavigationIndex() ?? 0
    const initialEntryId = readHistoryEntryId(window.history.state) ?? createHistoryEntryId()
    historyIndexRef.current = initialIndex
    historyEntryIdRef.current = initialEntryId
    currentHistoryUrlRef.current = canonicalUrl
    if (canonicalUrl !== currentUrl || readHistoryIndex(window.history.state) === null
      || readHistoryEntryId(window.history.state) === null) {
      window.history.replaceState(withHistoryEntry(initialIndex, initialEntryId, window.history.state), '', canonicalUrl)
    }
    browserNavigationIndexRef.current = readBrowserNavigationIndex()
    rememberHistoryUrl(historyUrlIndicesRef.current, canonicalUrl, initialIndex)

    const clearCompensationTimeout = (compensation: PendingHistoryCompensation) => {
      if (compensation.timeoutId !== null) window.clearTimeout(compensation.timeoutId)
      compensation.timeoutId = null
    }

    const preventCompensationUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }

    const attemptCompensation = (compensation: PendingHistoryCompensation, delta: number = compensation.direction) => {
      if (historyCompensationRef.current !== compensation) return
      clearCompensationTimeout(compensation)
      compensation.attemptedDelta = delta
      const attemptId = ++compensation.attemptId
      window.history.go(delta)
      if (historyCompensationRef.current !== compensation) return
      compensation.timeoutId = window.setTimeout(() => {
        if (historyCompensationRef.current !== compensation || compensation.attemptId !== attemptId) return
        compensation.direction = compensation.direction === 1 ? -1 : 1
        attemptCompensation(compensation)
      }, 80)
    }

    const restoreFromUrl = (event: PopStateEvent) => {
      const restoredUrl = currentRelativeUrl()
      const destinationIndex = readHistoryIndex(event.state)
      const destinationEntryId = readHistoryEntryId(event.state)
      const compensation = historyCompensationRef.current
      if (compensation) {
        clearCompensationTimeout(compensation)
        const returnedToSource = restoredUrl === compensation.destinationUrl
          && destinationEntryId !== null && destinationEntryId === compensation.destinationEntryId
          && (compensation.destinationIndex === null || destinationIndex === compensation.destinationIndex)
        if (returnedToSource) {
          window.removeEventListener('beforeunload', preventCompensationUnload)
          historyCompensationRef.current = null
          const resolvedSourceIndex = destinationIndex ?? compensation.destinationIndex
          historyIndexRef.current = resolvedSourceIndex
          historyEntryIdRef.current = destinationEntryId ?? compensation.destinationEntryId
          browserNavigationIndexRef.current = readBrowserNavigationIndex()
          currentHistoryUrlRef.current = restoredUrl
          setState({ ...stateRef.current })
          if (resolvedSourceIndex !== null) {
            rememberHistoryUrl(historyUrlIndicesRef.current, restoredUrl, resolvedSourceIndex)
          }
          return
        }
        if (compensation.attemptedDelta !== null) {
          compensation.direction = compensation.attemptedDelta > 0 ? 1 : -1
        }
        attemptCompensation(compensation)
        return
      }

      const current = stateRef.current
      const next = parseWorkspaceUrl(window.location.href)
      if (next.selectedTask === null || next.inspector === false) clearConfirmedActionChange()
      const canonicalRestoredUrl = serializeWorkspaceUrl(next, restoredUrl)
      const destinationUrls = [restoredUrl, canonicalRestoredUrl]
      const selectionReplaced = replacesInspectorSelection(current, next)
      const actionChanged = current.activeAction !== next.activeAction
      let guardRejected = false
      if (selectionReplaced && actionChanged) {
        const alreadyConfirmed = consumeConfirmedActionChange(next.selectedTask, next.activeAction)
        if (!alreadyConfirmed && selectionGuardRef.current
          && !selectionGuardRef.current(next, current)) guardRejected = true
      } else if (selectionReplaced && selectionGuardRef.current
        && !selectionGuardRef.current(next, current)) guardRejected = true
      if (guardRejected) {
        const currentIndex = historyIndexRef.current
        const currentBrowserIndex = browserNavigationIndexRef.current
        const destinationBrowserIndex = readBrowserNavigationIndex()
        const browserDelta = currentBrowserIndex !== null && destinationBrowserIndex !== null
          ? currentBrowserIndex - destinationBrowserIndex
          : null
        const initialDelta = browserDelta !== null && browserDelta !== 0
          ? browserDelta
          : initialHistoryCompensationDelta(historyUrlIndicesRef.current, destinationUrls, currentIndex)
        const pending: PendingHistoryCompensation = {
          destinationIndex: currentIndex,
          destinationEntryId: historyEntryIdRef.current,
          destinationUrl: currentHistoryUrlRef.current,
          direction: initialDelta > 0 ? 1 : -1,
          attemptedDelta: null,
          attemptId: 0,
          timeoutId: null,
        }
        historyCompensationRef.current = pending
        window.addEventListener('beforeunload', preventCompensationUnload)
        attemptCompensation(pending, initialDelta)
        return
      }

      const destinationBrowserIndex = readBrowserNavigationIndex()
      const resolvedDestinationIndex = destinationIndex ?? destinationBrowserIndex
      const resolvedEntryId = destinationEntryId ?? createHistoryEntryId()
      historyIndexRef.current = resolvedDestinationIndex
      historyEntryIdRef.current = resolvedEntryId
      browserNavigationIndexRef.current = destinationBrowserIndex
      if (resolvedDestinationIndex !== null) {
        rememberHistoryUrl(historyUrlIndicesRef.current, restoredUrl, resolvedDestinationIndex)
      }
      stateRef.current = next
      setState(next)
      if (canonicalRestoredUrl !== restoredUrl || destinationEntryId === null) {
        window.history.replaceState(withHistoryEntry(
          resolvedDestinationIndex,
          resolvedEntryId,
          window.history.state,
        ), '', canonicalRestoredUrl)
      }
      currentHistoryUrlRef.current = canonicalRestoredUrl
      if (resolvedDestinationIndex !== null) {
        rememberHistoryUrl(historyUrlIndicesRef.current, canonicalRestoredUrl, resolvedDestinationIndex)
      }
    }
    window.addEventListener('popstate', restoreFromUrl)
    return () => {
      const compensation = historyCompensationRef.current
      if (compensation) clearCompensationTimeout(compensation)
      window.removeEventListener('beforeunload', preventCompensationUnload)
      historyCompensationRef.current = null
      window.removeEventListener('popstate', restoreFromUrl)
    }
  }, [clearConfirmedActionChange, consumeConfirmedActionChange])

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
    updateState((current) => {
      // A graph/row click opens the floating card; options.inspector false preserves
      // the current inspector only for selection-only flows.
      const inspector = selectedTask !== null
        && (options.inspector === false ? current.inspector : options.inspector ?? true)
      return {
        ...current,
        selectedTask,
        inspector,
        activeAction: inspector ? options.action ?? null : null,
      }
      // Deselection (card close / node toggle-off) is a transient UI state, like closeInspector.
    }, { guardSelection: true, replace: selectedTask === null })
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

  const removeDeletedTasksFromWorkspace = useCallback((taskIds: readonly string[]) => {
    const deletedIds = new Set(taskIds.map((taskId) => taskId.trim()).filter(Boolean))
    if (deletedIds.size === 0) return
    updateState((current) => {
      const selectionDeleted = current.selectedTask !== null && deletedIds.has(current.selectedTask)
      const targetFilterDeleted = current.filter.goalId !== null && deletedIds.has(current.filter.goalId)
      return {
        ...current,
        selectedTask: selectionDeleted ? null : current.selectedTask,
        inspector: selectionDeleted ? false : current.inspector,
        activeAction: selectionDeleted ? null : current.activeAction,
        compareSet: current.compareSet.filter((taskId) => !deletedIds.has(taskId)),
        filter: targetFilterDeleted ? { ...current.filter, goalId: null } : current.filter,
        appliedFilterId: targetFilterDeleted ? null : current.appliedFilterId,
      }
    }, { replace: true })
    if (preferencesRef.current.focusTaskIds.some((taskId) => deletedIds.has(taskId))) {
      commitPreferences((current) => ({
        ...current,
        focusTaskIds: current.focusTaskIds.filter((taskId) => !deletedIds.has(taskId)),
      }))
    }
  }, [commitPreferences, updateState])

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
    consumeConfirmedActionChange,
    markConfirmedActionChange,
    clearConfirmedActionChange,
    setView,
    setSearch,
    setFilter,
    clearFilters,
    selectTask,
    closeInspector,
    setCompareSet,
    toggleCompareTask,
    setTaskFocused,
    removeDeletedTasksFromWorkspace,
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
    consumeConfirmedActionChange,
    markConfirmedActionChange,
    clearConfirmedActionChange,
    setView,
    setSearch,
    setFilter,
    clearFilters,
    selectTask,
    closeInspector,
    setCompareSet,
    toggleCompareTask,
    setTaskFocused,
    removeDeletedTasksFromWorkspace,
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
