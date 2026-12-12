import { describe, expect, it } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import {
  buildGuidedCreateOperations,
  buildAppendGuidedStepsOperations,
  buildSequenceReorderOperations,
  type GuidedCreateInput,
} from '../src/web/components/create/create-operations'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

function ids() {
  let next = 0
  return () => `generated-${++next}`
}

function input(overrides: Partial<GuidedCreateInput> = {}): GuidedCreateInput {
  return {
    title: '买牛奶', notes: '', templateId: 'simple', steps: [], sequential: true,
    relations: { parentId: null, dependsOnIds: [], successorIds: [], relatedIds: [] },
    ...overrides,
  }
}

describe('guided creation operations', () => {
  it('creates a single general task from a title without duplicate outcome or waiting inputs', () => {
    const created = buildGuidedCreateOperations(input(), ids())

    expect(created.result).toEqual({ rootTaskId: 'generated-1', hasChildren: false })
    expect(created.operations).toEqual([{
      type: 'task.create',
      input: {
        id: 'generated-1', title: '买牛奶', description: '', nextAction: '买牛奶',
        templateId: 'simple', parentId: null,
      },
    }])
    expect(created.operations[0]).not.toHaveProperty('input.outcome')
    expect(created.operations[0]).not.toHaveProperty('input.waitingFor')
  })

  it('creates an inherited decomposition and only adjacent sequence dependencies', () => {
    const created = buildGuidedCreateOperations(input({
      title: '准备周末露营', notes: '自带装备', templateId: 'development',
      steps: [
        { id: 'confirm', title: '确认日期' },
        { id: 'prepare', title: '准备装备' },
        { id: 'buy', title: '采购食物' },
      ],
    }), ids())

    expect(created.result).toEqual({ rootTaskId: 'generated-1', hasChildren: true })
    expect(created.operations[0]).toEqual({
      type: 'task.create',
      input: {
        id: 'generated-1', title: '准备周末露营', description: '自带装备', nextAction: '',
        templateId: 'development', parentId: null,
      },
    })
    expect(created.operations.slice(1, 4).map((operation) => operation.type === 'task.create' ? {
      id: operation.input.id,
      parentId: operation.input.parentId,
      templateId: operation.input.templateId,
      title: operation.input.title,
      nextAction: operation.input.nextAction,
    } : null)).toEqual([
      { id: 'confirm', parentId: 'generated-1', templateId: 'development', title: '确认日期', nextAction: '确认日期' },
      { id: 'prepare', parentId: 'generated-1', templateId: 'development', title: '准备装备', nextAction: '准备装备' },
      { id: 'buy', parentId: 'generated-1', templateId: 'development', title: '采购食物', nextAction: '采购食物' },
    ])
    expect(created.operations.slice(4)).toEqual([
      {
        type: 'dependency.add', predecessorId: 'confirm', successorId: 'prepare',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'prepare', successorId: 'buy',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      },
    ])
  })

  it('does not create dependencies between parallel steps', () => {
    const created = buildGuidedCreateOperations(input({
      steps: [{ id: 'a', title: '步骤 A' }, { id: 'b', title: '步骤 B' }], sequential: false,
    }), ids())
    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([])
  })

  it('keeps predecessor, successor and related directions explicit', () => {
    const created = buildGuidedCreateOperations(input({
      relations: {
        parentId: 'goal', dependsOnIds: ['before'], successorIds: ['after'], relatedIds: ['reference'],
      },
    }), ids())

    expect(created.operations.slice(1)).toEqual([
      {
        type: 'dependency.add', predecessorId: 'before', successorId: 'generated-1',
        kind: 'finish-to-start', role: 'manual', source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'generated-1', successorId: 'after',
        kind: 'finish-to-start', role: 'manual', source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'generated-1', successorId: 'reference',
        kind: 'related', role: 'manual', source: 'human-report',
      },
    ])
    expect(created.operations[0]).toMatchObject({ input: { parentId: 'goal' } })
  })

  it('rejects empty user-facing fields with direct Chinese guidance', () => {
    expect(() => buildGuidedCreateOperations(input({ title: '  ' }), ids())).toThrow('请输入要完成的事情')
    expect(() => buildGuidedCreateOperations(input({
      steps: [{ id: 'a', title: '有效步骤' }, { id: 'b', title: ' ' }],
    }), ids())).toThrow('第 2 步需要填写内容')
  })
})

describe('continued decomposition operations', () => {
  const sequenceSnapshot = (): WorkspaceSnapshot => ({
    revision: 1,
    tasks: [
      makeTask({ id: 'parent', title: '准备露营', templateId: 'development', stageId: 'clarify' }),
      makeTask({ id: 'old-a', parentId: 'parent', title: '确认日期', templateId: 'development', stageId: 'clarify', order: 0 }),
      makeTask({ id: 'old-b', parentId: 'parent', title: '准备装备', templateId: 'development', stageId: 'clarify', order: 1 }),
    ],
    dependencies: [{
      id: 'old-sequence', predecessorId: 'old-a', successorId: 'old-b', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 1,
    }],
    progressEntries: [],
  })

  it('appends one direct step after the existing sequence tail', () => {
    const created = buildAppendGuidedStepsOperations(sequenceSnapshot(), 'parent', input({
      title: '采购食物', templateId: 'simple',
    }), ids())

    expect(created.result).toEqual({ rootTaskId: 'generated-1', hasChildren: false })
    expect(created.operations).toEqual([
      {
        type: 'task.create',
        input: {
          id: 'generated-1', title: '采购食物', description: '', nextAction: '采购食物',
          templateId: 'development', parentId: 'parent',
        },
      },
      {
        type: 'dependency.add', predecessorId: 'old-b', successorId: 'generated-1',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      },
    ])
  })

  it('appends multiple flat steps and connects the old tail through every new step', () => {
    const created = buildAppendGuidedStepsOperations(sequenceSnapshot(), 'parent', input({
      title: '采购食物', steps: [{ id: 'load', title: '装车出发' }],
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'task.create').map((operation) =>
      operation.type === 'task.create' ? operation.input : null)).toEqual([
      { id: 'generated-1', title: '采购食物', description: '', nextAction: '采购食物', templateId: 'development', parentId: 'parent' },
      { id: 'load', title: '装车出发', description: '', nextAction: '装车出发', templateId: 'development', parentId: 'parent' },
    ])
    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'old-b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'generated-1', successorId: 'load', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
    expect(created.operations.every((operation) => operation.type !== 'task.create' || operation.input.parentId === 'parent')).toBe(true)
  })

  it('connects new steps after every tail of a parallel group', () => {
    const snapshot = sequenceSnapshot()
    snapshot.dependencies = []

    const single = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(single.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'old-a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'old-b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
    expect(single.operations.filter((operation) => operation.type === 'task.create')).toHaveLength(1)

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物', steps: [{ id: 'load', title: '装车出发' }],
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'old-a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'old-b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'generated-1', successorId: 'load', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
    expect(created.operations.filter((operation) => operation.type === 'task.create')).toHaveLength(2)
  })

  it('skips archived and discarded tails', () => {
    const snapshot = sequenceSnapshot()
    snapshot.tasks = snapshot.tasks.map((task) => {
      if (task.id === 'old-a') return { ...task, lifecycle: 'archived' as const }
      if (task.id === 'old-b') return { ...task, lifecycle: 'discarded' as const }
      return task
    })

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([])
    expect(created.operations.filter((operation) => operation.type === 'task.create')).toHaveLength(1)
  })

  it('keeps a done tail', () => {
    const snapshot = sequenceSnapshot()
    snapshot.tasks = snapshot.tasks.map((task) => {
      if (task.id === 'old-a') return { ...task, order: 1, lifecycle: 'done' as const }
      if (task.id === 'old-b') return { ...task, order: 0 }
      return task
    })
    snapshot.dependencies = [{
      id: 'old-sequence', predecessorId: 'old-b', successorId: 'old-a', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 1,
    }]

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'old-a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
  })

  it('skips a tail whose edge would form a wait-for cycle and keeps the safe tails', () => {
    // P › S, W outside, edges P → W and W → S: appending N and chaining S → N
    // gives P → N → S → W → P (P waits for its leaf N). The S tail must be
    // dropped while the unrelated active tail still gets its edge.
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const s = makeTask({ id: 's', parentId: 'parent', title: '步骤 S' })
    const safe = makeTask({ id: 'safe', parentId: 'parent', order: 1, title: '安全尾端' })
    const w = makeTask({ id: 'w', title: '外部 W' })
    const current: WorkspaceSnapshot = {
      revision: 1,
      tasks: [parent, s, safe, w],
      dependencies: [
        { id: 'p-w', predecessorId: 'parent', successorId: 'w', kind: 'finish-to-start', role: 'manual', source: 'human-report', revision: 1 },
        { id: 'w-s', predecessorId: 'w', successorId: 's', kind: 'finish-to-start', role: 'manual', source: 'human-report', revision: 1 },
      ],
      progressEntries: [],
    }
    const created = buildAppendGuidedStepsOperations(current, 'parent', input({ title: '追加步骤' }), ids())
    expect(created.operations.filter((operation) => operation.type === 'task.create')).toHaveLength(1)
    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'safe', successorId: 'generated-1',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
    expect(created.operations).not.toContainEqual({
      type: 'dependency.add', predecessorId: 's', successorId: 'generated-1',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    })
  })

  it('honours sequential: false', () => {
    const snapshot = sequenceSnapshot()
    snapshot.dependencies = []

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物', steps: [{ id: 'load', title: '装车出发' }], sequential: false,
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([])
    expect(created.operations.filter((operation) => operation.type === 'task.create')).toHaveLength(2)
  })
  const stepSnapshot = (
    steps: Array<{ id: string; lifecycle?: Task['lifecycle'] }>,
    dependencies: Dependency[],
  ): WorkspaceSnapshot => ({
    revision: 1,
    tasks: [
      makeTask({ id: 'parent', title: '准备露营' }),
      ...steps.map((step, index) => makeTask({
        id: step.id, parentId: 'parent', order: index, lifecycle: step.lifecycle ?? 'active',
      })),
    ],
    dependencies,
    progressEntries: [],
  })

  const edge = (
    id: string, predecessorId: string, successorId: string,
    source: Dependency['source'] = 'human-report',
  ): Dependency => ({
    id, predecessorId, successorId, kind: 'finish-to-start', role: 'sequence', source, revision: 1,
  })

  it('keeps an active step a tail when its only successor sibling is archived', () => {
    const snapshot = stepSnapshot([
      { id: 'a' }, { id: 'b' }, { id: 'c', lifecycle: 'archived' },
    ], [edge('sequence-ab', 'a', 'b'), edge('sequence-bc', 'b', 'c')])

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
  })

  it('keeps an active step a tail when its only successor sibling is discarded', () => {
    const snapshot = stepSnapshot([
      { id: 'a' }, { id: 'z', lifecycle: 'discarded' },
    ], [edge('sequence-az', 'a', 'z')])

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
  })

  it('ignores an ai-suggested sibling edge', () => {
    const snapshot = stepSnapshot([
      { id: 'a' }, { id: 'b' },
    ], [edge('suggested-ab', 'a', 'b', 'ai-suggested')])

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
  })

  it('still chains after a done tail', () => {
    const snapshot = stepSnapshot([
      { id: 'a' }, { id: 'b', lifecycle: 'done' },
    ], [edge('sequence-ab', 'a', 'b')])

    const created = buildAppendGuidedStepsOperations(snapshot, 'parent', input({
      title: '采购食物',
    }), ids())

    expect(created.operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'b', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
  })
})

describe('sequence reorder operations', () => {
  it('reorders parallel children without changing execution semantics', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'parent' }),
        makeTask({ id: 'a', parentId: 'parent', order: 0 }),
        makeTask({ id: 'b', parentId: 'parent', order: 1 }),
        makeTask({ id: 'c', parentId: 'parent', order: 2 }),
      ],
      dependencies: [],
      progressEntries: [],
    }

    expect(buildSequenceReorderOperations(snapshot, 'parent', ['b', 'a', 'c'])).toEqual([
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
    ])
  })

  it('reordering a parallel group with an appended sequential step changes display order only', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'parent' }),
        makeTask({ id: 'a', parentId: 'parent', order: 0 }),
        makeTask({ id: 'b', parentId: 'parent', order: 1 }),
        makeTask({ id: 'c', parentId: 'parent', order: 2 }),
      ],
      dependencies: [
        { id: 'sequence-ac', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 0 },
        { id: 'sequence-bc', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 0 },
      ],
      progressEntries: [],
    }

    expect(buildSequenceReorderOperations(snapshot, 'parent', ['b', 'a', 'c'])).toEqual([
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
    ])
  })

  it('rewires only generated sequence edges and preserves manual and related links', () => {
    const tasks: Task[] = [
      makeTask({ id: 'parent' }),
      makeTask({ id: 'a', parentId: 'parent', order: 0 }),
      makeTask({ id: 'b', parentId: 'parent', order: 1 }),
      makeTask({ id: 'c', parentId: 'parent', order: 2 }),
      makeTask({ id: 'outside', title: '手工前置' }),
    ]
    const dependencies: Dependency[] = [
      { id: 'sequence-ab', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 0 },
      { id: 'sequence-bc', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 0 },
      { id: 'manual', predecessorId: 'outside', successorId: 'a', kind: 'finish-to-start', role: 'manual', source: 'human-report', revision: 0 },
      { id: 'related', predecessorId: 'a', successorId: 'b', kind: 'related', role: 'manual', source: 'human-report', revision: 0 },
    ]
    const snapshot: WorkspaceSnapshot = { revision: 0, tasks, dependencies, progressEntries: [] }

    const operations = buildSequenceReorderOperations(snapshot, 'parent', ['c', 'a', 'b'])

    expect(operations.filter((operation) => operation.type === 'task.move')).toEqual([
      { type: 'task.move', taskId: 'c', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 2 },
    ])
    expect(operations.filter((operation) => operation.type === 'dependency.remove')).toEqual([
      { type: 'dependency.remove', dependencyId: 'sequence-bc' },
    ])
    expect(operations.filter((operation) => operation.type === 'dependency.add')).toEqual([
      { type: 'dependency.add', predecessorId: 'c', successorId: 'a', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
    ])
    expect(operations).not.toContainEqual({ type: 'dependency.remove', dependencyId: 'sequence-ab' })
    expect(operations).not.toContainEqual({ type: 'dependency.remove', dependencyId: 'manual' })
    expect(operations).not.toContainEqual({ type: 'dependency.remove', dependencyId: 'related' })
  })

  // MIGRATED (final fix wave): a manual edge across the chain no longer makes
  // the reorder fail as a whole. The rewiring is simulated against the server's
  // rules and, when it would be rejected, only the display-order moves are sent.
  it('falls back to display order when a manual dependency would make the rewiring fail', () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const tasks = [
      parent,
      makeTask({ id: 'a', parentId: 'parent', order: 0 }),
      makeTask({ id: 'b', parentId: 'parent', order: 1 }),
      makeTask({ id: 'c', parentId: 'parent', order: 2 }),
    ]
    const harness = createCommandHarness(tasks)
    harness.execute([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ])
    const before = harness.store.read()

    // A→C (manual) would be duplicated by the B,A,C rewiring: moves only.
    expect(buildSequenceReorderOperations(before, 'parent', ['b', 'a', 'c'])).toEqual([
      { type: 'task.move', taskId: 'b', parentId: 'parent', order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'parent', order: 1 },
      { type: 'task.move', taskId: 'c', parentId: 'parent', order: 2 },
    ])

    // C,B,A would make B→A close the explicit cycle A→C→B→A: moves only again,
    // and the server accepts them (the old pin expected a ValidationError).
    const operations = buildSequenceReorderOperations(before, 'parent', ['c', 'b', 'a'])
    expect(operations.every((operation) => operation.type === 'task.move')).toBe(true)
    expect(() => harness.execute(operations)).not.toThrow()
    expect(harness.store.read().dependencies).toEqual(before.dependencies)
    const moved = harness.store.read()
    for (const [order, id] of ['c', 'b', 'a'].entries()) {
      expect(moved.tasks.find((task) => task.id === id)?.order).toBe(order)
    }
    expect(harness.store.listChangeSets()).toHaveLength(2)
  })
})
