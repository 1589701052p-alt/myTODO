import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const e2eDatabaseSegments = ['data', 'workbench.e2e.db'] as const
const workflowTables = ['tasks', 'dependencies', 'progress_entries', 'changesets'] as const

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
    const canonicalCandidate = realpath(candidate)
    assertInsideProject(canonicalRoot, canonicalCandidate)
    const canonicalExpected = resolve(realpath(expectedParent), basename(expected))
    if (canonicalCandidate !== canonicalExpected) {
      throw guardError(`realpath alias must equal exactly ${canonicalExpected}; received ${canonicalCandidate}`)
    }
  }
  return expected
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
    if (!names.has('meta') || workflowTables.some((table) => !names.has(table))) {
      throw guardError('only the complete known workbench schema may be reset')
    }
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
