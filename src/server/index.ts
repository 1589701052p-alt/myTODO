import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { createLiveness } from './liveness'
import { startServer, type RunningServer } from './start'

const env = process.env
const cwd = process.cwd()
const pidFile = join(cwd, 'runtime.pid')
const urlFile = join(cwd, 'runtime.url')

if (env.WORKBENCH_PORTABLE === '1') {
  process.on('exit', () => {
    // A failed second start must not erase the live instance's runtime files.
    try {
      if (readFileSync(pidFile, 'utf8').trim() !== String(process.pid)) return
    } catch {
      return
    }
    rmSync(pidFile, { force: true })
    rmSync(urlFile, { force: true })
  })
}

let running: RunningServer | undefined
let shuttingDown = false

const shutdown = (): void => {
  if (shuttingDown) return
  shuttingDown = true
  // 所见即所得：没有任何窗口时，一条收不了尾的连接也不能把进程留在后台。
  // 正常情况下 stop() 先完成；超时只是兜底，SQLite 的每次写入本身已经落盘。
  const forced = setTimeout(() => process.exit(0), 3000)
  forced.unref()
  void (running?.stop() ?? Promise.resolve()).then(
    () => process.exit(0),
    (error: unknown) => {
      if (running) running.app.log.error(error)
      else console.error(error)
      process.exit(1)
    },
  )
}

// 所见即所得：便携版里最后一个显示应用的窗口关闭后，服务器自己退出，
// 启动器随之结束，不留后台进程。开发、e2e 与仓库内启动不受影响。
const liveness = env.WORKBENCH_PORTABLE === '1'
  ? createLiveness({
      onIdle: () => {
        process.stdout.write('[liveness] 最后一个窗口已关闭，服务器退出\n')
        shutdown()
      },
    })
  : undefined

try {
  running = await startServer({
    env,
    cwd,
    log: (line) => process.stdout.write(`${line}\n`),
    liveness,
  })
} catch (error) {
  const app = (error as Error & { app?: FastifyInstance } | null)?.app
  if (app) app.log.error(error)
  else console.error(error)
  process.exitCode = 1
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
