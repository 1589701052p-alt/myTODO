import type { WorkflowId } from '../../shared/model'

export const WORKSPACE_VIEWS = ['execution', 'board', 'map', 'gantt', 'history', 'workspace'] as const
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number]

export const WORKSPACE_ACTIONS = ['progress', 'evidence', 'waiting', 'details', 'stage', 'complete'] as const
export type WorkspaceAction = (typeof WORKSPACE_ACTIONS)[number]

export const DEADLINE_FILTERS = ['all', 'overdue', 'today', 'this-week'] as const
export type DeadlineFilter = (typeof DEADLINE_FILTERS)[number]

export interface FilterState {
  goalId: string | null
  deadline: DeadlineFilter
  evidenceOlderThanDays: number | null
  missingNextAction: boolean
  hasMergeRequest: boolean
  waitingOverdue: boolean
  includeCompleted: boolean
  templateId: 'all' | WorkflowId
}

export interface WorkspaceViewState {
  view: WorkspaceView
  search: string
  filter: FilterState
  selectedTask: string | null
  compareSet: string[]
  inspector: boolean
  activeAction: WorkspaceAction | null
  appliedFilterId: string | null
}

export interface SavedFilter {
  id: string
  name: string
  search: string
  filter: FilterState
  builtIn: boolean
}

export interface WorkspacePreferences {
  version: 1
  focusTaskIds: string[]
  savedFilters: SavedFilter[]
}

export const DEFAULT_FILTER_STATE: FilterState = Object.freeze({
  goalId: null,
  deadline: 'all',
  evidenceOlderThanDays: null,
  missingNextAction: false,
  hasMergeRequest: false,
  waitingOverdue: false,
  includeCompleted: false,
  templateId: 'all',
})

export const DEFAULT_WORKSPACE_VIEW_STATE: WorkspaceViewState = Object.freeze({
  view: 'execution',
  search: '',
  filter: DEFAULT_FILTER_STATE,
  selectedTask: null,
  compareSet: [],
  inspector: false,
  activeAction: null,
  appliedFilterId: null,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validTemplateId(value: unknown): 'all' | WorkflowId {
  return value === 'development' || value === 'simple' ? value : 'all'
}

export function normalizeFilterState(value: unknown): FilterState {
  const input = isRecord(value) ? value : {}
  const evidenceAge = input.evidenceOlderThanDays

  return {
    goalId: typeof input.goalId === 'string' && input.goalId.trim() ? input.goalId.trim() : null,
    deadline: DEADLINE_FILTERS.includes(input.deadline as DeadlineFilter)
      ? input.deadline as DeadlineFilter
      : 'all',
    evidenceOlderThanDays: typeof evidenceAge === 'number' && Number.isFinite(evidenceAge) && evidenceAge > 0
      ? evidenceAge
      : null,
    missingNextAction: input.missingNextAction === true,
    hasMergeRequest: input.hasMergeRequest === true,
    waitingOverdue: input.waitingOverdue === true,
    includeCompleted: input.includeCompleted === true,
    templateId: validTemplateId(input.templateId),
  }
}
