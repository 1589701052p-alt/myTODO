import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FILTER_STATE,
  DEFAULT_WORKSPACE_VIEW_STATE,
  normalizeFilterState,
  WORKSPACE_VIEWS,
  type WorkspaceViewState,
} from '../src/web/workspace/types'
import {
  parseWorkspaceUrl,
  serializeWorkspaceUrl,
} from '../src/web/workspace/url-state'
import { WORKSPACE_SCROLL_STORAGE_KEY, loadScrollMemory } from '../src/web/workspace/scroll-memory'

const fullFilter = {
  goalId: 'goal-1',
  deadline: 'this-week' as const,
  evidenceOlderThanDays: 3,
  waitingOverdue: true,
  includeCompleted: true,
  templateId: 'simple' as const,
}

describe('removed filter flags', () => {
  it('drops the removed filter flags from the URL', () => {
    const parsed = parseWorkspaceUrl('/?view=workspace&missingNext=1&mr=1')
    expect(parsed.filter).not.toHaveProperty('missingNextAction')
    expect(parsed.filter).not.toHaveProperty('hasMergeRequest')
    expect(serializeWorkspaceUrl({ ...DEFAULT_WORKSPACE_VIEW_STATE, filter: { ...DEFAULT_FILTER_STATE } }))
      .not.toMatch(/missingNext|mr=/)
  })
})

describe('workspace URL state', () => {
  it('round-trips the complete work scene without losing any context', () => {
    const state: WorkspaceViewState = {
      view: 'gantt',
      search: 'MR-42 等待',
      filter: fullFilter,
      selectedTask: 'task-2',
      inspector: true,
      activeAction: 'evidence',
      appliedFilterId: 'saved-1',
    }

    const serialized = serializeWorkspaceUrl(state, '/workbench?focus=secret#timeline')

    expect(parseWorkspaceUrl(serialized)).toEqual(state)
    expect(serialized).toMatch(/^\/workbench\?/)
    expect(serialized).toContain('q=MR-42+%E7%AD%89%E5%BE%85')
    expect(serialized).toContain('action=evidence')
    expect(serialized).toContain('workflow=simple')
    expect(serialized).not.toContain('focus')
    expect(serialized.endsWith('#timeline')).toBe(true)
  })

  it('validates workflow filter values and ignores invalid URL values', () => {
    expect(normalizeFilterState({ templateId: 'bogus' })).toMatchObject({ templateId: 'all' })
    expect(normalizeFilterState({ templateId: 'development' })).toMatchObject({ templateId: 'development' })
    expect(normalizeFilterState({ templateId: 'simple' })).toMatchObject({ templateId: 'simple' })
    expect(parseWorkspaceUrl('/?workflow=bogus').filter).toMatchObject({ templateId: 'all' })
    expect(serializeWorkspaceUrl(DEFAULT_WORKSPACE_VIEW_STATE)).not.toContain('workflow=')
  })

  it('converges to workspace/gantt/daily/history/archive and maps legacy view URLs without losing the scene', () => {
    expect(WORKSPACE_VIEWS).toEqual(['workspace', 'gantt', 'daily', 'history', 'archive'])
    expect(DEFAULT_WORKSPACE_VIEW_STATE.view).toBe('workspace')
    expect(serializeWorkspaceUrl(DEFAULT_WORKSPACE_VIEW_STATE)).not.toContain('view=')
    for (const legacyView of ['execution', 'board', 'map']) {
      const restored = parseWorkspaceUrl(
        `/?view=${legacyView}&q=MR-42&goal=goal-1&workflow=simple&selected=task-2&inspector=1&action=evidence`,
      )
      expect(restored).toMatchObject({
        view: 'workspace',
        search: 'MR-42',
        filter: { goalId: 'goal-1', templateId: 'simple' },
        selectedTask: 'task-2',
        inspector: true,
        activeAction: 'evidence',
      })
    }
    expect(parseWorkspaceUrl('/?view=gantt').view).toBe('gantt')
    expect(parseWorkspaceUrl('/?view=history').view).toBe('history')
    expect(parseWorkspaceUrl('/?view=daily').view).toBe('daily')
    expect(parseWorkspaceUrl('/?view=archive').view).toBe('archive')
    const dailyState: WorkspaceViewState = { ...DEFAULT_WORKSPACE_VIEW_STATE, view: 'daily' }
    expect(parseWorkspaceUrl(serializeWorkspaceUrl(dailyState))).toEqual(dailyState)
    expect(serializeWorkspaceUrl(dailyState)).toContain('view=daily')
    const archiveState: WorkspaceViewState = { ...DEFAULT_WORKSPACE_VIEW_STATE, view: 'archive' }
    expect(parseWorkspaceUrl(serializeWorkspaceUrl(archiveState))).toEqual(archiveState)
    expect(serializeWorkspaceUrl(archiveState)).toContain('view=archive')
  })

  it('loads scroll scenes only for converged view keys', () => {
    const values = new Map<string, string>()
    const storage: Storage = {
      get length() { return values.size },
      clear() { values.clear() },
      getItem(key) { return values.get(key) ?? null },
      key(index) { return [...values.keys()][index] ?? null },
      removeItem(key) { values.delete(key) },
      setItem(key, value) { values.set(key, value) },
    }
    const scene = (top: number) => ({ window: { top, left: top }, scrollers: {} })
    storage.setItem(WORKSPACE_SCROLL_STORAGE_KEY, JSON.stringify({
      version: 1,
      views: {
        execution: scene(10),
        board: scene(20),
        map: scene(30),
        workspace: scene(40),
        gantt: scene(50),
        daily: scene(45),
        history: scene(60),
      },
    }))

    const memory = loadScrollMemory(storage)
    expect(Object.keys(memory.views).sort()).toEqual(['daily', 'gantt', 'history', 'workspace'])
    expect(memory.views.workspace?.window.top).toBe(40)
    expect(memory.views.daily?.window.top).toBe(45)
  })

  it.each(['progress', 'evidence', 'details'] as const)(
    'round-trips the %s quick action and opens its inspector',
    (activeAction) => {
      const state: WorkspaceViewState = {
        ...DEFAULT_WORKSPACE_VIEW_STATE,
        selectedTask: 'task-1',
        activeAction,
      }

      const restored = parseWorkspaceUrl(serializeWorkspaceUrl(state))

      expect(restored.activeAction).toBe(activeAction)
      expect(restored.inspector).toBe(true)
      expect(restored.selectedTask).toBe('task-1')
    },
  )

  it('recovers defaults from unknown and malformed values', () => {
    const restored = parseWorkspaceUrl(
      '/?view=unknown&q=ok&goal=&deadline=eventually&evidence=-2&missingNext=maybe&mr=yes&waitingOverdue=1&completed=0&inspector=1&action=destroy',
    )

    expect(restored).toEqual({
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      search: 'ok',
      filter: {
        ...DEFAULT_WORKSPACE_VIEW_STATE.filter,
        waitingOverdue: true,
        includeCompleted: false,
      },
    })
    // MIGRATED (Task 3): ?completed=1 is a legacy include URL and malformed
    // values converge to the include default; ?completed=0 is the sole hide flag.
    expect(parseWorkspaceUrl('/?completed=0&selected=task-1').filter.includeCompleted).toBe(false)
    expect(parseWorkspaceUrl('/?completed=1').filter.includeCompleted).toBe(true)
    expect(parseWorkspaceUrl('/?completed=bogus').filter.includeCompleted).toBe(true)
    expect(parseWorkspaceUrl('/').filter.includeCompleted).toBe(true)
    expect(serializeWorkspaceUrl({ ...DEFAULT_WORKSPACE_VIEW_STATE,
      filter: { ...DEFAULT_FILTER_STATE, includeCompleted: false } })).toContain('completed=0')
  })

  it('ignores the removed comparison URL parameters', () => {
    const restored = parseWorkspaceUrl('/?compare=task-1&compare=task-2&selected=task-1')

    expect(restored).toEqual({ ...DEFAULT_WORKSPACE_VIEW_STATE, selectedTask: 'task-1' })
    expect(serializeWorkspaceUrl(restored)).not.toContain('compare')
  })

  it('drops an inspector and action that have no selected task', () => {
    const restored = parseWorkspaceUrl('/?inspector=1&action=progress')

    expect(restored.selectedTask).toBeNull()
    expect(restored.inspector).toBe(false)
    expect(restored.activeAction).toBeNull()
  })

  it('does not read or leak focus IDs through workspace URLs', () => {
    const stateWithFocus = {
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      selectedTask: 'task-1',
      focusTaskIds: ['private-focus-1', 'private-focus-2'],
    }

    const restored = parseWorkspaceUrl('/?selected=task-1&focus=private-focus-1&focusIds=private-focus-2')
    const serialized = serializeWorkspaceUrl(stateWithFocus, '/?focus=private-focus-3')

    expect(restored).toEqual({
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      selectedTask: 'task-1',
    })
    expect(serialized).not.toContain('private-focus')
    expect(serialized).not.toContain('focusTaskIds')
  })

  it('is idempotent after malformed URL recovery to prevent provider update loops', () => {
    const once = serializeWorkspaceUrl(
      parseWorkspaceUrl('/?view=nope&selected=task-1&action=progress&deadline=nope&evidence=NaN'),
      '/?view=old&focus=secret',
    )
    const twice = serializeWorkspaceUrl(parseWorkspaceUrl(once), once)

    expect(twice).toBe(once)
    expect(parseWorkspaceUrl(once).activeAction).toBe('progress')
  })
})
