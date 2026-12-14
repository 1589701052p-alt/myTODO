import { describe, expect, it } from 'vitest'
import { taskMenuTree, type TaskMenuOption } from '../src/web/view-models/task-options'
import { makeTask } from './factories'

const task = (id: string, parentId: string | null = null, order = 0, title = id) =>
  makeTask({ id, parentId, order, title })

/** Every option with its level, depth first. */
function flat(options: readonly TaskMenuOption[], level = 0): Array<[string, number]> {
  return options.flatMap((option) => [[option.id, level] as [string, number], ...flat(option.children, level + 1)])
}

describe('the task menu tree nests tasks level by level', () => {
  it('keeps top-level tasks at the first level and nests each task under its parent', () => {
    const tree = taskMenuTree([
      task('b', null, 1),
      task('a', null, 0),
      task('a2', 'a', 1),
      task('a1', 'a', 0),
      task('a1x', 'a1', 0),
      task('a1w', 'a1', 0, 'w'),
    ])
    expect(flat(tree)).toEqual([
      ['a', 0], ['a1', 1], ['a1w', 2], ['a1x', 2], ['a2', 1], ['b', 0],
    ])
  })

  it('orders siblings by order, then id', () => {
    const tree = taskMenuTree([
      task('b', null, 0),
      task('a', null, 0),
      task('c', null, 1),
    ])
    expect(tree.map((option) => option.id)).toEqual(['a', 'b', 'c'])
  })

  it('drops excluded tasks and moves their children up one level', () => {
    const tasks = [task('a'), task('a1', 'a'), task('a1x', 'a1'), task('b')]
    expect(flat(taskMenuTree(tasks, { exclude: new Set(['a']) }))).toEqual([
      ['a1', 0], ['a1x', 1], ['b', 0],
    ])
    // A grandchild of the excluded task still hangs under its own parent.
    expect(flat(taskMenuTree(tasks, { exclude: new Set(['a1']) }))).toEqual([
      ['a', 0], ['a1x', 1], ['b', 0],
    ])
  })

  it('treats a task whose parent is not in the list as a top-level task', () => {
    expect(flat(taskMenuTree([task('child', 'missing'), task('root')]))).toEqual([['child', 0], ['root', 0]])
  })

  it('survives a self-parented task and a parent cycle, listing every task once', () => {
    const tree = taskMenuTree([task('s', 's'), task('x', 'y'), task('y', 'x'), task('c', 'x')])
    expect(flat(tree).map(([id]) => id).sort()).toEqual(['c', 's', 'x', 'y'])
    expect(flat(tree)).toHaveLength(4)
  })

  it('uses the trimmed title and names an untitled task', () => {
    const tree = taskMenuTree([task('a', null, 0, '  标题  '), task('b', 'a', 0, '   ')])
    expect(tree[0].title).toBe('标题')
    expect(tree[0].children[0].title).toBe('未命名任务')
  })

  it('marks a task with the reason it cannot be chosen, and leaves the others selectable', () => {
    const tree = taskMenuTree(
      [task('a'), task('b'), task('b1', 'b')],
      { reason: (candidate) => candidate.id === 'b' ? '需先恢复' : '' },
    )
    expect(tree.map((option) => [option.id, option.reason])).toEqual([['a', ''], ['b', '需先恢复']])
    expect(tree[1].children[0].reason).toBe('')
  })
})
