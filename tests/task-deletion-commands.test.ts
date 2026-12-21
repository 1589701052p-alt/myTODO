import { describe, expect, it } from 'vitest'
import {
  PermissionDenied,
  ValidationError,
} from '../src/server/command-service'
import { RevisionConflict } from '../src/server/store'
import type { Operation } from '../src/shared/commands'
import { HUMAN_ACTOR, type Actor } from '../src/shared/model'
import { COMMAND_NOW, createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant', sessionId: 'session-1' }
const OTHER_HUMAN: Actor = { type: 'human', id: 'someone-else' }
type Harness = ReturnType<typeof createCommandHarness>
type ErrorConstructor = abstract new (...args: any[]) => Error

function deleteOperation(taskId = 'root'): Operation {
  return { type: 'task.delete', taskId, confirmation: '永久删除' }
}

function createRejectionHarness(): Harness {
  const harness = createCommandHarness()
  harness.execute([
    { type: 'task.create', input: { id: 'root', title: 'Root' } },
    { type: 'task.create', input: { id: 'child', title: 'Child', parentId: 'root' } },
    { type: 'task.create', input: { id: 'outside', title: 'Outside' } },
    {
      type: 'dependency.add', predecessorId: 'root', successorId: 'child',
      source: 'human-report',
    },
    {
      type: 'dependency.add', predecessorId: 'root', successorId: 'outside',
      kind: 'related', source: 'human-report',
    },
    {
      type: 'progress.add', taskId: 'root',
      entry: { kind: 'human-report', summary: 'Root progress' },
    },
    {
      type: 'progress.add', taskId: 'outside',
      entry: { kind: 'human-report', summary: 'Outside progress' },
    },
  ])
  return harness
}

function expectNoWrite(
  harness: Harness,
  operations: Operation[],
  errorType: ErrorConstructor,
  actor: Actor = HUMAN_ACTOR,
  expectedRevision = harness.store.read().revision,
): void {
  const before = harness.store.read()
  const history = harness.store.listChangeSets()
  const commitCount = harness.store.commitCount

  expect(() => harness.service.execute(actor, { expectedRevision, operations }))
    .toThrow(errorType)

  expect(harness.store.read()).toEqual(before)
  expect(harness.store.read().revision).toBe(before.revision)
  expect(harness.store.listChangeSets()).toEqual(history)
  expect(harness.store.commitCount).toBe(commitCount)
}

function createCascadeHarness(): Harness {
  const harness = createCommandHarness()
  harness.execute([
    { type: 'task.create', input: { id: 'root', title: 'Root' } },
    { type: 'task.create', input: { id: 'child', title: 'Child', parentId: 'root' } },
    {
      type: 'task.create',
      input: { id: 'grandchild', title: 'Grandchild', parentId: 'child' },
    },
    { type: 'task.create', input: { id: 'external-related', title: 'External related' } },
    {
      type: 'task.create',
      input: { id: 'external-origin', title: 'External origin', originTaskId: 'grandchild' },
    },
    { type: 'task.create', input: { id: 'external-predecessor', title: 'External predecessor' } },
    { type: 'task.create', input: { id: 'unrelated', title: 'Unrelated' } },
    {
      type: 'dependency.add', predecessorId: 'root', successorId: 'child',
      source: 'human-report',
    },
    {
      type: 'dependency.add', predecessorId: 'external-predecessor', successorId: 'grandchild',
      source: 'ai-suggested',
    },
    {
      type: 'dependency.add', predecessorId: 'root', successorId: 'external-related',
      kind: 'related', source: 'ai-suggested',
    },
    {
      type: 'dependency.add', predecessorId: 'external-related', successorId: 'unrelated',
      kind: 'related', source: 'human-report',
    },
    ...['root', 'child', 'grandchild', 'unrelated', 'external-related'].map((taskId) => ({
      type: 'progress.add' as const,
      taskId,
      entry: { kind: 'human-report' as const, summary: `${taskId} progress` },
    })),
  ])
  return harness
}

describe('protected permanent task deletion', () => {
  it.each([
    { name: 'AI actor', actor: AI_ACTOR },
    { name: 'non-owner human actor', actor: OTHER_HUMAN },
  ])('rejects an $name even with exact confirmation and writes nothing', ({ actor }) => {
    const harness = createRejectionHarness()

    expectNoWrite(harness, [deleteOperation()], PermissionDenied, actor)
  })

  it.each([
    { name: 'missing confirmation', operation: { type: 'task.delete', taskId: 'root' } },
    {
      name: 'empty confirmation',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '' },
    },
    {
      name: 'blank confirmation',
      operation: { type: 'task.delete', taskId: 'root', confirmation: ' \t ' },
    },
    {
      name: 'extra ASCII spaces',
      operation: { type: 'task.delete', taskId: 'root', confirmation: ' 永久删除 ' },
    },
    {
      name: 'extra full-width spaces',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '　永久删除　' },
    },
    {
      name: 'traditional-character variant',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '永久刪除' },
    },
    {
      name: 'full-width punctuation variant',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '永久删除！' },
    },
    {
      name: 'half-width punctuation variant',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '永久删除!' },
    },
    {
      name: 'an extra operation field',
      operation: { type: 'task.delete', taskId: 'root', confirmation: '永久删除', force: true },
    },
  ])('rejects $name without writing', ({ operation }) => {
    const harness = createRejectionHarness()

    expectNoWrite(harness, [operation as unknown as Operation], ValidationError)
  })

  it('rejects task.delete batched with any other operation without writing either operation', () => {
    const harness = createRejectionHarness()

    expectNoWrite(harness, [
      { type: 'task.update', taskId: 'outside', patch: { title: 'Must not persist' } },
      deleteOperation(),
    ], ValidationError)
  })

  it('rejects a missing target without writing', () => {
    const harness = createRejectionHarness()

    expectNoWrite(harness, [deleteOperation('missing')], ValidationError)
  })

  it('rejects a stale expectedRevision without writing', () => {
    const harness = createRejectionHarness()

    expectNoWrite(
      harness,
      [deleteOperation()],
      RevisionConflict,
      HUMAN_ACTOR,
      harness.store.read().revision - 1,
    )
  })

  it('atomically deletes the subtree and associated records with complete audit changes', () => {
    const harness = createCascadeHarness()
    const before = harness.store.read()
    const history = harness.store.listChangeSets()

    const result = harness.execute([deleteOperation()])

    expect(result).toEqual({
      revision: 2,
      changeSetId: 'change-set-2',
      changedTaskIds: ['root', 'child', 'grandchild', 'external-origin'],
      undoState: expect.any(Object),
    })
    const detachedOrigin = {
      ...before.tasks[4],
      originTaskId: null,
      revision: 2,
      updatedAt: COMMAND_NOW,
    }
    expect(harness.store.read()).toEqual({
      revision: 2,
      tasks: [before.tasks[3], detachedOrigin, before.tasks[5], before.tasks[6]],
      dependencies: [before.dependencies[3]],
      progressEntries: [before.progressEntries[3], before.progressEntries[4]],
    })

    const changeSet = harness.store.getChangeSet(result.changeSetId)
    expect(changeSet).toEqual({
      id: 'change-set-2',
      workspaceRevision: 2,
      actor: HUMAN_ACTOR,
      operations: [{ type: 'task.delete', taskId: 'root', confirmation: '永久删除' }],
      changes: [
        { entityType: 'task', entityId: 'root', before: before.tasks[0], after: null, operationIndexes: [0] },
        { entityType: 'task', entityId: 'child', before: before.tasks[1], after: null, operationIndexes: [0] },
        { entityType: 'task', entityId: 'grandchild', before: before.tasks[2], after: null, operationIndexes: [0] },
        {
          entityType: 'task', entityId: 'external-origin',
          before: before.tasks[4], after: detachedOrigin, operationIndexes: [0],
        },
        {
          entityType: 'dependency', entityId: 'dependency-1',
          before: before.dependencies[0], after: null, operationIndexes: [0],
        },
        {
          entityType: 'dependency', entityId: 'dependency-2',
          before: before.dependencies[1], after: null, operationIndexes: [0],
        },
        {
          entityType: 'dependency', entityId: 'dependency-3',
          before: before.dependencies[2], after: null, operationIndexes: [0],
        },
        {
          entityType: 'progress-entry', entityId: 'progress-entry-1',
          before: before.progressEntries[0], after: null, operationIndexes: [0],
        },
        {
          entityType: 'progress-entry', entityId: 'progress-entry-2',
          before: before.progressEntries[1], after: null, operationIndexes: [0],
        },
        {
          entityType: 'progress-entry', entityId: 'progress-entry-3',
          before: before.progressEntries[2], after: null, operationIndexes: [0],
        },
      ],
      createdAt: COMMAND_NOW,
    })
    expect(harness.store.listChangeSets()).toEqual([history[0], changeSet])
    expect(harness.store.commitCount).toBe(2)
  })
})
