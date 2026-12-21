import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect as baseExpect } from '@playwright/test'

/**
 * Portable package smoke: drive the REAL package in a throwaway copy whose name
 * contains spaces and Chinese characters. Never reads or writes the repo DB.
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const packageDir = resolve(root, 'release/个人任务工作台')
const workspaceDir = resolve(root, '.superpowers/sdd/2026-12-11-windows-portable')
const shotDir = resolve(workspaceDir, 'shots')
const mockupDir = resolve(root, '.superpowers/mockups')
const repoDb = resolve(root, 'data/workbench.db')
const copyDir = join(tmpdir(), `workbench 便携 冒烟 ${Math.random().toString(36).slice(2, 10)}`)
const startBat = join(copyDir, '启动.bat')
const stopBat = join(copyDir, '退出.bat')
const launcherExe = join(copyDir, '个人任务工作台.exe')
const pidFile = join(copyDir, 'runtime.pid')
const urlFile = join(copyDir, 'runtime.url')
const verifyStub = join(tmpdir(), `workbench-verify-stub-${process.pid}.cmd`)
const missingVerifyTool = join(tmpdir(), `workbench-verify-missing-${process.pid}.exe`)

// expect.configure returns a configured instance; the standalone default is 5s.
const expect = baseExpect.configure({ timeout: 15_000 })

const steps = []
const launchers = []
const batLaunches = []
const mutexHandleHolders = []
let browser
let launch
let launcher
let launchOutput = ''
let launcherOutput = ''
let url = ''
let shotPath = ''

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** fs.cpSync mangles non-ASCII Windows destinations; copy with wide-path primitives. */
function copyTree(source, destination) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else if (!entry.isSymbolicLink()) copyFileSync(from, to)
  }
}

function log(line) {
  process.stderr.write(`[portable-smoke] ${line}\n`)
}

async function step(name, action) {
  const started = Date.now()
  try {
    const detail = await action()
    // A step may report `skipped` with the reason: the run goes on, and the
    // summary shows exactly what was not checked.
    const skipped = detail && typeof detail === 'object' && typeof detail.skipped === 'string' ? detail.skipped : undefined
    steps.push({ step: name, result: skipped ? 'skip' : 'pass', ms: Date.now() - started, ...(detail === undefined ? {} : { detail }) })
    log(`${skipped ? 'SKIP' : 'PASS'} ${name}${skipped ? `: ${skipped}` : ''}`)
    return detail
  } catch (error) {
    steps.push({ step: name, result: 'fail', ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

/** Windows env names are case-insensitive at the OS level, not on a plain object. */
function envValue(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : env[key]
}

const NORMALIZED_ENV_KEYS = new Set(['path', 'systemroot', 'comspec', 'temp', 'tmp', 'workbench_open_browser'])
const OMITTED_ENV_KEYS = new Set([
  'workbench_db_path', 'workbench_port', 'workbench_web_root', 'workbench_portable', 'workbench_e2e',
])

function cleanEnv({ blankSystemRoot = false } = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase()
    if (NORMALIZED_ENV_KEYS.has(lower) || OMITTED_ENV_KEYS.has(lower)) continue
    env[key] = value
  }
  // Set exactly ONE spelling of each system variable: libuv de-duplicates the
  // child environment case-insensitively, and a leftover `Path` alongside our
  // `PATH` would make the child lose its search path on standard-cased Windows.
  for (const name of ['SystemRoot', 'ComSpec', 'TEMP', 'TMP']) {
    const value = envValue(process.env, name)
    if (value !== undefined) env[name] = value
  }
  // Behave like the target machine: no installed Node on PATH, so the batch and
  // the launcher can only succeed with the node.exe bundled in the package.
  env.PATH = (envValue(process.env, 'PATH') ?? '').split(';').filter((entry) => !/nodejs/i.test(entry)).join(';')
  env.WORKBENCH_OPEN_BROWSER = '0'
  if (blankSystemRoot) {
    // Windows drops empty env values, so this really leaves cmd without
    // SystemRoot (libuv re-adds it when the key is simply absent).
    env.SystemRoot = ''
  }
  return env
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(label, probe, timeoutMs = 30_000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await probe()
      if (value !== undefined && value !== false && value !== null) return value
    } catch (error) {
      lastError = error
    }
    await delay(intervalMs)
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

function quotePowerShell(value) {
  return `'${value.replace(/'/g, "''")}'`
}

/** node.exe processes belonging to THIS copy (command line or executable path). */
function nodeProcesses() {
  const script = [
    `$dir = ${quotePowerShell(copyDir)}`,
    `$exe = ${quotePowerShell(join(copyDir, 'node.exe'))}`,
    `$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {`,
    `  ($_.CommandLine -and $_.CommandLine.Contains($dir)) -or`,
    `  ($_.ExecutablePath -and $_.ExecutablePath -ieq $exe)`,
    `})`,
    `$rows | ForEach-Object { $_.ProcessId }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Process count failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim().split(/\r?\n/).filter(Boolean).map(Number)
}

/** The GUI launcher processes belonging to THIS copy (not another install). */
function launcherProcesses() {
  const script = [
    `$exe = ${quotePowerShell(launcherExe)}`,
    `$rows = @(Get-CimInstance Win32_Process -Filter "Name = '个人任务工作台.exe'" | Where-Object {`,
    `  $_.ExecutablePath -and $_.ExecutablePath -ieq $exe`,
    `})`,
    `$rows | ForEach-Object { $_.ProcessId }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Launcher process count failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim().split(/\r?\n/).filter(Boolean).map(Number)
}

/** Total CPU time (100ns units) of this copy's launcher processes, to evidence a spin. */
function launcherCpu() {
  const script = [
    `$exe = ${quotePowerShell(launcherExe)}`,
    `$rows = @(Get-CimInstance Win32_Process -Filter "Name = '个人任务工作台.exe'" | Where-Object {`,
    `  $_.ExecutablePath -and $_.ExecutablePath -ieq $exe`,
    `})`,
    `$rows | ForEach-Object { [string]([uint64]$_.KernelModeTime + [uint64]$_.UserModeTime) }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Launcher CPU check failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim().split(/\r?\n/).filter(Boolean).reduce((sum, value) => sum + Number(value), 0)
}

/** The launcher's mutex name: SHA-256 of the lowercased full app dir, first 8 bytes. */
function mutexHandleName() {
  const hash = createHash('sha256').update(copyDir.toLowerCase(), 'utf8').digest('hex').slice(0, 16)
  return `Local\\WorkbenchPortable_${hash}`
}

/** An outside handle keeps the named object alive, so createdNew is always false. */
function spawnMutexHandleHolder(name, holdSeconds = 120) {
  const script = [
    `$m = [System.Threading.Mutex]::new($false, ${quotePowerShell(name)})`,
    `Start-Sleep -Seconds ${holdSeconds}`,
    `$m.Dispose()`,
  ].join('\n')
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
  })
  mutexHandleHolders.push(child)
  return child
}

function namedMutexExists(name) {
  const script = [
    `$created = $false`,
    `$m = [System.Threading.Mutex]::new($false, ${quotePowerShell(name)}, [ref]$created)`,
    `$m.Dispose()`,
    `if ($created) { 'new' } else { 'exists' }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Mutex probe failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim() === 'exists'
}

function isAlivePid(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

function runBatch(bat, label, timeout = 30_000, options = {}) {
  const result = spawnSync('cmd.exe', ['/c', bat], {
    cwd: copyDir,
    env: cleanEnv(options),
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  })
  if (result.error) throw result.error
  return result
}

/** The test hook suppresses the Edge app window; it never weakens a runtime assertion. */
function exeEnv() {
  return { ...cleanEnv(), WORKBENCH_NO_WINDOW: '1' }
}

/** A second launcher must run to completion (exit code 0) without a second server. */
function runExeRaw(label, env = exeEnv(), timeout = 60_000) {
  const result = spawnSync(launcherExe, [], {
    cwd: copyDir,
    env,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  })
  if (result.error) throw result.error
  return result
}

function runExe(label, timeout = 60_000) {
  const result = runExeRaw(label, exeEnv(), timeout)
  assert(result.status === 0, `${label} exited ${result.status}: ${result.stderr || result.stdout}`)
  return result
}

/** The first launcher stays alive in the tray, so it must be spawned, not spawnSync. */
function spawnExe(env = exeEnv()) {
  const child = spawn(launcherExe, [], {
    cwd: copyDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const state = { child, error: undefined }
  launchers.push(state)
  child.on('error', (error) => {
    state.error = error
    launcherOutput = (launcherOutput + `launcher error: ${error.message}\n`).slice(-8000)
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => { launcherOutput = (launcherOutput + chunk.toString('utf8')).slice(-8000) })
  }
  return state
}

/** Cold-start 启动.bat with a caller-chosen environment (the bat stays in the foreground). */
function spawnBat(env) {
  const child = spawn('cmd.exe', ['/c', startBat], {
    cwd: copyDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const state = { child, error: undefined, output: '' }
  batLaunches.push(state)
  child.on('error', (error) => {
    state.error = error
    state.output = (state.output + `bat error: ${error.message}\n`).slice(-8000)
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => { state.output = (state.output + chunk.toString('utf8')).slice(-8000) })
  }
  return state
}

/** Browser / cmd processes carrying the portable URL: the server must not open one. */
function openerProcesses(urlToCheck) {
  const script = [
    `$u = ${quotePowerShell(urlToCheck)}`,
    `$browsers = @(Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe' OR Name = 'firefox.exe'" | Where-Object {`,
    `  $_.CommandLine -and $_.CommandLine.Contains($u)`,
    `})`,
    `$openers = @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object {`,
    `  $_.CommandLine -and $_.CommandLine.Contains($u) -and $_.CommandLine.Contains('start')`,
    `})`,
    `@($browsers + $openers) | ForEach-Object { $_.ProcessId }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Opener process check failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim().split(/\r?\n/).filter(Boolean).map(Number)
}

/**
 * PIDs of browser / cmd processes whose command line carries ANY loopback URL.
 * A browser the user already opened with `msedge.exe http://127.0.0.1:3210/`
 * is not an opener started by the portable server; take this baseline before a
 * launch and only count processes that appear afterwards.
 */
function loopbackUrlProcesses() {
  const script = [
    `$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe' OR Name = 'firefox.exe' OR Name = 'cmd.exe'" | Where-Object {`,
    `  $_.CommandLine -and $_.CommandLine.Contains('http://127.0.0.1')`,
    `})`,
    `$rows | ForEach-Object { $_.ProcessId }`,
  ].join('\n')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Loopback URL process check failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim().split(/\r?\n/).filter(Boolean).map(Number)
}

/** A healthy HTTP service OUTSIDE the package, for the stale-runtime.url pin. */
async function startForeignHealth() {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end('{"status":"ok"}')
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => done())
  })
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((done) => server.close(done)),
  }
}

async function waitForPortableReady(label) {
  const ready = await waitUntil(`${label} runtime.url`, () => existsSync(urlFile) ? readFileSync(urlFile, 'utf8').trim() || undefined : undefined)
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(ready), `Unexpected runtime.url from ${label}: ${ready}`)
  await waitUntil(`${label} GET /api/health`, () => health(ready))
  return ready
}

async function spawned(state, label) {
  await waitUntil(`${label} spawn`, () => state.error || state.child.pid ? true : undefined, 5_000)
  assert(!state.error, `Failed to launch ${label}: ${state.error?.message}`)
}

/** Every pin leaves a clean copy behind, even after a failing assertion. */
async function stopClean(label) {
  try {
    runBatch(stopBat, label, 20_000)
  } catch (error) {
    log(`stopClean stop failed: ${error.message}`)
  }
  await waitUntil('clean node.exe', () => nodeProcesses().length === 0 ? true : undefined, 10_000).catch(() => undefined)
  try {
    const taskkill = join(envValue(process.env, 'SystemRoot') ?? 'C:\\Windows', 'System32/taskkill.exe')
    for (const pid of nodeProcesses()) {
      spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
    }
  } catch (error) {
    log(`stopClean sweep failed: ${error.message}`)
  }
  await waitUntil('clean launcher.exe', () => launcherProcesses().length === 0 ? true : undefined, 10_000).catch(() => undefined)
}

/** Swap ONLY the PowerShell invocation path in the temp copy's 退出.bat. */
function patchStopVerificationTool(replacementPath, { call = false } = {}) {
  const original = readFileSync(stopBat)
  const tool = '"%SYSDIR%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"'
  const lines = original.toString('ascii').split(/\r?\n/)
  const index = lines.findIndex((line) => line.startsWith(`${tool} -NoProfile`))
  assert(index >= 0, 'Could not find the PowerShell verification line in 退出.bat')
  lines[index] = lines[index].replace(tool, `${call ? 'call ' : ''}"${replacementPath}"`)
  writeFileSync(stopBat, lines.join('\r\n'), 'ascii')
  return original
}

async function health(urlToCheck) {
  const response = await fetch(`${urlToCheck}/api/health`, { signal: AbortSignal.timeout(2000) })
  return response.status === 200 && (await response.json()).status === 'ok'
}

/** Windows currently holding a /api/liveness stream; 0 when the server is gone. */
async function livenessClients(urlToCheck) {
  try {
    const response = await fetch(`${urlToCheck}/api/health`, { signal: AbortSignal.timeout(2000) })
    const info = await response.json()
    return typeof info.clients === 'number' ? info.clients : 0
  } catch {
    return 0
  }
}

async function httpOk(path) {
  const response = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(2000) })
  return response.status === 200
}

async function capture(page, name) {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  copyFileSync(path, resolve(mockupDir, name))
  return path
}

/** A verification tool that cannot verify must never delete the live instance's files. */
async function cannotVerifyProbe(label, toolPath, options) {
  const original = patchStopVerificationTool(toolPath, options)
  try {
    const pidBefore = readFileSync(pidFile)
    const urlBefore = readFileSync(urlFile)
    const before = nodeProcesses()
    assert(before.length === 1, 'expected exactly one portable node.exe before the probe')
    const result = runBatch(stopBat, label, 20_000)
    assert(result.status !== 0, `退出.bat should have refused, exited ${result.status}: ${(result.stdout || '').trim()}`)
    assert(readFileSync(pidFile).equals(pidBefore), 'runtime.pid was touched')
    assert(readFileSync(urlFile).equals(urlBefore), 'runtime.url was touched')
    assert(await health(url), 'portable server is no longer healthy')
    const after = nodeProcesses()
    assert(after.length === 1 && after[0] === before[0], 'a portable node.exe appeared or disappeared')
    return { exitCode: result.status, output: (result.stdout || result.stderr || '').trim(), pids: after }
  } finally {
    writeFileSync(stopBat, original)
  }
}

async function stopQuietly() {
  if (existsSync(stopBat)) {
    try {
      runBatch(stopBat, 'cleanup', 15_000)
    } catch (error) {
      log(`cleanup stop failed: ${error.message}`)
    }
  }
  // A failed step can leave a server whose runtime.pid was removed: force any
  // remaining package node.exe to exit so this script's stdio handles close.
  try {
    const taskkill = join(envValue(process.env, 'SystemRoot') ?? 'C:\\Windows', 'System32/taskkill.exe')
    for (const pid of nodeProcesses()) {
      spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
    }
  } catch (error) {
    log(`cleanup process sweep failed: ${error.message}`)
  }
  if (launch && launch.exitCode === null) {
    try { launch.kill() } catch { /* already gone */ }
  }
  for (const state of [...launchers, ...batLaunches]) {
    if (state.child.exitCode === null) {
      try { state.child.kill() } catch { /* already gone */ }
    }
  }
  for (const holder of mutexHandleHolders) {
    if (holder.exitCode === null) {
      try { holder.kill() } catch { /* already gone */ }
    }
  }
}

async function main() {
  let failure
  try {
    await step('1: copy package into a spaced/Chinese temp directory', () => {
      assert(existsSync(packageDir), `Built package not found: ${packageDir} (run npm run portable first)`)
      assert(!existsSync(copyDir), `Temp copy already exists: ${copyDir}`)
      copyTree(packageDir, copyDir)
      assert(existsSync(startBat) && existsSync(stopBat), 'Batch launchers missing in the copy')
      assert(!existsSync(join(copyDir, 'data')), 'Package must not ship a data/ directory')
      assert(!existsSync(join(copyDir, 'runtime.pid')) && !existsSync(join(copyDir, 'runtime.url')), 'Package must not ship runtime files')
      return copyDir
    })

    const repoMtime = await step('2: record the repo DB mtime', () => {
      assert(existsSync(repoDb), `Repo DB missing: ${repoDb}`)
      return statSync(repoDb).mtimeMs
    })

    await step('3: start 启动.bat with WORKBENCH_OPEN_BROWSER=0', async () => {
      launch = spawn('cmd.exe', ['/c', startBat], {
        cwd: copyDir,
        env: cleanEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let spawnError
      launch.on('error', (error) => {
        spawnError = error
        launchOutput = (launchOutput + `launch error: ${error.message}\n`).slice(-8000)
      })
      for (const stream of [launch.stdout, launch.stderr]) {
        stream?.on('data', (chunk) => { launchOutput = (launchOutput + chunk.toString('utf8')).slice(-8000) })
      }
      // A spawn failure must become a recorded step failure with the JSON summary.
      await new Promise((done) => {
        launch.once('spawn', () => done())
        launch.once('error', () => done())
        setTimeout(done, 5000)
      })
      assert(!spawnError, `Failed to launch 启动.bat: ${spawnError?.message}`)
      return { command: `cmd.exe /c ${startBat}`, cwd: copyDir }
    })

    url = await step('4: wait for runtime.url and /api/health', async () => {
      const ready = await waitUntil('runtime.url', () => existsSync(urlFile) ? readFileSync(urlFile, 'utf8').trim() || undefined : undefined)
      assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(ready), `Unexpected runtime.url: ${ready}`)
      await waitUntil('GET /api/health', () => health(ready))
      assert(`${readFileSync(pidFile, 'utf8').trim()}`.match(/^\d+$/), 'runtime.pid must contain a PID')
      return ready
    })

    await step('5: drive the real UI (create, edit title, Ctrl+Z, reload)', async () => {
      browser = await chromium.launch({ channel: 'chrome', headless: true })
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      const pageErrors = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      await expect(page).toHaveTitle('个人任务工作台')
      await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

      const title = '便携冒烟：真实界面创建的任务'
      const editedTitle = '便携冒烟：改过的标题'
      await page.getByRole('button', { name: '新建任务', exact: true }).click()
      // MIGRATED: 新建任务 → 选择流程模板 → 开发流程 → 下一步.
      const picker = page.getByRole('dialog', { name: '选择流程模板' })
      await expect(picker).toBeVisible()
      await picker.getByRole('radio', { name: '开发流程' }).check()
      await picker.getByRole('button', { name: '下一步' }).click()
      const dialog = page.getByRole('dialog', { name: '新建开发任务' })
      await expect(dialog).toBeVisible()
      await dialog.getByLabel('要做什么？').fill(title)
      const created = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
      await dialog.getByRole('button', { name: '创建并查看', exact: true }).click()
      assert((await created).ok(), 'Create command did not succeed')
      await expect(dialog).toHaveCount(0)

      await page.getByRole('button', { name: '查看任务', exact: true }).click()
      const editorButton = page.getByRole('button', { name: '打开完整编辑器', exact: true })
      if (await editorButton.count() === 0) await page.locator('.task-card-more').click()
      await expect(editorButton).toBeVisible()
      // The action button lives behind ⋯ and unmounts on the same tick as the click.
      await editorButton.evaluate((element) => element.click())
      const titleField = page.getByLabel('任务标题')
      await expect(titleField).toBeVisible()
      // MIGRATED: there is no save button any more; the edit is saved as it is made.
      const edited = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
      await titleField.fill(editedTitle)
      assert((await edited).ok(), 'Title edit did not succeed')
      await page.getByRole('button', { name: '关闭编辑器', exact: true }).click()
      await expect(page.locator('.inspector-action-form')).toHaveCount(0)
      await waitUntil('edited title in /api/snapshot', async () => {
        const response = await fetch(`${url}/api/snapshot`, { signal: AbortSignal.timeout(2000) })
        const snapshot = await response.json()
        return snapshot.tasks.length === 1 && snapshot.tasks[0].title === editedTitle ? true : undefined
      }, 15_000)

      await page.locator('.view-heading h2').focus()
      const undone = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
      await page.keyboard.press('Control+z')
      assert((await undone).ok(), 'Ctrl+Z did not submit an undo command')
      await waitUntil('Ctrl+Z restores the original title', async () => {
        const response = await fetch(`${url}/api/snapshot`, { signal: AbortSignal.timeout(2000) })
        const snapshot = await response.json()
        return snapshot.tasks.length === 1 && snapshot.tasks[0].title === title ? true : undefined
      }, 15_000)

      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(page.locator('.snapshot-summary')).toContainText('共 1 项任务')
      assert(await httpOk('/api/health'), 'health failed after reload')
      shotPath = await capture(page, 'portable-smoke-a.png')
      assert(pageErrors.length === 0, `Page errors: ${pageErrors.join(' | ')}`)
      return { title, editedTitle, screenshot: shotPath, pageErrors }
    })

    await step('6: portable DB is real and the repo DB is untouched', () => {
      const portableDb = join(copyDir, 'data/workbench.db')
      assert(existsSync(portableDb), `Portable DB not created: ${portableDb}`)
      const size = statSync(portableDb).size
      assert(size > 0, 'Portable DB is empty')
      assert(statSync(repoDb).mtimeMs === repoMtime, `Repo DB mtime changed (before ${repoMtime})`)
      return { portableDb, size, repoMtime }
    })

    await step('7: exactly one node.exe; second 启动.bat starts nothing new', async () => {
      const before = await waitUntil('one portable node.exe', () => {
        const pids = nodeProcesses()
        return pids.length === 1 ? pids : undefined
      }, 15_000)
      const second = runBatch(startBat, 'second 启动.bat')
      assert(second.status === 0, `Second 启动.bat exited ${second.status}: ${second.stderr || second.stdout}`)
      const after = await waitUntil('still one portable node.exe', () => {
        const pids = nodeProcesses()
        return pids.length === 1 ? pids : undefined
      }, 15_000)
      assert(after[0] === before[0], 'Second launch replaced the running server')
      await waitUntil('health after second launch', () => health(url), 15_000)
      return { pids: after, secondExitCode: second.status, secondOutput: second.stdout?.trim() }
    })

    await step('7a: stale runtime.pid with a live foreign PID is not killed', async () => {
      const realPid = readFileSync(pidFile, 'utf8')
      const before = nodeProcesses()
      assert(before.length === 1 && String(before[0]) === realPid.trim(), 'portable server pid changed')
      // A long-lived process that is NOT this package's node.exe.
      const foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore', windowsHide: true,
      })
      let foreignError
      foreign.on('error', (error) => { foreignError = error })
      try {
        await waitUntil('live foreign process', () => foreign.pid && isAlivePid(foreign.pid) ? true : undefined, 10_000)
        assert(!foreignError, `foreign process launch failed: ${foreignError?.message}`)
        writeFileSync(pidFile, String(foreign.pid))
        const stopped = runBatch(stopBat, '退出.bat with stale foreign pid', 30_000)
        assert(stopped.status === 0, `退出.bat exited ${stopped.status}: ${stopped.stderr || stopped.stdout}`)
        assert(isAlivePid(foreign.pid), '退出.bat killed an unrelated live process')
        assert(!existsSync(pidFile) && !existsSync(urlFile), 'stale runtime files were not removed')
        assert(nodeProcesses().length === 1, 'portable server was killed or a second one appeared')
        assert(await health(url), 'portable server is no longer healthy')
        return { foreignPid: foreign.pid, exitCode: stopped.status, output: stopped.stdout?.trim() }
      } finally {
        // Restore the live instance's real runtime files for the remaining steps.
        writeFileSync(pidFile, realPid)
        writeFileSync(urlFile, url)
        try { foreign.kill() } catch { /* already gone */ }
      }
    })

    await step('7b: 启动.bat without SystemRoot fails safe on a live instance', async () => {
      const before = nodeProcesses()
      const pidBefore = readFileSync(pidFile, 'utf8')
      const urlBefore = readFileSync(urlFile, 'utf8')
      const result = runBatch(startBat, '启动.bat without SystemRoot', 10_000, { blankSystemRoot: true })
      assert(result.status !== 0, `启动.bat should have refused, exited ${result.status}`)
      assert(nodeProcesses().length === 1 && nodeProcesses()[0] === before[0], 'a second node.exe appeared')
      assert(readFileSync(pidFile, 'utf8') === pidBefore, 'runtime.pid was touched')
      assert(readFileSync(urlFile, 'utf8') === urlBefore, 'runtime.url was touched')
      assert(await health(url), 'portable server is no longer healthy')
      return { exitCode: result.status, output: (result.stdout || result.stderr || '').trim() }
    })

    await step('7c: 退出.bat without SystemRoot refuses and keeps runtime files', async () => {
      const before = nodeProcesses()
      const pidBefore = readFileSync(pidFile, 'utf8')
      const urlBefore = readFileSync(urlFile, 'utf8')
      const result = runBatch(stopBat, '退出.bat without SystemRoot', 10_000, { blankSystemRoot: true })
      assert(result.status !== 0, `退出.bat should have refused, exited ${result.status}`)
      assert(existsSync(pidFile) && existsSync(urlFile), 'runtime files were deleted')
      assert(readFileSync(pidFile, 'utf8') === pidBefore, 'runtime.pid was touched')
      assert(readFileSync(urlFile, 'utf8') === urlBefore, 'runtime.url was touched')
      assert(nodeProcesses().length === 1 && nodeProcesses()[0] === before[0], 'a second node.exe appeared')
      assert(await health(url), 'portable server is no longer healthy')
      return { exitCode: result.status, output: (result.stdout || result.stderr || '').trim() }
    })

    await step('7d: 退出.bat cannot verify (stub exit 9) keeps files and the live server', async () => {
      writeFileSync(verifyStub, '@echo off\r\nexit /b 9\r\n', 'ascii')
      try {
        return await cannotVerifyProbe('退出.bat with failing verification tool', verifyStub, { call: true })
      } finally {
        rmSync(verifyStub, { force: true })
      }
    })

    await step('7e: 退出.bat cannot verify (missing tool) keeps files and the live server', () => {
      return cannotVerifyProbe('退出.bat with missing verification tool', missingVerifyTool)
    })

    await step('8: 退出.bat leaves no process, no runtime files, no health', async () => {
      const stopped = runBatch(stopBat, '退出.bat')
      assert(stopped.status === 0, `退出.bat exited ${stopped.status}: ${stopped.stderr || stopped.stdout}`)
      await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 15_000)
      assert(!existsSync(pidFile), 'runtime.pid remains')
      assert(!existsSync(urlFile), 'runtime.url remains')
      const unreachable = await waitUntil('health unreachable', async () => {
        try {
          return (await health(url)) ? undefined : true
        } catch {
          return true
        }
      }, 15_000)
      assert(unreachable, 'health still reachable after stop')
      return { exitCode: stopped.status, output: stopped.stdout?.trim(), url }
    })

    // Phase 1 is over: a stale page must not reconnect to the instances below.
    try { await browser?.close() } catch { /* ignore */ }
    browser = undefined

    await step('8w: closing the last window ends the server (启动.bat)', async () => {
      const state = spawnBat(cleanEnv())
      const ready = await waitUntil('runtime.url', () => existsSync(urlFile) ? readFileSync(urlFile, 'utf8').trim() || undefined : undefined)
      assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(ready), `Unexpected runtime.url: ${ready}`)
      await waitUntil('GET /api/health', () => health(ready))
      assert(!state.error, `启动.bat failed to spawn: ${state.error?.message}`)
      const pids = await waitUntil('one portable node.exe', () => {
        const found = nodeProcesses()
        return found.length === 1 ? found : undefined
      }, 15_000)
      const window = await chromium.launch({ channel: 'chrome', headless: true })
      try {
        const context = await window.newContext({ viewport: { width: 1440, height: 900 } })
        const page = await context.newPage()
        await page.goto(ready, { waitUntil: 'domcontentloaded' })
        const clients = await waitUntil('liveness client', async () => {
          const count = await livenessClients(ready)
          return count > 0 ? count : undefined
        }, 15_000)
        // A reload reconnects inside the grace period: the server must survive it.
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitUntil('liveness client after reload', async () => (await livenessClients(ready)) > 0 ? true : undefined, 15_000)
        await delay(1500)
        assert(nodeProcesses().length === 1 && nodeProcesses()[0] === pids[0], 'the server died on reload')
        // A second window keeps the server alive when the first one closes.
        const second = await context.newPage()
        await second.goto(ready, { waitUntil: 'domcontentloaded' })
        await waitUntil('two liveness clients', async () => (await livenessClients(ready)) >= 2 ? true : undefined, 15_000)
        // The user's own browser may be showing the app at this URL (a tab left
        // open from an earlier run reconnects by itself). That is a window too,
        // so "the last window" is not this run's to close: say so instead of
        // timing out.
        await delay(1000)
        const total = await livenessClients(ready)
        if (total > 2) {
          await page.close()
          await second.close()
          const stopped = runBatch(stopBat, '退出.bat after skipping 8w')
          assert(stopped.status === 0, `退出.bat exited ${stopped.status}: ${stopped.stderr || stopped.stdout}`)
          await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 15_000)
          return { skipped: `${total - 2} other window(s) are showing the app at ${ready}; close them (e.g. your own browser tab) and re-run`, clients: total, url: ready }
        }
        await page.close()
        await delay(1500)
        assert(nodeProcesses().length === 1, 'the server died while a second window was open')
        // Closing the last window ends the server: nothing is left in the background.
        await second.close()
        await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 30_000)
        assert(!existsSync(pidFile) && !existsSync(urlFile), 'runtime files remain')
        const unreachable = await waitUntil('health unreachable', async () => {
          try {
            return (await health(ready)) ? undefined : true
          } catch {
            return true
          }
        }, 15_000)
        assert(unreachable, 'health still reachable after the last window closed')
        return { clients, pids, url: ready }
      } finally {
        await window.close()
      }
    })

    await step('8a: start 个人任务工作台.exe with WORKBENCH_NO_WINDOW=1', async () => {
      assert(existsSync(launcherExe), `Launcher exe missing in the package copy: ${launcherExe}`)
      assert(launcherProcesses().length === 0, 'a launcher is already running in the temp copy')
      launcher = spawnExe()
      await new Promise((done) => {
        launcher.child.once('spawn', () => done())
        launcher.child.once('error', () => done())
        setTimeout(done, 5000)
      })
      assert(!launcher.error, `Failed to launch the exe: ${launcher.error?.message}`)
      const ready = await waitUntil('launcher runtime.url', () => existsSync(urlFile) ? readFileSync(urlFile, 'utf8').trim() || undefined : undefined)
      assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(ready), `Unexpected runtime.url from launcher: ${ready}`)
      url = ready
      await waitUntil('launcher GET /api/health', () => health(url))
      assert(/^\d+$/.test(readFileSync(pidFile, 'utf8').trim()), 'runtime.pid must contain a PID')
      await waitUntil('one launcher-owned node.exe', () => nodeProcesses().length === 1 ? true : undefined, 15_000)
      await waitUntil('launcher process alive', () => launcherProcesses().length === 1 ? true : undefined, 15_000)
      return { exe: launcherExe, launcherPid: launcher.child.pid, url, pids: nodeProcesses() }
    })

    await step('8b: second exe keeps one node.exe and exits 0', async () => {
      const before = nodeProcesses()
      const launchersBefore = launcherProcesses()
      assert(before.length === 1 && launchersBefore.length === 1, 'exe path did not leave exactly one server and one launcher')
      const second = runExe('second 个人任务工作台.exe')
      const after = await waitUntil('still one portable node.exe', () => {
        const pids = nodeProcesses()
        return pids.length === 1 ? pids : undefined
      }, 15_000)
      assert(after[0] === before[0], 'Second launcher replaced the running server')
      const launchersAfter = await waitUntil('second launcher exited', () => {
        const pids = launcherProcesses()
        return pids.length === 1 ? pids : undefined
      }, 15_000)
      assert(launchersAfter[0] === launchersBefore[0], 'Second launcher replaced the tray icon')
      await waitUntil('health after second launcher', () => health(url), 15_000)
      return { secondExitCode: second.status, pids: after, launcherPids: launchersAfter }
    })

    await step('8c: 启动.bat with the exe running starts nothing new', async () => {
      const before = nodeProcesses()
      const launchersBefore = launcherProcesses()
      const bat = runBatch(startBat, '启动.bat with exe running')
      assert(bat.status === 0, `启动.bat exited ${bat.status}: ${bat.stderr || bat.stdout}`)
      const after = await waitUntil('still one portable node.exe', () => {
        const pids = nodeProcesses()
        return pids.length === 1 ? pids : undefined
      }, 15_000)
      assert(after[0] === before[0], '启动.bat replaced the running server')
      assert(launcherProcesses().length === 1 && launcherProcesses()[0] === launchersBefore[0], 'the launcher disappeared')
      await waitUntil('health after 启动.bat', () => health(url), 15_000)
      return { exitCode: bat.status, output: bat.stdout?.trim(), pids: after }
    })

    await step('8d: 退出.bat stops the server, files and the launcher', async () => {
      const stopped = runBatch(stopBat, '退出.bat after exe path')
      assert(stopped.status === 0, `退出.bat exited ${stopped.status}: ${stopped.stderr || stopped.stdout}`)
      await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 15_000)
      await waitUntil('launcher process gone', () => launcherProcesses().length === 0 ? true : undefined, 15_000)
      assert(!existsSync(pidFile), 'runtime.pid remains')
      assert(!existsSync(urlFile), 'runtime.url remains')
      const unreachable = await waitUntil('health unreachable', async () => {
        try {
          return (await health(url)) ? undefined : true
        } catch {
          return true
        }
      }, 15_000)
      assert(unreachable, 'health still reachable after stop')
      return { exitCode: stopped.status, output: stopped.stdout?.trim(), url }
    })

    await step('8d-w: closing the last window ends the server and the launcher (exe)', async () => {
      assert(nodeProcesses().length === 0 && launcherProcesses().length === 0, 'the previous instance is still running')
      launcher = spawnExe()
      await new Promise((done) => {
        launcher.child.once('spawn', () => done())
        launcher.child.once('error', () => done())
        setTimeout(done, 5000)
      })
      assert(!launcher.error, `Failed to launch the exe: ${launcher.error?.message}`)
      const ready = await waitUntil('launcher runtime.url', () => existsSync(urlFile) ? readFileSync(urlFile, 'utf8').trim() || undefined : undefined)
      await waitUntil('launcher GET /api/health', () => health(ready))
      const launcherPids = await waitUntil('launcher process alive', () => {
        const found = launcherProcesses()
        return found.length === 1 ? found : undefined
      }, 15_000)
      const window = await chromium.launch({ channel: 'chrome', headless: true })
      try {
        const page = await window.newPage({ viewport: { width: 1440, height: 900 } })
        await page.goto(ready, { waitUntil: 'domcontentloaded' })
        const clients = await waitUntil('liveness client', async () => {
          const count = await livenessClients(ready)
          return count > 0 ? count : undefined
        }, 15_000)
        // See 8w: another window (the user's own browser) is a window too.
        await delay(1000)
        const total = await livenessClients(ready)
        if (total > 1) {
          await page.close()
          const stopped = runBatch(stopBat, '退出.bat after skipping 8d-w')
          assert(stopped.status === 0, `退出.bat exited ${stopped.status}: ${stopped.stderr || stopped.stdout}`)
          await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 15_000)
          await waitUntil('launcher process gone', () => launcherProcesses().length === 0 ? true : undefined, 15_000)
          return { skipped: `${total - 1} other window(s) are showing the app at ${ready}; close them (e.g. your own browser tab) and re-run`, clients: total, launcherPids, url: ready }
        }
        // What you see is what you get: closing the window ends BOTH processes.
        await page.close()
        await waitUntil('portable node.exe gone', () => nodeProcesses().length === 0 ? true : undefined, 30_000)
        await waitUntil('launcher process gone', () => launcherProcesses().length === 0 ? true : undefined, 15_000)
        assert(!existsSync(pidFile) && !existsSync(urlFile), 'runtime files remain')
        const unreachable = await waitUntil('health unreachable', async () => {
          try {
            return (await health(ready)) ? undefined : true
          } catch {
            return true
          }
        }, 15_000)
        assert(unreachable, 'health still reachable after the last window closed')
        return { clients, launcherPids, url: ready }
      } finally {
        await window.close()
      }
    })

    await step('8e: exe ignores inherited WORKBENCH_* (decoy DB / browser opener)', async () => {
      const decoy = join(tmpdir(), `workbench-decoy-${process.pid}-exe.db`)
      const env = { ...exeEnv(), WORKBENCH_DB_PATH: decoy, WORKBENCH_OPEN_BROWSER: '1' }
      assert(!existsSync(decoy), `Decoy DB already exists: ${decoy}`)
      // A true cold start: the copy's earlier journey must not mask the DB check.
      rmSync(join(copyDir, 'data'), { recursive: true, force: true })
      const openersBefore = new Set(loopbackUrlProcesses())
      try {
        const state = spawnExe(env)
        await spawned(state, 'decoy-env exe')
        const ready = await waitForPortableReady('decoy-env exe')
        url = ready
        await waitUntil('decoy-env one node.exe', () => nodeProcesses().length === 1 ? true : undefined, 15_000)
        const portableDb = join(copyDir, 'data/workbench.db')
        assert(existsSync(portableDb), `exe inherited WORKBENCH_DB_PATH: portable DB missing (${portableDb})`)
        assert(statSync(portableDb).size > 0, 'portable DB is empty')
        assert(await httpOk('/api/snapshot'), 'the portable server is not serving its store')
        assert(!existsSync(decoy), `Decoy DB was created: ${decoy}`)
        assert(statSync(repoDb).mtimeMs === repoMtime, 'Repo DB mtime changed')
        await delay(1500)
        const newOpeners = openerProcesses(ready).filter((pid) => !openersBefore.has(pid))
        assert(newOpeners.length === 0, `The server opened a browser process for the portable URL: ${newOpeners.join(', ')}`)
        return { url: ready, decoy, portableDb }
      } finally {
        await stopClean('cleanup after decoy-env exe')
        rmSync(decoy, { force: true })
      }
    })

    await step('8f: 启动.bat ignores inherited WORKBENCH_* (decoy DB / browser opener)', async () => {
      const decoy = join(tmpdir(), `workbench-decoy-${process.pid}-bat.db`)
      const env = { ...cleanEnv(), WORKBENCH_DB_PATH: decoy, WORKBENCH_OPEN_BROWSER: '1' }
      assert(!existsSync(decoy), `Decoy DB already exists: ${decoy}`)
      rmSync(join(copyDir, 'data'), { recursive: true, force: true })
      try {
        const state = spawnBat(env)
        await spawned(state, 'decoy-env 启动.bat')
        const ready = await waitForPortableReady('decoy-env 启动.bat')
        url = ready
        const portableDb = join(copyDir, 'data/workbench.db')
        assert(existsSync(portableDb), `启动.bat inherited WORKBENCH_DB_PATH: portable DB missing (${portableDb})`)
        assert(statSync(portableDb).size > 0, 'portable DB is empty')
        assert(await httpOk('/api/snapshot'), 'the portable server is not serving its store')
        assert(!existsSync(decoy), `Decoy DB was created: ${decoy}`)
        assert(statSync(repoDb).mtimeMs === repoMtime, 'Repo DB mtime changed')
        // The bat deliberately respects a pre-set WORKBENCH_OPEN_BROWSER=1,
        // so browser-process counts are environment-dependent here (F9).
        return { url: ready, decoy, portableDb }
      } finally {
        await stopClean('cleanup after decoy-env 启动.bat')
        rmSync(decoy, { force: true })
      }
    })

    await step('8g: mutex waiter rejects a stale URL of a healthy foreign service', async () => {
      const foreign = await startForeignHealth()
      let realPid
      let realUrl
      try {
        const first = spawnExe()
        await spawned(first, 'first exe')
        const ready = await waitForPortableReady('first exe')
        url = ready
        await waitUntil('one node.exe', () => nodeProcesses().length === 1 ? true : undefined, 15_000)
        await waitUntil('one launcher.exe', () => launcherProcesses().length === 1 ? true : undefined, 15_000)
        realPid = readFileSync(pidFile)
        realUrl = readFileSync(urlFile)
        const before = nodeProcesses()
        rmSync(pidFile, { force: true })
        writeFileSync(urlFile, foreign.url)
        assert(await health(foreign.url), 'Foreign health service is not healthy')
        const second = spawnExe()
        const code = await waitUntil('second launcher exit', () => second.child.exitCode, 45_000, 150)
        assert(code !== 0, `Second launcher exited 0 claiming success on a stale foreign URL`)
        const after = nodeProcesses()
        assert(after.length === 1 && after[0] === before[0], 'A second node.exe of this package appeared')
        assert(await health(foreign.url), 'Foreign health service was disturbed')
        assert(await health(ready), 'The portable server is no longer healthy')
        assert(readFileSync(urlFile, 'utf8') === foreign.url, 'Stale runtime.url was overwritten')
        assert(!existsSync(pidFile), 'A fresh runtime.pid was written')
        assert(statSync(repoDb).mtimeMs === repoMtime, 'Repo DB mtime changed')
        return { foreignUrl: foreign.url, portableUrl: ready, exitCode: code, pids: after }
      } finally {
        if (realPid) writeFileSync(pidFile, realPid)
        if (realUrl) writeFileSync(urlFile, realUrl)
        await stopClean('cleanup after mutex-waiter pin')
        await foreign.close()
      }
    })

    await step('8h: garbage runtime.pid with a healthy URL must not delete or start', async () => {
      const bat = spawnBat(cleanEnv())
      await spawned(bat, 'bat for unverifiable pid')
      const ready = await waitForPortableReady('bat for unverifiable pid')
      url = ready
      const realPid = readFileSync(pidFile)
      const realUrl = readFileSync(urlFile)
      const before = nodeProcesses()
      const garbage = 'garbage-not-a-pid'
      try {
        writeFileSync(pidFile, garbage)
        const second = spawnExe()
        const outcome = await waitUntil('unverifiable-pid launcher outcome', () => {
          if (nodeProcesses().length > 1) return 'second-server'
          return second.child.exitCode === null ? undefined : `exit:${second.child.exitCode}`
        }, 45_000, 200)
        assert(outcome !== 'second-server', 'A second node.exe appeared after an unverifiable runtime.pid')
        const code = Number(outcome.slice('exit:'.length))
        assert(code !== 0, 'Launcher exited 0 after an unverifiable runtime.pid')
        assert(readFileSync(pidFile, 'utf8') === garbage, 'runtime.pid was touched')
        assert(readFileSync(urlFile).equals(realUrl), 'runtime.url was touched')
        const after = nodeProcesses()
        assert(after.length === 1 && after[0] === before[0], 'A portable node.exe appeared or disappeared')
        assert(await health(ready), 'Portable server is no longer healthy')
        assert(statSync(repoDb).mtimeMs === repoMtime, 'Repo DB mtime changed')
        return { exitCode: code, pids: after }
      } finally {
        writeFileSync(pidFile, realPid)
        writeFileSync(urlFile, realUrl)
        await stopClean('cleanup after unverifiable-pid pin')
      }
    })

    await step('8i: three simultaneous cold starts are bounded (multi-waiter)', async () => {
      const serverEntry = join(copyDir, 'app/server.mjs')
      const serverBytes = readFileSync(serverEntry)
      const states = []
      // Every cold start fails, so the owner exits first and its waiters must
      // either take the lock or fail within ONE 30s deadline (no livelock).
      rmSync(serverEntry, { force: true })
      // A foreign handle makes `createdNew` false for EVERY launcher, the exact
      // condition that turns two waiters into an unbounded spin on FIX_BASE.
      const name = mutexHandleName()
      const holder = spawnMutexHandleHolder(name)
      const started = Date.now()
      try {
        await waitUntil('external mutex handle is open', () => namedMutexExists(name) ? true : undefined, 15_000, 250)
        for (let i = 0; i < 3; i += 1) states.push(spawnExe())
        const outcome = await waitUntil('three bounded launcher exits', () => {
          const codes = states.map((state) => state.child.exitCode)
          return codes.every((code) => code !== null) ? codes : undefined
        }, 60_000, 250).catch(async (error) => {
          const alive = launcherProcesses()
          const cpuBefore = launcherCpu()
          await delay(1000)
          const cpuAfter = launcherCpu()
          throw new Error(`${error.message}; launcher processes still alive: ${alive.length} (${alive.join(', ')}); nodes: ${nodeProcesses().length}; launcherCpu100nsPerSecond=${cpuAfter - cpuBefore}`)
        })
        const elapsed = Date.now() - started
        assert(elapsed <= 45_000, `Three launchers took ${elapsed} ms to finish (spin window)`)
        assert(outcome.every((code) => code !== 0), `A launcher exited 0 although app/server.mjs is missing: ${outcome.join(', ')}`)
        assert(nodeProcesses().length === 0, 'A portable node.exe was left behind')
        await waitUntil('no launcher process left', () => launcherProcesses().length === 0 ? true : undefined, 10_000)
        assert(statSync(repoDb).mtimeMs === repoMtime, 'Repo DB mtime changed')
        return { exitCodes: outcome, elapsedMs: elapsed, launchers: launcherProcesses(), nodes: nodeProcesses() }
      } finally {
        writeFileSync(serverEntry, serverBytes)
        for (const state of states) {
          if (state.child.exitCode === null) {
            try { state.child.kill() } catch { /* already gone */ }
          }
        }
        if (holder.exitCode === null) {
          try { holder.kill() } catch { /* already gone */ }
        }
        await stopClean('cleanup after multi-waiter pin')
      }
    })

    await step('9: remove the temp copy', () => {
      rmSync(copyDir, { recursive: true, force: true })
      assert(!existsSync(copyDir), 'Temp copy was not removed')
      return { removed: copyDir }
    })
  } catch (error) {
    failure = error
  } finally {
    try { await browser?.close() } catch { /* ignore */ }
    await stopQuietly()
  }

  const summary = {
    ok: failure === undefined,
    packageDir,
    tempCopy: copyDir,
    keptCopy: failure === undefined ? undefined : copyDir,
    url,
    screenshot: shotPath,
    steps,
    ...(failure ? { error: failure instanceof Error ? failure.message : String(failure), launchOutput: launchOutput.slice(-3000), launcherOutput: launcherOutput.slice(-3000) } : {}),
  }
  process.stdout.write(`${JSON.stringify(summary)}\n`)
  if (failure) {
    log(`FAIL ${failure instanceof Error ? failure.stack : String(failure)}`)
    log(`Temp copy kept: ${copyDir}`)
    process.exitCode = 1
  }
}

await main()
