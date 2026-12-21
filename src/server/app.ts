import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import fastifyStatic from '@fastify/static'
import fastify, { type FastifyInstance } from 'fastify'
import type { CommandEnvelope } from '../shared/commands'
import { HUMAN_ACTOR } from '../shared/model'
import {
  CommandService,
  PermissionDenied,
  ValidationError,
} from './command-service'
import { RevisionConflict, type Store } from './store'
import { exportJson, exportMarkdown } from './export'
import type { Liveness } from './liveness'
import { UndoConflict, UndoStackChanged } from './undo'

export interface CreateAppOptions {
  store: Store
  service: CommandService
  webRoot?: string
  /** Portable package only: every open window holds one stream; see liveness.ts. */
  liveness?: Liveness
}

function isApiPath(url: string): boolean {
  const path = url.split('?', 1)[0]
  return path === '/api' || path.startsWith('/api/')
}

const allowedBrowserOrigins = new Set([
  'http://127.0.0.1:3210',
  'http://localhost:3210',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
])

function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false
  const match = /^(?:127\.0\.0\.1|localhost)(?::([0-9]{1,5}))?$/i.exec(host)
  if (!match) return false
  if (match[1] === undefined) return true
  const port = Number(match[1])
  return port >= 1 && port <= 65_535
}

function actualServerOrigins(app: FastifyInstance): string[] {
  const address = app.server.address()
  if (address === null || typeof address !== 'object') return []
  return [`http://127.0.0.1:${address.port}`, `http://localhost:${address.port}`]
}

function isAllowedBrowserOrigin(origin: string, app: FastifyInstance): boolean {
  try {
    const url = new URL(origin)
    return url.username === '' && url.password === '' && url.pathname === '/'
      && url.search === '' && url.hash === ''
      && (allowedBrowserOrigins.has(url.origin) || actualServerOrigins(app).includes(url.origin))
  } catch {
    return false
  }
}

function validationMessage(error: ValidationError): string {
  const messages: string[] = []
  for (const issue of error.issues) {
    if (typeof issue !== 'object' || issue === null || !('path' in issue)) continue
    const path = (issue as { path: unknown }).path
    if (!Array.isArray(path)) continue
    if (path.includes('operations') && path.includes('confirmation')) {
      messages.push('请输入准确的确认文本“永久删除”。')
    }
    if (!path.includes('waitingFor')) continue
    const field = path.at(-1)
    if (field === 'person') messages.push('等待对象不能为空，请填写等待对象或清空所有等待字段。')
    if (field === 'since') messages.push('等待开始日期无效，请填写有效的 YYYY-MM-DD 日期。')
    if (field === 'nextFollowUp') messages.push('下次跟进日期无效，请填写有效的 YYYY-MM-DD 日期。')
  }
  return messages.length > 0 ? Array.from(new Set(messages)).join('；') : error.message
}

export function createApp({ store, service, webRoot, liveness }: CreateAppOptions): FastifyInstance {
  const app = fastify()

  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackHost(request.headers.host)) {
      return reply.status(403).send({ error: '仅允许通过本机回环地址访问工作台。' })
    }
    const origin = request.headers.origin
    if (origin !== undefined && !isAllowedBrowserOrigin(origin, app)) {
      return reply.status(403).send({ error: '请求来源不受信任，请使用本机工作台地址。' })
    }
  })

  app.get('/api/health', () => (liveness ? { status: 'ok', clients: liveness.clients } : { status: 'ok' }))
  // 所见即所得：每个显示应用的窗口保持一条长连接；最后一条断开后由 liveness 决定退出。
  // 非便携模式没有 liveness，直接 204，页面不会重连。
  app.get('/api/liveness', (_request, reply) => {
    if (!liveness) return reply.status(204).send()
    reply.hijack()
    const raw = reply.raw
    // A window can go away between its request and this handler (reload, close).
    // Its socket is already gone, so its 'close' has fired and would never be
    // heard: count a stream only while its socket is really open, and pair
    // every open with exactly one close. A phantom window would keep the
    // portable server alive with no window on screen.
    let counted = false
    raw.on('error', () => { /* a socket that dies mid-handshake is closed, never counted */ })
    raw.on('close', () => {
      if (!counted) return
      counted = false
      liveness.close()
    })
    if (raw.destroyed || raw.socket === null || raw.socket.destroyed) return
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    // Reconnect fast after a reload or a dropped loopback connection.
    raw.write('retry: 1000\n\n')
    counted = true
    liveness.open()
  })
  app.get('/api/snapshot', () => store.read())
  app.get('/api/export/json', (_request, reply) => {
    return reply
      .type('application/json; charset=utf-8')
      .header('content-disposition', 'attachment; filename="workbench.json"')
      .send(exportJson(store.read()))
  })
  app.get('/api/export/markdown', (_request, reply) => {
    return reply
      .type('text/markdown; charset=utf-8')
      .header('content-disposition', 'attachment; filename="workbench.md"')
      .send(exportMarkdown(store.read()))
  })
  app.get('/api/changesets', () => store.listChangeSets())
  app.get('/api/undo-state', () => service.undoState())
  app.post('/api/commands', (request) => {
    const result = service.execute(HUMAN_ACTOR, request.body as CommandEnvelope)
    return { result, snapshot: store.read() }
  })

  const staticRoot = resolve(webRoot ?? 'dist/web')
  if (existsSync(staticRoot)) {
    app.register(fastifyStatic, {
      root: staticRoot,
      dotfiles: 'ignore',
      allowedPath: (pathName, _root, request) => {
        return !isApiPath(pathName) && !isApiPath(request.url)
      },
    })
  }

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({ error: 'Not found' })
  })

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ValidationError) {
      return reply.status(400).send({ error: validationMessage(error) })
    }
    if (error instanceof PermissionDenied) {
      return reply.status(403).send({ error: error.message })
    }
    if (error instanceof RevisionConflict) {
      return reply.status(409).send({
        error: error.message,
        expectedRevision: error.expectedRevision,
        actualRevision: error.actualRevision,
      })
    }
    if (error instanceof UndoConflict) {
      return reply.status(409).send({ error: error.message })
    }
    if (error instanceof UndoStackChanged) {
      return reply.status(409).send({ error: error.message })
    }
    if (error instanceof Error && 'statusCode' in error
      && typeof error.statusCode === 'number'
      && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.status(error.statusCode).send({ error: error.message })
    }
    app.log.error(error)
    return reply.status(500).send({ error: 'Internal server error' })
  })

  return app
}
