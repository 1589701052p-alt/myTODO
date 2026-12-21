import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChangeSet } from '../src/shared/commands'
import type { Dependency, ProgressEntry, Task } from '../src/shared/model'
import { CommandService } from '../src/server/command-service'
import { SQLiteStore } from '../src/server/sqlite-store'
import { e2eDatabasePath } from '../e2e/fixtures'
import { resetE2EDatabase } from '../e2e/reset-database'

const temporaryRoots: string[] = []
const evidenceTempParent = resolve('.superpowers', 'sdd', '2026-11-19-developer-workbench-ux-redesign')

function makeTemporaryDirectory(prefix: string): string {
  mkdirSync(evidenceTempParent, { recursive: true })
  const root = mkdtempSync(join(evidenceTempParent, prefix))
  temporaryRoots.push(root)
  return root
}

function makeProject(): string {
  const root = makeTemporaryDirectory('task-12-reset-test-')
  mkdirSync(join(root, 'data'), { recursive: true })
  return root
}

function e2eEnvironment(root: string, path = join(root, 'data', 'workbench.e2e.db')): NodeJS.ProcessEnv {
  return { WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: path }
}

const canaryTimestamp = '2026-11-19T09:30:00.000Z'
const canaryTasks: Task[] = ['user-predecessor', 'user-successor'].map((id, order): Task => ({
  id,
  parentId: null,
  originTaskId: null,
  order,
  title: `Unchanged user canary ${order + 1}`,
  description: 'Real valid user-schema canary; never the real user database.',
  outcome: 'Every row and revision remains unchanged on refusal.',
  nextAction: 'Retain this task.',
  templateId: 'development',
  stageId: 'implement',
  lifecycle: 'active',
  criteria: [],
  checklist: [],
  priority: 'normal',
  plannedStart: '2026-11-19',
  plannedEnd: '2026-11-20',
  hardDue: null,
  softDue: null,
  estimateMinutes: null,
  remainingMinutes: null,
  progressCurrent: null,
  progressTotal: null,
  progressMode: 'human-report',
  allowAiStageAdvance: false,
  waitingFor: null,
  blockedPeople: [],
  externalRefs: [],
  revision: 0,
  createdAt: canaryTimestamp,
  updatedAt: canaryTimestamp,
}))
const canaryDependency: Dependency = {
  id: 'user-dependency', predecessorId: 'user-predecessor', successorId: 'user-successor',
  kind: 'finish-to-start', source: 'human-report', revision: 0,
}
const canaryProgress: ProgressEntry = {
  id: 'user-progress', taskId: 'user-successor', kind: 'human-report', summary: 'Unchanged user progress',
  observedStageId: 'implement', externalRef: null, observedAt: canaryTimestamp,
  createdAt: canaryTimestamp, conflict: false, revision: 0,
}
const canaryChangeSet: ChangeSet = {
  id: 'user-changeset', workspaceRevision: 7, actor: { type: 'human', id: 'local-owner' },
  reason: 'Unchanged user history', operations: [], changes: [], createdAt: canaryTimestamp,
}

interface CanaryOptions {
  partial?: boolean
  extraTable?: boolean
  incompatibleTasks?: boolean
}

function createCanaryDatabase(path: string, options: CanaryOptions = {}): void {
  const database = new DatabaseSync(path)
  try {
    database.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    database.exec(`CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      json TEXT NOT NULL${options.incompatibleTasks ? ', unexpected TEXT' : ''}
    )`)
    if (!options.partial) {
      database.exec('CREATE TABLE dependencies (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
      database.exec('CREATE TABLE progress_entries (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
      database.exec('CREATE TABLE changesets (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
    }
    if (options.extraTable) database.exec('CREATE TABLE future_user_data (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
    database.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', 1), ('workspace_revision', 7)").run()
    for (const task of canaryTasks) database.prepare('INSERT INTO tasks (id, json) VALUES (?, ?)').run(task.id, JSON.stringify(task))
    if (!options.partial) {
      database.prepare('INSERT INTO dependencies (id, json) VALUES (?, ?)').run(canaryDependency.id, JSON.stringify(canaryDependency))
      database.prepare('INSERT INTO progress_entries (id, json) VALUES (?, ?)').run(canaryProgress.id, JSON.stringify(canaryProgress))
      database.prepare('INSERT INTO changesets (id, json) VALUES (?, ?)').run(canaryChangeSet.id, JSON.stringify(canaryChangeSet))
    }
    if (options.extraTable) database.prepare('INSERT INTO future_user_data (id, json) VALUES (?, ?)').run('future-row', '{"keep":true}')
  } finally {
    database.close()
  }
}

function readCanaryDatabase(path: string): unknown {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    const tables = database.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `).all() as unknown as Array<{ name: string }>
    return {
      schema: database.prepare(`
        SELECT name, sql FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `).all(),
      rows: Object.fromEntries(tables.map((table) => [
        table.name,
        database.prepare(`SELECT * FROM "${table.name}" ORDER BY rowid`).all(),
      ])),
    }
  } finally {
    database.close()
  }
}

function attemptReset(root: string, path?: string): string | null {
  try {
    resetE2EDatabase(e2eEnvironment(root, path), root)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function expectUnchangedRefusal(path: string, before: unknown, beforeBytes: Buffer, refusal: string | null): void {
  expect({
    refusal,
    unchangedBytes: readFileSync(path).equals(beforeBytes),
    canary: readCanaryDatabase(path),
  }).toEqual({
    refusal: expect.stringMatching(/refused|schema|link|拒绝/i),
    unchangedBytes: true,
    canary: before,
  })
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop()!
    rmSync(root, { recursive: true, force: true })
  }
})

describe('dedicated E2E database reset guards', () => {
  it('refuses default, arbitrary and genuinely outside-project paths without changing their canary contents', () => {
    const root = makeProject()
    const externalRoot = makeTemporaryDirectory('task-12-reset-outside-')
    const outside = join(externalRoot, 'workbench.e2e.db')
    expect(relative(root, outside).startsWith('..')).toBe(true)
    const candidates = [
      join(root, 'data', 'workbench.db'),
      join(root, 'data', 'arbitrary.db'),
      outside,
    ]
    for (const [index, candidate] of candidates.entries()) {
      writeFileSync(candidate, `do-not-delete-${index}`)
      expect(() => resetE2EDatabase(e2eEnvironment(root, candidate), root)).toThrow(/refusing|exactly|outside|专用|拒绝/i)
      expect(readFileSync(candidate, 'utf8')).toBe(`do-not-delete-${index}`)
    }
  })

  it('rejects missing or ambiguous server opt-in and never creates a database as a side effect', () => {
    const root = makeProject()
    const expected = join(root, 'data', 'workbench.e2e.db')
    for (const environment of [
      {},
      { WORKBENCH_E2E: '1' },
      { WORKBENCH_DB_PATH: expected },
      { WORKBENCH_E2E: 'true', WORKBENCH_DB_PATH: expected },
    ]) {
      expect(() => resetE2EDatabase(environment, root)).toThrow(/configuration|opt-in|required|配置|开关/i)
      expect(existsSync(expected)).toBe(false)
    }
  })

  it('rejects a realpathed alias instead of clearing the alternate file', () => {
    const root = makeProject()
    const alternate = join(root, 'alternate-data')
    mkdirSync(alternate)
    const alternateDatabase = join(alternate, 'workbench.e2e.db')
    writeFileSync(alternateDatabase, 'junction-canary')
    rmSync(join(root, 'data'), { recursive: true })
    symlinkSync(alternate, join(root, 'data'), 'junction')

    expect(() => resetE2EDatabase(e2eEnvironment(root), root)).toThrow(/realpath|alias|exactly|真实路径|别名/i)
    expect(readFileSync(alternateDatabase, 'utf8')).toBe('junction-canary')
  })

  it('rejects a hardlink alias before SQLite can erase the unchanged real user-schema canary', () => {
    const root = makeProject()
    const userCanary = join(root, 'data', 'workbench.db')
    const candidate = join(root, 'data', 'workbench.e2e.db')
    createCanaryDatabase(userCanary)
    linkSync(userCanary, candidate)
    expect(statSync(candidate).nlink).toBeGreaterThan(1)
    const before = readCanaryDatabase(userCanary)
    const beforeBytes = readFileSync(userCanary)

    const refusal = attemptReset(root)

    expectUnchangedRefusal(userCanary, before, beforeBytes, refusal)
  })

  it('rejects a valid-SQLite partial schema without changing tables, rows or revision', () => {
    const root = makeProject()
    const candidate = join(root, 'data', 'workbench.e2e.db')
    createCanaryDatabase(candidate, { partial: true })
    const before = readCanaryDatabase(candidate)
    const beforeBytes = readFileSync(candidate)

    const refusal = attemptReset(root)

    expectUnchangedRefusal(candidate, before, beforeBytes, refusal)
  })

  it('rejects an extra unknown user table without cleaning the known tables or revision', () => {
    const root = makeProject()
    const candidate = join(root, 'data', 'workbench.e2e.db')
    createCanaryDatabase(candidate, { extraTable: true })
    const before = readCanaryDatabase(candidate)
    const beforeBytes = readFileSync(candidate)

    const refusal = attemptReset(root)

    expectUnchangedRefusal(candidate, before, beforeBytes, refusal)
  })

  it('rejects an incompatible entity column shape without changing data, history or revision', () => {
    const root = makeProject()
    const candidate = join(root, 'data', 'workbench.e2e.db')
    createCanaryDatabase(candidate, { incompatibleTasks: true })
    const before = readCanaryDatabase(candidate)
    const beforeBytes = readFileSync(candidate)

    const refusal = attemptReset(root)

    expectUnchangedRefusal(candidate, before, beforeBytes, refusal)
  })

  it('treats an uninitialized exact E2E path as a no-op for the real server to migrate', () => {
    const root = makeProject()
    const expected = join(root, 'data', 'workbench.e2e.db')

    expect(resetE2EDatabase(e2eEnvironment(root), root)).toEqual({ path: expected, reset: false })
    expect(existsSync(expected)).toBe(false)
  })
})

describe('real dedicated E2E SQLite reset and reseed', () => {
  it('clears every workflow table and history, resets revision, and accepts fresh real commands', () => {
    resetE2EDatabase(e2eEnvironment(process.cwd()), process.cwd())
    const store = new SQLiteStore(e2eDatabasePath)
    const service = new CommandService(store)
    const created = service.execute({ type: 'human', id: 'local-owner' }, {
      expectedRevision: 0,
      reason: 'E2E reset test seed',
      operations: [
        { type: 'task.create', input: { id: 'reset-parent', title: 'Reset parent', templateId: 'development' } },
        { type: 'task.create', input: { id: 'reset-child', title: 'Reset child', templateId: 'development' } },
      ],
    })
    service.execute({ type: 'human', id: 'local-owner' }, {
      expectedRevision: created.revision,
      reason: 'E2E reset test related records',
      operations: [
        { type: 'dependency.add', predecessorId: 'reset-parent', successorId: 'reset-child', source: 'human-report' },
        { type: 'progress.add', taskId: 'reset-child', entry: { kind: 'human-report', summary: ' seeded progress' } },
      ],
    })
    expect(store.read().tasks).toHaveLength(2)
    expect(store.read().dependencies).toHaveLength(1)
    expect(store.read().progressEntries).toHaveLength(1)
    expect(store.listChangeSets()).toHaveLength(2)
    expect(store.getStack('undo')).toHaveLength(2)

    expect(resetE2EDatabase(e2eEnvironment(process.cwd()), process.cwd())).toEqual({
      path: e2eDatabasePath,
      reset: true,
    })
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.listChangeSets()).toEqual([])
    expect(store.getStack('undo')).toEqual([])
    expect(store.getStack('redo')).toEqual([])

    const reseeded = service.execute({ type: 'human', id: 'local-owner' }, {
      expectedRevision: 0,
      reason: 'E2E reset test reseed',
      operations: [{ type: 'task.create', input: { id: 'after-reset', title: 'Fresh after reset' } }],
    })
    expect(reseeded.revision).toBe(1)
    expect(store.read().tasks.map((task) => task.id)).toEqual(['after-reset'])
    expect(store.listChangeSets()).toHaveLength(1)

    resetE2EDatabase(e2eEnvironment(process.cwd()), process.cwd())
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(dirname(e2eDatabasePath)).toBe(resolve('data'))
  })
})
