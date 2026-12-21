import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app'
import { UndoConflict } from '../src/server/undo'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

const apps: FastifyInstance[] = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

function apiHarness(tasks: Task[] = []) {
  const harness = createCommandHarness(tasks)
  const app = createApp({ store: harness.store, service: harness.service })
  apps.push(app)
  return {
    ...harness,
    app,
    post: (operations: Operation[]) => app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: { expectedRevision: harness.store.read().revision, operations },
    }),
  }
}

type Harness = ReturnType<typeof apiHarness>

function undo(changeSetId: string, operationIndex?: number): Operation {
  return Object.assign(
    { type: 'changeset.undo' as const, changeSetId },
    operationIndex === undefined ? {} : { operationIndex },
  ) as Operation
}

function task(id: string, parentId: string | null = null): Task {
  return makeTask({ id, title: id.toUpperCase(), parentId })
}

function chain(ids: string[]): Operation[] {
  return ids.slice(1).map((successorId, index) => ({
    type: 'dependency.add' as const,
    predecessorId: ids[index],
    successorId,
    kind: 'finish-to-start' as const,
    role: 'sequence' as const,
    source: 'human-report' as const,
  }))
}

function edges(snapshot: WorkspaceSnapshot): string[] {
  return snapshot.dependencies.map((dependency) =>
    `${dependency.predecessorId}→${dependency.successorId}`)
}

function state(harness: Harness) {
  return {
    snapshot: harness.store.read(),
    history: harness.store.listChangeSets(),
    commitCount: harness.store.commitCount,
  }
}

const dependencyCycleCopy = /^撤销后依赖关系会形成循环：(?:A → B → A|B → A → B)。请先移除其中一条关系再撤销。$/

/** Exactly buildSequenceReorderOperations' step-reorder batch for A→B→C → B→A→C. */
function reorderBatch(harness: Harness) {
  harness.execute(chain(['a', 'b', 'c']))
  return harness.execute([
    { type: 'dependency.remove', dependencyId: 'dependency-1' },
    { type: 'dependency.remove', dependencyId: 'dependency-2' },
    {
      type: 'dependency.add', predecessorId: 'b', successorId: 'a',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    },
    {
      type: 'dependency.add', predecessorId: 'a', successorId: 'c',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    },
  ])
}

describe('final wave: post-inverse structural invariants (F1)', () => {
  it('rejects the step-reorder batch op-0 undo with an honest 400 cycle text and no writes, but allows op 2', async () => {
    const harness = apiHarness([task('a'), task('b'), task('c')])
    const batch = reorderBatch(harness)
    expect(batch).toBeDefined()
    expect(edges(harness.store.read())).toEqual(['b→a', 'a→c'])
    const before = state(harness)

    const response = await harness.post([undo(batch.changeSetId, 0)])
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatch(dependencyCycleCopy)
    expect(response.json().error).not.toMatch(/Cannot undo|409|冲突/)
    expect(state(harness)).toEqual(before)

    // The safe operation stays undoable and leaves a graph the command path accepts.
    const safe = await harness.post([undo(batch.changeSetId, 2)])
    expect(safe.statusCode).toBe(200)
    expect(edges(harness.store.read())).toEqual(['a→c'])
    expect(() => harness.execute([
      { type: 'dependency.add', predecessorId: 'c', successorId: 'b', source: 'human-report' },
    ])).not.toThrow()
    expect(edges(harness.store.read())).toEqual(['a→c', 'c→b'])
  })

  it('rejects a per-operation undo whose inverse creates a task-hierarchy cycle', async () => {
    // Start B.parent=C, C.parent=A, A=root; after the batch B=root and A.parent=B.
    const harness = apiHarness([
      task('b', 'c'), task('c', 'a'), task('a'),
    ])
    const batch = harness.execute([
      { type: 'task.move', taskId: 'b', parentId: null, order: 0 },
      { type: 'task.move', taskId: 'a', parentId: 'b', order: 0 },
    ])
    const before = state(harness)

    const response = await harness.post([undo(batch.changeSetId, 0)])
    expect(response.statusCode).toBe(400)
    expect(response.json().error)
      .toBe('撤销后任务层级会形成循环：B → C → A → B。请先调整层级再撤销。')
    expect(state(harness)).toEqual(before)
  })

  it('rejects a per-operation undo whose inverse duplicates a dependency edge', async () => {
    const harness = apiHarness([task('a'), task('b')])
    harness.execute([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'b', source: 'human-report' },
    ])
    const batch = harness.execute([
      { type: 'dependency.remove', dependencyId: 'dependency-1' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'b', source: 'human-report' },
    ])
    expect(edges(harness.store.read())).toEqual(['a→b'])
    const before = state(harness)

    const response = await harness.post([undo(batch.changeSetId, 0)])
    expect(response.statusCode).toBe(400)
    expect(response.json().error)
      .toBe('撤销后会出现重复的依赖关系：「B」依赖于「A」。请先移除重复关系再撤销。')
    expect(state(harness)).toEqual(before)
  })

  it('rejects a WHOLE undo whose restoration creates a cycle after a later changeset added an edge', async () => {
    const harness = apiHarness([task('a'), task('b')])
    harness.execute([
      { type: 'dependency.add', predecessorId: 'a', successorId: 'b', source: 'human-report' },
    ])
    const batchOne = harness.execute([
      { type: 'dependency.remove', dependencyId: 'dependency-1' },
    ])
    harness.execute([
      { type: 'dependency.add', predecessorId: 'b', successorId: 'a', source: 'human-report' },
    ])
    expect(edges(harness.store.read())).toEqual(['b→a'])
    const before = state(harness)

    const response = await harness.post([undo(batchOne.changeSetId)])
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatch(dependencyCycleCopy)
    expect(state(harness)).toEqual(before)
  })
})

describe('final wave: content-based undo preflight (F3)', () => {
  const entry = { kind: 'human-report' as const, summary: 'Batch note' }

  it('accepts a per-operation re-undo after a redo and deep-equals the reference harness', () => {
    const harness = apiHarness([makeTask({ id: 't', title: 'Before' })])
    const batch = harness.execute([
      { type: 'task.update', taskId: 't', patch: { title: 'After' } },
      { type: 'progress.add', taskId: 't', entry },
    ])
    const compensation = harness.execute([undo(batch.changeSetId, 0)])
    harness.execute([undo(compensation.changeSetId)])

    const result = harness.execute([undo(batch.changeSetId, 0)])
    expect(result).toEqual({
      revision: 4, changeSetId: 'change-set-4', changedTaskIds: ['t'],
      undoState: expect.any(Object),
    })
    expect(harness.store.getChangeSet(result.changeSetId))
      .toMatchObject({ undoOf: batch.changeSetId, undoOperationIndex: 0 })

    // Reference harness: the same net state (as if only progress.add had landed),
    // with the same revision/updatedAt bookkeeping of four real commands.
    const reference = createCommandHarness([makeTask({ id: 't', title: 'Before' })])
    reference.execute([
      { type: 'task.update', taskId: 't', patch: { title: 'After' } },
      { type: 'progress.add', taskId: 't', entry },
    ])
    reference.execute([{ type: 'task.update', taskId: 't', patch: { title: 'Before' } }])
    reference.execute([{ type: 'task.update', taskId: 't', patch: { title: 'After' } }])
    reference.execute([{ type: 'task.update', taskId: 't', patch: { title: 'Before' } }])
    expect(harness.store.read()).toEqual(reference.store.read())
  })

  it('accepts a whole undo → redo → whole undo of the original changeset', () => {
    const harness = apiHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
    ])
    const wholeUndo = harness.execute([undo(batch.changeSetId)])
    harness.execute([undo(wholeUndo.changeSetId)])
    expect(harness.store.read().tasks.map((candidate) => candidate.title))
      .toEqual(['Anchor AI', 'Created'])

    const result = harness.execute([undo(batch.changeSetId)])
    expect(result).toEqual({
      revision: 4, changeSetId: 'change-set-4', changedTaskIds: ['anchor', 'created'],
      undoState: expect.any(Object),
    })
    expect(harness.store.read().tasks).toEqual([
      expect.objectContaining({ id: 'anchor', title: 'Anchor before', revision: 4 }),
    ])
    expect(harness.store.read().dependencies).toEqual([])
  })

  it('still raises UndoConflict for a genuine later content edit on BOTH undo shapes, with no writes', () => {
    const harness = apiHarness([makeTask({ id: 't', title: 'Before' })])
    const batch = harness.execute([
      { type: 'task.update', taskId: 't', patch: { title: 'After' } },
      { type: 'progress.add', taskId: 't', entry },
    ])
    harness.execute([{ type: 'task.update', taskId: 't', patch: { title: 'Genuine later' } }])

    for (const operation of [undo(batch.changeSetId), undo(batch.changeSetId, 0)]) {
      const before = state(harness)
      expect(() => harness.execute([operation])).toThrow(UndoConflict)
      expect(state(harness)).toEqual(before)
    }
  })
})

describe('final wave: localized UndoConflict diagnoses (F4)', () => {
  it('labels every entity type in Chinese and uses the localized reasons', () => {
    expect(new UndoConflict('cs', 'task', 't').message)
      .toBe('无法撤销变更集 cs 的任务 t：该实体在这次变更之后又被修改，无法撤销')
    expect(new UndoConflict('cs', 'dependency', 'd').message)
      .toBe('无法撤销变更集 cs 的依赖关系 d：该实体在这次变更之后又被修改，无法撤销')
    expect(new UndoConflict('cs', 'progress-entry', 'p').message)
      .toBe('无法撤销变更集 cs 的进展记录 p：该实体在这次变更之后又被修改，无法撤销')
    expect(new UndoConflict('cs', 'task', 't', '撤销后会让引用它的数据悬空，无法撤销').message)
      .toBe('无法撤销变更集 cs 的任务 t：撤销后会让引用它的数据悬空，无法撤销')
  })

  it('surfaces the Chinese 409 revision-conflict diagnosis through the real API', async () => {
    const harness = apiHarness([makeTask({ id: 't', title: 'Before' })])
    const batch = harness.execute([
      { type: 'task.update', taskId: 't', patch: { title: 'After' } },
    ])
    harness.execute([{ type: 'task.update', taskId: 't', patch: { title: 'Later edit' } }])

    const response = await harness.post([undo(batch.changeSetId)])
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: '无法撤销变更集 change-set-1 的任务 t：该实体在这次变更之后又被修改，无法撤销',
    })
  })

  it('surfaces the Chinese 409 orphan diagnosis through the real API', async () => {
    const harness = apiHarness([makeTask({ id: 'anchor' })])
    const created = harness.execute([
      { type: 'task.create', input: { id: 'target', title: 'Referenced task' } },
    ])
    harness.execute([
      { type: 'dependency.add', predecessorId: 'anchor', successorId: 'target', source: 'human-report' },
    ])

    const response = await harness.post([undo(created.changeSetId)])
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: '无法撤销变更集 change-set-1 的依赖关系 dependency-1：撤销后会让引用它的数据悬空，无法撤销',
    })
  })
})
