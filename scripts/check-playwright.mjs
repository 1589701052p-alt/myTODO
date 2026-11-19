import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

const supportParent = resolve('.superpowers')
mkdirSync(supportParent, { recursive: true })
const supportDirectory = mkdtempSync(join(supportParent, 'playwright-check-'))
const outputDirectory = join(supportDirectory, 'test-results')
const probeSpec = resolve('e2e', `video-repro-${process.pid}.spec.ts`)
const runner = resolve('scripts/with-playwright-env.mjs')
const cli = resolve('node_modules/playwright/cli.js')
const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: supportDirectory }

function run(script, args, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [runner, script, ...args], {
    env,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  assert.equal(result.status, expectedStatus, `Unexpected exit status for ${basename(script)} ${args.join(' ')}`)
}

try {
  run(cli, ['install', 'ffmpeg'])
  assert.deepEqual(
    readdirSync(supportDirectory).filter((name) => /^(?:chrome|chromium|firefox|webkit)/.test(name)),
    [],
    'Support setup must not install browsers',
  )

  run(resolve('scripts/playwright-registry-probe.cjs'), [])
  run(cli, ['test', 'e2e/smoke.spec.ts', '--output', outputDirectory])

  writeFileSync(probeSpec, `import { expect, test } from '@playwright/test'\n\ntest('forced failure retains video', async ({ page }) => {\n  await page.goto('/')\n  expect(false).toBe(true)\n})\n`)
  run(cli, ['test', relative(process.cwd(), probeSpec).replaceAll('\\', '/'), '--output', outputDirectory], 1)

  const videos = readdirSync(outputDirectory, { recursive: true })
    .filter((file) => typeof file === 'string' && file.endsWith('.webm'))
    .map((file) => join(outputDirectory, file))
  assert.ok(videos.length > 0, 'Forced failure must retain a WebM video')
  for (const video of videos) assert.ok(statSync(video).size > 0, `Video is empty: ${video}`)
  console.log(`PASS: fresh support directory, pre-load registry selection, smoke, and ${videos.length} failure video(s)`)
} finally {
  rmSync(probeSpec, { force: true })
  rmSync(supportDirectory, { recursive: true, force: true })
}
