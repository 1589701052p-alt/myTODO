import { BUILT_IN_FILTERS } from './built-in-filters'
import {
  normalizeFilterState,
  type FilterState,
  type SavedFilter,
  type WorkspacePreferences,
  type WorkspaceViewState,
} from './types'

export const WORKSPACE_PREFERENCES_STORAGE_KEY = 'local-workbench.workspace-preferences.v1'
export const UNSAVED_FILTER_LABEL = '未保存筛选'

export interface SavedFilterDraft {
  id: string
  name: string
  search: string
  filter: FilterState
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneSavedFilter(filter: SavedFilter): SavedFilter {
  return { ...filter, filter: { ...filter.filter } }
}

function cloneBuiltIns(): SavedFilter[] {
  return BUILT_IN_FILTERS.map(cloneSavedFilter)
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

function normalizeCustomFilters(value: unknown): SavedFilter[] {
  if (!Array.isArray(value)) return []
  const result: SavedFilter[] = []
  const ids = new Set(BUILT_IN_FILTERS.map((filter) => filter.id))

  for (const entry of value) {
    if (!isRecord(entry) || entry.builtIn === true) continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!id || !name || ids.has(id)) continue
    ids.add(id)
    result.push({
      id,
      name,
      search: typeof entry.search === 'string' ? entry.search.trim() : '',
      filter: normalizeFilterState(entry.filter),
      builtIn: false,
    })
  }
  return result
}

function customFiltersFrom(preferences: WorkspacePreferences): SavedFilter[] {
  return normalizeCustomFilters(preferences.savedFilters.map((filter) => ({
    id: filter.id,
    name: filter.name,
    search: filter.search,
    filter: filter.filter,
    builtIn: filter.builtIn,
  })))
}

function withSavedFilters(preferences: WorkspacePreferences, savedFilters: SavedFilter[]): WorkspacePreferences {
  return {
    version: 1,
    focusTaskIds: [...preferences.focusTaskIds],
    collapsedTaskIds: [...preferences.collapsedTaskIds],
    savedFilters,
  }
}

function requireCustomFilter(preferences: WorkspacePreferences, id: string): SavedFilter {
  const filter = preferences.savedFilters.find((candidate) => candidate.id === id)
  if (!filter || filter.builtIn) throw new Error('只能修改已存在的自定义筛选')
  return filter
}

function validatedDraft(draft: SavedFilterDraft): SavedFilter {
  const id = typeof draft.id === 'string' ? draft.id.trim() : ''
  const name = typeof draft.name === 'string' ? draft.name.trim() : ''
  if (!id || !name) throw new Error('筛选 ID 和名称不能为空')
  return {
    id,
    name,
    search: typeof draft.search === 'string' ? draft.search.trim() : '',
    filter: normalizeFilterState(draft.filter),
    builtIn: false,
  }
}

export function createDefaultPreferences(): WorkspacePreferences {
  return { version: 1, focusTaskIds: [], collapsedTaskIds: [], savedFilters: cloneBuiltIns() }
}

export function loadPreferences(storage: Storage | null = defaultStorage()): WorkspacePreferences {
  if (!storage) return createDefaultPreferences()
  try {
    const raw = storage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY)
    if (!raw) return createDefaultPreferences()
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || parsed.version !== 1) return createDefaultPreferences()
    return {
      version: 1,
      focusTaskIds: normalizeIdList(parsed.focusTaskIds),
      collapsedTaskIds: normalizeIdList(parsed.collapsedTaskIds),
      savedFilters: [...cloneBuiltIns(), ...normalizeCustomFilters(parsed.savedFilters)],
    }
  } catch {
    return createDefaultPreferences()
  }
}

export function savePreferences(
  preferences: WorkspacePreferences,
  storage: Storage | null = defaultStorage(),
): boolean {
  if (!storage) return false
  const payload = {
    version: 1,
    focusTaskIds: normalizeIdList(preferences.focusTaskIds),
    collapsedTaskIds: normalizeIdList(preferences.collapsedTaskIds),
    savedFilters: customFiltersFrom(preferences),
  }
  try {
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export function setTaskFocused(
  preferences: WorkspacePreferences,
  taskId: string,
  focused: boolean,
): WorkspacePreferences {
  const id = taskId.trim()
  const current = normalizeIdList(preferences.focusTaskIds)
  const focusTaskIds = focused
    ? current.includes(id) || !id ? current : [...current, id]
    : current.filter((candidate) => candidate !== id)
  return { ...preferences, version: 1, focusTaskIds }
}

/** Collapse or expand one parent's list rows; the other parents keep their state. */
export function setTaskCollapsed(
  preferences: WorkspacePreferences,
  taskId: string,
  collapsed: boolean,
): WorkspacePreferences {
  const id = taskId.trim()
  const current = normalizeIdList(preferences.collapsedTaskIds)
  const collapsedTaskIds = collapsed
    ? current.includes(id) || !id ? current : [...current, id]
    : current.filter((candidate) => candidate !== id)
  return { ...preferences, version: 1, collapsedTaskIds }
}

/** Replace the whole collapsed set (全部折叠 / 全部展开 / 定位时展开上级). */
export function setCollapsedTaskIds(
  preferences: WorkspacePreferences,
  taskIds: readonly string[],
): WorkspacePreferences {
  return { ...preferences, version: 1, collapsedTaskIds: normalizeIdList([...taskIds]) }
}

export function saveCurrentFilter(
  preferences: WorkspacePreferences,
  draft: SavedFilterDraft,
): WorkspacePreferences {
  const savedFilter = validatedDraft(draft)
  if (preferences.savedFilters.some((filter) => filter.id === savedFilter.id)) {
    throw new Error('筛选 ID 已存在')
  }
  return withSavedFilters(preferences, [...preferences.savedFilters.map(cloneSavedFilter), savedFilter])
}

export function renameSavedFilter(
  preferences: WorkspacePreferences,
  id: string,
  name: string,
): WorkspacePreferences {
  const savedFilter = requireCustomFilter(preferences, id)
  const trimmedName = name.trim()
  if (!trimmedName) throw new Error('筛选名称不能为空')
  return withSavedFilters(preferences, preferences.savedFilters.map((filter) => (
    filter.id === savedFilter.id ? { ...filter, name: trimmedName, filter: { ...filter.filter } } : cloneSavedFilter(filter)
  )))
}

export function updateSavedFilter(
  preferences: WorkspacePreferences,
  id: string,
  current: { search: string; filter: FilterState },
): WorkspacePreferences {
  const savedFilter = requireCustomFilter(preferences, id)
  return withSavedFilters(preferences, preferences.savedFilters.map((filter) => (
    filter.id === savedFilter.id
      ? {
          ...filter,
          search: current.search.trim(),
          filter: normalizeFilterState(current.filter),
        }
      : cloneSavedFilter(filter)
  )))
}

export function deleteSavedFilter(
  preferences: WorkspacePreferences,
  id: string,
): WorkspacePreferences {
  const savedFilter = requireCustomFilter(preferences, id)
  return withSavedFilters(
    preferences,
    preferences.savedFilters.filter((filter) => filter.id !== savedFilter.id).map(cloneSavedFilter),
  )
}

export function applySavedFilter(
  state: WorkspaceViewState,
  savedFilter: SavedFilter,
): WorkspaceViewState {
  return {
    ...state,
    search: savedFilter.search.trim(),
    filter: normalizeFilterState(savedFilter.filter),
    appliedFilterId: savedFilter.id,
  }
}

export function getAppliedFilterLabel(
  state: WorkspaceViewState,
  preferences: WorkspacePreferences,
): string {
  if (!state.appliedFilterId) return UNSAVED_FILTER_LABEL
  return preferences.savedFilters.find((filter) => filter.id === state.appliedFilterId)?.name
    ?? UNSAVED_FILTER_LABEL
}
