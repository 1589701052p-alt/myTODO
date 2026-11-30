import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, traceDependencyGraph } from '../src/web/view-models/dependency-graph'
import { getAvailability } from '../src/shared/availability'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  kind: Dependency['kind'] = 'finish-to-start',
): Dependency {
  return { id, predecessorId, successorId, kind, source: 'human-report', revision: 0 }
}

describe('dependency graph projection', () => {
  it('keeps “B depends on A” directed from A to B and excludes related links from execution traces', () => {
    const a = makeTask({ id: 'a', title: '确认日期', lifecycle: 'done' })
    const b = makeTask({ id: 'b', title: '准备装备' })
    const reference = makeTask({ id: 'reference', title: '装备清单' })
    const model = buildDependencyGraph(snapshot([b, reference, a], [
      dependency('a-b', 'a', 'b'),
      dependency('b-reference', 'b', 'reference', 'related'),
    ]))

    expect(model.edges).toEqual([
      { id: 'a-b', fromTaskId: 'a', toTaskId: 'b', kind: 'finish-to-start', source: 'human-report' },
      { id: 'b-reference', fromTaskId: 'b', toTaskId: 'reference', kind: 'related', source: 'human-report' },
    ])
    expect(model.nodes.find((node) => node.taskId === 'b')).toMatchObject({
      title: '准备装备', availability: 'ready', stageLabel: '执行',
    })
    expect(model.nodes.find((node) => node.taskId === 'a')!.x).toBeLessThan(model.nodes.find((node) => node.taskId === 'b')!.x)
    expect(traceDependencyGraph(model, 'b')).toEqual({
      upstream: new Set(['a']), downstream: new Set(), related: new Set(['reference']),
    })
  })

  it('groups real parents and children without inventing hierarchy dependencies', () => {
    const before = makeTask({ id: 'before', title: '确认假期' })
    const parent = makeTask({ id: 'parent', title: '准备旅行' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '购买车票' })
    const model = buildDependencyGraph(snapshot([parent, child, before], [dependency('before-parent', 'before', 'parent')]))

    expect(model.edges).toEqual([{ id: 'before-parent', fromTaskId: 'before', toTaskId: 'parent', kind: 'finish-to-start', source: 'human-report' }])
    expect(model.edges).not.toContainEqual(expect.objectContaining({ toTaskId: 'child' }))
    expect(model.nodes.find((node) => node.taskId === 'child')?.availability).toBe('blocked')
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0]).toMatchObject({ taskId: 'parent', title: '准备旅行', taskIds: ['parent', 'child'] })
    expect(model.groups[0].width).toBeGreaterThan(0)
    expect(model.groups[0].height).toBeGreaterThan(0)
  })

  it('lays out multiple roots, a long chain and a diamond deterministically', () => {
    const tasks = ['root', 'a', 'b', 'c', 'done', 'isolated'].map((id, order) => makeTask({ id, title: id, order }))
    const dependencies = [
      dependency('root-a', 'root', 'a'), dependency('root-b', 'root', 'b'),
      dependency('a-c', 'a', 'c'), dependency('b-c', 'b', 'c'),
      dependency('c-done', 'c', 'done'),
    ]
    const input = snapshot(tasks, dependencies)
    const first = buildDependencyGraph(input)
    const second = buildDependencyGraph(snapshot([...tasks].reverse(), [...dependencies].reverse()))
    const x = (id: string) => first.nodes.find((node) => node.taskId === id)!.x
    const y = (id: string) => first.nodes.find((node) => node.taskId === id)!.y

    expect(first).toEqual(second)
    expect(x('root')).toBeLessThan(x('a'))
    expect(x('a')).toBe(x('b'))
    expect(x('a')).toBeLessThan(x('c'))
    expect(x('c')).toBeLessThan(x('done'))
    expect(y('a')).not.toBe(y('b'))
    expect(first.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    expect(first.width).toBeGreaterThanOrEqual(Math.max(...first.nodes.map((node) => node.x + node.width)))
    expect(first.height).toBeGreaterThanOrEqual(Math.max(...first.nodes.map((node) => node.y + node.height)))
  })

  it('keeps AI suggestions out of execution layering and traces', () => {
    const before = makeTask({ id: 'before', title: '可能的前置' })
    const after = makeTask({ id: 'after', title: '当前任务' })
    const input = snapshot([before, after], [{
      id: 'suggested', predecessorId: 'before', successorId: 'after', kind: 'finish-to-start', source: 'ai-suggested', revision: 0,
    }])

    const model = buildDependencyGraph(input)

    expect(model.edges).toEqual([expect.objectContaining({ id: 'suggested', source: 'ai-suggested' })])
    expect(model.nodes.find((node) => node.taskId === 'before')!.x).toBe(model.nodes.find((node) => node.taskId === 'after')!.x)
    expect(traceDependencyGraph(model, 'after')).toEqual({ upstream: new Set(), downstream: new Set(), related: new Set() })
    expect(getAvailability(input, 'after').status).toBe('ready')
  })

  it('resolves inherited blockers from the full snapshot without synthesizing a child edge', () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '准备装备' })
    const predecessor = makeTask({ id: 'before', title: '确认假期' })
    const input = snapshot([parent, child, predecessor], [dependency('before-parent', 'before', 'parent')])

    const model = buildDependencyGraph(input, new Set(['child']))

    expect(model.edges).toEqual([])
    expect(model.nodes).toHaveLength(1)
    expect(model.nodes[0]).toMatchObject({
      taskId: 'child', availability: 'blocked',
      blockers: [{
        dependencyId: 'before-parent', predecessorTaskId: 'before', predecessorTitle: '确认假期',
        inheritedFromTaskId: 'parent', inheritedFromTitle: '准备露营',
      }],
    })
  })

  it('degrades an old dependency cycle to a finite stable layout without tracing self as upstream', () => {
    const tasks = ['a', 'b', 'c'].map((id) => makeTask({ id, title: id }))
    const input = snapshot(tasks, [
      dependency('a-b', 'a', 'b'), dependency('b-c', 'b', 'c'), dependency('c-a', 'c', 'a'),
    ])
    const model = buildDependencyGraph(input)

    expect(model).toEqual(buildDependencyGraph(input))
    expect(model.nodes).toHaveLength(3)
    expect(model.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    const trace = traceDependencyGraph(model, 'a')
    expect(trace.upstream).toEqual(new Set(['b', 'c']))
    expect(trace.downstream).toEqual(new Set(['b', 'c']))
    expect(trace.upstream.has('a')).toBe(false)
    expect(trace.downstream.has('a')).toBe(false)
  })

  it('removes hidden endpoints without synthesizing shortcuts and counts only real hidden neighbors', () => {
    const tasks = ['visible', 'hidden', 'after', 'related-hidden', 'unconnected'].map((id) => makeTask({ id, title: id }))
    const input = snapshot(tasks, [
      dependency('visible-hidden', 'visible', 'hidden'),
      dependency('hidden-after', 'hidden', 'after'),
      dependency('visible-related', 'visible', 'related-hidden', 'related'),
      dependency('unconnected-hidden', 'unconnected', 'hidden'),
    ])
    const model = buildDependencyGraph(input, new Set(['visible', 'after']))

    expect(model.nodes.map((node) => node.taskId)).toEqual(['after', 'visible'])
    expect(model.edges).toEqual([])
    expect(model.hiddenRelationTaskCount).toBe(2)
    expect(model.nodes.every((node) => node.taskId !== 'hidden')).toBe(true)
  })
})

describe('dependency graph tracing and scale', () => {
  it('returns all upstream and downstream nodes while related stays non-directional', () => {
    const tasks = ['a', 'b', 'c', 'd', 'e', 'r1', 'r2'].map((id) => makeTask({ id }))
    const model = buildDependencyGraph(snapshot(tasks, [
      dependency('a-b', 'a', 'b'), dependency('b-c', 'b', 'c'), dependency('c-d', 'c', 'd'),
      dependency('e-c', 'e', 'c'), dependency('c-r1', 'c', 'r1', 'related'), dependency('r1-r2', 'r1', 'r2', 'related'),
    ]))

    expect(traceDependencyGraph(model, 'c')).toEqual({
      upstream: new Set(['a', 'b', 'e']),
      downstream: new Set(['d']),
      related: new Set(['r1']),
    })
    expect(traceDependencyGraph(model, 'missing')).toEqual({ upstream: new Set(), downstream: new Set(), related: new Set() })
  })

  it('handles 120 tasks and 200 dependencies with stable bounded coordinates', () => {
    const tasks = Array.from({ length: 120 }, (_, index) => makeTask({ id: `task-${String(index).padStart(3, '0')}`, order: index }))
    const dependencies: Dependency[] = []
    for (let gap = 1; dependencies.length < 200; gap += 1) {
      for (let index = 0; index + gap < tasks.length && dependencies.length < 200; index += 1) {
        dependencies.push(dependency(`edge-${dependencies.length}`, tasks[index].id, tasks[index + gap].id))
      }
    }
    const model = buildDependencyGraph(snapshot(tasks, dependencies))

    expect(model.nodes).toHaveLength(120)
    expect(model.edges).toHaveLength(200)
    expect(traceDependencyGraph(model, 'task-000').downstream.size).toBe(119)
    expect(model).toEqual(buildDependencyGraph(snapshot(tasks, dependencies)))
    expect(model.nodes.every((node) => node.x >= 0 && node.y >= 0 && node.width > 0 && node.height > 0)).toBe(true)
  })
})
