import { describe, expect, it } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { foldExecutionRows, hiddenAncestors } from '../src/web/view-models/execution-fold'
import {
  buildExecutionRows,
  nestExecutionRows,
  type ExecutionRowData,
} from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { makeTask } from './factories'

// 右侧清单分级折叠的纯逻辑。设计：docs/superpowers/specs/2026-12-15-list-collapse-design.md

/** goal → sub → step-1, goal → step-2 */
function tree(): Task[] {
  return [
    makeTask({ id: 'goal', title: '目标', order: 0 }),
    makeTask({ id: 'sub', parentId: 'goal', title: '子目标', order: 1 }),
    makeTask({ id: 'step-1', parentId: 'sub', title: '步骤一', order: 2 }),
    makeTask({ id: 'step-2', parentId: 'goal', title: '步骤二', order: 3 }),
  ]
}

function rowsOf(tasks: Task[], visible?: string[]): ExecutionRowData[] {
  const snapshot: WorkspaceSnapshot = { revision: 0, tasks, dependencies: [], progressEntries: [] }
  const ids = new Set(visible ?? tasks.map((task) => task.id))
  return nestExecutionRows(
    buildExecutionRows(snapshot, getSnapshotPerformanceSelectors(snapshot), ids, new Date(2026, 11, 15, 12)),
  )
}

const idsOf = (rows: Array<{ item: { task: { id: string } } }>) => rows.map((row) => row.item.task.id)

describe('foldExecutionRows', () => {
  it('keeps every row and marks parents when nothing is collapsed', () => {
    const rows = rowsOf(tree())
    const folded = foldExecutionRows(rows, [])

    expect(idsOf(rows)).toEqual(['goal', 'sub', 'step-1', 'step-2'])
    expect(idsOf(folded)).toEqual(idsOf(rows))
    expect(folded[0]).toMatchObject({ hasChildren: true, collapsed: false, hiddenCount: 0 })
    expect(folded[1]).toMatchObject({ hasChildren: true, collapsed: false, hiddenCount: 0 })
    expect(folded[2]).toMatchObject({ hasChildren: false, collapsed: false, hiddenCount: 0 })
    expect(folded[3]).toMatchObject({ hasChildren: false })
  })

  it('hides the whole subtree of a collapsed parent and counts it', () => {
    const folded = foldExecutionRows(rowsOf(tree()), ['goal'])

    expect(idsOf(folded)).toEqual(['goal'])
    expect(folded[0]).toMatchObject({ hasChildren: true, collapsed: true, hiddenCount: 3 })
  })

  it('keeps a collapsed child\'s own state', () => {
    const folded = foldExecutionRows(rowsOf(tree()), ['sub'])

    expect(idsOf(folded)).toEqual(['goal', 'sub', 'step-2'])
    expect(folded[0]).toMatchObject({ hasChildren: true, collapsed: false, hiddenCount: 0 })
    expect(folded[1]).toMatchObject({ hasChildren: true, collapsed: true, hiddenCount: 1 })
  })

  it('leaves a row whose parent is not displayed untouched', () => {
    const rows = rowsOf(tree(), ['step-1'])
    const folded = foldExecutionRows(rows, ['goal'])

    expect(idsOf(rows)).toEqual(['step-1'])
    expect(idsOf(folded)).toEqual(['step-1'])
    expect(folded[0]).toMatchObject({ hasChildren: false, collapsed: false, hiddenCount: 0 })
  })

  it('ignores ids that are not displayed parents', () => {
    const folded = foldExecutionRows(rowsOf(tree()), ['step-1'])

    expect(idsOf(folded)).toEqual(['goal', 'sub', 'step-1', 'step-2'])
  })
})

describe('hiddenAncestors', () => {
  it('lists every displayed ancestor that hides the row, nearest first', () => {
    const rows = rowsOf(tree())

    expect(hiddenAncestors(rows, ['goal'], 'step-1')).toEqual(['goal'])
    expect(hiddenAncestors(rows, ['sub'], 'step-1')).toEqual(['sub'])
    expect(hiddenAncestors(rows, ['goal', 'sub'], 'step-1')).toEqual(['sub', 'goal'])
    expect(hiddenAncestors(rows, ['goal'], 'goal')).toEqual([])
    expect(hiddenAncestors(rows, ['goal'], 'step-2')).toEqual(['goal'])
  })

  it('returns null for a row that is not in the list', () => {
    expect(hiddenAncestors(rowsOf(tree()), ['goal'], 'missing')).toBeNull()
  })
})
