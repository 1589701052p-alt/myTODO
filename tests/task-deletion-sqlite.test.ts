import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CommandService } from '../src/server/command-service'
import { SQLiteStore } from '../src/server/sqlite-store'
import { HUMAN_ACTOR } from '../src/shared/model'

const stores = new Set<SQLiteStore>()
const temporaryDirectories: string[] = []

function openStore(path: string): SQLiteStore {
  const store = new SQLiteStore(path)
  stores.add(store)
  return store
}

function closeForCleanup(store: SQLiteStore): void {
  ;(store as unknown as { close?: () => void }).close?.()
}

afterEach(() => {
  for (const store of stores) closeForCleanup(store)
  stores.clear()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('permanent task deletion with SQLite persistence', () => {
  it('keeps deletion and history across reopen, then persists undo across another reopen', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mytodo-task-deletion-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'deletion.db')
    let store = openStore(path)
    let service = new CommandService(store, { now: () => '2026-02-01T10:00:00.000Z' })
    service.execute(HUMAN_ACTOR, {
      expectedRevision: 0,
      operations: [
        { type: 'task.create', input: { id: 'root', title: 'Root' } },
        { type: 'task.create', input: { id: 'child', title: 'Child', parentId: 'root' } },
        {
          type: 'task.create',
          input: { id: 'outside', title: 'Outside', originTaskId: 'child' },
        },
        { type: 'task.create', input: { id: 'unrelated', title: 'Unrelated' } },
        {
          type: 'dependency.add', predecessorId: 'root', successorId: 'child',
          source: 'human-report',
        },
        {
          type: 'progress.add', taskId: 'root',
          entry: { kind: 'human-report', summary: 'Root progress' },
        },
        {
          type: 'progress.add', taskId: 'outside',
          entry: { kind: 'human-report', summary: 'Outside progress' },
        },
      ],
    })
    const deleted = service.execute(HUMAN_ACTOR, {
      expectedRevision: 1,
      operations: [{ type: 'task.delete', taskId: 'root', confirmation: '永久删除' }],
    })
    const deletedSnapshot = store.read()
    const deletionHistory = store.listChangeSets()
    expect(deletedSnapshot.tasks.map((task) => task.id)).toEqual(['outside', 'unrelated'])
    expect(deletedSnapshot.tasks[0].originTaskId).toBeNull()
    expect(deletedSnapshot.dependencies).toEqual([])
    expect(deletedSnapshot.progressEntries.map((entry) => entry.taskId)).toEqual(['outside'])

    store.close()
    store = openStore(path)
    expect(store.read()).toEqual(deletedSnapshot)
    expect(store.listChangeSets()).toEqual(deletionHistory)
    expect(store.getChangeSet(deleted.changeSetId)?.changes.every(
      (change) => change.after === null || change.entityId === 'outside',
    )).toBe(true)

    service = new CommandService(store, { now: () => '2026-02-01T10:00:00.000Z' })
    const undone = service.execute(HUMAN_ACTOR, {
      expectedRevision: 2,
      operations: [{ type: 'changeset.undo', changeSetId: deleted.changeSetId }],
    })
    const restoredSnapshot = store.read()
    const restoredHistory = store.listChangeSets()
    expect(store.getChangeSet(undone.changeSetId)?.undoOf).toBe(deleted.changeSetId)

    store.close()
    store = openStore(path)
    expect(store.read()).toEqual(restoredSnapshot)
    expect(store.listChangeSets()).toEqual(restoredHistory)
    expect(store.read().revision).toBe(3)
    expect(store.read().tasks.map((task) => task.id).sort()).toEqual([
      'child', 'outside', 'root', 'unrelated',
    ])
    expect(store.read().tasks.find((task) => task.id === 'outside')).toMatchObject({
      originTaskId: 'child', revision: 3,
    })
    expect(store.read().dependencies).toHaveLength(1)
    expect(store.read().progressEntries.map((entry) => entry.taskId).sort()).toEqual([
      'outside', 'root',
    ])
    expect(store.listChangeSets()).toHaveLength(3)
  })

  it('closes an in-memory database idempotently', () => {
    const store = openStore(':memory:')

    store.close()

    expect(() => store.close()).not.toThrow()
  })
})
