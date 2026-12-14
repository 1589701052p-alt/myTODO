import { describe, expect, it } from 'vitest'
import { taskOptionLabel, taskOptions } from '../src/web/view-models/task-options'
import { makeTask } from './factories'

const task = (id: string, parentId: string | null = null, order = 0, title = id) =>
  makeTask({ id, parentId, order, title })

describe('task dropdown options follow the task tree', () => {
  it('lists a parent before its children and orders siblings by order, then id', () => {
    const options = taskOptions([
      task('b', null, 1),
      task('a', null, 0),
      task('a2', 'a', 1),
      task('a1', 'a', 0),
      task('a1x', 'a1', 0),
      task('a1w', 'a1', 0, 'w'),
    ])
    expect(options.map((option) => option.task.id)).toEqual(['a', 'a1', 'a1w', 'a1x', 'a2', 'b'])
    expect(options.map((option) => option.depth)).toEqual([0, 1, 2, 2, 1, 0])
  })

  it('keeps a top-level title plain and indents every level below it', () => {
    expect(taskOptionLabel('父任务', 0)).toBe('父任务')
    expect(taskOptionLabel('子任务', 1)).toBe('　└ 子任务')
    expect(taskOptionLabel('孙任务', 2)).toBe('　　└ 孙任务')
    expect(taskOptionLabel('曾孙', 3)).toBe('　　　└ 曾孙')
  })

  it('drops excluded tasks without flattening their children', () => {
    const options = taskOptions(
      [task('a'), task('a1', 'a'), task('a1x', 'a1'), task('b')],
      new Set(['a']),
    )
    expect(options.map((option) => [option.task.id, option.depth])).toEqual([['a1', 1], ['a1x', 2], ['b', 0]])
  })

  it('treats a task whose parent is not in the list as a root', () => {
    const options = taskOptions([task('child', 'missing'), task('root')])
    expect(options.map((option) => [option.task.id, option.depth])).toEqual([['child', 0], ['root', 0]])
  })

  it('survives a self-parented task and a parent cycle, listing every task once', () => {
    const options = taskOptions([task('s', 's'), task('x', 'y'), task('y', 'x'), task('c', 'x')])
    expect(options.map((option) => option.task.id).sort()).toEqual(['c', 's', 'x', 'y'])
    expect(new Set(options.map((option) => option.task.id)).size).toBe(4)
  })

  it('uses the trimmed title and names an untitled task', () => {
    const options = taskOptions([task('a', null, 0, '  标题  '), task('b', 'a', 0, '   ')])
    expect(options.map((option) => option.label)).toEqual(['标题', '　└ 未命名任务'])
  })
})
