import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/server/app'
import { PermissionDenied } from '../src/server/command-service'
import { HUMAN_ACTOR, type Actor, type Task } from '../src/shared/model'
import { makeTask } from './factories'
import { createCommandHarness } from './harness'

const apps: FastifyInstance[] = []
const temporaryDirectories: string[] = []

function createApi(tasks: Task[] = [], webRoot?: string) {
  const harness = createCommandHarness(tasks)
  const app = createApp({ store: harness.store, service: harness.service, webRoot })
  apps.push(app)
  return { app, ...harness }
}

function makeTemporaryDirectory(): string {
  const dataDirectory = join(process.cwd(), 'data')
  mkdirSync(dataDirectory, { recursive: true })
  const directory = mkdtempSync(join(dataDirectory, 'api-test-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(apps.splice(0).map((app) => app.close()))
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('local workbench API', () => {
  it('reports health without exposing local configuration', async () => {
    const { app } = createApi()

    const response = await app.inject({ method: 'GET', url: '/api/health' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok' })
  })

  it.each([
    '/api/health',
    '/api/snapshot',
    '/api/changesets',
    '/api/export/json',
    '/api/export/markdown',
  ])('rejects a hostile Host without serving %s', async (url) => {
    const { app } = createApi([makeTask({ title: 'Owner-only data' })])

    const response = await app.inject({
      method: 'GET', url, headers: { host: 'owner-data.attacker.example' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.body).not.toContain('Owner-only data')
  })

  it('rejects a hostile Origin on local API reads', async () => {
    const { app } = createApi([makeTask({ title: 'Owner-only data' })])

    const response = await app.inject({
      method: 'GET',
      url: '/api/snapshot',
      headers: { host: '127.0.0.1:3210', origin: 'http://owner-data.attacker.example' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.body).not.toContain('Owner-only data')
  })

  it.each([
    { header: 'host', value: 'commands.attacker.example' },
    { header: 'origin', value: 'http://commands.attacker.example' },
  ])('rejects a hostile $header command without writing', async ({ header, value }) => {
    const { app, store } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { host: '127.0.0.1:3210', [header]: value },
      payload: {
        expectedRevision: 0,
        operations: [{ type: 'task.create', input: { id: 'hostile', title: 'Must not persist' } }],
      },
    })

    expect(response.statusCode).toBe(403)
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.commitCount).toBe(0)
  })

  it.each([
    { name: 'production', host: '127.0.0.1:3210', origin: 'http://127.0.0.1:3210' },
    { name: 'Vite proxy', host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' },
    { name: 'localhost Vite proxy', host: 'localhost:5173', origin: 'http://localhost:5173' },
  ])('allows documented $name browser access', async ({ host, origin }) => {
    const { app } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { host, origin },
      payload: {
        expectedRevision: 0,
        operations: [{ type: 'task.create', input: { id: 'allowed', title: 'Allowed local command' } }],
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().result.changedTaskIds).toEqual(['allowed'])
  })

  it('reports the undo stack tops', async () => {
    const { app } = createApi([makeTask({ id: 'task-1', title: '原标题' })])
    const posted = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        reason: '编辑任务',
        operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '新标题' } }],
      },
    })
    expect(posted.statusCode).toBe(200)
    expect(posted.json().result.undoState).toEqual({
      undo: {
        changeSetId: posted.json().result.changeSetId,
        reason: '编辑任务',
        operationCount: 1,
        operationTypes: ['task.update'],
      },
      redo: null,
    })

    const state = await app.inject({ method: 'GET', url: '/api/undo-state' })
    expect(state.statusCode).toBe(200)
    expect(state.json()).toEqual(posted.json().result.undoState)
  })

  it('refuses a stack undo that is no longer on top', async () => {
    const { app } = createApi([makeTask({ id: 'task-1', title: '原标题' })])
    const first = (await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: { expectedRevision: 0, operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '一' } }] },
    })).json().result
    await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: { expectedRevision: 1, operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '二' } }] },
    })

    const stale = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 2,
        operations: [{ type: 'changeset.undo', changeSetId: first.changeSetId, fromStack: 'undo' }],
      },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toBe('撤销记录已变化，请再按一次')
  })

  it('returns the current workspace snapshot', async () => {
    const task = makeTask({ title: 'Snapshot task' })
    const { app, store } = createApi([task])

    const response = await app.inject({ method: 'GET', url: '/api/snapshot' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    expect(response.json()).toEqual(store.read())
  })

  it('returns immutable changeset history through the read route', async () => {
    const { app, service, store } = createApi()
    const aiActor: Actor = { type: 'ai', id: 'assistant', sessionId: 'session-1' }
    service.execute(aiActor, {
      expectedRevision: 0,
      operations: [{ type: 'task.create', input: { id: 'ai-task', title: 'AI draft' } }],
    })

    const response = await app.inject({ method: 'GET', url: '/api/changesets' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(store.listChangeSets())
    expect(response.json()[0]).toMatchObject({ actor: aiActor, workspaceRevision: 1 })
  })

  it('executes browser commands as the local owner and returns a fresh snapshot', async () => {
    const { app, store } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        reason: 'Create from browser',
        operations: [
          { type: 'task.create', input: { id: 'browser-task', title: 'Browser task' } },
        ],
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      result: { revision: 1, changeSetId: 'change-set-1', changedTaskIds: ['browser-task'], undoState: expect.any(Object) },
      snapshot: {
        revision: 1,
        tasks: [expect.objectContaining({ id: 'browser-task', title: 'Browser task', revision: 1 })],
        dependencies: [],
        progressEntries: [],
      },
    })
    expect(response.json().snapshot).toEqual(store.read())
    expect(store.getChangeSet('change-set-1')).toMatchObject({
      actor: HUMAN_ACTOR,
      reason: 'Create from browser',
    })
  })

  it.each([
    HUMAN_ACTOR,
    { type: 'ai', id: 'attacker', sessionId: 'forged-session' },
    null,
  ])('rejects any supplied actor field without writing: %j', async (actor) => {
    const { app, store } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        actor,
        operations: [{ type: 'task.create', input: { title: 'Must not persist' } }],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.listChangeSets()).toEqual([])
    expect(store.commitCount).toBe(0)
  })

  it('maps validation failures to 400 and persists no earlier operation in the batch', async () => {
    const first = makeTask({ id: 'first', title: 'Before' })
    const { app, store } = createApi([first])
    const before = store.read()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        operations: [
          { type: 'task.update', taskId: 'first', patch: { title: 'Must roll back' } },
          { type: 'task.update', taskId: 'missing', patch: { title: 'Invalid' } },
        ],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: 'Task not found: missing' })
    expect(store.read()).toEqual(before)
    expect(store.listChangeSets()).toEqual([])
    expect(store.commitCount).toBe(0)
  })

  it.each([
    {
      field: 'person',
      waitingFor: { person: '', since: '2026-11-18', nextFollowUp: null, note: '等待反馈' },
      message: '等待对象不能为空',
    },
    {
      field: 'since',
      waitingFor: { person: '检视人甲', since: '', nextFollowUp: null, note: '等待反馈' },
      message: '等待开始日期无效',
    },
  ])('returns an actionable Chinese validation message for waiting $field', async ({ waitingFor, message }) => {
    const { app, store } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        operations: [{ type: 'task.create', input: { title: '等待任务', waitingFor } }],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json().error).toContain(message)
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.commitCount).toBe(0)
  })

  it('returns an actionable Chinese error for inexact permanent-deletion confirmation without writing', async () => {
    const root = makeTask({ id: 'root' })
    const outside = makeTask({ id: 'outside' })
    const { app, execute, store } = createApi([root, outside])
    execute([
      {
        type: 'dependency.add', predecessorId: 'root', successorId: 'outside',
        kind: 'related', source: 'human-report',
      },
      {
        type: 'progress.add', taskId: 'root',
        entry: { kind: 'human-report', summary: 'Root progress' },
      },
    ])
    const before = store.read()
    const history = store.listChangeSets()
    const commitCount = store.commitCount

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: before.revision,
        operations: [{ type: 'task.delete', taskId: 'root', confirmation: '永久删除 ' }],
      },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: '请输入准确的确认文本“永久删除”。' })
    expect(store.read()).toEqual(before)
    expect(store.listChangeSets()).toEqual(history)
    expect(store.commitCount).toBe(commitCount)
  })

  it('maps malformed JSON to 400 without writing', async () => {
    const { app, store } = createApi()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { 'content-type': 'application/json' },
      payload: '{"expectedRevision":',
    })

    expect(response.statusCode).toBe(400)
    expect(store.read()).toEqual({ revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    expect(store.commitCount).toBe(0)
  })

  it('maps permission failures to 403 without writing', async () => {
    const task = makeTask()
    const { app, service, store } = createApi([task])
    vi.spyOn(service, 'execute').mockImplementationOnce(() => {
      throw new PermissionDenied('Denied for transport test')
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 0,
        operations: [{ type: 'task.update', taskId: task.id, patch: { title: 'Forbidden' } }],
      },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'Denied for transport test' })
    expect(store.read().tasks).toEqual([task])
    expect(store.commitCount).toBe(0)
  })

  it('maps stale multi-operation commands to 409 and persists nothing', async () => {
    const first = makeTask({ id: 'first', title: 'First before' })
    const second = makeTask({ id: 'second', title: 'Second before' })
    const { app, store } = createApi([first, second])
    const before = store.read()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 7,
        operations: [
          { type: 'task.update', taskId: 'first', patch: { title: 'First after' } },
          { type: 'task.update', taskId: 'second', patch: { title: 'Second after' } },
        ],
      },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({
      error: 'Expected workspace revision 7, found 0',
      expectedRevision: 7,
      actualRevision: 0,
    })
    expect(store.read()).toEqual(before)
    expect(store.listChangeSets()).toEqual([])
    expect(store.commitCount).toBe(0)
  })

  it('maps undo conflicts to 409 and preserves current state and history', async () => {
    const { app, service, store } = createApi()
    const created = service.execute(
      { type: 'ai', id: 'assistant' },
      {
        expectedRevision: 0,
        operations: [
          { type: 'task.create', input: { id: 'undo-target', title: 'Original' } },
        ],
      },
    )
    service.execute(HUMAN_ACTOR, {
      expectedRevision: 1,
      operations: [
        { type: 'task.update', taskId: 'undo-target', patch: { title: 'Later edit' } },
      ],
    })
    const before = store.read()
    const history = store.listChangeSets()

    const response = await app.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        expectedRevision: 2,
        operations: [{ type: 'changeset.undo', changeSetId: created.changeSetId }],
      },
    })

    expect(response.statusCode).toBe(409)
    // MIGRATED (F4): the server now diagnoses undo conflicts in Chinese; the
    // pinned exact text got stronger (whole localized reason, not a prefix).
    expect(response.json().error).toContain('无法撤销变更集 change-set-1 的任务 undo-target：该实体在这次变更之后又被修改，无法撤销')
    expect(store.read()).toEqual(before)
    expect(store.listChangeSets()).toEqual(history)
    expect(store.commitCount).toBe(2)
  })

  it('serves the configured web root without letting static files shadow the API', async () => {
    const directory = makeTemporaryDirectory()
    const webRoot = join(directory, 'web')
    mkdirSync(join(webRoot, 'api'), { recursive: true })
    writeFileSync(join(webRoot, 'index.html'), '<h1>Local workbench</h1>')
    writeFileSync(join(webRoot, 'api', 'health'), 'forged health response')
    writeFileSync(join(webRoot, 'api', 'private.txt'), 'must not be public')
    const { app } = createApi([], webRoot)

    const index = await app.inject({ method: 'GET', url: '/' })
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    const unknownApi = await app.inject({ method: 'GET', url: '/api/private.txt' })
    const encodedApi = await app.inject({ method: 'GET', url: '/%61pi/private.txt' })

    expect(index.statusCode).toBe(200)
    expect(index.body).toBe('<h1>Local workbench</h1>')
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({ status: 'ok' })
    expect(unknownApi.statusCode).toBe(404)
    expect(unknownApi.body).not.toContain('must not be public')
    expect(encodedApi.statusCode).toBe(404)
    expect(encodedApi.body).not.toContain('must not be public')
  })

  it('does not serve files outside the configured static root', async () => {
    const directory = makeTemporaryDirectory()
    const webRoot = join(directory, 'web')
    mkdirSync(webRoot, { recursive: true })
    writeFileSync(join(directory, 'outside.txt'), 'outside secret')
    const { app } = createApi([], webRoot)

    const response = await app.inject({ method: 'GET', url: '/%2e%2e/outside.txt' })

    expect(response.statusCode).not.toBe(200)
    expect(response.body).not.toContain('outside secret')
  })
})
