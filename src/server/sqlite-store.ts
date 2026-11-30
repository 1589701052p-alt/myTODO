import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChangeSet, EntityChange } from '../shared/commands'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../shared/model'
import { RevisionConflict } from './store'
import type { Store } from './store'

export { RevisionConflict } from './store'

type EntityRow = { json: string }
type MetaRow = { value: number }

function entityTable(entityType: EntityChange['entityType']): string {
  switch (entityType) {
    case 'task':
      return 'tasks'
    case 'dependency':
      return 'dependencies'
    case 'progress-entry':
      return 'progress_entries'
  }
}

export class SQLiteStore implements Store {
  private readonly db: DatabaseSync
  private closed = false

  constructor(path = 'data/workbench.db') {
    if (path !== ':memory:') {
      mkdirSync(dirname(resolve(path)), { recursive: true })
    }
    this.db = new DatabaseSync(path)
    try {
      const existingTables = this.db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      `).all() as unknown as { name: string }[]
      if (existingTables.length > 0) {
        const versionRow = existingTables.some((table) => table.name === 'meta')
          ? this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as unknown as MetaRow | undefined
          : undefined
        if (versionRow?.value !== 1) {
          throw new Error(`Unsupported SQLite schema_version ${versionRow?.value ?? 'missing'}; expected 1`)
        }
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dependencies (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS progress_entries (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS changesets (
          id TEXT PRIMARY KEY,
          json TEXT NOT NULL
        );
        INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', 1);
        INSERT OR IGNORE INTO meta (key, value) VALUES ('workspace_revision', 0);
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close(): void {
    if (this.closed) return
    this.db.close()
    this.closed = true
  }

  read(): WorkspaceSnapshot {
    return {
      revision: this.currentRevision(),
      tasks: this.readEntities<Task>('tasks'),
      dependencies: this.readEntities<Dependency>('dependencies'),
      progressEntries: this.readEntities<ProgressEntry>('progress_entries'),
    }
  }

  listChangeSets(): ChangeSet[] {
    const rows = this.db
      .prepare('SELECT json FROM changesets ORDER BY rowid')
      .all() as unknown as EntityRow[]
    return rows.map((row) => JSON.parse(row.json) as ChangeSet)
  }

  getChangeSet(id: string): ChangeSet | undefined {
    const row = this.db
      .prepare('SELECT json FROM changesets WHERE id = ?')
      .get(id) as unknown as EntityRow | undefined
    return row ? (JSON.parse(row.json) as ChangeSet) : undefined
  }

  commit(expectedRevision: number, changeSet: ChangeSet): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const actualRevision = this.currentRevision()
      if (actualRevision !== expectedRevision) {
        throw new RevisionConflict(expectedRevision, actualRevision)
      }

      for (const change of changeSet.changes) {
        const table = entityTable(change.entityType)
        if (change.after === null) {
          this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(change.entityId)
        } else {
          this.db
            .prepare(`
              INSERT INTO ${table} (id, json) VALUES (?, ?)
              ON CONFLICT(id) DO UPDATE SET json = excluded.json
            `)
            .run(change.entityId, JSON.stringify(change.after))
        }
      }

      this.db
        .prepare('INSERT INTO changesets (id, json) VALUES (?, ?)')
        .run(changeSet.id, JSON.stringify(changeSet))
      this.db
        .prepare("UPDATE meta SET value = ? WHERE key = 'workspace_revision'")
        .run(changeSet.workspaceRevision)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private currentRevision(): number {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = 'workspace_revision'")
      .get() as unknown as MetaRow | undefined
    if (!row) {
      throw new Error('Workspace revision is missing')
    }
    return row.value
  }

  private readEntities<T>(table: string): T[] {
    const rows = this.db
      .prepare(`SELECT json FROM ${table} ORDER BY rowid`)
      .all() as unknown as EntityRow[]
    return rows.map((row) => JSON.parse(row.json) as T)
  }
}
