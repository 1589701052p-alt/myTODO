import { describe, expect, it } from 'vitest'
import { PermissionDenied, ValidationError } from '../src/server/command-service'
import { UndoConflict } from '../src/server/undo'
import type { Actor, Dependency } from '../src/shared/model'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant', sessionId: 'session-1' }

describe('changeset undo', () => {
  it('lets the local owner undo an AI-created task with an auditable compensating changeset', () => {
    const harness = createCommandHarness()
    const created = harness.execute([
      { type: 'task.create', input: { id: 'ai-task', title: 'AI draft' } },
    ], AI_ACTOR)
    const original = harness.store.getChangeSet(created.changeSetId)

    const result = harness.execute([
      { type: 'changeset.undo', changeSetId: created.changeSetId },
    ])

    expect(result).toEqual({
      revision: 2,
      changeSetId: 'change-set-2',
      changedTaskIds: ['ai-task'],
      undoState: expect.any(Object),
    })
    expect(harness.store.read().tasks).toEqual([])
    expect(harness.store.listChangeSets()[0]).toEqual(original)
    expect(harness.store.getChangeSet(result.changeSetId)).toMatchObject({
      workspaceRevision: 2,
      actor: harness.owner,
      operations: [{ type: 'changeset.undo', changeSetId: created.changeSetId }],
      undoOf: created.changeSetId,
      createdAt: COMMAND_NOW,
      changes: [{
        entityType: 'task',
        entityId: 'ai-task',
        before: expect.objectContaining({ id: 'ai-task', revision: 1 }),
        after: null,
      }],
    })
  })

  it('preserves a later edit to an unrelated entity and stamps the restored task freshly', () => {
    const target = makeTask({ id: 'target', title: 'Before AI' })
    const other = makeTask({ id: 'other', title: 'Other before' })
    const harness = createCommandHarness([target, other])
    const aiChange = harness.execute([
      { type: 'task.update', taskId: 'target', patch: { title: 'AI title' } },
    ], AI_ACTOR)
    harness.execute([
      { type: 'task.update', taskId: 'other', patch: { title: 'Later human title' } },
    ])

    harness.execute([{ type: 'changeset.undo', changeSetId: aiChange.changeSetId }])

    const snapshot = harness.store.read()
    expect(snapshot.tasks.find((task) => task.id === 'target')).toMatchObject({
      title: 'Before AI', revision: 3, updatedAt: COMMAND_NOW,
    })
    expect(snapshot.tasks.find((task) => task.id === 'other')).toMatchObject({
      title: 'Later human title', revision: 2,
    })
  })

  it('preflights every entity and rejects a same-entity edit without partial writes', () => {
    const first = makeTask({ id: 'first', title: 'First before' })
    const second = makeTask({ id: 'second', title: 'Second before' })
    const harness = createCommandHarness([first, second])
    const aiBatch = harness.execute([
      { type: 'task.update', taskId: 'first', patch: { title: 'First AI' } },
      { type: 'task.update', taskId: 'second', patch: { title: 'Second AI' } },
    ], AI_ACTOR)
    harness.execute([
      { type: 'task.update', taskId: 'second', patch: { title: 'Second human' } },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([
      { type: 'changeset.undo', changeSetId: aiBatch.changeSetId },
    ])).toThrow(UndoConflict)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.read().tasks.map((task) => task.title)).toEqual([
      'First AI', 'Second human',
    ])
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(2)
  })

  it('reverses every entity in a batch in reverse order with fresh revisions', () => {
    const anchor = makeTask({ id: 'anchor', title: 'Anchor before' })
    const harness = createCommandHarness([anchor])
    const aiBatch = harness.execute([
      { type: 'task.create', input: { id: 'created', title: 'Created by AI' } },
      { type: 'task.update', taskId: 'anchor', patch: { title: 'Anchor AI' } },
      {
        type: 'dependency.add', predecessorId: 'anchor', successorId: 'created',
        source: 'ai-suggested',
      },
      {
        type: 'progress.add', taskId: 'anchor',
        entry: { kind: 'ai-note', summary: 'Batch note' },
      },
    ], AI_ACTOR)
    const original = harness.store.getChangeSet(aiBatch.changeSetId)

    const result = harness.execute([
      { type: 'changeset.undo', changeSetId: aiBatch.changeSetId },
    ])

    const snapshot = harness.store.read()
    expect(snapshot.tasks).toEqual([
      expect.objectContaining({ id: 'anchor', title: 'Anchor before', revision: 2 }),
    ])
    expect(snapshot.dependencies).toEqual([])
    expect(snapshot.progressEntries).toEqual([])
    expect(result.changedTaskIds).toEqual(['anchor', 'created'])
    const undo = harness.store.getChangeSet(result.changeSetId)
    expect(undo?.undoOf).toBe(aiBatch.changeSetId)
    expect(undo?.actor).toEqual(harness.owner)
    expect(undo?.changes.map((change) => `${change.entityType}:${change.entityId}`)).toEqual([
      'progress-entry:progress-entry-1',
      'dependency:dependency-1',
      'task:anchor',
      'task:created',
    ])
    expect(undo?.changes[2]).toMatchObject({
      before: { revision: 1, title: 'Anchor AI' },
      after: { revision: 2, title: 'Anchor before', updatedAt: COMMAND_NOW },
    })
    expect(harness.store.listChangeSets()[0]).toEqual(original)
  })

  it('requires changeset.undo to be the sole operation in its envelope', () => {
    const task = makeTask({ id: 'task', title: 'Before' })
    const harness = createCommandHarness([task])
    const aiChange = harness.execute([
      { type: 'task.update', taskId: 'task', patch: { title: 'AI' } },
    ], AI_ACTOR)
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([
      { type: 'changeset.undo', changeSetId: aiChange.changeSetId },
      { type: 'task.update', taskId: 'task', patch: { title: 'Mixed operation' } },
    ])).toThrow(ValidationError)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)
  })

  it('does not allow a default AI actor to undo human changes', () => {
    const task = makeTask({ id: 'task', title: 'Before' })
    const harness = createCommandHarness([task])
    const humanChange = harness.execute([
      { type: 'task.update', taskId: 'task', patch: { title: 'Human edit' } },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([
      { type: 'changeset.undo', changeSetId: humanChange.changeSetId },
    ], AI_ACTOR)).toThrow(PermissionDenied)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(1)
  })

  it.each(['parent', 'origin', 'dependency', 'progress'] as const)(
    'rejects undo when a later %s reference would be orphaned',
    (referenceKind) => {
      const anchor = makeTask({ id: 'anchor' })
      const harness = createCommandHarness([anchor])
      const aiChange = harness.execute([
        { type: 'task.create', input: { id: 'target', title: 'Referenced task' } },
      ], AI_ACTOR)
      if (referenceKind === 'parent' || referenceKind === 'origin') {
        harness.execute([{
          type: 'task.create',
          input: {
            id: 'child', title: 'Later child',
            parentId: referenceKind === 'parent' ? 'target' : null,
            originTaskId: referenceKind === 'origin' ? 'target' : null,
          },
        }])
      } else if (referenceKind === 'dependency') {
        harness.execute([{
          type: 'dependency.add', predecessorId: 'anchor', successorId: 'target',
          source: 'human-report',
        }])
      } else {
        harness.execute([{
          type: 'progress.add', taskId: 'target',
          entry: { kind: 'human-report', summary: 'Later report' },
        }])
      }
      const before = harness.store.read()
      const history = harness.store.listChangeSets()

      expect(() => harness.execute([
        { type: 'changeset.undo', changeSetId: aiChange.changeSetId },
      ])).toThrow(UndoConflict)

      expect(harness.store.read()).toEqual(before)
      expect(harness.store.listChangeSets()).toEqual(history)
      expect(harness.store.commitCount).toBe(2)
    },
  )

  it('rejects an inverse restoration whose original parent no longer exists', () => {
    const harness = createCommandHarness()
    const parentChange = harness.execute([
      { type: 'task.create', input: { id: 'parent', title: 'Parent' } },
    ], AI_ACTOR)
    const childChange = harness.execute([
      {
        type: 'task.create',
        input: { id: 'child', title: 'Child', parentId: 'parent' },
      },
    ], AI_ACTOR)
    const removeChild = harness.execute([
      { type: 'changeset.undo', changeSetId: childChange.changeSetId },
    ])
    harness.execute([{ type: 'changeset.undo', changeSetId: parentChange.changeSetId }])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([
      { type: 'changeset.undo', changeSetId: removeChild.changeSetId },
    ])).toThrow(UndoConflict)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(4)
  })

  it('restores a removed dependency with a fresh entity revision', () => {
    const tasks = [makeTask({ id: 'first' }), makeTask({ id: 'second' })]
    const harness = createCommandHarness(tasks)
    harness.execute([{
      type: 'dependency.add', predecessorId: 'first', successorId: 'second',
      source: 'human-report',
    }])
    const removed = harness.execute([
      { type: 'dependency.remove', dependencyId: 'dependency-1' },
    ], AI_ACTOR)

    harness.execute([{ type: 'changeset.undo', changeSetId: removed.changeSetId }])

    expect(harness.store.read().dependencies).toEqual([
      expect.objectContaining<Partial<Dependency>>({
        id: 'dependency-1', predecessorId: 'first', successorId: 'second', revision: 3,
      }),
    ])
  })

  it('restores a criterion removed from the card through 修改历史 undo', () => {
    const task = makeTask({
      id: 'criteria-task',
      criteria: [{ id: 'c1', text: '证据齐备', required: true, satisfied: false }],
    })
    const harness = createCommandHarness([task])
    const removed = harness.execute([
      { type: 'criterion.remove', taskId: task.id, criterionId: 'c1' },
    ])
    expect(harness.store.read().tasks[0].criteria).toEqual([])

    const undone = harness.execute([
      { type: 'changeset.undo', changeSetId: removed.changeSetId },
    ])
    expect(harness.store.read().tasks[0].criteria).toEqual([
      expect.objectContaining({ id: 'c1', text: '证据齐备', required: true, satisfied: false }),
    ])
    expect(harness.store.getChangeSet(undone.changeSetId)).toMatchObject({
      undoOf: removed.changeSetId,
    })
  })

  it('restores a permanently deleted tree and detached origin while preserving a later unrelated edit', () => {
    const harness = createCommandHarness()
    harness.execute([
      { type: 'task.create', input: { id: 'root', title: 'Root' } },
      { type: 'task.create', input: { id: 'child', title: 'Child', parentId: 'root' } },
      {
        type: 'task.create',
        input: { id: 'outside', title: 'Outside', originTaskId: 'child' },
      },
      { type: 'task.create', input: { id: 'unrelated', title: 'Unrelated before' } },
      {
        type: 'dependency.add', predecessorId: 'root', successorId: 'child',
        source: 'human-report',
      },
      {
        type: 'progress.add', taskId: 'root',
        entry: { kind: 'human-report', summary: 'Root progress' },
      },
      {
        type: 'progress.add', taskId: 'unrelated',
        entry: { kind: 'human-report', summary: 'Unrelated progress' },
      },
    ])
    const original = harness.store.read()
    const deleted = harness.execute([
      { type: 'task.delete', taskId: 'root', confirmation: '永久删除' },
    ])
    const deletionChangeSet = harness.store.getChangeSet(deleted.changeSetId)
    harness.execute([
      { type: 'task.update', taskId: 'unrelated', patch: { title: 'Later unrelated title' } },
    ])

    const undone = harness.execute([
      { type: 'changeset.undo', changeSetId: deleted.changeSetId },
    ])

    const snapshot = harness.store.read()
    expect(snapshot.revision).toBe(4)
    expect(snapshot.tasks).toHaveLength(4)
    for (const id of ['root', 'child', 'outside']) {
      const originalTask = original.tasks.find((task) => task.id === id)!
      expect(snapshot.tasks.find((task) => task.id === id)).toEqual({
        ...originalTask, revision: 4, updatedAt: COMMAND_NOW,
      })
    }
    expect(snapshot.tasks.find((task) => task.id === 'unrelated')).toEqual({
      ...original.tasks[3], title: 'Later unrelated title', revision: 3, updatedAt: COMMAND_NOW,
    })
    expect(snapshot.dependencies).toEqual([{ ...original.dependencies[0], revision: 4 }])
    expect(snapshot.progressEntries).toHaveLength(2)
    expect(snapshot.progressEntries.find((entry) => entry.taskId === 'root')).toEqual({
      ...original.progressEntries[0], revision: 4,
    })
    expect(snapshot.progressEntries.find((entry) => entry.taskId === 'unrelated'))
      .toEqual(original.progressEntries[1])
    expect(harness.store.getChangeSet(undone.changeSetId)).toMatchObject({
      undoOf: deleted.changeSetId,
      workspaceRevision: 4,
    })
    expect(harness.store.getChangeSet(deleted.changeSetId)).toEqual(deletionChangeSet)
    expect(harness.store.listChangeSets()).toHaveLength(4)
    expect(harness.store.commitCount).toBe(4)
  })

  it('rejects deletion undo after the detached origin changes, without partial restoration', () => {
    const harness = createCommandHarness()
    harness.execute([
      { type: 'task.create', input: { id: 'root', title: 'Root' } },
      { type: 'task.create', input: { id: 'child', title: 'Child', parentId: 'root' } },
      {
        type: 'task.create',
        input: { id: 'outside', title: 'Outside before', originTaskId: 'child' },
      },
      {
        type: 'dependency.add', predecessorId: 'root', successorId: 'child',
        source: 'human-report',
      },
      {
        type: 'progress.add', taskId: 'root',
        entry: { kind: 'human-report', summary: 'Root progress' },
      },
    ])
    const deleted = harness.execute([
      { type: 'task.delete', taskId: 'root', confirmation: '永久删除' },
    ])
    harness.execute([
      { type: 'task.update', taskId: 'outside', patch: { title: 'Outside changed later' } },
    ])
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    expect(() => harness.execute([
      { type: 'changeset.undo', changeSetId: deleted.changeSetId },
    ])).toThrow(UndoConflict)

    expect(harness.store.read()).toEqual(before)
    expect(harness.store.read().tasks.map((task) => task.id)).toEqual(['outside'])
    expect(harness.store.read().tasks[0]).toMatchObject({
      title: 'Outside changed later', originTaskId: null,
    })
    expect(harness.store.listChangeSets()).toEqual(history)
    expect(harness.store.commitCount).toBe(3)
  })
})
