import { describe, expect, it } from 'vitest'
import { BUILT_IN_FILTERS } from '../src/web/workspace/built-in-filters'
import {
  applySavedFilter,
  createDefaultPreferences,
  deleteSavedFilter,
  getAppliedFilterLabel,
  loadPreferences,
  renameSavedFilter,
  saveCurrentFilter,
  savePreferences,
  setCollapsedTaskIds,
  setTaskCollapsed,
  setTaskFocused,
  updateSavedFilter,
  WORKSPACE_PREFERENCES_STORAGE_KEY,
} from '../src/web/workspace/preferences'
import {
  DEFAULT_FILTER_STATE,
  DEFAULT_WORKSPACE_VIEW_STATE,
  type FilterState,
  type WorkspacePreferences,
} from '../src/web/workspace/types'

class MemoryStorage implements Storage {
  private values = new Map<string, string>()

  get length(): number {
    return this.values.size
  }

  clear(): void {
    this.values.clear()
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

const customFilter: FilterState = {
  ...DEFAULT_FILTER_STATE,
  deadline: 'today',
  evidenceOlderThanDays: 7,
  missingNextAction: true,
}

describe('workspace preferences', () => {
  it('provides all built-in presets without persisting duplicate built-in entries', () => {
    const storage = new MemoryStorage()
    const preferences = createDefaultPreferences()

    expect(preferences.savedFilters.map((filter) => filter.name)).toEqual([
      '未合入 MR',
      '本周截止',
      '等待超期',
      '进展超过 3 天',
      '缺下一行动',
    ])
    expect(BUILT_IN_FILTERS.every((filter) => filter.builtIn)).toBe(true)
    expect(savePreferences(preferences, storage)).toBe(true)

    const stored = JSON.parse(storage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY) ?? '{}') as {
      version: number
      savedFilters: unknown[]
    }
    expect(stored.version).toBe(1)
    expect(stored.savedFilters).toEqual([])
  })

  it('persists a deduplicated focus set across a simulated browser restart', () => {
    const storage = new MemoryStorage()
    const focused = setTaskFocused(
      setTaskFocused(createDefaultPreferences(), ' task-1 ', true),
      'task-2',
      true,
    )
    const focusedAgain = setTaskFocused(focused, 'task-1', true)

    savePreferences(focusedAgain, storage)
    const afterRestart = loadPreferences(storage)
    const afterUnfocus = setTaskFocused(afterRestart, 'task-1', false)

    expect(afterRestart.focusTaskIds).toEqual(['task-1', 'task-2'])
    expect(afterUnfocus.focusTaskIds).toEqual(['task-2'])
    expect(focusedAgain.focusTaskIds).toEqual(['task-1', 'task-2'])
  })

  it.each([
    ['invalid JSON', '{not-json'],
    ['an unsupported version', JSON.stringify({ version: 99, focusTaskIds: ['task-1'], savedFilters: [] })],
    ['a non-object payload', JSON.stringify(['task-1'])],
  ])('recovers built-ins and an empty focus set from %s', (_case, storedValue) => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, storedValue)

    const restored = loadPreferences(storage)

    expect(restored.focusTaskIds).toEqual([])
    expect(restored.savedFilters.map((filter) => filter.id)).toEqual(
      BUILT_IN_FILTERS.map((filter) => filter.id),
    )
  })

  it('sanitizes malformed storage and never restores task or audit payloads', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1,
      focusTaskIds: [' task-1 ', 'task-1', '', 42, 'task-2'],
      taskData: [{ id: 'secret-task', title: '不应恢复' }],
      audit: [{ operation: 'secret-operation' }],
      savedFilters: [
        {
          id: 'custom-1',
          name: ' 我的筛选 ',
          search: 'MR-1',
          filter: { ...customFilter, deadline: 'invalid', evidenceOlderThanDays: -5 },
          taskData: { title: '不应恢复' },
        },
        { id: 'custom-1', name: '重复 ID', search: '', filter: DEFAULT_FILTER_STATE },
        { id: BUILT_IN_FILTERS[0].id, name: '覆盖内置', search: '', filter: DEFAULT_FILTER_STATE },
        { id: '', name: '无效 ID', search: '', filter: DEFAULT_FILTER_STATE },
      ],
    }))

    const restored = loadPreferences(storage)

    expect(restored.focusTaskIds).toEqual(['task-1', 'task-2'])
    expect(restored.savedFilters).toHaveLength(BUILT_IN_FILTERS.length + 1)
    expect(restored.savedFilters.at(-1)).toEqual({
      id: 'custom-1',
      name: '我的筛选',
      search: 'MR-1',
      filter: { ...customFilter, deadline: 'all', evidenceOlderThanDays: null },
      builtIn: false,
    })
    expect(JSON.stringify(restored)).not.toContain('secret-task')
    expect(JSON.stringify(restored)).not.toContain('secret-operation')
    expect(JSON.stringify(restored)).not.toContain('不应恢复')
  })

  it('creates, renames, explicitly updates, deletes and reloads custom filters', () => {
    const storage = new MemoryStorage()
    const initial = createDefaultPreferences()
    const created = saveCurrentFilter(initial, {
      id: 'custom-1',
      name: '今天的 MR',
      search: 'MR-42',
      filter: customFilter,
    })

    savePreferences(created, storage)
    const restarted = loadPreferences(storage)
    const renamed = renameSavedFilter(restarted, 'custom-1', ' 今日跟进 ')
    const editedUrlState = {
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      search: '本地新条件',
      filter: { ...customFilter, missingNextAction: false },
    }
    expect(renamed.savedFilters.find((filter) => filter.id === 'custom-1')?.search).toBe('MR-42')

    const updated = updateSavedFilter(renamed, 'custom-1', {
      search: editedUrlState.search,
      filter: editedUrlState.filter,
    })
    const deleted = deleteSavedFilter(updated, 'custom-1')

    expect(created).not.toBe(initial)
    expect(initial.savedFilters).toHaveLength(BUILT_IN_FILTERS.length)
    expect(restarted.savedFilters.at(-1)).toMatchObject({ id: 'custom-1', name: '今天的 MR' })
    expect(renamed.savedFilters.at(-1)?.name).toBe('今日跟进')
    expect(updated.savedFilters.at(-1)).toMatchObject({
      search: '本地新条件',
      filter: { ...customFilter, missingNextAction: false },
    })
    expect(deleted.savedFilters).toHaveLength(BUILT_IN_FILTERS.length)
  })

  it('applies a saved filter to URL state only and preserves deleted conditions as unsaved', () => {
    const initial = createDefaultPreferences()
    const withCustom = saveCurrentFilter(initial, {
      id: 'custom-1',
      name: '当前现场',
      search: 'MR-42',
      filter: customFilter,
    })
    const saved = withCustom.savedFilters.find((filter) => filter.id === 'custom-1')!
    const current = {
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      view: 'workspace' as const,
      selectedTask: 'task-9',
      inspector: true,
      activeAction: 'details' as const,
    }

    const applied = applySavedFilter(current, saved)
    const edited = { ...applied, search: '临时搜索' }
    const preferencesAfterDelete = deleteSavedFilter(withCustom, 'custom-1')

    expect(applied).toEqual({
      ...current,
      search: 'MR-42',
      filter: customFilter,
      appliedFilterId: 'custom-1',
    })
    expect(applied).not.toBe(current)
    expect(current.search).toBe('')
    expect(withCustom.savedFilters.find((filter) => filter.id === 'custom-1')?.search).toBe('MR-42')
    expect(getAppliedFilterLabel(edited, withCustom)).toBe('当前现场')
    expect(getAppliedFilterLabel(edited, preferencesAfterDelete)).toBe('未保存筛选')
    expect(edited.search).toBe('临时搜索')
    expect(edited.filter).toEqual(customFilter)
    expect(edited.appliedFilterId).toBe('custom-1')
  })

  it('rejects invalid custom-filter edits without mutating preferences or built-ins', () => {
    const initial = createDefaultPreferences()
    const builtInId = BUILT_IN_FILTERS[0].id

    expect(() => saveCurrentFilter(initial, { id: '', name: '无效', search: '', filter: customFilter })).toThrow()
    expect(() => saveCurrentFilter(initial, { id: 'custom', name: ' ', search: '', filter: customFilter })).toThrow()
    expect(() => saveCurrentFilter(initial, { id: builtInId, name: '覆盖', search: '', filter: customFilter })).toThrow()
    expect(() => renameSavedFilter(initial, builtInId, '重命名内置')).toThrow()
    expect(() => updateSavedFilter(initial, builtInId, { search: '', filter: customFilter })).toThrow()
    expect(() => deleteSavedFilter(initial, builtInId)).toThrow()
    expect(() => renameSavedFilter(initial, 'missing', '不存在')).toThrow()
    expect(initial).toEqual(createDefaultPreferences())
  })

  it('serializes only the versioned preference schema when runtime objects contain extra fields', () => {
    const storage = new MemoryStorage()
    const contaminated = {
      ...createDefaultPreferences(),
      focusTaskIds: ['task-1'],
      tasks: [{ id: 'task-1', title: 'domain data' }],
      audit: ['domain audit'],
      undo: ['domain undo'],
      ai: { writable: true },
    } as WorkspacePreferences

    savePreferences(contaminated, storage)

    const raw = storage.getItem(WORKSPACE_PREFERENCES_STORAGE_KEY) ?? ''
    expect(raw).not.toContain('domain data')
    expect(raw).not.toContain('domain audit')
    expect(raw).not.toContain('domain undo')
    expect(raw).not.toContain('writable')
    expect(loadPreferences(storage).focusTaskIds).toEqual(['task-1'])
  })

  it('remembers collapsed parents across a simulated browser restart', () => {
    const storage = new MemoryStorage()
    const collapsed = setTaskCollapsed(
      setTaskCollapsed(createDefaultPreferences(), ' goal ', true),
      'sub',
      true,
    )
    const oneOpen = setTaskCollapsed(collapsed, 'goal', false)

    savePreferences(oneOpen, storage)
    const afterRestart = loadPreferences(storage)
    const reopened = setTaskCollapsed(afterRestart, 'sub', false)

    expect(afterRestart.collapsedTaskIds).toEqual(['sub'])
    expect(reopened.collapsedTaskIds).toEqual([])
    expect(collapsed.collapsedTaskIds).toEqual(['goal', 'sub'])
  })

  it('treats stored preferences without collapsed ids as all expanded', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1, focusTaskIds: ['task-1'], savedFilters: [],
    }))

    expect(loadPreferences(storage).collapsedTaskIds).toEqual([])
  })

  it('sanitizes malformed collapsed ids', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1, focusTaskIds: [], savedFilters: [], collapsedTaskIds: [' a ', 'a', '', 42, 'b'],
    }))

    expect(loadPreferences(storage).collapsedTaskIds).toEqual(['a', 'b'])
  })

  it('keeps collapsed ids through saved-filter edits', () => {
    const initial = setTaskCollapsed(createDefaultPreferences(), 'goal', true)
    const created = saveCurrentFilter(initial, {
      id: 'custom-1',
      name: '今天的 MR',
      search: 'MR-42',
      filter: customFilter,
    })
    const renamed = renameSavedFilter(created, 'custom-1', ' 今日跟进 ')
    const updated = updateSavedFilter(renamed, 'custom-1', { search: '', filter: DEFAULT_FILTER_STATE })
    const deleted = deleteSavedFilter(updated, 'custom-1')

    for (const preferences of [created, renamed, updated, deleted]) {
      expect(preferences.collapsedTaskIds).toEqual(['goal'])
    }
  })

  it('setCollapsedTaskIds replaces the whole set', () => {
    const initial = setTaskCollapsed(createDefaultPreferences(), 'goal', true)

    expect(setCollapsedTaskIds(initial, ['x', 'x', ' y ']).collapsedTaskIds).toEqual(['x', 'y'])
    expect(setCollapsedTaskIds(initial, []).collapsedTaskIds).toEqual([])
    expect(initial.collapsedTaskIds).toEqual(['goal'])
  })
})
