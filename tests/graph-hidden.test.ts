import { describe, expect, it } from 'vitest'
import type { Task } from '../src/shared/model'
import {
  GRAPH_HIDDEN_STORAGE_KEY,
  loadGraphHidden,
  saveGraphHidden,
} from '../src/web/components/board/dependency-graph-storage'
import {
  hideTask,
  resolveGraphHidden,
  unhideTask,
  type GraphHiddenState,
} from '../src/web/view-models/graph-hidden'
import { makeTask } from './factories'

function ids(set: ReadonlySet<string>): string[] {
  return [...set].sort()
}

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear() { values.clear() },
    getItem(key) { return values.get(key) ?? null },
    key(index) { return [...values.keys()][index] ?? null },
    removeItem(key) { values.delete(key) },
    setItem(key, value) { values.set(key, value) },
  }
}

/**
 * P (done) ─ C (done) ─ G (done)      the done chain inside P's box
 *          └ U (active) ─ D (done)    D sits inside U's box, not P's
 */
function boxTasks(): Task[] {
  return [
    makeTask({ id: 'P', lifecycle: 'done' }),
    makeTask({ id: 'C', parentId: 'P', lifecycle: 'done' }),
    makeTask({ id: 'G', parentId: 'C', lifecycle: 'done' }),
    makeTask({ id: 'U', parentId: 'P' }),
    makeTask({ id: 'D', parentId: 'U', lifecycle: 'done' }),
  ]
}

describe('graph hidden state resolution', () => {
  it('keeps only done tasks that still exist', () => {
    const tasks = [makeTask({ id: 'done', lifecycle: 'done' }), makeTask({ id: 'active' })]

    const resolved = resolveGraphHidden(tasks, { hiddenTaskIds: ['active', 'done', 'gone'], hideCompleted: false })

    expect(ids(resolved.explicit)).toEqual(['done'])
    expect(ids(resolved.derived)).toEqual([])
    expect(ids(resolved.effective)).toEqual(['done'])
    expect(resolved.pruned).toEqual({ hiddenTaskIds: ['done'], hideCompleted: false })
  })

  it('derives the done descendants that sit inside a hidden box', () => {
    const resolved = resolveGraphHidden(boxTasks(), { hiddenTaskIds: ['P'], hideCompleted: false })

    expect(ids(resolved.explicit)).toEqual(['P'])
    expect(ids(resolved.derived)).toEqual(['C', 'G'])
    expect(ids(resolved.effective)).toEqual(['C', 'G', 'P'])
    expect(resolved.derived.has('U')).toBe(false)
    expect(resolved.derived.has('D')).toBe(false)
    expect(resolved.effective.has('U')).toBe(false)
    expect(resolved.effective.has('D')).toBe(false)
  })

  it('master switch adds every done task without changing the records', () => {
    const tasks = [...boxTasks(), makeTask({ id: 'X' }), makeTask({ id: 'Y', lifecycle: 'done' })]

    const resolved = resolveGraphHidden(tasks, { hiddenTaskIds: ['P'], hideCompleted: true })

    expect(ids(resolved.effective)).toEqual(['C', 'D', 'G', 'P', 'Y'])
    expect(ids(resolved.explicit)).toEqual(['P'])
    expect(resolved.pruned).toEqual({ hiddenTaskIds: ['P'], hideCompleted: true })
  })

  it('hideTask drops the records of its descendants', () => {
    const tasks = boxTasks()

    expect(hideTask({ hiddenTaskIds: ['C'], hideCompleted: false }, tasks, 'P'))
      .toEqual({ hiddenTaskIds: ['P'], hideCompleted: false })
    expect(hideTask({ hiddenTaskIds: ['C', 'X'], hideCompleted: true }, tasks, 'P'))
      .toEqual({ hiddenTaskIds: ['P', 'X'], hideCompleted: true })
    // Only a done task can be hidden, and a repeat hide changes nothing.
    expect(hideTask({ hiddenTaskIds: ['C'], hideCompleted: false }, tasks, 'U'))
      .toEqual({ hiddenTaskIds: ['C'], hideCompleted: false })
    expect(hideTask({ hiddenTaskIds: ['P'], hideCompleted: false }, tasks, 'P'))
      .toEqual({ hiddenTaskIds: ['P'], hideCompleted: false })
  })

  it('hideTask keeps the record of a hidden done task behind an unfinished intermediate', () => {
    const tasks = boxTasks()
    const state: GraphHiddenState = { hiddenTaskIds: ['D'], hideCompleted: false }

    // D sits inside U's box, not P's, so hiding P must not un-hide D.
    const next = hideTask(state, tasks, 'P')

    expect(next.hiddenTaskIds).toEqual(['D', 'P'])
    const resolved = resolveGraphHidden(tasks, next)
    expect(ids(resolved.explicit)).toEqual(['D', 'P'])
    expect(ids(resolved.derived)).toEqual(['C', 'G'])
    expect(ids(resolved.effective)).toEqual(['C', 'D', 'G', 'P'])
  })

  it('unhideTask removes the nearest hidden ancestor when the task has no record', () => {
    const tasks = boxTasks()

    expect(unhideTask({ hiddenTaskIds: ['P'], hideCompleted: true }, tasks, 'C'))
      .toEqual({ hiddenTaskIds: [], hideCompleted: true })
    expect(unhideTask({ hiddenTaskIds: ['G'], hideCompleted: false }, tasks, 'G'))
      .toEqual({ hiddenTaskIds: [], hideCompleted: false })
    // A task that is not hidden at all leaves the records alone.
    expect(unhideTask({ hiddenTaskIds: ['P'], hideCompleted: false }, tasks, 'U'))
      .toEqual({ hiddenTaskIds: ['P'], hideCompleted: false })
  })

  it('persists and degrades safely', () => {
    const storage = memoryStorage()
    const state: GraphHiddenState = { hiddenTaskIds: ['b', 'a'], hideCompleted: true }

    saveGraphHidden(state, storage)
    expect(loadGraphHidden(storage)).toEqual(state)

    storage.setItem(GRAPH_HIDDEN_STORAGE_KEY, '{not json')
    expect(loadGraphHidden(storage)).toEqual({ hiddenTaskIds: [], hideCompleted: false })
    storage.setItem(GRAPH_HIDDEN_STORAGE_KEY, JSON.stringify({ version: 2, hiddenTaskIds: 'nope' }))
    expect(loadGraphHidden(storage)).toEqual({ hiddenTaskIds: [], hideCompleted: false })
    expect(loadGraphHidden(null)).toEqual({ hiddenTaskIds: [], hideCompleted: false })
  })
})
