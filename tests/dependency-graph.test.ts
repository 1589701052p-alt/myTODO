import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, type DependencyGraphModel, traceDependencyGraph } from '../src/web/view-models/dependency-graph'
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

interface Rect { x: number; y: number; width: number; height: number }

/** Leaf node rect OR whole group box for a band-represented parent. */
function nodeOf(model: DependencyGraphModel, taskId: string) {
  const node = model.nodes.find((candidate) => candidate.taskId === taskId)
  if (node) return node
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph target: ${taskId}`)
  return group
}

function targetIds(model: DependencyGraphModel): string[] {
  return [
    ...model.nodes.map((node) => node.taskId),
    ...model.groups.map((group) => group.taskId),
  ].sort()
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function groupOf(model: DependencyGraphModel, taskId: string) {
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph group: ${taskId}`)
  return group
}

/** A plain rect copy keeps edge-anchor pins independent of extra model fields. */
function rectOf(shape: Rect): Rect {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height }
}

/** Parent title-band rect carried on edges for containment routing. */
function bandRectOf(model: DependencyGraphModel, taskId: string): Rect {
  const group = groupOf(model, taskId)
  return { x: group.x, y: group.y, width: group.width, height: group.bandHeight }
}

function edgeOf(model: DependencyGraphModel, id: string) {
  const edge = model.edges.find((candidate) => candidate.id === id)
  if (!edge) throw new Error(`Missing graph edge: ${id}`)
  return edge
}

/** No group rectangle may claim a non-member target; ancestor boxes may contain nested boxes. */
function expectNoForeignNodeInGroups(model: DependencyGraphModel): void {
  const targets = [...model.nodes, ...model.groups]
  for (const group of model.groups) {
    for (const target of targets) {
      if (group.taskIds.includes(target.taskId)) continue
      if (contains(target, group)) continue
      expect(intersects(group, target), `foreign target ${target.taskId} inside group ${group.taskId}`).toBe(false)
    }
  }
}

/** The reported graph bug: a goal with two steps and a related-only tree-outside root. */
function peerLaneSnapshot(): WorkspaceSnapshot {
  const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
  const first = makeTask({ id: 'step-1', parentId: 'goal', title: '第一步：准备', order: 1 })
  const second = makeTask({ id: 'step-2', parentId: 'goal', title: '第二步：执行', order: 2 })
  const related = makeTask({ id: 'related', title: '树外关联任务', order: 3 })
  return snapshot([goal, first, second, related], [
    dependency('step-1-step-2', 'step-1', 'step-2'),
    dependency('step-1-related', 'step-1', 'related', 'related'),
  ])
}

/** Two parent sub-boxes, one containing parent→child edge, leaf lanes and a peer relation. */
function boxAnchorSnapshot(): WorkspaceSnapshot {
  const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
  const first = makeTask({ id: 'first', parentId: 'goal', title: '第一步：准备', order: 1 })
  const grand = makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 })
  const second = makeTask({ id: 'second', parentId: 'goal', title: '第二步：执行', order: 3 })
  const grand2 = makeTask({ id: 'grand-2', parentId: 'second', title: '环境就绪', order: 4 })
  const before = makeTask({ id: 'before', title: '外部前置', order: 5 })
  const after = makeTask({ id: 'after', title: '外部后续', order: 6 })
  const related = makeTask({ id: 'related', title: '树外关联任务', order: 7 })
  return snapshot([goal, first, grand, second, grand2, before, after, related], [
    dependency('before-second', 'before', 'second'),
    dependency('first-second', 'first', 'second'),
    dependency('first-after', 'first', 'after'),
    dependency('first-grand', 'first', 'grand'),
    dependency('goal-first', 'goal', 'first'),
    dependency('first-related', 'first', 'related', 'related'),
  ])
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

    // MIGRATED EDGE PIN: exact edge identity plus the two anchor rects. Every
    // task here is a leaf, so both anchors must be that task's own node rect.
    expect(model.edges).toEqual([
      {
        id: 'a-b', fromTaskId: 'a', toTaskId: 'b', kind: 'finish-to-start', source: 'human-report',
        fromRect: rectOf(nodeOf(model, 'a')), toRect: rectOf(nodeOf(model, 'b')),
      },
      {
        id: 'b-reference', fromTaskId: 'b', toTaskId: 'reference', kind: 'related', source: 'human-report',
        fromRect: rectOf(nodeOf(model, 'b')), toRect: rectOf(nodeOf(model, 'reference')),
      },
    ])
    expect(model.nodes.find((node) => node.taskId === 'b')).toMatchObject({
      title: '准备装备', availability: 'ready', stageLabel: '进行中',
    })
    expect(model.nodes.find((node) => node.taskId === 'a')!.x).toBeLessThan(model.nodes.find((node) => node.taskId === 'b')!.x)
    expect(traceDependencyGraph(model, 'b')).toEqual({
      upstream: new Set(['a']), downstream: new Set(), related: new Set(['reference']),
    })
  })

  it('names a waiting or blocked task by its status, not by a stage that says 进行中', () => {
    const open = makeTask({ id: 'open', title: '前置任务' })
    const blocked = makeTask({ id: 'blocked', title: '被阻塞的任务' })
    const waiting = makeTask({ id: 'waiting', title: '等待中的任务', waitingFor: { person: '王检视', since: '2026-12-01', nextFollowUp: null, note: '' } })
    const devBlocked = makeTask({ id: 'dev-blocked', title: '开发中被阻塞的任务', templateId: 'development', stageId: 'implement' })
    const model = buildDependencyGraph(snapshot([open, blocked, waiting, devBlocked], [
      dependency('open-blocked', 'open', 'blocked'),
      dependency('open-dev-blocked', 'open', 'dev-blocked'),
    ]))

    expect(nodeOf(model, 'blocked')).toMatchObject({ availability: 'blocked', stageLabel: '阻塞中' })
    expect(nodeOf(model, 'waiting')).toMatchObject({ availability: 'waiting', stageLabel: '等待中' })
    expect(nodeOf(model, 'dev-blocked')).toMatchObject({ availability: 'blocked', stageLabel: '阻塞中' })
    // A task that can move on still shows its stage.
    expect(nodeOf(model, 'open')).toMatchObject({ availability: 'ready', stageLabel: '进行中' })
  })

  it('groups real parents and children without inventing hierarchy dependencies', () => {
    const before = makeTask({ id: 'before', title: '确认假期' })
    const parent = makeTask({ id: 'parent', title: '准备旅行' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '购买车票' })
    const model = buildDependencyGraph(snapshot([parent, child, before], [dependency('before-parent', 'before', 'parent')]))

    // MIGRATED EDGE PIN: `before` is a leaf (node rect) and `parent` owns the
    // only group box, so the incoming edge anchors to that box and carries the
    // parent band rect used for containment routing.
    expect(model.edges).toEqual([{
      id: 'before-parent', fromTaskId: 'before', toTaskId: 'parent', kind: 'finish-to-start', source: 'human-report',
      toBandRect: bandRectOf(model, 'parent'),
      fromRect: rectOf(nodeOf(model, 'before')), toRect: rectOf(groupOf(model, 'parent')),
    }])
    expect(model.edges).not.toContainEqual(expect.objectContaining({ toTaskId: 'child' }))
    expect(model.nodes.find((node) => node.taskId === 'child')?.availability).toBe('blocked')
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0]).toMatchObject({ taskId: 'parent', title: '准备旅行', taskIds: ['parent', 'child'] })
    expect(model.groups[0].width).toBeGreaterThan(0)
    expect(model.groups[0].height).toBeGreaterThan(0)
  })

  it('lays out independent roots as ordered peer lanes, keeping the chain left→right', () => {
    const tasks = ['root', 'a', 'b', 'c', 'done', 'isolated'].map((id, order) => makeTask({ id, title: id, order }))
    const dependencies = [
      dependency('root-a', 'root', 'a'), dependency('root-b', 'root', 'b'),
      dependency('a-c', 'a', 'c'), dependency('b-c', 'b', 'c'),
      dependency('c-done', 'c', 'done'),
    ]
    const input = snapshot(tasks, dependencies)
    const first = buildDependencyGraph(input)
    const second = buildDependencyGraph(snapshot([...tasks].reverse(), [...dependencies].reverse()))
    const x = (id: string) => nodeOf(first, id).x
    const y = (id: string) => nodeOf(first, id).y

    expect(first).toEqual(second)
    // MIGRATED O1 PIN + 2026-12-14 ROW PIN: sequence links build one horizontal
    // chain row root → a → c → done. Each parallel branch (b, isolated) is its
    // own row and starts at the left edge: a node's x never depends on a node
    // of another row, so b no longer sits under a.
    expect(x('root')).toBeLessThan(x('a'))
    expect(x('b')).toBe(x('root'))
    expect(y('a')).toBeLessThan(y('b'))
    expect(x('a')).toBeLessThan(x('c'))
    expect(x('c')).toBeLessThan(x('done'))
    expect(y('root')).toBe(y('a'))
    expect(y('root')).toBe(y('c'))
    expect(y('root')).toBe(y('done'))
    expect(x('isolated')).toBe(x('root'))
    expect(y('isolated')).toBeGreaterThan(y('root'))
    expect(new Set(first.nodes.map((node) => node.x)).size, 'four sequence columns').toBeGreaterThanOrEqual(4)
    expect(first.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    expect(first.width).toBeGreaterThanOrEqual(Math.max(...first.nodes.map((node) => node.x + node.width)))
    expect(first.height).toBeGreaterThanOrEqual(Math.max(...first.nodes.map((node) => node.y + node.height)))
    expectNoForeignNodeInGroups(first)
  })

  it('keeps AI suggestions out of execution layering and traces', () => {
    const before = makeTask({ id: 'before', title: '可能的前置' })
    const after = makeTask({ id: 'after', title: '当前任务' })
    const input = snapshot([before, after], [{
      id: 'suggested', predecessorId: 'before', successorId: 'after', kind: 'finish-to-start', source: 'ai-suggested', revision: 0,
    }])

    const model = buildDependencyGraph(input)

    // MIGRATED EDGE PIN: a suggested edge is still a plain leaf→leaf edge with
    // node-rect anchors; only its source/kind differ.
    expect(model.edges).toEqual([{
      id: 'suggested', fromTaskId: 'before', toTaskId: 'after', kind: 'finish-to-start', source: 'ai-suggested',
      fromRect: rectOf(nodeOf(model, 'before')), toRect: rectOf(nodeOf(model, 'after')),
    }])
    // MIGRATED O1 PIN: AI suggestions are NOT sequence links, so both roots
    // stack vertically at one x in canonical (order,id) order (after < before).
    expect(nodeOf(model, 'before').x).toBe(nodeOf(model, 'after').x)
    expect(nodeOf(model, 'after').y).toBeLessThan(nodeOf(model, 'before').y)
    expect(traceDependencyGraph(model, 'after')).toEqual({ upstream: new Set(), downstream: new Set(), related: new Set() })
    expect(getAvailability(input, 'after').status).toBe('ready')
  })

  it('does not let an AI-suggested edge reorder cluster lanes against compareTasks', () => {
    // compareTasks puts `after` first (order 0); the AI edge points before→after.
    // If AI suggestions leaked into orderClusters, `before` would be pulled left.
    const after = makeTask({ id: 'after', title: '当前任务', order: 0 })
    const before = makeTask({ id: 'before', title: 'AI 建议前置', order: 1 })
    const input = snapshot([before, after], [{
      id: 'suggested', predecessorId: before.id, successorId: after.id,
      kind: 'finish-to-start', source: 'ai-suggested', revision: 0,
    }])

    const model = buildDependencyGraph(input)

    // MIGRATED EDGE PIN: a suggested edge is still a plain leaf→leaf edge with
    // node-rect anchors; only its source/kind differ.
    expect(model.edges).toEqual([{
      id: 'suggested', fromTaskId: 'before', toTaskId: 'after', kind: 'finish-to-start', source: 'ai-suggested',
      fromRect: rectOf(nodeOf(model, 'before')), toRect: rectOf(nodeOf(model, 'after')),
    }])
    // MIGRATED O1 PIN: an AI suggestion is not a sequence link; canonical
    // (order 0) `after` still owns the first vertical row, both share one x.
    expect(nodeOf(model, 'after').x).toBe(nodeOf(model, 'before').x)
    expect(nodeOf(model, 'after').y).toBeLessThan(nodeOf(model, 'before').y)
    expect(model.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    expect(model.groups).toEqual([])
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

describe('cluster peer lanes', () => {
  it('stacks a related-only root below the goal root in the same column', () => {
    const model = buildDependencyGraph(peerLaneSnapshot())
    const goal = nodeOf(model, 'goal')
    const related = nodeOf(model, 'related')
    const goalBox = groupOf(model, 'goal')

    // MIGRATED O1 PIN: unrelated roots share ONE x and stack top→bottom.
    expect(related.x).toBe(goal.x)
    expect(related.x).toBe(goalBox.x)
    expect(related.y).toBeGreaterThanOrEqual(goalBox.y + goalBox.height)
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0]).toMatchObject({ taskId: 'goal', title: '验收示例目标', taskIds: ['goal', 'step-1', 'step-2'] })
    expectNoForeignNodeInGroups(model)
    expect(nodeOf(model, 'step-1').x).toBeLessThan(nodeOf(model, 'step-2').x)
    expect(nodeOf(model, 'step-1').y).toBe(nodeOf(model, 'step-2').y)
  })

  it('draws the related edge between lanes without claiming hierarchy', () => {
    const model = buildDependencyGraph(peerLaneSnapshot())
    const edge = model.edges.find((candidate) => candidate.id === 'step-1-related')!
    const source = nodeOf(model, edge.fromTaskId)
    const target = nodeOf(model, edge.toTaskId)

    expect(edge.kind).toBe('related')
    expect(source.x).not.toBe(target.x)
    // MIGRATED O1 PIN: the related-only root stacks below the goal cluster.
    expect(target.x).toBe(nodeOf(model, 'goal').x)
    expect(target.y).toBeGreaterThanOrEqual(model.groups[0].y + model.groups[0].height)
    expect(model.groups[0].taskIds).not.toContain(edge.toTaskId)
    expect(model.edges.filter((candidate) => candidate.kind === 'finish-to-start').map((candidate) => candidate.id))
      .toEqual(['step-1-step-2'])
  })

  it('keeps a cross-lane dependency chain left→right while unrelated roots stack below', () => {
    const before = makeTask({ id: 'before', title: '外部前置', order: 0 })
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 1 })
    const first = makeTask({ id: 'step-1', parentId: 'goal', title: '第一步：准备', order: 2 })
    const second = makeTask({ id: 'step-2', parentId: 'goal', title: '第二步：执行', order: 3 })
    const after = makeTask({ id: 'after', title: '外部后续', order: 4 })
    const related = makeTask({ id: 'related', title: '树外关联任务', order: 5 })
    const model = buildDependencyGraph(snapshot([before, goal, first, second, after, related], [
      dependency('before-first', 'before', 'step-1'),
      dependency('first-second', 'step-1', 'step-2'),
      dependency('second-after', 'step-2', 'after'),
      dependency('first-related', 'step-1', 'related', 'related'),
    ]))

    expect(nodeOf(model, 'before').x).toBeLessThan(nodeOf(model, 'step-1').x)
    expect(nodeOf(model, 'step-1').x).toBeLessThan(nodeOf(model, 'step-2').x)
    expect(nodeOf(model, 'step-2').x).toBeLessThan(nodeOf(model, 'after').x)
    expect(nodeOf(model, 'goal').y).toBeLessThan(nodeOf(model, 'related').y)
    expect(nodeOf(model, 'related').x).toBe(nodeOf(model, 'before').x)
    expect(nodeOf(model, 'related').y).toBeGreaterThanOrEqual(model.groups[0].y + model.groups[0].height)
    expect(nodeOf(model, 'goal').y).toBe(nodeOf(model, 'before').y)
    expect(model.groups).toHaveLength(1)
    expect(model.groups[0].taskIds).toEqual(['goal', 'step-1', 'step-2'])
    expectNoForeignNodeInGroups(model)
  })

  it('confines nested parent-child groups to their own cluster columns and exact subtree members', () => {
    const goal = makeTask({ id: 'goal', title: '目标', order: 0 })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '子目标', order: 1 })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: '孙步骤', order: 2 })
    const other = makeTask({ id: 'other', title: '另一棵树', order: 3 })
    const otherChild = makeTask({ id: 'other-child', parentId: 'other', title: '另一棵树的步骤', order: 4 })
    const model = buildDependencyGraph(snapshot([goal, child, grandchild, other, otherChild], [
      dependency('child-grandchild', 'child', 'grandchild'),
    ]))

    // MIGRATED GROUP PIN: the root box still owns the whole cluster, and the
    // nested parent additionally owns exactly its own DFS subtree.
    expect(model.groups.map((group) => group.taskId)).toEqual(['goal', 'child', 'other'])
    expect(groupOf(model, 'goal')).toMatchObject({
      title: '目标', kind: 'root', depth: 0, taskIds: ['goal', 'child', 'grandchild'],
    })
    expect(groupOf(model, 'child')).toMatchObject({
      title: '子目标', kind: 'nested', depth: 1, taskIds: ['child', 'grandchild'],
    })
    expect(groupOf(model, 'other')).toMatchObject({
      title: '另一棵树', kind: 'root', depth: 0, taskIds: ['other', 'other-child'],
    })
    expectNoForeignNodeInGroups(model)
    // MIGRATED O1 PIN: the two unrelated root clusters share one x and stack.
    expect(nodeOf(model, 'other').x).toBe(nodeOf(model, 'goal').x)
    expect(nodeOf(model, 'other').y).toBeGreaterThanOrEqual(groupOf(model, 'goal').y + groupOf(model, 'goal').height)
    // MIGRATED GEOMETRY PIN: a single-child chain nests BELOW its parent and
    // keeps one centered column, while unrelated root clusters stack vertically.
    expect(nodeOf(model, 'child').y).toBeGreaterThan(nodeOf(model, 'goal').y)
    expect(nodeOf(model, 'grandchild').y).toBeGreaterThan(nodeOf(model, 'child').y)
    // MIGRATED BAND PIN: parent bands are whole boxes, so their centers align
    // with a single-child column rather than sharing a node rect's left edge.
    expect(nodeOf(model, 'grandchild').x + nodeOf(model, 'grandchild').width / 2)
      .toBeCloseTo(nodeOf(model, 'child').x + nodeOf(model, 'child').width / 2, 1)
    expect(nodeOf(model, 'grandchild').x + nodeOf(model, 'grandchild').width / 2)
      .toBeCloseTo(nodeOf(model, 'goal').x + nodeOf(model, 'goal').width / 2, 1)
    expect(intersects(groupOf(model, 'child'), nodeOf(model, 'other-child'))).toBe(false)
  })

  it('draws every parent sub-box with exact DFS members while peer roots stay outside', () => {
    const goal = makeTask({ id: 'goal', title: '目标', order: 0 })
    const childA = makeTask({ id: 'child-a', parentId: 'goal', title: '子目标 A', order: 1 })
    const grandA = makeTask({ id: 'grand-a', parentId: 'child-a', title: '孙步骤 A', order: 2 })
    const childB = makeTask({ id: 'child-b', parentId: 'goal', title: '子目标 B', order: 3 })
    const grandB = makeTask({ id: 'grand-b', parentId: 'child-b', title: '孙步骤 B', order: 4 })
    const related = makeTask({ id: 'related', title: '树外关联任务', order: 5 })
    const model = buildDependencyGraph(snapshot([goal, childA, grandA, childB, grandB, related], [
      dependency('child-a-grand-a', 'child-a', 'grand-a'),
      dependency('child-b-grand-b', 'child-b', 'grand-b'),
      dependency('child-a-related', 'child-a', 'related', 'related'),
    ]))

    expect(model.groups.map((group) => group.taskId)).toEqual(['goal', 'child-a', 'child-b'])
    const rootBox = groupOf(model, 'goal')
    const childABox = groupOf(model, 'child-a')
    const childBBox = groupOf(model, 'child-b')
    expect(rootBox).toMatchObject({ title: '目标', kind: 'root', depth: 0 })
    expect(new Set(rootBox.taskIds)).toEqual(new Set(['goal', 'child-a', 'grand-a', 'child-b', 'grand-b']))
    expect(childABox).toMatchObject({ title: '子目标 A', kind: 'nested', depth: 1, taskIds: ['child-a', 'grand-a'] })
    expect(childBBox).toMatchObject({ title: '子目标 B', kind: 'nested', depth: 1, taskIds: ['child-b', 'grand-b'] })
    expect(childABox.taskIds).not.toContain('child-b')
    expect(intersects(childABox, nodeOf(model, 'child-b'))).toBe(false)
    expect(intersects(childABox, nodeOf(model, 'grand-b'))).toBe(false)
    for (const taskId of rootBox.taskIds) {
      expect(contains(rootBox, nodeOf(model, taskId)), `root box misses ${taskId}`).toBe(true)
    }
    expectNoForeignNodeInGroups(model)

    // MIGRATED O1 PIN: child-a / child-b have NO sequence link between them,
    // so they stack vertically at one x; each nested chain keeps one column.
    const y = (id: string) => nodeOf(model, id).y
    expect(nodeOf(model, 'child-a').x).toBe(nodeOf(model, 'child-b').x)
    expect(y('child-a')).toBeLessThan(y('child-b'))
    expect(y('grand-a')).toBeLessThan(y('grand-b'))
    expect(y('goal')).toBeLessThan(y('child-a'))
    expect(y('child-a')).toBeLessThan(y('grand-a'))
    expect(nodeOf(model, 'grand-a').x + nodeOf(model, 'grand-a').width / 2)
      .toBeCloseTo(nodeOf(model, 'child-a').x + nodeOf(model, 'child-a').width / 2, 1)
    expect(nodeOf(model, 'grand-b').x + nodeOf(model, 'grand-b').width / 2)
      .toBeCloseTo(nodeOf(model, 'child-b').x + nodeOf(model, 'child-b').width / 2, 1)
    expect(nodeOf(model, 'grand-a').y + nodeOf(model, 'grand-a').height)
      .toBeLessThan(nodeOf(model, 'child-b').y)
    expect(intersects(childABox, childBBox), 'parallel sibling boxes stay disjoint').toBe(false)

    // MIGRATED O1 PIN: the related-only root is an unrelated root cluster, so
    // it stacks below the goal box at the same x instead of forming a peer lane.
    expect(nodeOf(model, 'related').x).toBe(nodeOf(model, 'goal').x)
    expect(nodeOf(model, 'related').y).toBeGreaterThanOrEqual(rootBox.y + rootBox.height)
    expect(model.groups.every((group) => !group.taskIds.includes('related'))).toBe(true)
    expect(model.hiddenRelationTaskCount).toBe(0)
    expect(model.width).toBeGreaterThanOrEqual(Math.max(
      ...model.nodes.map((node) => node.x + node.width),
      ...model.groups.map((group) => group.x + group.width),
    ))
    expect(model.height).toBeGreaterThanOrEqual(Math.max(
      ...model.nodes.map((node) => node.y + node.height),
      ...model.groups.map((group) => group.y + group.height),
    ))
  })

  it('keeps filtering and hidden-neighbor semantics in the lane layout', () => {
    const model = buildDependencyGraph(peerLaneSnapshot(), new Set(['goal', 'step-1', 'related']))

    // MIGRATED COUNT PIN: `goal` is a band, while `related`/`step-1` are leaf
    // node rects. One canonical target per visible task remains.
    expect(targetIds(model)).toEqual(['goal', 'related', 'step-1'])
    expect(model.edges.map((edge) => edge.id)).toEqual(['step-1-related'])
    // The hidden successor of step-1 is still a real hidden neighbor (unchanged semantics).
    expect(model.hiddenRelationTaskCount).toBe(1)
    expect(model.groups).toHaveLength(1)
    expectNoForeignNodeInGroups(model)
    // MIGRATED O1 PIN: the related-only root stacks below the goal box at one x.
    const goalBox = model.groups[0]
    expect(nodeOf(model, 'related').x).toBe(goalBox.x)
    expect(nodeOf(model, 'related').y).toBeGreaterThanOrEqual(goalBox.y + goalBox.height)
  })

  // P1: every earlier fixture stopped at a leaf grandchild, leaving box-in-box
  // unpinned. A depth-2 parent with visible children must own its own nested
  // box, stacked inside both ancestor boxes, with exact members and no foreign
  // node crossing any boundary.
  it('stacks nested sub-boxes for a depth-2 parent and confines every visible member', () => {
    const goal = makeTask({ id: 'goal', title: '目标', order: 0 })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '子目标', order: 1 })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: '孙目标', order: 2 })
    const greatA = makeTask({ id: 'great-a', parentId: 'grandchild', title: '曾孙步骤 A', order: 3 })
    const greatB = makeTask({ id: 'great-b', parentId: 'grandchild', title: '曾孙步骤 B', order: 4 })
    const sibling = makeTask({ id: 'sibling', parentId: 'goal', title: '同级步骤', order: 5 })
    const model = buildDependencyGraph(snapshot([goal, child, grandchild, greatA, greatB, sibling], [
      dependency('grandchild-great-a', 'grandchild', 'great-a'),
      dependency('great-a-great-b', 'great-a', 'great-b'),
    ]))

    expect(model.groups.map((group) => group.taskId)).toEqual(['goal', 'child', 'grandchild'])
    const rootBox = groupOf(model, 'goal')
    const childBox = groupOf(model, 'child')
    const grandBox = groupOf(model, 'grandchild')
    expect(rootBox).toMatchObject({ kind: 'root', depth: 0 })
    expect(new Set(rootBox.taskIds)).toEqual(new Set(['goal', 'child', 'grandchild', 'great-a', 'great-b', 'sibling']))
    expect(childBox).toMatchObject({ kind: 'nested', depth: 1 })
    expect(new Set(childBox.taskIds)).toEqual(new Set(['child', 'grandchild', 'great-a', 'great-b']))
    expect(grandBox).toMatchObject({ kind: 'nested', depth: 2 })
    expect(new Set(grandBox.taskIds)).toEqual(new Set(['grandchild', 'great-a', 'great-b']))

    // Box-in-box confinement, not just membership: each nested rectangle sits
    // entirely inside its parent rectangle.
    expect(contains(rootBox, childBox), 'child box escapes root box').toBe(true)
    expect(contains(rootBox, grandBox), 'grandchild box escapes root box').toBe(true)
    expect(contains(childBox, grandBox), 'grandchild box escapes child box').toBe(true)
    for (const taskId of grandBox.taskIds) {
      expect(contains(grandBox, nodeOf(model, taskId)), `grandchild box misses ${taskId}`).toBe(true)
      expect(contains(childBox, nodeOf(model, taskId)), `child box misses ${taskId}`).toBe(true)
      expect(contains(rootBox, nodeOf(model, taskId)), `root box misses ${taskId}`).toBe(true)
    }
    expect(intersects(grandBox, nodeOf(model, 'sibling')), 'sibling leaks into the depth-2 box').toBe(false)
    expectNoForeignNodeInGroups(model)
  })
})

describe('box-anchored edge rects', () => {
  it('anchors a parent endpoint to its own group box and a leaf endpoint to its node rect', () => {
    const model = buildDependencyGraph(boxAnchorSnapshot())
    const firstBox = rectOf(groupOf(model, 'first'))
    const secondBox = rectOf(groupOf(model, 'second'))

    const parentToLeaf = edgeOf(model, 'first-after')
    expect(parentToLeaf.fromRect).toEqual(firstBox)
    expect(model.nodes.some((node) => node.taskId === 'first'), 'parent has no node rect').toBe(false)
    expect(parentToLeaf.toRect).toEqual(rectOf(nodeOf(model, 'after')))

    const leafToParent = edgeOf(model, 'before-second')
    expect(leafToParent.fromRect).toEqual(rectOf(nodeOf(model, 'before')))
    expect(leafToParent.toRect).toEqual(secondBox)
    expect(model.nodes.some((node) => node.taskId === 'second'), 'parent has no node rect').toBe(false)
  })

  it('anchors both parent endpoints to their own group boxes', () => {
    const model = buildDependencyGraph(boxAnchorSnapshot())
    const edge = edgeOf(model, 'first-second')

    expect(edge.fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edge.toRect).toEqual(rectOf(groupOf(model, 'second')))
    expect(model.nodes.some((node) => node.taskId === 'first' || node.taskId === 'second')).toBe(false)
  })

  it('keeps box anchors for parent endpoints even when the other endpoint lies inside the box', () => {
    const model = buildDependencyGraph(boxAnchorSnapshot())

    // The parent→child edge is internal to first's sub-box, but the parent is
    // still represented by its whole box (no same-name inner node fallback).
    const inside = edgeOf(model, 'first-grand')
    expect(inside.fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(inside.toRect).toEqual(rectOf(nodeOf(model, 'grand')))
    expect(model.nodes.some((node) => node.taskId === 'first')).toBe(false)

    // A root box contains its child box; both parent endpoints stay box-anchored.
    const rootToChild = edgeOf(model, 'goal-first')
    expect(rootToChild.fromRect).toEqual(rectOf(groupOf(model, 'goal')))
    expect(rootToChild.toRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(model.nodes.some((node) => node.taskId === 'goal' || node.taskId === 'first')).toBe(false)
  })

  it('keeps a related link non-directional while anchoring its parent endpoint to the box', () => {
    const model = buildDependencyGraph(boxAnchorSnapshot())
    const edge = edgeOf(model, 'first-related')

    expect(edge.kind).toBe('related')
    expect(edge.fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edge.toRect).toEqual(rectOf(nodeOf(model, 'related')))
    expect(contains(groupOf(model, 'first'), nodeOf(model, 'related'))).toBe(false)
    expect(traceDependencyGraph(model, 'first').related).toEqual(new Set(['related']))
    expect(traceDependencyGraph(model, 'first').upstream).toEqual(new Set(['goal']))
    expect(traceDependencyGraph(model, 'first').downstream).toEqual(new Set(['second', 'grand', 'after']))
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
    // MIGRATED SCALE PIN: every one of the 200 edges still carries finite anchors.
    expect(model.edges.every((edge) => edge.fromRect.width > 0 && edge.fromRect.height > 0
      && edge.toRect.width > 0 && edge.toRect.height > 0)).toBe(true)
    expect(traceDependencyGraph(model, 'task-000').downstream.size).toBe(119)
    expect(model).toEqual(buildDependencyGraph(snapshot(tasks, dependencies)))
    expect(model.nodes.every((node) => node.x >= 0 && node.y >= 0 && node.width > 0 && node.height > 0)).toBe(true)
  })
})

describe('graph-hidden tasks (third buildDependencyGraph argument)', () => {
  it('leaves graph-hidden tasks out of nodes, groups and edges', () => {
    const a = makeTask({ id: 'a', title: '甲' })
    const b = makeTask({ id: 'b', title: '乙' })
    const c = makeTask({ id: 'c', title: '丙' })
    const input = snapshot([a, b, c], [
      dependency('a-b', 'a', 'b'),
      dependency('b-c', 'b', 'c'),
      dependency('a-c', 'a', 'c'),
    ])

    const model = buildDependencyGraph(input, undefined, new Set(['b']))

    expect(targetIds(model)).toEqual(['a', 'c'])
    expect(model.taskIds).toEqual(['a', 'c'])
    expect(model.edges.map((edge) => edge.id)).toEqual(['a-c'])
  })

  it('does not count graph-hidden endpoints as filter-hidden neighbours', () => {
    const a = makeTask({ id: 'a', title: '甲' })
    const b = makeTask({ id: 'b', title: '乙' })
    const input = snapshot([a, b], [dependency('a-b', 'a', 'b')])

    const graphHidden = buildDependencyGraph(input, new Set(['a', 'b']), new Set(['b']))
    expect(graphHidden.hiddenRelationTaskCount).toBe(0)
    expect(targetIds(graphHidden)).toEqual(['a'])

    const filterHidden = buildDependencyGraph(input, new Set(['a']))
    expect(filterHidden.hiddenRelationTaskCount).toBe(1)
  })

  it('keeps unfinished children of a graph-hidden done parent as top-level targets', () => {
    const parent = makeTask({ id: 'p', title: '已完成上级', lifecycle: 'done' })
    const open = makeTask({ id: 'u', parentId: 'p', title: '未完成子任务' })
    const done = makeTask({ id: 'd', parentId: 'p', title: '已完成子任务', lifecycle: 'done' })

    const model = buildDependencyGraph(snapshot([parent, open, done]), undefined, new Set(['p', 'd']))

    expect(targetIds(model)).toEqual(['u'])
    expect(model.taskIds).toEqual(['u'])
    expect(model.nodes.map((node) => node.taskId)).toEqual(['u'])
    expect(model.groups.some((group) => group.taskIds.includes('u'))).toBe(false)
  })
})

describe('archived and discarded endpoints (graph-hidden notice)', () => {
  it('does not count archived or discarded endpoints as filter-hidden neighbours', () => {
    const active = makeTask({ id: 'a', title: '甲' })
    const archived = makeTask({ id: 'arch', title: '归档', lifecycle: 'archived' })
    const discarded = makeTask({ id: 'disc', title: '废弃', lifecycle: 'discarded' })
    const input = snapshot([active, archived, discarded], [
      dependency('a-arch', 'arch', 'a'),
      dependency('a-disc', 'a', 'disc'),
    ])

    // They are not hidden by a filter: no filter can bring them back (归档 view only).
    const model = buildDependencyGraph(input, new Set(['a']))
    expect(model.hiddenRelationTaskCount).toBe(0)
  })
})

describe('user-entered progress facts', () => {
  it('carries progress facts onto nodes and groups', () => {
    const parent = makeTask({ id: 'parent', title: '准备旅行', progressCurrent: 2, progressTotal: 4 })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '购买车票', progressCurrent: 3, progressTotal: 5 })
    const plain = makeTask({ id: 'plain', title: '没有进度' })
    const legacy = makeTask({ id: 'legacy', title: '旧任务' })
    delete (legacy as Partial<Task>).progressCurrent
    delete (legacy as Partial<Task>).progressTotal

    const model = buildDependencyGraph(snapshot([parent, child, plain, legacy]))

    expect(model.nodes.find((node) => node.taskId === 'child')?.progress).toEqual({ current: 3, total: 5 })
    expect(model.groups.find((group) => group.taskId === 'parent')?.progress).toEqual({ current: 2, total: 4 })
    expect(model.nodes.find((node) => node.taskId === 'plain')?.progress).toBeNull()
    expect(model.nodes.find((node) => node.taskId === 'legacy')?.progress).toBeNull()
  })
})

describe('acceptance criteria in the graph model', () => {
  const criterion = (id: string, satisfied: boolean) => ({ id, text: id, required: true, satisfied })

  it('carries satisfied/total for tasks with criteria and null for tasks without', () => {
    const model = buildDependencyGraph(snapshot([
      makeTask({ id: 'goal', title: '目标', order: 0, criteria: [criterion('g1', true), criterion('g2', false), criterion('g3', true)] }),
      makeTask({ id: 'child', parentId: 'goal', title: '子任务', order: 1, criteria: [criterion('c1', true)] }),
      makeTask({ id: 'plain', title: '没有验收条件', order: 2 }),
    ]))
    expect(nodeOf(model, 'goal').criteria).toEqual({ satisfied: 2, total: 3 })
    expect(nodeOf(model, 'child').criteria).toEqual({ satisfied: 1, total: 1 })
    expect(nodeOf(model, 'plain').criteria).toBeNull()
  })
})
