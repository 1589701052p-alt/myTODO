import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CommandService } from '../src/server/command-service'
import { SQLiteStore } from '../src/server/sqlite-store'
import { e2eDatabasePath } from '../e2e/fixtures'
import { resetE2EDatabase } from '../e2e/reset-database'

const temporaryRoots: string[] = []
const evidenceTempParent = resolve('.superpowers', 'sdd', '2026-11-19-developer-workbench-ux-redesign')

function makeProject(): string {
  mkdirSync(evidenceTempParent, { recursive: true })
  const root = mkdtempSync(join(evidenceTempParent, 'task-12-reset-test-'))
  temporaryRoots.push(root)
  mkdirSync(join(root, 'data'), { recursive: true })
  return root
}

function e2eEnvironment(root: string, path = join(root, 'data', 'workbench.e2e.db')): NodeJS.ProcessEnv {
  return { WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: path }
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop()!
    rmSync(root, { recursive: true, force: true })
  }
})

describe('dedicated E2E database reset guards', () => {
  it('refuses default, arbitrary and outside-project paths without changing their canary contents', () => {
    const root = makeProject()
    const candidates = [
      join(root, 'data', 'workbench.db'),
      join(root, 'data', 'arbitrary.db'),
      join(root, 'outside.db'),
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

    expect(resetE2EDatabase(e2eEnvironment(process.cwd()), process.cwd())).toEqual({
      path: e2eDatabasePath,
      reset: true,
    })
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.listChangeSets()).toEqual([])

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
