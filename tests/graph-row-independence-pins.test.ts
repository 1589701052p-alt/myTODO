import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, type DependencyGraphModel } from '../src/web/view-models/dependency-graph'
import { makeTask } from './factories'

// User report 2026-12-14: 「同一行的任务图节点位置不要被其他行的任务图节点影响，
// 我看到有一个图节点被上一行的隐形边界推开了，导致隔得很宽」。
// These pins are RED on 1d85c2c, where every row of a scope shared one set of
// column widths: a wide unit in the row above widened a column that the row
// below did not even occupy, and the next node of that row landed far to the right.

/** The AUTO layout's content-tight gap between two neighbours of one row. */
const SIBLING_GAP = 36

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function link(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function rectOf(model: DependencyGraphModel, taskId: string) {
  const node = model.nodes.find((candidate) => candidate.taskId === taskId)
  if (node) return node
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph target: ${taskId}`)
  return group
}

function child(parentId: string, id: string, title: string, order: number): Task {
  return makeTask({ id, parentId, title, order })
}

/**
 * One goal, two rows. Row 1: 开始 → 宽子目标 → 收尾. Row 2: 并行开始 → 汇合,
 * where 汇合 also waits for 宽子目标 (so it belongs to 宽子目标's column).
 * `wide` decides whether 宽子目标 carries three sequential steps, i.e. whether
 * the row above is much wider than the row below at that spot.
 */
function twoRowScope(wide: boolean): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'goal', title: '目标', order: 0 }),
    child('goal', 'start', '开始', 1),
    child('goal', 'wide', '宽子目标', 2),
    child('goal', 'finish', '收尾', 3),
    child('goal', 'side', '并行开始', 4),
    child('goal', 'merge', '汇合', 5),
  ]
  const dependencies = [
    link('start-wide', 'start', 'wide'),
    link('wide-finish', 'wide', 'finish'),
    link('side-merge', 'side', 'merge'),
    link('wide-merge', 'wide', 'merge'),
  ]
  if (wide) {
    tasks.push(
      child('wide', 'wide-1', '宽步骤一', 6),
      child('wide', 'wide-2', '宽步骤二', 7),
      child('wide', 'wide-3', '宽步骤三', 8),
    )
    dependencies.push(link('wide-1-2', 'wide-1', 'wide-2'), link('wide-2-3', 'wide-2', 'wide-3'))
  }
  return snapshot(tasks, dependencies)
}

describe('graph rows are laid out independently of other rows (RED on 1d85c2c)', () => {
  it('keeps a row tight when the row above has a wide unit between its neighbours', () => {
    const model = buildDependencyGraph(twoRowScope(true))
    const side = rectOf(model, 'side')
    const merge = rectOf(model, 'merge')
    const wide = rectOf(model, 'wide')

    // Same row: 并行开始 → 汇合, one content-tight gap apart.
    expect(merge.y).toBe(side.y)
    expect(merge.x - (side.x + side.width)).toBe(SIBLING_GAP)
    // The row above really is wide there, and really is the row above.
    expect(wide.width).toBeGreaterThan(side.width * 3)
    expect(wide.y).toBeLessThan(side.y)
    expect(rectOf(model, 'wide-1').x).toBeGreaterThanOrEqual(wide.x)
  })

  it('does not move a node when only another row changes width', () => {
    const wide = buildDependencyGraph(twoRowScope(true))
    const narrow = buildDependencyGraph(twoRowScope(false))

    // 宽子目标 went from a three-step box to a plain node; the row below is untouched.
    // Only x is pinned: a row still stacks BELOW the rows above it, so the taller
    // box above legitimately moves the row down.
    expect(rectOf(wide, 'wide').width).toBeGreaterThan(rectOf(narrow, 'wide').width)
    for (const id of ['side', 'merge']) {
      expect(rectOf(wide, id).x, `${id} x`).toBe(rectOf(narrow, id).x)
    }
  })

  it('starts a row at the left edge even when its node waits on a later step of the row above', () => {
    const tasks = [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      child('goal', 'first', '第一步', 1),
      child('goal', 'second', '第二步', 2),
      child('goal', 'third', '第三步', 3),
      child('goal', 'branch', '并行分支', 4),
    ]
    const model = buildDependencyGraph(snapshot(tasks, [
      link('first-second', 'first', 'second'),
      link('second-third', 'second', 'third'),
      link('second-branch', 'second', 'branch'),
    ]))
    const first = rectOf(model, 'first')
    const branch = rectOf(model, 'branch')

    // 并行分支 is the only node of its row, so nothing in its row pushes it right.
    expect(branch.y).toBeGreaterThan(first.y)
    expect(branch.x).toBe(first.x)
    expect(branch.x).toBeLessThan(rectOf(model, 'second').x)
  })
})
