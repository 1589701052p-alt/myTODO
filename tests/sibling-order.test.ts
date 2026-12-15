import { describe, expect, it } from 'vitest'
import type { Dependency, Task } from '../src/shared/model'
import {
  isParallelSibling,
  orderAfterOpenSiblings,
  orderBelowSiblings,
} from '../src/shared/sibling-order'
import { makeTask } from './factories'

// 并行子任务自动排序的规则。设计：docs/superpowers/specs/2026-12-15-parallel-sibling-auto-order-design.md

const child = (id: string, order: number, lifecycle: Task['lifecycle'] = 'active') =>
  makeTask({ id, parentId: 'parent', order, lifecycle })

function link(
  id: string,
  predecessorId: string,
  successorId: string,
  overrides: Partial<Dependency> = {},
): Dependency {
  return {
    id, predecessorId, successorId, kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    revision: 0, ...overrides,
  }
}

describe('orderAfterOpenSiblings', () => {
  it('puts a new child after the last sibling that is not done', () => {
    const tasks = [child('a', 0), child('b', 1, 'done'), child('c', 2), child('d', 3, 'done')]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({
      order: 3,
      shifted: [{ taskId: 'd', order: 4 }],
    })
  })

  it('keeps the bottom placement when no done sibling follows', () => {
    const tasks = [child('a', 0), child('b', 1, 'done'), child('c', 2)]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({ order: 3, shifted: [] })
  })

  it('leaves a done sibling that sits before the last open one where it is', () => {
    const tasks = [child('a', 0), child('b', 1, 'done'), child('c', 2)]

    // c is the last sibling that is not done; b is not moved below it.
    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({ order: 3, shifted: [] })
    expect(orderAfterOpenSiblings(tasks, 'parent', 'c')).toEqual({ order: 1, shifted: [{ taskId: 'b', order: 2 }] })
  })

  it('puts the new child first when every sibling is done', () => {
    const tasks = [child('b', 0, 'done'), child('d', 1, 'done')]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({
      order: 0,
      shifted: [{ taskId: 'b', order: 1 }, { taskId: 'd', order: 2 }],
    })
    expect(orderAfterOpenSiblings([], 'parent')).toEqual({ order: 0, shifted: [] })
  })

  it('shifts only the siblings that need it', () => {
    const tasks = [child('a', 0), child('b', 5, 'done'), child('c', 6, 'done')]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({ order: 1, shifted: [] })
  })

  it('separates tied orders without a collision', () => {
    const tasks = [child('a', 0), child('b', 1, 'done'), child('c', 1, 'done')]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({
      order: 1,
      shifted: [{ taskId: 'b', order: 2 }, { taskId: 'c', order: 3 }],
    })
  })

  it('excludes the task being placed', () => {
    const tasks = [child('a', 0), child('b', 1, 'done'), child('c', 2)]

    // c is the reopened task: it must not count as the last open sibling.
    expect(orderAfterOpenSiblings(tasks, 'parent', 'c')).toEqual({
      order: 1,
      shifted: [{ taskId: 'b', order: 2 }],
    })
  })

  it('ignores tasks of other parents and roots', () => {
    const tasks = [child('a', 0), makeTask({ id: 'root', order: 9 }), makeTask({ id: 'other', parentId: 'elsewhere', order: 7 })]

    expect(orderAfterOpenSiblings(tasks, 'parent')).toEqual({ order: 1, shifted: [] })
  })
})

describe('orderBelowSiblings', () => {
  it('is one past the highest sibling', () => {
    const tasks = [child('a', 0), child('b', 4), child('c', 2)]

    expect(orderBelowSiblings(tasks, 'parent', 'c')).toBe(5)
  })

  it('is zero without siblings and excludes the task itself', () => {
    expect(orderBelowSiblings([], 'parent', 'c')).toBe(0)
    expect(orderBelowSiblings([child('c', 7)], 'parent', 'c')).toBe(0)
  })
})

describe('isParallelSibling', () => {
  const tasks = [makeTask({ id: 'parent' }), child('a', 0), child('b', 1), makeTask({ id: 'root' }), makeTask({ id: 'x', parentId: 'elsewhere' })]

  it('is true for a child with no dependency to a sibling', () => {
    expect(isParallelSibling(tasks, [], 'a')).toBe(true)
  })

  it('is false with a human-reported finish-to-start edge to a sibling, either way', () => {
    expect(isParallelSibling(tasks, [link('e', 'a', 'b')], 'a')).toBe(false)
    expect(isParallelSibling(tasks, [link('e', 'a', 'b')], 'b')).toBe(false)
    expect(isParallelSibling(tasks, [link('e', 'a', 'b', { role: 'manual' })], 'a')).toBe(false)
  })

  it('stays true with only related or ai-suggested edges', () => {
    expect(isParallelSibling(tasks, [link('e', 'a', 'b', { kind: 'related' })], 'a')).toBe(true)
    expect(isParallelSibling(tasks, [link('e', 'a', 'b', { source: 'ai-suggested' })], 'a')).toBe(true)
  })

  it('stays true when the edge leads to a task of another parent', () => {
    expect(isParallelSibling(tasks, [link('e', 'a', 'x')], 'a')).toBe(true)
  })

  it('is false for a root', () => {
    expect(isParallelSibling(tasks, [], 'root')).toBe(false)
  })
})
