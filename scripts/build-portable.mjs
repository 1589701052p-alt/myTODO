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
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

/**
 * Build the install-free Windows portable folder and its zip.
 * No network access: the Node runtime comes from process.execPath and the
 * VC++ runtime DLLs come from the build machine's System32.
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const releaseDir = resolve(root, 'release')
const out = resolve(releaseDir, '个人任务工作台')
const zip = resolve(releaseDir, '个人任务工作台-portable.zip')
const appDir = join(out, 'app')
const serverEntry = join(appDir, 'server.mjs')
const nodeExe = join(out, 'node.exe')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function log(line) {
  process.stdout.write(`[build-portable] ${line}\n`)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** Windows env names are case-insensitive at the OS level, not on a plain object. */
function envValue(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : env[key]
}

/** Case-insensitive names the self-test owns (smoke's OMITTED_ENV_KEYS pattern). */
const SELFTEST_ENV_KEYS = new Set([
  'workbench_db_path', 'workbench_port', 'workbench_web_root',
  'workbench_portable', 'workbench_e2e', 'workbench_open_browser',
])

/**
 * Node 24's fs.cpSync mangles non-ASCII Windows destination paths (it created a
 * mojibake sibling directory for 个人任务工作台\app). These primitives use wide
 * paths correctly, so copy the tree explicitly.
 */
function copyTree(source, destination) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else if (!entry.isSymbolicLink()) copyFileSync(from, to)
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stderr || result.stdout}`)
  }
  return result
}

function asciiBat(text) {
  assert(/^[\x00-\x7F]*$/.test(text), 'Batch launcher must be pure ASCII')
  assert(!/[\x00-\x09\x0b-\x0c\x0e-\x1f\x7f]/.test(text), 'Batch launcher contains control characters')
  return Buffer.from(text.trimEnd().replace(/\r?\n/g, '\r\n') + '\r\n', 'ascii')
}

const START_BAT = `@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 goto nocd
if not defined SystemRoot goto nosystem
set "SYSDIR=%SystemRoot%"
if not exist "%SYSDIR%\\System32\\tasklist.exe" goto sysfallback
if not exist "%SYSDIR%\\System32\\find.exe" goto sysfallback
goto toolsready
:sysfallback
set "SYSDIR=C:\\Windows"
if not exist "%SYSDIR%\\System32\\tasklist.exe" goto notools
if not exist "%SYSDIR%\\System32\\find.exe" goto notools
:toolsready
if not exist runtime.pid goto start
set /p PID=<runtime.pid
"%SYSDIR%\\System32\\tasklist.exe" /FI "PID eq %PID%" /NH 2>nul | "%SYSDIR%\\System32\\find.exe" /I "node.exe" >nul && goto running
del /q runtime.pid runtime.url >nul 2>&1
goto start
:running
echo Workbench is already running.
if not exist runtime.url goto :eof
set /p URL=<runtime.url
if not "%WORKBENCH_OPEN_BROWSER%"=="0" start "" "%URL%"
goto :eof
:start
if not defined WORKBENCH_OPEN_BROWSER set WORKBENCH_OPEN_BROWSER=1
set "WORKBENCH_DB_PATH="
set "WORKBENCH_E2E="
set "WORKBENCH_PORT="
set "WORKBENCH_PORTABLE=1"
set "WORKBENCH_WEB_ROOT=app/web"
"%~dp0node.exe" app\\server.mjs
goto :eof
:nocd
echo ERROR: Cannot change to the program directory. Workbench was not started.
exit /b 1
:nosystem
echo ERROR: SystemRoot is not set; cannot verify whether Workbench is running. Nothing was started or deleted.
exit /b 1
:notools
echo ERROR: Windows system tools are missing; cannot verify whether Workbench is running. Nothing was started or deleted.
exit /b 1
`

const STOP_BAT = `@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 goto nocd
if not defined SystemRoot goto nosystem
set "SYSDIR=%SystemRoot%"
if not exist "%SYSDIR%\\System32\\taskkill.exe" goto sysfallback
if not exist "%SYSDIR%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" goto sysfallback
goto toolsready
:sysfallback
set "SYSDIR=C:\\Windows"
if not exist "%SYSDIR%\\System32\\taskkill.exe" goto notools
if not exist "%SYSDIR%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" goto notools
:toolsready
if not exist runtime.pid goto notrunning
set /p PID=<runtime.pid
set "WORKBENCH_STOP_PID=%PID%"
set "WORKBENCH_EXE_PATH=%~dp0node.exe"
"%SYSDIR%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command "& { try { $p = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $env:WORKBENCH_STOP_PID) -ErrorAction Stop; if ($p -and -not $p.ExecutablePath) { exit 9 } elseif ($p -and $p.ExecutablePath -and $p.ExecutablePath -ieq $env:WORKBENCH_EXE_PATH) { exit 7 } else { exit 8 } } catch { exit 9 } }"
if "%ERRORLEVEL%"=="7" goto verified
if "%ERRORLEVEL%"=="8" goto stale
goto verifyfailed
:verified
"%SYSDIR%\\System32\\taskkill.exe" /PID %PID% /T /F >nul 2>&1
if errorlevel 1 goto killfailed
del /q runtime.pid runtime.url >nul 2>&1
echo Workbench stopped.
goto :eof
:stale
del /q runtime.pid runtime.url >nul 2>&1
echo Stale runtime files removed; no Workbench process was killed.
goto :eof
:notrunning
echo Workbench is not running.
goto :eof
:verifyfailed
echo ERROR: Cannot verify the Workbench process (system query failed or returned an unexpected code); runtime files kept, nothing stopped.
exit /b 1
:killfailed
echo ERROR: Could not stop the Workbench process; runtime files kept.
exit /b 1
:nocd
echo ERROR: Cannot change to the program directory. Nothing was stopped or deleted.
exit /b 1
:nosystem
echo ERROR: SystemRoot is not set; cannot verify the running process. Nothing was stopped or deleted.
exit /b 1
:notools
echo ERROR: Windows system tools are missing; cannot verify the running process. Nothing was stopped or deleted.
exit /b 1
`

const INSTRUCTIONS = `个人任务工作台 · Windows 便携版 使用说明

一、启动
建议用 Windows 自带的「全部解压缩…」把 zip 解压到一个普通文件夹（含中文或空格的路径也可以），
然后双击「个人任务工作台.exe」。程序会打开一个没有地址栏的应用窗口，托盘图标的右键菜单有「打开窗口」和「退出」。
未签名的 exe 首次运行可能出现 Windows Defender SmartScreen 提示：点「更多信息」→「仍要运行」。
也可以双击「启动.bat」启动：弹出的控制台窗口是服务端，使用时请不要关闭它；程序就绪后会自动打开页面。
「启动.bat」是未经签名的纯文本批处理，不需要签名，也不会触发 SmartScreen，可直接双击使用。

二、退出（所见即所得）
关闭应用窗口就是退出：最后一个显示应用的窗口关闭约 8 秒后，服务端和启动器一起结束，不留后台进程。
只要还有一个窗口显示着应用，服务端就继续运行；刷新页面不会让它退出。
也可以在托盘图标右键菜单点「退出」，或双击「退出.bat」即可停止服务端并清理 runtime.pid / runtime.url；
用「启动.bat」启动时也可以关掉控制台窗口，或在运行中的控制台按 Ctrl+C。

三、再次双击
程序已经在运行时再次双击 exe 只会打开 / 前置已有窗口，不会启动第二个服务端；
再次双击「启动.bat」会显示 Workbench is already running. 并打开已运行的页面，也不会启动第二个服务端。
若提示「无法确认是否已有实例在运行」：本次不启动也不删除任何文件；程序其实在运行请用托盘「退出」或「退出.bat」正常停止后重试，只有确认没有任何进程在运行时才手动删除 runtime.pid。

四、数据位置与备份
所有数据都在程序目录的 data/workbench.db，首次运行时自动创建（本包不带任何数据库，从空库开始）。
备份：先退出程序，再复制整个 data/ 文件夹。迁移：把整个程序文件夹（含 data/）一起拷到新电脑或 U 盘。

五、端口
默认使用 3210；端口被占用时会自动改用系统分配的空闲端口，实际地址写在 runtime.url，页面也用该地址。

六、其它
建议使用系统自带的解压缩功能，第三方解压工具可能让中文文件名乱码。
目标电脑不需要安装 Node.js：node.exe 和所需的 VC++ 运行库 DLL 已随包提供。
WORKBENCH_NO_WINDOW=1 仅供自动化测试使用：设置后启动器不会打开应用窗口，普通使用请勿设置。
`

/** Wait for the portable ready line on stdout, then prove health + web root. */
async function selfTestBundle() {
  const selftestDir = join(out, '.selftest')
  const env = {}
  // A lowercase spelling in the caller's env block would compete with ours
  // under libuv's case-insensitive de-duplication. Drop EVERY case variant
  // before assigning exactly one spelling of each self-test variable.
  for (const [key, value] of Object.entries(process.env)) {
    if (SELFTEST_ENV_KEYS.has(key.toLowerCase())) continue
    env[key] = value
  }
  Object.assign(env, {
    WORKBENCH_PORTABLE: '1',
    WORKBENCH_PORT: '0',
    WORKBENCH_WEB_ROOT: 'app/web',
    WORKBENCH_DB_PATH: join(selftestDir, 'workbench.db'),
    WORKBENCH_OPEN_BROWSER: '0',
  })
  const selfTestDb = resolve(out, envValue(env, 'WORKBENCH_DB_PATH'))
  assert(resolve(selfTestDb, '..') === resolve(selftestDir), `Self-test database path escapes .selftest: ${selfTestDb}`)
  const child = spawn(nodeExe, ['app/server.mjs'], {
    cwd: out,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk.toString('utf8')).slice(-8000) })
  child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-8000) })
  try {
    const ready = await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('no WORKBENCH_READY line within 30s')), 30_000)
      child.stdout?.on('data', () => {
        const match = stdout.match(/WORKBENCH_READY (\{[^\n]*\})/)
        if (match) { clearTimeout(timer); done(match[1]) }
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        fail(new Error(`node.exe exited (${code}) before the ready line`))
      })
    })
    const { url, pid } = JSON.parse(ready)
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(url), `bad ready url: ${url}`)
    assert(pid === child.pid, 'ready pid does not match the self-test process')
    const health = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) })
    assert(health.status === 200, `self-test /api/health -> ${health.status}`)
    assert((await health.json()).status === 'ok', 'self-test health body is not ok')
    const index = await fetch(`${url}/`, { signal: AbortSignal.timeout(5000) })
    assert(index.status === 200, `self-test / -> ${index.status}`)
    assert((await index.text()).includes('个人任务工作台'), 'self-test / did not serve the web build')
    log(`bundle self-test OK: ${url} (/api/health 200, / 200)`)
    return url
  } catch (error) {
    throw new Error(`Bundle self-test failed: ${error instanceof Error ? error.message : String(error)}\n--- node.exe stderr tail ---\n${stderr.slice(-4000)}\n--- node.exe stdout tail ---\n${stdout.slice(-2000)}`)
  } finally {
    if (child.exitCode === null) child.kill()
    await new Promise((done) => {
      if (child.exitCode !== null) return done()
      child.once('exit', () => done())
      setTimeout(done, 5000)
    })
    // Windows keeps the SQLite handle briefly after process termination.
    for (let attempt = 0; attempt < 15; attempt += 1) {
      try {
        rmSync(selftestDir, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 14) log(`WARNING: could not remove .selftest: ${error.message}`)
        await new Promise((done) => setTimeout(done, 200))
      }
    }
    rmSync(join(out, 'runtime.pid'), { force: true })
    rmSync(join(out, 'runtime.url'), { force: true })
  }
}

/** `npm ls --omit=dev --all --json` as a name@version set of production deps. */
function productionKeys() {
  const npmCli = resolve(process.execPath, '..', 'node_modules/npm/bin/npm-cli.js')
  const result = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, 'ls', '--omit=dev', '--all', '--json'], {
      cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
    })
    : spawnSync('npm', ['ls', '--omit=dev', '--all', '--json'], {
      cwd: root, encoding: 'utf8', shell: true, maxBuffer: 20 * 1024 * 1024,
    })
  if (result.error) throw result.error
  const tree = JSON.parse(result.stdout)
  const keys = new Set()
  const walk = (dependencies) => {
    for (const [name, info] of Object.entries(dependencies ?? {})) {
      if (!info.extraneous && info.version) keys.add(`${name}@${info.version}`)
      walk(info.dependencies)
    }
  }
  walk(tree.dependencies)
  return keys
}

/** Walk every node_modules directory and keep only the production packages. */
function productionPackageDirs(keys) {
  const found = new Map()
  const visit = (dir) => {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const info = JSON.parse(readFileSync(manifest, 'utf8'))
      const key = `${info.name}@${info.version}`
      if (keys.has(key) && !found.has(key)) {
        found.set(key, {
          key,
          dir,
          license: typeof info.license === 'string' ? info.license
            : Array.isArray(info.licenses) ? info.licenses.map((item) => item.type).join(', ')
              : typeof info.licenses === 'object' ? info.licenses?.type ?? '未知'
                : '未知',
        })
      }
    }
    walkNodeModules(join(dir, 'node_modules'))
  }
  const walkNodeModules = (nmDir) => {
    if (!existsSync(nmDir)) return
    for (const entry of readdirSync(nmDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = join(nmDir, entry.name)
      if (entry.name.startsWith('@')) {
        for (const scoped of readdirSync(dir, { withFileTypes: true })) {
          if (scoped.isDirectory()) visit(join(dir, scoped.name))
        }
      } else visit(dir)
    }
  }
  walkNodeModules(join(root, 'node_modules'))
  return found
}

function writeLicenses(keys, packages) {
  const sections = [
    '个人任务工作台 — 第三方许可清单',
    `生产依赖（npm ls --omit=dev --all --json）：${keys.size} 个包`,
    '',
  ]
  let withLicense = 0
  for (const key of [...keys].sort()) {
    const info = packages.get(key)
    sections.push(`===== ${key} =====`)
    const files = info
      ? readdirSync(info.dir).filter((name) => /^licen[cs]e/i.test(name) && statSync(join(info.dir, name)).isFile())
      : []
    if (files.length === 0) {
      sections.push(`${key}：未找到 LICENSE 文件，package.json license = ${info?.license ?? '未知（未找到包目录）'}`)
    } else {
      withLicense += 1
      for (const file of files) sections.push(`--- ${file} ---`, readFileSync(join(info.dir, file), 'utf8').trimEnd())
    }
    sections.push('')
  }
  for (const missing of [...keys].filter((key) => !packages.has(key))) {
    log(`WARNING: production package not found in node_modules: ${missing}`)
  }
  sections.push(
    'vcruntime140.dll, vcruntime140_1.dll, msvcp140.dll — redistributed Microsoft Visual C++ runtime DLLs — Microsoft Corporation — Microsoft Visual C++ Redistributable License Terms — https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist',
    `node.exe — Node.js ${process.version} — MIT — https://nodejs.org`,
    '',
  )
  writeFileSync(join(appDir, 'THIRD-PARTY-LICENSES.txt'), sections.join('\n'), 'utf8')
  log(`THIRD-PARTY-LICENSES.txt: ${keys.size} production packages, ${withLicense} with LICENSE files`)
}

/** Compile the WinExe launcher with the .NET Framework 4.x compiler Windows ships. */
function compileLauncher() {
  const systemRoot = envValue(process.env, 'SystemRoot') ?? 'C:\\Windows'
  const candidates = [
    join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(systemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ]
  const csc = candidates.find((candidate) => existsSync(candidate))
  assert(csc, `Cannot compile 个人任务工作台.exe: no .NET Framework 4.x csc.exe found (looked in ${candidates.join(', ')}). Windows 10/11 ship it in C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319.`)
  const exe = join(out, '个人任务工作台.exe')
  log(`csc.exe -> ${exe}`)
  run(csc, [
    '/nologo', '/target:winexe', '/optimize+',
    `/out:${exe}`,
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    join(root, 'launcher', 'Program.cs'),
  ])
  assert(existsSync(exe) && statSync(exe).size > 0, 'csc.exe did not produce the launcher exe')
  return exe
}

function gitShortHead() {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
}

function assertCleanPackage() {
  assert(existsSync(nodeExe), 'node.exe missing')
  assert(existsSync(serverEntry), 'app/server.mjs missing')
  assert(existsSync(join(appDir, 'web/index.html')), 'app/web/index.html missing')
  assert(existsSync(join(out, '启动.bat')) && existsSync(join(out, '退出.bat')), 'batch launchers missing')
  assert(existsSync(join(out, '使用说明.txt')), 'instructions missing')
  assert(existsSync(join(out, '个人任务工作台.exe')), 'launcher exe missing')
  assert(!existsSync(join(out, 'data')), 'data/ must not be shipped')
  assert(!existsSync(join(out, '.selftest')), '.selftest must be removed')
  assert(!existsSync(join(out, 'runtime.pid')) && !existsSync(join(out, 'runtime.url')), 'runtime files must not be shipped')
  const databases = []
  const scan = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) scan(path)
      else if (/\.db(-shm|-wal)?$/i.test(entry.name)) databases.push(path)
    }
  }
  scan(out)
  assert(databases.length === 0, `Package must not contain a database: ${databases.join(', ')}`)
}

async function main() {
  log(`clean ${out}`)
  rmSync(out, { recursive: true, force: true })
  rmSync(zip, { force: true })
  mkdirSync(appDir, { recursive: true })

  log('vite build')
  // VITE_PORTABLE is compiled into the page: only the portable bundle holds the
  // /api/liveness stream that makes "window closed" mean "server gone".
  run(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_PORTABLE: '1' },
  })

  log('esbuild src/server/index.ts -> app/server.mjs')
  await esbuild.build({
    entryPoints: [join(root, 'src/server/index.ts')],
    outfile: serverEntry,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['node:sqlite'],
    legalComments: 'none',
    // fastify / @fastify/static / pino use CJS `require()` at runtime. The ESM
    // bundle needs a real `require` (node:* modules resolve through it) or the
    // shim esbuild emits throws "Dynamic require of ... is not supported".
    banner: {
      js: "import { createRequire as __workbenchCreateRequire } from 'node:module'; const require = __workbenchCreateRequire(import.meta.url);",
    },
  })

  log('copy dist/web -> app/web, process.execPath -> node.exe, VC++ DLLs')
  copyTree(join(root, 'dist/web'), join(appDir, 'web'))
  copyFileSync(process.execPath, nodeExe)
  const dlls = []
  const systemRoot = envValue(process.env, 'SystemRoot') ?? 'C:\\Windows'
  for (const name of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    const source = join(systemRoot, 'System32', name)
    assert(existsSync(source), `Required VC++ runtime DLL missing on the build machine: ${source}`)
    copyFileSync(source, join(out, name))
    dlls.push(name)
  }
  log(`VC++ DLLs copied: ${dlls.join(', ')}`)

  // The package's own node.exe must be able to start the bundle and serve the
  // copied web assets before anything is zipped. Port 0 avoids 3210 entirely.
  await selfTestBundle()

  const keys = productionKeys()
  writeLicenses(keys, productionPackageDirs(keys))
  writeFileSync(join(appDir, 'runtime.json'), `${JSON.stringify({
    name: pkg.name,
    version: pkg.version,
    node: process.version,
    builtAt: new Date().toISOString(),
    git: gitShortHead(),
  }, null, 2)}\n`, 'utf8')

  writeFileSync(join(out, '启动.bat'), asciiBat(START_BAT))
  writeFileSync(join(out, '退出.bat'), asciiBat(STOP_BAT))
  writeFileSync(join(out, '使用说明.txt'), `\uFEFF${INSTRUCTIONS}`, 'utf8')

  compileLauncher()
  assertCleanPackage()
  log(`Compress-Archive -> ${zip}`)
  const psQuote = (value) => `'${value.replace(/'/g, "''")}'`
  run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Compress-Archive -LiteralPath ${psQuote(out)} -DestinationPath ${psQuote(zip)} -Force`,
  ])
  assert(existsSync(zip) && statSync(zip).size > 0, 'zip was not produced')

  const files = readdirSync(out).sort()
  log(`artifacts: ${files.join(', ')}`)
  log(`zip: ${zip} (${statSync(zip).size} bytes)`)
  log('done')
}

await main().catch((error) => {
  process.stderr.write(`[build-portable] FAILED: ${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
