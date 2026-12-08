import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const viteBin = resolve(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js')
const configSource = readFileSync(resolve(projectRoot, 'vite.config.ts'), 'utf8')
mkdirSync(resolve(projectRoot, 'dist'), { recursive: true })
const outDir = mkdtempSync(resolve(projectRoot, 'dist', 'chunk-pin-'))

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true })
})

/**
 * 1d RED pin. The build must be split for real; raising chunkSizeWarningLimit
 * is explicitly forbidden. A fresh --outDir is used so a stale dist/web from a
 * previous build can never make this pin pass vacuously.
 */
describe('vite production chunk hygiene', () => {
  it('never suppresses the oversize warning by raising chunkSizeWarningLimit', () => {
    expect(configSource).not.toMatch(/chunkSizeWarningLimit/)
  })

  it('emits multiple real JS chunks, all under 500 kB, with no oversize warning', () => {
    const result = spawnSync(process.execPath, [viteBin, 'build', '--outDir', outDir], {
      cwd: projectRoot,
      encoding: 'utf8',
      // Vitest runs with NODE_ENV=test; a production build must be measured with
      // production dead-code elimination, exactly like `npm run build`.
      env: { ...process.env, NODE_ENV: 'production' },
      timeout: 120_000,
    })
    expect(result.error).toBeUndefined()
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const log = `${result.stdout}\n${result.stderr}`
    expect(log).not.toMatch(/Some chunks are larger than 500 kB/)

    const assetsDir = join(outDir, 'assets')
    const jsChunks = readdirSync(assetsDir)
      .filter((name) => name.endsWith('.js'))
      .map((name) => ({ name, bytes: statSync(join(assetsDir, name)).size }))
      .sort((left, right) => left.name.localeCompare(right.name))

    expect(jsChunks.length).toBeGreaterThanOrEqual(2)
    for (const chunk of jsChunks) expect(chunk.bytes, `${chunk.name} size`).toBeLessThan(500_000)
    // A real split preserves the payload; an empty/stub split cannot fake this.
    expect(jsChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBeGreaterThan(300_000)
  }, 120_000)
})
