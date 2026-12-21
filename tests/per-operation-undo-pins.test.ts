import { describe, expect, it } from 'vitest'
import { PermissionDenied, ValidationError } from '../src/server/command-service'
import { UndoConflict } from '../src/server/undo'
import type { ChangeSet, EntityChange, Operation } from '../src/shared/commands'
import type { Actor, ProgressEntry, Task } from '../src/shared/model'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant', sessionId: 'session-1' }

type AttributedChange = EntityChange & { operationIndexes?: number[] }
type IndexedChangeSet = ChangeSet & { undoOperationIndex?: number }

/** Optional field cast keeps these pins runnable on BASE (where the field does not exist yet). */
function undoOperation(changeSetId: string, operationIndex?: number): Operation {
  return Object.assign(
    { type: 'changeset.undo' as const, changeSetId },
    operationIndex === undefined ? {} : { operationIndex },
  ) as Operation
}

function attributedChanges(changeSetId: string, harness: ReturnType<typeof createCommandHarness>) {
  return harness.store.getChangeSet(changeSetId)!.changes as AttributedChange[]
}

function attributionList(changeSetId: string, harness: ReturnType<typeof createCommandHarness>) {
  return attributedChanges(changeSetId, harness).map(
    (change) => [`${change.entityType}:${change.entityId}`, change.operationIndexes] as const,
  )
}

function completionFamily(): Task[] {
  return [
    makeTask({ id: 'parent', title: 'Parent', templateId: 'development', stageId: 'implement' }),
    makeTask({ id: 'child-1', parentId: 'parent', title: 'Child 1', lifecycle: 'done', stageId: 'acceptance' }),
    makeTask({ id: 'child-2', parentId: 'parent', title: 'Child 2', stageId: 'acceptance' }),
    makeTask({ id: 'unrelated', title: 'Unrelated before' }),
  ]
}

describe('per-operation attribution', () => {
  it('records the operation indexes that touched each entity, keeping first before and last after', () => {
    const harness = createCommandHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
      { type: 'task.update', taskId: 'created', patch: { title: 'Created renamed' } },
      {
        type: 'dependency.add', predecessorId: 'anchor', successorId: 'created',
        source: 'human-report',
      },
      {
        type: 'progress.add', taskId: 'anchor',
        entry: { kind: 'human-report', summary: 'Batch note' },
      },
    ])

    expect(attributionList(batch.changeSetId, harness)).toEqual([
      ['task:created', [0, 2]],
      ['task:anchor', [1]],
      ['dependency:dependency-1', [3]],
      ['progress-entry:progress-entry-1', [4]],
    ])
    const created = attributedChanges(batch.changeSetId, harness)
      .find((change) => change.entityId === 'created')!
    expect(created.before).toBeNull()
    expect(created.after).toMatchObject({ title: 'Created renamed', revision: 1 })
    expect(harness.store.getChangeSet(batch.changeSetId)!.operations).toHaveLength(5)
  })

  it('attributes task.complete auto-advance and its system provenance to that same operation', () => {
    const harness = createCommandHarness(completionFamily())
    const batch = harness.execute([
      { type: 'task.update', taskId: 'unrelated', patch: { title: 'Unrelated after' } },
      { type: 'task.complete', taskId: 'child-2' },
    ])

    expect(attributionList(batch.changeSetId, harness)).toEqual([
      ['task:unrelated', [0]],
      ['task:child-2', [1]],
      ['task:parent', [1]],
      ['progress-entry:progress-entry-1', [1]],
      ['progress-entry:progress-entry-2', [1]],
    ])
    const system = attributedChanges(batch.changeSetId, harness)
      .filter((change) => change.entityType === 'progress-entry')
      .map((change) => change.after as ProgressEntry)
      .find((entry) => entry.kind === 'system')!
    expect(system).toMatchObject({ taskId: 'parent', summary: '子任务全部完成，自动推进至待验收' })
  })
})

describe('per-operation undo', () => {
  it('undoes only one operation and leaves the workspace equal to "before that operation"', () => {
    const harness = createCommandHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const reference = createCommandHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
    ])
    reference.execute([
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
    ])

    const result = harness.execute([undoOperation(batch.changeSetId, 0)])

    expect(result).toEqual({
      revision: 2, changeSetId: 'change-set-2', changedTaskIds: ['created'],
      undoState: expect.any(Object),
    })
    const snapshot = harness.store.read()
    expect(snapshot.tasks).toEqual(reference.store.read().tasks)
    expect(snapshot.dependencies).toEqual([])
    expect(snapshot.progressEntries).toEqual([])
    const undo = harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet
    expect(undo).toMatchObject({
      undoOf: batch.changeSetId,
      undoOperationIndex: 0,
      workspaceRevision: 2,
      operations: [undoOperation(batch.changeSetId, 0)],
      changes: [{ entityType: 'task', entityId: 'created', after: null }],
      createdAt: COMMAND_NOW,
    })
    expect(harness.store.getChangeSet(batch.changeSetId)).toEqual(
      harness.store.listChangeSets().find((changeSet) => changeSet.id === batch.changeSetId),
    )
  })

  it.each([0, 1])(
    'honestly rejects operation %i when another operation in the batch touched the same entity',
    (operationIndex) => {
      const harness = createCommandHarness()
      const batch = harness.execute([
        { type: 'task.create', input: { id: 'shared', title: 'Created' } },
        { type: 'task.update', taskId: 'shared', patch: { title: 'Renamed' } },
      ])
      const before = harness.store.read()
      const history = harness.store.listChangeSets()

      expect(() => harness.execute([undoOperation(batch.changeSetId, operationIndex)]))
        .toThrow('该操作与其他操作修改了同一实体，无法单独撤销')

      expect(harness.store.read()).toEqual(before)
      expect(harness.store.listChangeSets()).toEqual(history)
      expect(harness.store.commitCount).toBe(1)
    },
  )

  it('honestly rejects a per-operation undo that touches no attributed change', () => {
    // Seeded changeset: BOTH operations exist, but only op 0 has changes.
    // This is the `touched.length === 0` branch, not a range/legacy rejection.
    const harness = createCommandHarness()
    const seeded: ChangeSet = {
      id: 'no-touched-changes',
      workspaceRevision: 1,
      actor: harness.owner,
      operations: [
        { type: 'task.create', input: { id: 'only', title: 'Only' } },
        { type: 'task.archive', taskId: 'only' },
      ],
      changes: [{
        entityType: 'task', entityId: 'only', before: null,
        after: makeTask({ id: 'only', title: 'Only', revision: 1 }),
        operationIndexes: [0],
      }],
      createdAt: COMMAND_NOW,
    }
    harness.store.commit(0, seeded)
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation(seeded.id, 1)]))
      .toThrow('该操作没有可单独撤销的变更；请整条撤销')
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)
  })

  it('honestly rejects a partially attributed changeset and leaves whole undo intact', () => {
    const harness = createCommandHarness()
    const seeded: ChangeSet = {
      id: 'partially-attributed',
      workspaceRevision: 1,
      actor: harness.owner,
      operations: [
        { type: 'task.create', input: { id: 'attributed', title: 'Attributed' } },
        { type: 'task.create', input: { id: 'unattributed', title: 'Unattributed' } },
      ],
      changes: [
        {
          entityType: 'task', entityId: 'attributed', before: null,
          after: makeTask({ id: 'attributed', title: 'Attributed', revision: 1 }),
          operationIndexes: [0],
        },
        {
          entityType: 'task', entityId: 'unattributed', before: null,
          after: makeTask({ id: 'unattributed', title: 'Unattributed', revision: 1 }),
        },
      ],
      createdAt: COMMAND_NOW,
    }
    harness.store.commit(0, seeded)
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation(seeded.id, 1)]))
      .toThrow('该变更记录过旧，无法按操作撤销；请整条撤销')
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)

    const result = harness.execute([undoOperation(seeded.id)])
    expect(result.changedTaskIds).toEqual(['unattributed', 'attributed'])
    expect(harness.store.read().tasks).toEqual([])
    expect((harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet).undoOperationIndex)
      .toBeUndefined()
  })

  it('honestly rejects an inverse that would orphan a same-batch dependency, but allows the safe order', () => {
    const harness = createCommandHarness([makeTask({ id: 'anchor' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'target', title: 'Referenced task' } },
      {
        type: 'dependency.add', predecessorId: 'anchor', successorId: 'target',
        source: 'human-report',
      },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation(batch.changeSetId, 0)]))
      .toThrow(UndoConflict)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)

    harness.execute([undoOperation(batch.changeSetId, 1)])
    expect(harness.store.read().dependencies).toEqual([])
    const result = harness.execute([undoOperation(batch.changeSetId, 0)])
    expect(harness.store.read().tasks.map((task) => task.id)).toEqual(['anchor'])
    expect((harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet).undoOperationIndex)
      .toBe(0)
  })

  it('preflights only the selected subset for revision conflicts', () => {
    const harness = createCommandHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
    ])
    harness.execute([
      { type: 'task.update', taskId: 'created', patch: { title: 'Created later' } },
    ])

    expect(() => harness.execute([undoOperation(batch.changeSetId, 1)])).not.toThrow()
    expect(harness.store.read().tasks.find((task) => task.id === 'anchor'))
      .toMatchObject({ title: 'Anchor before' })

    const before = harness.store.read()
    const history = harness.store.listChangeSets()
    expect(() => harness.execute([undoOperation(batch.changeSetId, 0)]))
      .toThrow(UndoConflict)
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
  })

  it.each([1, 99])('rejects out-of-range operation index %i', (operationIndex) => {
    const harness = createCommandHarness()
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'only', title: 'Only' } },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation(batch.changeSetId, operationIndex)]))
      .toThrow(/操作下标 .* 不存在.*1 条操作/)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)
  })

  it('rejects a legacy changeset without attribution but keeps whole-changeset undo available', () => {
    const harness = createCommandHarness()
    const legacy: ChangeSet = {
      id: 'legacy-changeset',
      workspaceRevision: 1,
      actor: harness.owner,
      operations: [{ type: 'task.create', input: { id: 'legacy', title: 'Legacy' } }],
      changes: [{
        entityType: 'task', entityId: 'legacy', before: null,
        after: makeTask({
          id: 'legacy', title: 'Legacy', revision: 1,
          createdAt: COMMAND_NOW, updatedAt: COMMAND_NOW,
        }),
      }],
      createdAt: COMMAND_NOW,
    }
    harness.store.commit(0, legacy)
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation('legacy-changeset', 0)]))
      .toThrow('该变更记录过旧，无法按操作撤销；请整条撤销')
    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)

    const result = harness.execute([undoOperation('legacy-changeset')])
    expect(harness.store.read().tasks).toEqual([])
    expect((harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet).undoOperationIndex)
      .toBeUndefined()
  })

  it('undoes task.complete together with its auto-advance side effects as ONE operation', () => {
    const harness = createCommandHarness(completionFamily())
    const batch = harness.execute([
      { type: 'task.update', taskId: 'unrelated', patch: { title: 'Unrelated after' } },
      { type: 'task.complete', taskId: 'child-2' },
    ])

    const result = harness.execute([undoOperation(batch.changeSetId, 1)])

    const snapshot = harness.store.read()
    expect(snapshot.tasks.find((task) => task.id === 'child-2'))
      .toMatchObject({ lifecycle: 'active', stageId: 'acceptance' })
    expect(snapshot.tasks.find((task) => task.id === 'parent'))
      .toMatchObject({ stageId: 'implement', lifecycle: 'active' })
    expect(snapshot.tasks.find((task) => task.id === 'unrelated'))
      .toMatchObject({ title: 'Unrelated after' })
    expect(snapshot.progressEntries).toEqual([])
    expect(result.changedTaskIds).toEqual(['parent', 'child-2'])
    const undo = harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet
    expect(undo.undoOperationIndex).toBe(1)
    expect(undo.undoOf).toBe(batch.changeSetId)
    expect(undo.changes.map((change) => `${change.entityType}:${change.entityId}`)).toEqual([
      'progress-entry:progress-entry-2', 'progress-entry:progress-entry-1',
      'task:parent', 'task:child-2',
    ])
  })

  it('keeps sole-operation and owner-only rules for per-operation undo', () => {
    const harness = createCommandHarness([makeTask({ id: 'task', title: 'Before' })])
    const batch = harness.execute([
      { type: 'task.update', taskId: 'task', patch: { title: 'Human edit' } },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([undoOperation(batch.changeSetId, 0)], AI_ACTOR))
      .toThrow(PermissionDenied)
    expect(() => harness.execute([
      undoOperation(batch.changeSetId, 0),
      { type: 'task.update', taskId: 'task', patch: { title: 'Mixed operation' } },
    ])).toThrow('changeset.undo must be the sole operation in its envelope')

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)
  })

  it('keeps whole-changeset undo byte-identical (no subset fields, same inverse changes)', () => {
    const harness = createCommandHarness([makeTask({ id: 'anchor', title: 'Anchor before' })])
    const batch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
    ], AI_ACTOR)
    const original = harness.store.getChangeSet(batch.changeSetId)

    const result = harness.execute([undoOperation(batch.changeSetId)])

    expect(result).toEqual({
      revision: 2, changeSetId: 'change-set-2', changedTaskIds: ['anchor', 'created'],
      undoState: expect.any(Object),
    })
    expect(harness.store.read().tasks).toEqual([
      expect.objectContaining({ id: 'anchor', title: 'Anchor before', revision: 2 }),
    ])
    const undo = harness.store.getChangeSet(result.changeSetId) as IndexedChangeSet
    expect(undo).toEqual({
      id: result.changeSetId,
      workspaceRevision: 2,
      actor: harness.owner,
      operations: [{ type: 'changeset.undo', changeSetId: batch.changeSetId }],
      changes: [
        {
          entityType: 'task', entityId: 'anchor',
          before: expect.objectContaining({ title: 'Anchor AI', revision: 1 }),
          after: expect.objectContaining({ title: 'Anchor before', revision: 2 }),
        },
        { entityType: 'task', entityId: 'created', before: expect.any(Object), after: null },
      ],
      createdAt: COMMAND_NOW,
      undoOf: batch.changeSetId,
    })
    expect(undo.undoOperationIndex).toBeUndefined()
    expect(harness.store.getChangeSet(batch.changeSetId)).toEqual(original)
  })
})
