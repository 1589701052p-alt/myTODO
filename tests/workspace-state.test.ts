import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKSPACE_VIEW_STATE,
  normalizeFilterState,
  type WorkspaceViewState,
} from '../src/web/workspace/types'
import {
  parseWorkspaceUrl,
  serializeWorkspaceUrl,
} from '../src/web/workspace/url-state'

const fullFilter = {
  goalId: 'goal-1',
  deadline: 'this-week' as const,
  evidenceOlderThanDays: 3,
  missingNextAction: true,
  hasMergeRequest: true,
  waitingOverdue: true,
  includeCompleted: true,
  templateId: 'simple' as const,
}

describe('workspace URL state', () => {
  it('round-trips the complete work scene without losing any context', () => {
    const state: WorkspaceViewState = {
      view: 'gantt',
      search: 'MR-42 等待',
      filter: fullFilter,
      selectedTask: 'task-2',
      compareSet: ['task-1', 'task-2', 'task-3'],
      inspector: true,
      activeAction: 'evidence',
      appliedFilterId: 'saved-1',
    }

    const serialized = serializeWorkspaceUrl(state, '/workbench?focus=secret#timeline')

    expect(parseWorkspaceUrl(serialized)).toEqual(state)
    expect(serialized).toMatch(/^\/workbench\?/)
    expect(serialized).toContain('q=MR-42+%E7%AD%89%E5%BE%85')
    expect(serialized).toContain('compare=task-1')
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

  it.each(['progress', 'evidence', 'waiting', 'details'] as const)(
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
      '/?view=unknown&q=ok&goal=&deadline=eventually&evidence=-2&missingNext=maybe&mr=yes&waitingOverdue=1&completed=1&inspector=1&action=destroy',
    )

    expect(restored).toEqual({
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      search: 'ok',
      filter: {
        ...DEFAULT_WORKSPACE_VIEW_STATE.filter,
        waitingOverdue: true,
        includeCompleted: true,
      },
    })
  })

  it('recovers comparison state deterministically to between two and four unique tasks', () => {
    expect(parseWorkspaceUrl('/?compare=only-one').compareSet).toEqual([])
    expect(
      parseWorkspaceUrl(
        '/?compare=task-3&compare=task-1&compare=task-3&compare=task-2&compare=task-5&compare=task-4',
      ).compareSet,
    ).toEqual(['task-3', 'task-1', 'task-2', 'task-5'])
    expect(
      parseWorkspaceUrl(serializeWorkspaceUrl({
        ...DEFAULT_WORKSPACE_VIEW_STATE,
        compareSet: ['task-1', 'task-1', 'task-2', 'task-3', 'task-4', 'task-5'],
      })).compareSet,
    ).toEqual(['task-1', 'task-2', 'task-3', 'task-4'])
  })

  it('drops an inspector and action that have no selected task', () => {
    const restored = parseWorkspaceUrl('/?inspector=1&action=progress&compare=task-1&compare=task-2')

    expect(restored.selectedTask).toBeNull()
    expect(restored.inspector).toBe(false)
    expect(restored.activeAction).toBeNull()
    expect(restored.compareSet).toEqual(['task-1', 'task-2'])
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
      parseWorkspaceUrl('/?view=nope&compare=one&selected=task-1&action=progress&deadline=nope&evidence=NaN'),
      '/?view=old&focus=secret',
    )
    const twice = serializeWorkspaceUrl(parseWorkspaceUrl(once), once)

    expect(twice).toBe(once)
    expect(parseWorkspaceUrl(once).activeAction).toBe('progress')
  })
})
