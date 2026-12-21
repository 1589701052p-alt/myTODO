import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const e2eDatabaseSegments = ['data', 'workbench.e2e.db'] as const
const workflowTables = ['tasks', 'dependencies', 'progress_entries', 'changesets'] as const
const stackTables = ['undo_stack', 'redo_stack'] as const

export interface E2EResetResult {
  path: string
  reset: boolean
}

function guardError(message: string): Error {
  return new Error(`E2E database reset refused: ${message}`)
}

function realpath(path: string): string {
  return realpathSync.native(path)
}

function assertInsideProject(projectRoot: string, candidate: string): void {
  const pathFromRoot = relative(projectRoot, candidate)
  if (pathFromRoot === '' || pathFromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
    || pathFromRoot === '..' || isAbsolute(pathFromRoot)) {
    throw guardError(`realpath is outside the project: ${candidate}`)
  }
}

function guardedE2EPath(environment: NodeJS.ProcessEnv, projectRoot: string): string {
  if (environment.WORKBENCH_E2E !== '1') {
    throw guardError('explicit WORKBENCH_E2E=1 server opt-in configuration is required')
  }
  const configured = environment.WORKBENCH_DB_PATH
  if (!configured?.trim()) {
    throw guardError('unambiguous WORKBENCH_DB_PATH configuration is required')
  }

  const lexicalRoot = resolve(projectRoot)
  const canonicalRoot = realpath(lexicalRoot)
  const expected = resolve(lexicalRoot, ...e2eDatabaseSegments)
  const candidate = resolve(lexicalRoot, configured)
  if (candidate !== expected) {
    throw guardError(`path must equal exactly ${expected}; received ${candidate}`)
  }

  const expectedParent = dirname(expected)
  if (existsSync(expectedParent) || lstatSync(expectedParent, { throwIfNoEntry: false })) {
    const canonicalParent = realpath(expectedParent)
    if (canonicalParent !== expectedParent) {
      throw guardError(`realpath alias is not the exact E2E data directory: ${canonicalParent}`)
    }
  }

  const candidateEntry = lstatSync(candidate, { throwIfNoEntry: false })
  if (candidateEntry) {
    if (candidateEntry.nlink > 1) {
      throw guardError(`file link count ${candidateEntry.nlink} is unsafe; the E2E database must have exactly one link`)
    }
    const canonicalCandidate = realpath(candidate)
    assertInsideProject(canonicalRoot, canonicalCandidate)
    const canonicalExpected = resolve(realpath(expectedParent), basename(expected))
    if (canonicalCandidate !== canonicalExpected) {
      throw guardError(`realpath alias must equal exactly ${canonicalExpected}; received ${canonicalCandidate}`)
    }
  }
  return expected
}

interface SQLiteColumn {
  name: string
  type: string
  notnull: number
  pk: number
}

function assertKnownSchema(database: DatabaseSync, names: ReadonlySet<string>): void {
  // Either the current schema or the one before the undo stacks existed; the
  // server creates the stack tables when it opens a database without them.
  const baseTables = ['meta', ...workflowTables]
  const knownTables = [...baseTables, ...stackTables]
  const isExactly = (tables: string[]) => names.size === tables.length && tables.every((table) => names.has(table))
  if (!isExactly(baseTables) && !isExactly(knownTables)) {
    throw guardError('only the exact complete known workbench table set may be reset')
  }
  for (const table of knownTables) {
    if (!names.has(table)) continue
    const columns = database.prepare(`PRAGMA table_info(${table})`).all() as unknown as SQLiteColumn[]
    const actual = columns.map(({ name, type, notnull, pk }) => ({ name, type: type.toUpperCase(), notnull, pk }))
    const expected = table === 'meta'
      ? [
          { name: 'key', type: 'TEXT', notnull: 0, pk: 1 },
          { name: 'value', type: 'INTEGER', notnull: 1, pk: 0 },
        ]
      : table === 'undo_stack' || table === 'redo_stack'
        ? [
            { name: 'position', type: 'INTEGER', notnull: 0, pk: 1 },
            { name: 'changeset_id', type: 'TEXT', notnull: 1, pk: 0 },
          ]
        : [
            { name: 'id', type: 'TEXT', notnull: 0, pk: 1 },
            { name: 'json', type: 'TEXT', notnull: 1, pk: 0 },
          ]
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw guardError(`incompatible known-schema columns for ${table}`)
    }
  }
}

/**
 * Test-only cleanup. The caller must have stopped browser activity for this
 * scenario. Unknown or partially initialized schemas are never modified.
 */
export function resetE2EDatabase(
  environment: NodeJS.ProcessEnv = process.env,
  projectRoot = process.cwd(),
): E2EResetResult {
  const path = guardedE2EPath(environment, projectRoot)
  if (!existsSync(path)) return { path, reset: false }

  const database = new DatabaseSync(path)
  let transactionOpen = false
  try {
    const tables = database.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    `).all() as unknown as Array<{ name: string }>
    if (tables.length === 0) return { path, reset: false }

    const names = new Set(tables.map((table) => table.name))
    assertKnownSchema(database, names)
    const version = database.prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as unknown as { value: number } | undefined
    if (version?.value !== 1) {
      throw guardError(`unsupported schema_version ${version?.value ?? 'missing'}`)
    }

    database.exec('BEGIN IMMEDIATE')
    transactionOpen = true
    for (const table of ['changesets', 'progress_entries', 'dependencies', 'tasks']) {
      database.prepare(`DELETE FROM ${table}`).run()
    }
    for (const table of stackTables) {
      if (names.has(table)) database.prepare(`DELETE FROM ${table}`).run()
    }
    const revision = database.prepare("UPDATE meta SET value = 0 WHERE key = 'workspace_revision'").run()
    if (revision.changes !== 1) throw guardError('workspace_revision must exist exactly once')
    database.exec('COMMIT')
    transactionOpen = false
    return { path, reset: true }
  } catch (error) {
    if (transactionOpen) {
      try { database.exec('ROLLBACK') } catch { /* Preserve the original guard/reset failure. */ }
    }
    throw error
  } finally {
    database.close()
  }
}
