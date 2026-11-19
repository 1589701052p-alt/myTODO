import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

const [entrypoint, ...args] = process.argv.slice(2)
if (!entrypoint) {
  console.error('Usage: node scripts/with-playwright-env.mjs <node-entrypoint> [args...]')
  process.exit(1)
}

const child = spawn(process.execPath, [resolve(entrypoint), ...args], {
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: resolve(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '.superpowers/playwright'),
  },
  stdio: 'inherit',
})

child.on('error', (error) => {
  console.error(error)
  process.exitCode = 1
})
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
