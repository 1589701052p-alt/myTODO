import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { SQLiteStore, RevisionConflict } from '../src/server/sqlite-store'
import type { ChangeSet, EntityChange } from '../src/shared/commands'
import { HUMAN_ACTOR } from '../src/shared/model'
import type { Dependency, ProgressEntry } from '../src/shared/model'
import { makeTask } from './factories'

/** Temporary databases live in the system temp directory: `data/` holds the user's own database. */
const tempDirectory = mkdtempSync(join(tmpdir(), 'workbench-sqlite-'))
function tempDatabase(name: string): string {
  return join(tempDirectory, `${name}-${process.pid}.db`)
}
afterAll(() => rmSync(tempDirectory, { recursive: true, force: true }))

function makeChangeSet(
  id: string,
  workspaceRevision: number,
  changes: EntityChange[],
): ChangeSet {
  return {
    id,
    workspaceRevision,
    actor: HUMAN_ACTOR,
    operations: [],
    changes,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

const task = makeTask({ title: 'Persist this task' })
const dependency: Dependency = {
  id: 'dependency-1',
  predecessorId: 'task-1',
  successorId: 'task-2',
  kind: 'finish-to-start',
  source: 'human-report',
  revision: 1,
}
const progressEntry: ProgressEntry = {
  id: 'progress-1',
  taskId: 'task-1',
  kind: 'human-report',
  summary: 'Started work',
  observedStageId: 'work',
  externalRef: null,
  observedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  conflict: false,
  revision: 1,
}

function initialEntities(): EntityChange[] {
  return [
    { entityType: 'task', entityId: task.id, before: null, after: task },
    {
      entityType: 'dependency',
      entityId: dependency.id,
      before: null,
      after: dependency,
    },
    {
      entityType: 'progress-entry',
      entityId: progressEntry.id,
      before: null,
      after: progressEntry,
    },
  ]
}

describe('SQLiteStore', () => {
  it('puts temporary databases in the system temp directory, never in data/', () => {
    const path = tempDatabase('pin')
    expect(path.startsWith(tmpdir())).toBe(true)
    expect(path).not.toContain(`${sep}data${sep}`)
  })

  it('rejects an unsupported schema_version before initializing or migrating the database', () => {
    const path = tempDatabase('sqlite-schema')
    const database = new DatabaseSync(path)
    database.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT INTO meta (key, value) VALUES ('schema_version', 2);
    `)
    database.close()

    expect(() => new SQLiteStore(path)).toThrow('Unsupported SQLite schema_version 2; expected 1')

    const verify = new DatabaseSync(path)
    const tables = verify.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all().map((row) => (row as { name: string }).name)
    verify.close()
    expect(tables).toEqual(['meta'])
    rmSync(path, { force: true })
  })

  it('keeps both stacks across a reopen', () => {
    const path = tempDatabase('sqlite-stacks')
    const store = new SQLiteStore(path)
    store.commit(0, makeChangeSet('changeset-1', 1, initialEntities()), { undoStack: ['changeset-1'], redoStack: [] })
    store.close()

    const reopened = new SQLiteStore(path)
    expect(reopened.getStack('undo')).toEqual(['changeset-1'])
    expect(reopened.getStack('redo')).toEqual([])
    reopened.close()
    rmSync(path, { force: true })
  })

  it('keeps only the newest change sets and drops pruned ids from the stacks', () => {
    const store = new SQLiteStore(':memory:', { changeSetRetention: 3 })
    const ids: string[] = []
    for (let index = 1; index <= 5; index += 1) {
      ids.push(`changeset-${index}`)
      store.commit(index - 1, makeChangeSet(`changeset-${index}`, index, []), {
        undoStack: [...ids],
        redoStack: [],
      })
    }

    expect(store.listChangeSets().map((changeSet) => changeSet.id)).toEqual(['changeset-3', 'changeset-4', 'changeset-5'])
    expect(store.getStack('undo')).toEqual(['changeset-3', 'changeset-4', 'changeset-5'])
  })

  it('reads committed task, dependency, and progress entities back', () => {
    const store = new SQLiteStore(':memory:')
    const changeSet = makeChangeSet('changeset-1', 1, initialEntities())

    store.commit(0, changeSet)

    expect(store.read()).toEqual({
      revision: 1,
      tasks: [task],
      dependencies: [dependency],
      progressEntries: [progressEntry],
    })
    expect(store.getChangeSet(changeSet.id)).toEqual(changeSet)
    expect(store.getChangeSet('missing')).toBeUndefined()
  })

  it('applies entity upserts and removals', () => {
    const store = new SQLiteStore(':memory:')
    store.commit(0, makeChangeSet('changeset-1', 1, initialEntities()))
    const updatedTask = { ...task, title: 'Updated task', revision: 1 }
    const update = makeChangeSet('changeset-2', 2, [
      { entityType: 'task', entityId: task.id, before: task, after: updatedTask },
      {
        entityType: 'dependency',
        entityId: dependency.id,
        before: dependency,
        after: null,
      },
      {
        entityType: 'progress-entry',
        entityId: progressEntry.id,
        before: progressEntry,
        after: null,
      },
    ])

    store.commit(1, update)

    expect(store.read()).toEqual({
      revision: 2,
      tasks: [updatedTask],
      dependencies: [],
      progressEntries: [],
    })
  })

  it('keeps changeset history append-only', () => {
    const store = new SQLiteStore(':memory:')
    const first = makeChangeSet('changeset-1', 1, initialEntities())
    const second = makeChangeSet('changeset-2', 2, [])

    store.commit(0, first)
    store.commit(1, second)

    expect(store.listChangeSets()).toEqual([first, second])
  })

  it('rejects a stale revision without changing tasks, revision, or history', () => {
    const store = new SQLiteStore(':memory:')
    const accepted = makeChangeSet('changeset-1', 1, initialEntities())
    const rejectedTask = makeTask({ title: 'Must not persist' })
    const rejected = makeChangeSet('changeset-2', 1, [
      {
        entityType: 'task',
        entityId: rejectedTask.id,
        before: task,
        after: rejectedTask,
      },
    ])
    store.commit(0, accepted)

    expect(() => store.commit(0, rejected)).toThrow(RevisionConflict)

    expect(store.read()).toEqual({
      revision: 1,
      tasks: [task],
      dependencies: [dependency],
      progressEntries: [progressEntry],
    })
    expect(store.listChangeSets()).toEqual([accepted])
  })

  it('rolls back entity changes when appending the changeset fails', () => {
    const store = new SQLiteStore(':memory:')
    const accepted = makeChangeSet('changeset-1', 1, initialEntities())
    store.commit(0, accepted)
    const updatedTask = { ...task, title: 'Must roll back' }

    expect(() =>
      store.commit(1, makeChangeSet('changeset-1', 2, [
        { entityType: 'task', entityId: task.id, before: task, after: updatedTask },
      ])),
    ).toThrow()

    expect(store.read()).toEqual({
      revision: 1,
      tasks: [task],
      dependencies: [dependency],
      progressEntries: [progressEntry],
    })
    expect(store.listChangeSets()).toEqual([accepted])
  })
})
