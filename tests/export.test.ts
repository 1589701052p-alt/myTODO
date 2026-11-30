import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app'
import { exportJson, exportMarkdown } from '../src/server/export'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

const apps: FastifyInstance[] = []

function makeExportSnapshot(): WorkspaceSnapshot {
  return {
    revision: 4,
    tasks: [
      makeTask({
        id: 'child', parentId: 'parent', order: 0, title: '# Child heading',
        templateId: 'development', stageId: 'build', revision: 4,
        plannedStart: '2026-03-01', plannedEnd: '2026-03-03',
        checklist: [
          { id: 'check-open', text: 'Write release notes', done: false },
          { id: 'check-done', text: 'Run tests', done: true },
        ],
      }),
      makeTask({ id: 'sibling', order: 1, title: 'Sibling', stageId: 'work' }),
      makeTask({
        id: 'parent', order: 0, title: 'Parent', stageId: 'clarify', revision: 2,
        criteria: [{
          id: 'criterion-parent', text: 'Owner accepted the result', required: true,
          satisfied: true, source: 'human-report', satisfiedAt: '2026-02-01T10:00:00.000Z',
        }],
      }),
    ],
    dependencies: [{
      id: 'dependency-parent-child', predecessorId: 'parent', successorId: 'child',
      kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 3,
    }],
    progressEntries: [{
      id: 'progress-child', taskId: 'child', kind: 'external-evidence',
      summary: 'CI verified the build', observedStageId: 'build',
      externalRef: { kind: 'ci', label: 'Build 42', externalId: '42' },
      observedAt: '2026-03-02T12:00:00.000Z', createdAt: '2026-03-02T12:01:00.000Z',
      conflict: false, revision: 4,
    }],
  }
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

describe('versioned exports', () => {
  it('exports the complete snapshot as stable two-space JSON without mutating it', () => {
    const snapshot = makeExportSnapshot()
    const before = structuredClone(snapshot)

    const json = exportJson(snapshot)
    const document = JSON.parse(json)

    expect(Object.keys(document)).toEqual([
      'schemaVersion', 'revision', 'tasks', 'dependencies', 'progressEntries',
    ])
    expect(document).toMatchObject({ schemaVersion: 1, revision: 4 })
    expect(document.tasks).toEqual(snapshot.tasks)
    expect(document.dependencies).toEqual(snapshot.dependencies)
    expect(document.progressEntries).toEqual(snapshot.progressEntries)
    expect(document.tasks[2].criteria[0]).toMatchObject({
      id: 'criterion-parent', source: 'human-report', satisfiedAt: '2026-02-01T10:00:00.000Z',
    })
    expect(document.tasks[0]).toMatchObject({ id: 'child', stageId: 'build' })
    expect(document.progressEntries[0]).toMatchObject({
      id: 'progress-child', kind: 'external-evidence', observedStageId: 'build',
      externalRef: { kind: 'ci', externalId: '42' },
    })
    expect(json).toContain('\n  "schemaVersion": 1,\n  "revision": 4,\n  "tasks": [')
    expect(exportJson(snapshot)).toBe(json)
    expect(snapshot).toEqual(before)
  })

  it('renders deterministic task hierarchy with escaped headings and task details', () => {
    const snapshot = makeExportSnapshot()
    const before = structuredClone(snapshot)

    const markdown = exportMarkdown(snapshot)

    const parentIndex = markdown.indexOf('## Parent')
    const childIndex = markdown.indexOf('### \\# Child heading')
    const siblingIndex = markdown.indexOf('## Sibling')
    expect(parentIndex).toBeGreaterThan(-1)
    expect(childIndex).toBeGreaterThan(parentIndex)
    expect(siblingIndex).toBeGreaterThan(childIndex)
    expect(markdown).toContain('(`child`)')
    expect(markdown).toContain('- Stage: build')
    expect(markdown).toContain('- Planned: 2026-03-01 → 2026-03-03')
    expect(markdown).toContain('- Depends on: parent')
    expect(markdown).toContain('- [ ] Write release notes')
    expect(markdown).toContain('- [x] Run tests')
    expect(markdown).not.toContain('\n# Child heading')
    expect(exportMarkdown(snapshot)).toBe(markdown)
    expect(snapshot).toEqual(before)
  })

  it('keeps related links non-directional in Markdown instead of calling them dependencies', () => {
    const snapshot = makeExportSnapshot()
    snapshot.dependencies.push({
      id: 'related-reference', predecessorId: 'sibling', successorId: 'child',
      kind: 'related', role: 'manual', source: 'human-report', revision: 4,
    })

    const markdown = exportMarkdown(snapshot)

    expect(markdown).toContain('- Related to: sibling')
    expect(markdown).not.toContain('- Depends on: sibling')
    expect(markdown).toContain('- Depends on: parent')
  })

  it('preserves the discarded lifecycle in JSON and Markdown without adding copies', () => {
    const snapshot = makeExportSnapshot()
    snapshot.tasks.push(makeTask({ id: 'discarded', order: 2, title: 'Discarded', lifecycle: 'discarded' }))
    const before = structuredClone(snapshot)

    const document = JSON.parse(exportJson(snapshot))
    expect(document.tasks).toEqual(snapshot.tasks)
    expect(document.tasks.find((task: { id: string }) => task.id === 'discarded'))
      .toMatchObject({ id: 'discarded', lifecycle: 'discarded' })

    const markdown = exportMarkdown(snapshot)
    expect(markdown).toContain('## Discarded (`discarded`)')
    expect(markdown).toContain('- Lifecycle: discarded')
    expect(snapshot).toEqual(before)
  })

  it('omits database paths, credential configuration, and audit internals', () => {
    const snapshot = Object.assign(makeExportSnapshot(), {
      databasePath: 'C:/private/workbench.db',
      configuration: { apiToken: 'credential-shaped-value' },
      auditInternals: { actorSession: 'audit-secret' },
    })

    for (const output of [exportJson(snapshot), exportMarkdown(snapshot)]) {
      expect(output).not.toContain('workbench.db')
      expect(output).not.toContain('credential-shaped-value')
      expect(output).not.toContain('audit-secret')
      expect(output).not.toContain('databasePath')
      expect(output).not.toContain('auditInternals')
    }
  })

  it('serves JSON and Markdown downloads from the current snapshot', async () => {
    const harness = createCommandHarness([makeTask({ id: 'download-task', title: 'Download me' })])
    const app = createApp({ store: harness.store, service: harness.service })
    apps.push(app)
    const snapshot = harness.store.read()

    const json = await app.inject({ method: 'GET', url: '/api/export/json' })
    const markdown = await app.inject({ method: 'GET', url: '/api/export/markdown' })

    expect(json.statusCode).toBe(200)
    expect(json.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(json.headers['content-disposition']).toBe('attachment; filename="workbench.json"')
    expect(json.body).toBe(exportJson(snapshot))
    expect(markdown.statusCode).toBe(200)
    expect(markdown.headers['content-type']).toBe('text/markdown; charset=utf-8')
    expect(markdown.headers['content-disposition']).toBe('attachment; filename="workbench.md"')
    expect(markdown.body).toBe(exportMarkdown(snapshot))
  })
})
