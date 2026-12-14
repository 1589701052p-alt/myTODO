import {
  DEFAULT_FILTER_STATE,
  DEFAULT_WORKSPACE_VIEW_STATE,
  WORKSPACE_ACTIONS,
  WORKSPACE_VIEWS,
  normalizeFilterState,
  type WorkspaceAction,
  type WorkspaceView,
  type WorkspaceViewState,
} from './types'

const URL_ORIGIN = 'http://workspace.local'

function defaultState(): WorkspaceViewState {
  return { ...DEFAULT_WORKSPACE_VIEW_STATE, filter: { ...DEFAULT_FILTER_STATE } }
}

function asUrl(input: string | URL): URL {
  return input instanceof URL ? new URL(input) : new URL(input, URL_ORIGIN)
}

function validAction(value: unknown): WorkspaceAction | null {
  return WORKSPACE_ACTIONS.includes(value as WorkspaceAction) ? value as WorkspaceAction : null
}

const LEGACY_VIEW_ALIASES: Record<string, WorkspaceView> = {
  execution: 'workspace',
  board: 'workspace',
  map: 'workspace',
}

function validView(value: unknown): WorkspaceView {
  const candidate = typeof value === 'string' ? LEGACY_VIEW_ALIASES[value] ?? value : value
  return WORKSPACE_VIEWS.includes(candidate as WorkspaceView)
    ? candidate as WorkspaceView
    : DEFAULT_WORKSPACE_VIEW_STATE.view
}

export function parseWorkspaceUrl(input: string | URL): WorkspaceViewState {
  let url: URL
  try {
    url = asUrl(input)
  } catch {
    return defaultState()
  }

  const params = url.searchParams
  const evidenceValue = params.get('evidence')
  const parsedEvidence = evidenceValue === null ? null : Number(evidenceValue)
  const selectedTask = params.get('selected')?.trim() || null
  const activeAction = selectedTask ? validAction(params.get('action')) : null

  return {
    view: validView(params.get('view')),
    search: params.get('q')?.trim() ?? '',
    filter: normalizeFilterState({
      goalId: params.get('goal'),
      deadline: params.get('deadline'),
      evidenceOlderThanDays: parsedEvidence,
      missingNextAction: params.get('missingNext') === '1',
      hasMergeRequest: params.get('mr') === '1',
      waitingOverdue: params.get('waitingOverdue') === '1',
      // Absent and ?completed=1 both include; ?completed=0 is the explicit hide flag.
      includeCompleted: params.get('completed') !== '0',
      templateId: params.get('workflow'),
    }),
    selectedTask,
    inspector: selectedTask !== null && (activeAction !== null || params.get('inspector') === '1'),
    activeAction,
    appliedFilterId: params.get('saved')?.trim() || null,
  }
}

export function serializeWorkspaceUrl(
  state: WorkspaceViewState,
  base: string | URL = '/',
): string {
  const url = asUrl(base)
  const wasAbsolute = base instanceof URL || /^[a-z][a-z\d+.-]*:/i.test(base)
  const selectedTask = typeof state.selectedTask === 'string' ? state.selectedTask.trim() || null : null
  const activeAction = selectedTask ? validAction(state.activeAction) : null
  const filter = normalizeFilterState(state.filter)
  const params = new URLSearchParams()
  const view = validView(state.view)
  const search = typeof state.search === 'string' ? state.search.trim() : ''

  if (view !== DEFAULT_WORKSPACE_VIEW_STATE.view) params.set('view', view)
  if (search) params.set('q', search)
  if (filter.goalId) params.set('goal', filter.goalId)
  if (filter.deadline !== 'all') params.set('deadline', filter.deadline)
  if (filter.evidenceOlderThanDays !== null) params.set('evidence', String(filter.evidenceOlderThanDays))
  if (filter.templateId !== 'all') params.set('workflow', filter.templateId)
  if (filter.missingNextAction) params.set('missingNext', '1')
  if (filter.hasMergeRequest) params.set('mr', '1')
  if (filter.waitingOverdue) params.set('waitingOverdue', '1')
  if (!filter.includeCompleted) params.set('completed', '0')
  if (selectedTask) params.set('selected', selectedTask)
  if (selectedTask && (state.inspector === true || activeAction !== null)) params.set('inspector', '1')
  if (activeAction) params.set('action', activeAction)
  if (typeof state.appliedFilterId === 'string' && state.appliedFilterId.trim()) {
    params.set('saved', state.appliedFilterId.trim())
  }

  url.search = params.toString()
  return wasAbsolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`
}
