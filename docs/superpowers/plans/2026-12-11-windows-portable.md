# Windows 便携版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个免安装的 Windows 便携文件夹（zip）：未装 Node 的 Windows 10/11 x64 解压后双击即可使用，数据在程序旁的 `data/`，空库起步。

**Architecture:** 服务端增加由 `WORKBENCH_PORTABLE=1` 开启的便携模式（端口占用回退、就绪行、`runtime.pid` / `runtime.url`、实际监听端口的来源校验）。构建脚本用 esbuild 把服务端打成单文件，连同前端产物、Node 运行时、许可清单和批处理启动脚本装进 `release/个人任务工作台/` 并打 zip。最后用一个 C# WinExe 启动器提供应用窗口与托盘。

**Tech Stack:** Node 24（`node:sqlite`）、Fastify、esbuild、Vite、.NET Framework 4.x `csc.exe`（WinForms 托盘）、Playwright（channel chrome，仅冒烟脚本）。

**Spec:** `docs/superpowers/specs/2026-12-11-windows-portable-design.md`

## Global Constraints

- `data/workbench.db` 是用户真实数据：绝不读取、播种、重置、复制、删除。验收库 `data/workbench.acceptance.db` 只读。测试只用一次性 `data/workbench.e2e.db`（guarded reset，`WORKBENCH_E2E=1`）。
- 便携包**不带任何数据库**；`data/` 由首次运行创建。打包与冒烟都在 `release/` 或系统临时目录的副本里进行。
- 不改领域模型、命令、schema；不新增业务 API 端点；不新增数据导入功能。
- 开发流程不回归：`npm start`（无环境变量）仍监听 `127.0.0.1:3210`，端口被占仍以 `EADDRINUSE` 失败退出；`npm run check`、`npm run e2e` 行为不变。
- 不联网下载任何东西（Node 运行时取自构建机 `process.execPath`；浏览器用已安装的 Chrome，channel 'chrome'）。
- 启动器用 Windows 自带 `.NET Framework 4.x` 的 `csc.exe` 编译；找不到时构建失败并说明原因。
- `.bat` 文件只含 ASCII 字符（避免 cmd 代码页乱码）；`使用说明.txt` 用 UTF-8 with BOM。
- 目录名 / 文件名含中文；zip 用 Windows 自带 `Compress-Archive`。
- `release/` 加入 `.gitignore`。
- RED-first；既有 pin 只诚实迁移，不弱化（expect 计数不得下降）。
- main 直接提交；每个提交带 trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；实现者不派子代理 / fork。
- 端口协议：便携冒烟不依赖 3210（便携模式会回退到空闲端口），不需要停验收 demo；任何情况下不得向仓库的 `data/` 写入。
- 证据截图先拷进 `.superpowers/mockups/` 再删工作区。

## Review Focus

1. 目标机器没装 Node、没有 VC++ 运行库 → 包内 `node.exe` + 复制的 `vcruntime140.dll` / `vcruntime140_1.dll` / `msvcp140.dll`；冒烟只用包内 `node.exe` 启动。→ Task 2 冒烟。
2. 3210 被占用（开发 demo 在跑）→ 便携模式回退到空闲端口，窗口与冒烟都读 `runtime.url`；非便携模式仍 `EADDRINUSE` 失败。→ Task 1 pin。
3. 重复启动（exe+exe、exe+bat、bat+bat）→ 绝不起第二个服务端。→ Task 2 / Task 3 冒烟数 `node.exe` 进程数。
4. 陈旧 runtime 文件（崩溃残留、pid 被别的程序复用）→ 清理后正常启动。→ Task 3 启动器比对 `node.exe` 路径；Task 1 pin 覆盖 `stop()` 清理。
5. 便携数据与仓库 `data/workbench.db` 完全隔离 → 冒烟在带空格与中文的临时目录里跑，并断言仓库库 mtime 不变。→ Task 2 冒烟。
6. 含空格 / 中文 / U 盘路径 → 启动参数加引号、工作目录设为程序目录。→ Task 2 冒烟的临时目录名带空格与中文。
7. 退出后残留进程或 runtime 文件 → `退出.bat` 后 `node.exe` 进程数为 0、`runtime.pid` / `runtime.url` 被删除、启动器退出。→ Task 2 / Task 3 冒烟。

---

### Task 1: 服务端便携模式

**Files:**
- Create: `src/server/start.ts`
- Modify: `src/server/index.ts`（整体替换为薄入口）
- Modify: `src/server/app.ts:16-20,27-51,71-82`（来源校验接受实际监听端口）
- Test: `tests/portable-server-pins.test.ts`（新建）

**Interfaces:**
- Consumes: 现有 `createApp` / `CommandService` / `SQLiteStore`。
- Produces:
  ```ts
  export interface StartOptions {
    env: NodeJS.ProcessEnv
    cwd: string
    log?: (line: string) => void
    openUrl?: (url: string) => void
  }
  export interface RunningServer {
    app: FastifyInstance
    url: string
    port: number
    requestedPort: number
    stop: () => Promise<void>
  }
  export async function startServer(options: StartOptions): Promise<RunningServer>
  ```
  - 环境变量：`WORKBENCH_PORT`（默认 3210）、`WORKBENCH_WEB_ROOT`（可选）、`WORKBENCH_PORTABLE=1`、`WORKBENCH_OPEN_BROWSER=1`。
  - 就绪行（仅便携模式）：`WORKBENCH_READY {"url":"http://127.0.0.1:<port>","pid":<pid>}`。
  - runtime 文件（仅便携模式）：`<cwd>/runtime.pid`、`<cwd>/runtime.url`；`stop()` 删除。
  - `index.ts` 只做：调用 `startServer({ env: process.env, cwd: process.cwd(), log: (line) => process.stdout.write(`${line}\n`) })`；失败时 `app.log.error` + `process.exitCode = 1`（与现状一致）；SIGINT / SIGTERM → `stop()` 后退出；`process.on('exit')` 兜底删除 runtime 文件。

- [ ] **Step 1: 写失败的 pin**

新建 `tests/portable-server-pins.test.ts`。用 `mkdtemp` 临时目录作 `cwd`、`WORKBENCH_DB_PATH` 指向临时库；用 `net.createServer()` 占端口；用真实 `fetch` 访问。八个测试：

1. `listens on WORKBENCH_PORT and serves health without portable side effects`——空闲端口 P；`requestedPort === P`、`port === P`；`GET /api/health` → 200 `{ status: 'ok' }`；`runtime.pid` / `runtime.url` 不存在；`log` 未收到含 `WORKBENCH_READY` 的行。
2. `rejects with EADDRINUSE when the requested port is busy and portable mode is off`——占用 P，`WORKBENCH_PORT=P` → `startServer` 以 `code === 'EADDRINUSE'` 拒绝。
3. `falls back to an OS-assigned free port when the requested port is busy in portable mode`——占用 P，`WORKBENCH_PORTABLE=1` → 成功；`port !== P`；health 200。
4. `prints exactly one WORKBENCH_READY line and writes runtime files in portable mode`——`log` 恰好收到一行，前缀 `WORKBENCH_READY `，其后的 JSON 解析后 `url === running.url` 且 `pid === process.pid`；`runtime.pid` 内容为 `String(process.pid)`；`runtime.url` 内容为 `running.url`。
5. `stop closes the server and removes the runtime files`——`stop()` 后再 `fetch(url)` 失败（连接被拒），两个 runtime 文件不存在。
6. `accepts loopback origins on the actual listening port and rejects others`——用 `running.app.inject()` 发 `POST /api/commands`（payload `{}`）：带 `origin: http://127.0.0.1:Q` 与 `http://localhost:Q` → 状态码不是 403；带 `http://127.0.0.1:9`、`http://example.com` → 403；带非回环 `host: example.com` → 403。（带特殊请求头的断言一律用 `inject`，不要用 `fetch`——`fetch` 会按规范丢弃 `Origin` / `Host`。）
7. `serves the web root from WORKBENCH_WEB_ROOT`——临时目录里放 `index.html`（内容 `<h1>portable</h1>`），`WORKBENCH_WEB_ROOT` 指向它 → `GET /` 200 且响应体包含 `portable`；不设该变量时（cwd 为另一个空临时目录）`GET /` → 404。
8. `opens the browser through the injected opener only when WORKBENCH_OPEN_BROWSER=1`——注入 `openUrl` spy：设 `WORKBENCH_OPEN_BROWSER=1` 时被调用恰好一次且参数为 `running.url`；不设时不调用。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/portable-server-pins.test.ts`。预期全部失败（`src/server/start.ts` 不存在）。BASE 上 pin 属于结构性 RED，`npm run typecheck` 此时为红是允许的——把两条输出都存进工作区日志。

- [ ] **Step 3: 实现 `src/server/start.ts`**

- 请求端口 = `Number(env.WORKBENCH_PORT ?? 3210)`。
- 非便携：监听失败原样抛出。便携：仅当错误 `code === 'EADDRINUSE'` 时改为监听端口 0；其他错误照旧抛出。
- 监听成功后取 `app.server.address()` 的实际端口；`url = http://127.0.0.1:<port>`。
- 便携模式：`log?.(\`WORKBENCH_READY ${JSON.stringify({ url, pid: process.pid })}\`)`，写 `<cwd>/runtime.pid` 与 `<cwd>/runtime.url`。
- `WORKBENCH_OPEN_BROWSER=1` 时调用注入的 `openUrl`（默认实现：Windows 下 `spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()`，其他平台 no-op）。
- `stop()`：`await app.close()` 后删除两个 runtime 文件（`rmSync(..., { force: true })`）。
- `webRoot` 传 `env.WORKBENCH_WEB_ROOT`（未设置则不传，保持 `dist/web` 默认）。

- [ ] **Step 4: `src/server/app.ts` 接受实际监听端口的来源**

来源校验在现有白名单之外，再接受 `http://127.0.0.1:<port>` 与 `http://localhost:<port>`，`<port>` 取自 `app.server.address()`（`typeof address === 'object'` 时的 `.port`）。Host 回环校验、白名单里的 3210 / 5173、其它一切拒绝规则都不变。

- [ ] **Step 5: `src/server/index.ts` 改成薄入口**

按 Interfaces 描述替换；无环境变量时的行为（监听 3210、失败时 `app.log.error` + `process.exitCode = 1`、SIGINT / SIGTERM 关闭）与现状一致。

- [ ] **Step 6: pin 与门禁转绿**

`npx vitest run tests/portable-server-pins.test.ts` 全绿；`npm run check` 全绿（typecheck、全部单测、构建）。

- [ ] **Step 7: 提交**

先 `test: pin portable server mode (RED-first)`（只含 pin），再 `feat: add portable mode to the server`（生产代码）。带 trailer。

- [ ] **Step 8: 报告**

`<workspace>/task-1-report.md`：实现内容、RED / GREEN 证据、门禁输出、疑虑。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。

---

### Task 2: 构建脚本、批处理启动与冒烟（bat 路径）

**Files:**
- Create: `scripts/build-portable.mjs`、`scripts/smoke-portable.mjs`
- Modify: `package.json`（scripts）、`.gitignore`
- Produce（gitignored）: `release/个人任务工作台/**`、`release/个人任务工作台-portable.zip`

**Interfaces:**
- Consumes: Task 1 的环境变量契约与 `/api/health`。
- Produces:
  - `npm run portable` → `release/个人任务工作台/` 与 `release/个人任务工作台-portable.zip`。
  - `npm run portable:smoke` → 退出码 0，stdout 打印一行 JSON 摘要。
  - 批处理约定：`启动.bat` 尊重预先设置的 `WORKBENCH_OPEN_BROWSER`（已设置则不覆盖）。

- [ ] **Step 1: 先写冒烟脚本（测试）**

`scripts/smoke-portable.mjs`：

1. 把 `release/个人任务工作台` 复制到系统临时目录下的 `workbench 便携 冒烟 <随机数>`（目录名故意带空格与中文）。
2. 记录仓库 `data/workbench.db` 的 mtime。
3. 以 `WORKBENCH_OPEN_BROWSER=0` 启动 `cmd.exe /c 启动.bat`（cwd 为副本目录）。
4. 等 `runtime.url` 出现（最多 30 秒，轮询），`GET <url>/api/health` → 200。
5. Playwright（从 `@playwright/test` 引入 `chromium`，channel 'chrome'，1440x900，`pageerror` 收集）：打开 `url`，页面标题为「个人任务工作台」；按 `e2e/workbench-flow.spec.ts` 里创建任务的方式新建一个任务、改标题、按 Ctrl+Z、刷新后任务仍在。截图 `.superpowers/mockups/portable-smoke-a.png`。
6. 断言副本里 `data/workbench.db` 存在且非空；仓库 `data/workbench.db` 的 mtime 与第 2 步一致。
7. 数 `node.exe` 进程（PowerShell `Get-CimInstance Win32_Process`，`CommandLine` 含副本目录）= 1；再跑一次 `启动.bat` → 仍为 1，且第二次以退出码 0 结束。
8. 跑 `退出.bat` → `node.exe` 进程数 0，`runtime.pid` / `runtime.url` 不存在，`/api/health` 不可达。
9. 删除副本目录；打印 JSON 摘要（含每步结果与截图路径）；任何断言失败则以非零退出码结束并保留副本目录路径。

- [ ] **Step 2: 跑冒烟确认 RED**

`npm run portable:smoke`。预期失败（`release/个人任务工作台` 不存在）。存日志。

- [ ] **Step 3: 实现 `scripts/build-portable.mjs`**

`npm run portable` = `node scripts/build-portable.mjs`。步骤：

1. 清空并重建 `release/个人任务工作台/`。
2. `vite build`（子进程，stdio 继承）。
3. esbuild 打包 `src/server/index.ts` → `app/server.mjs`（`bundle: true`、`platform: 'node'`、`format: 'esm'`、`target: 'node24'`、`external: ['node:sqlite']`、`legalComments: 'none'`）。
4. **自检打包产物**：在 `release/个人任务工作台` 里用包内 `node.exe` 启动 `app/server.mjs`（`WORKBENCH_PORTABLE=1`、`WORKBENCH_PORT=0`、`WORKBENCH_WEB_ROOT=app/web`、`WORKBENCH_DB_PATH=<out>/.selftest/workbench.db`），等就绪行，`/api/health` 与 `/` 都 200，结束后删除 `.selftest`。自检失败则构建失败并打印 stderr 末尾。
5. 复制 `dist/web` → `app/web`；复制 `process.execPath` → `node.exe`；从 `C:\Windows\System32` 复制存在的 `vcruntime140.dll`、`vcruntime140_1.dll`、`msvcp140.dll` 到 `node.exe` 旁边。
6. 生成 `app/THIRD-PARTY-LICENSES.txt`：用 `npm ls --omit=dev --all --json`（或等价遍历）收集全部生产依赖的包目录，拼接各自的 `LICENSE*` 文件（找不到则写一行「包名@版本：未找到 LICENSE 文件，package.json license = X」）；最后加一行 `node.exe — Node.js <版本> — MIT — https://nodejs.org`。
7. 写 `app/runtime.json`：`{ name, version, node: process.version, builtAt, git }`（`git` 取 `git rev-parse --short HEAD`）。
8. 写 `启动.bat`（纯 ASCII；不用括号块，避免 `%VAR%` 在块内提前展开）。Task 1 的服务端在便携模式下会拒绝"`runtime.pid` 指向存活的外部进程"时的启动，所以 pid 存活但不是 `node.exe` 时必须先删掉陈旧的 runtime 文件：

   ```bat
   @echo off
   setlocal
   cd /d "%~dp0"
   if not exist runtime.pid goto start
   set /p PID=<runtime.pid
   tasklist /FI "PID eq %PID%" /NH 2>nul | find /I "node.exe" >nul && goto running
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
   set WORKBENCH_PORTABLE=1
   node.exe app\server.mjs
   ```

9. 写 `退出.bat`（纯 ASCII）：

   ```bat
   @echo off
   setlocal
   cd /d "%~dp0"
   if not exist runtime.pid goto notrunning
   set /p PID=<runtime.pid
   taskkill /PID %PID% /T /F >nul 2>&1
   del /q runtime.pid runtime.url >nul 2>&1
   echo Workbench stopped.
   goto :eof
   :notrunning
   echo Workbench is not running.
   ```

10. 写 `使用说明.txt`（UTF-8 with BOM）：启动、退出、再次双击、数据位置与备份、SmartScreen 处理步骤、端口被占会自动换端口、建议用系统自带解压缩。
11. `Compress-Archive` 打 `release/个人任务工作台-portable.zip`。
12. 不创建 `data/`，不带任何数据库。

同时：`.gitignore` 追加 `release/`；`package.json` 加 `portable` 与 `portable:smoke` 两个脚本。

**退路**：若第 4 步自检失败（打包后的 fastify / pino 动态 require 等），改为不打包依赖：用 TypeScript 编译成 CommonJS 输出到 `app/server/`，放 `package.json {"type":"commonjs"}`，并复制生产依赖 `node_modules`。服务端代码不得使用 `import.meta`。启用退路要在报告里写明。

- [ ] **Step 4: 构建并确认冒烟转绿**

`npm run portable` 成功产出目录与 zip；`npm run portable:smoke` 退出码 0。存日志。

- [ ] **Step 5: 门禁**

`npm run check` 全绿。

- [ ] **Step 6: 提交**

`feat: build the Windows portable package with batch launchers`（含冒烟脚本）。带 trailer。

- [ ] **Step 7: 报告**

`<workspace>/task-2-report.md`：构建步骤与产物清单（含 `node.exe` 与 DLL 是否复制）、是否启用退路、冒烟每步结果、门禁输出、疑虑。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。

---

### Task 3: C# 启动器（应用窗口与托盘）

**Files:**
- Create: `launcher/Program.cs`
- Modify: `scripts/build-portable.mjs`（编译启动器）、`scripts/smoke-portable.mjs`（exe 路径断言）

**Interfaces:**
- Consumes: Task 1 的就绪行 / runtime 文件 / `/api/health`；Task 2 的 `release/个人任务工作台/` 布局。
- Produces: `release/个人任务工作台/个人任务工作台.exe`；测试钩子 `WORKBENCH_NO_WINDOW=1`（启动器跳过打开窗口）。

- [ ] **Step 1: 先扩展冒烟（exe 路径，RED）**

在 `scripts/smoke-portable.mjs` 的副本目录里追加（可用环境变量切换"只跑 bat 路径 / 只跑 exe 路径 / 两者"）：

1. `退出.bat` 之后（干净状态）启动 `个人任务工作台.exe`（环境 `WORKBENCH_NO_WINDOW=1`），等 `runtime.url` + `/api/health` 200。
2. 再启动一次同一个 exe → `node.exe` 进程数仍为 1，第二个启动器以退出码 0 结束。
3. 此时再跑 `启动.bat` → `node.exe` 进程数仍为 1，退出码 0。
4. `退出.bat` → `node.exe` 进程数 0，runtime 文件不存在，启动器进程也已退出。

- [ ] **Step 2: 跑冒烟确认 RED**

`npm run portable:smoke`。预期 exe 路径失败（`个人任务工作台.exe` 不存在）。存日志。

- [ ] **Step 3: 写 `launcher/Program.cs`**

`[STAThread]`、`Application.EnableVisualStyles()`、无主窗体、`Application.Run(new ApplicationContext())`。行为：

- 工作目录设为 exe 所在目录（`AppDomain.CurrentDomain.BaseDirectory`）。
- 命名 Mutex（`Local\WorkbenchPortable_<appDir 小写完整路径的 SHA256 前 16 位十六进制>`）只防两个启动器同时冷启动：抢不到锁的一方等最多 30 秒让对方写出 `runtime.url` 并健康，然后打开 / 前置窗口后退出；超时才弹提示。
- 已有实例检测先于一切启动动作：读 `runtime.pid` / `runtime.url`。pid 存活且 `MainModule.FileName` 等于本目录 `node.exe`（忽略大小写；读不到模块视为不是）→ 等 `/api/health` 最多 30 秒：健康 → 打开 / 前置窗口后退出；等待期间进程退出 → 删陈旧文件后正常启动；30 秒仍不健康 → 消息框「已有实例在运行但未响应，请从托盘退出后重试」并退出，**不启动第二个服务端**。pid 不存在或不是本目录的 `node.exe` → 删陈旧文件继续。
- 启动 `node.exe "app\server.mjs"`：`CreateNoWindow`，stdout / stderr 重定向并带时间戳追加到 `logs/server.log`；环境变量 `WORKBENCH_PORTABLE=1`、`WORKBENCH_PORT=<环境变量值，缺省 3210>`、`WORKBENCH_WEB_ROOT=app/web`。
- 等就绪行（行首 `WORKBENCH_READY `，解析其后 JSON 的 `url`），最多 30 秒，按条件轮询。超时或 node 提前退出 → 消息框显示 `logs/server.log` 末尾约 20 行，结束 node，退出码 1。
- 打开窗口：`WORKBENCH_NO_WINDOW=1` 时跳过。否则先查重——枚举可见顶层窗口，标题以「个人任务工作台」开头的就 `SetForegroundWindow` 前置，不再开新窗口；没有则从注册表 `App Paths\msedge.exe`（HKCU、HKLM、HKLM\SOFTWARE\WOW6432Node）或常见路径（`%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe`、`%ProgramFiles%\Microsoft\Edge\Application\msedge.exe`）找 Edge，执行 `msedge.exe --app=<url> --window-size=1440,900`；找不到 Edge 用默认浏览器打开 URL。
- 托盘图标（`NotifyIcon`）：运行时用 `System.Drawing` 画 32×32 图标（强调色圆角方块 + 白色对勾），不依赖外部 ico；`Text = "个人任务工作台"`；右键菜单「打开窗口」「退出」。
- node 进程因任何原因退出 → 启动器退出。
- 「退出」：结束 node 进程，删除 `runtime.pid` / `runtime.url`，退出。

- [ ] **Step 4: 构建脚本编译启动器**

`scripts/build-portable.mjs` 追加：优先 `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`，否则 `C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe`；都不存在则构建失败并说明。参数：`/nologo /target:winexe /optimize+ /out:"<out>\个人任务工作台.exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll "<root>\launcher\Program.cs"`。

- [ ] **Step 5: 构建、冒烟转绿、人工看一眼窗口**

`npm run portable` → `npm run portable:smoke` 退出码 0。再**不带** `WORKBENCH_NO_WINDOW` 启动一次 exe：确认有 `msedge.exe` 进程的命令行包含 `--app=http://127.0.0.1:`，且启动器进程仍在；然后 `退出.bat` 收尾。存日志。

- [ ] **Step 6: 门禁**

`npm run check` 全绿。

- [ ] **Step 7: 提交**

`feat: add the portable launcher with app window and tray`（含冒烟扩展）。带 trailer。

- [ ] **Step 8: 报告**

`<workspace>/task-3-report.md`：启动器行为、冒烟每步结果、窗口人工检查结果、门禁输出、疑虑。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。
