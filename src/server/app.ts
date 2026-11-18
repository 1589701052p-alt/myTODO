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
import { UndoConflict } from './undo'

export interface CreateAppOptions {
  store: Store
  service: CommandService
  webRoot?: string
}

function isApiPath(url: string): boolean {
  const path = url.split('?', 1)[0]
  return path === '/api' || path.startsWith('/api/')
}

export function createApp({ store, service, webRoot }: CreateAppOptions): FastifyInstance {
  const app = fastify()

  app.get('/api/health', () => ({ status: 'ok' }))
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
      return reply.status(400).send({ error: error.message })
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
