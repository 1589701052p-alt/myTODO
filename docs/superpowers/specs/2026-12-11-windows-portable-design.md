# 设计：Windows 便携版（2026-12-11）

## 意图与原因

用户：「做成一个windows的portable程序」。

现状：应用以"源码 + Node 运行时"方式运行（`npm start` 起本地服务，浏览器打开 `http://127.0.0.1:3210`），换一台没装 Node 的电脑跑不起来。

目标：一个免安装的 Windows 便携文件夹，解压即用，数据在程序旁边。

## 用户已拍板

- **形态**：便携文件夹（zip），不是单文件 exe，也不是 Electron。
- **数据**：从空库开始——打包时不带用户现有数据，首次运行新建 `data/workbench.db`。

## 目标

1. 在未安装 Node 的 Windows 10/11 x64 上，解压后双击即可使用。
2. 数据保存在程序目录的 `data/workbench.db`，随程序迁移；备份 = 拷贝 `data/`。
3. 打开后是没有地址栏的应用窗口（Edge 应用模式）；没有 Edge 时退回默认浏览器。
4. 生命周期明确：托盘图标「打开窗口 / 退出」；另有 `退出.bat`。
5. 不回归开发流程：`npm start`、`npm run check`、`npm run e2e` 行为不变。

## 非目标

- 不做单文件 exe、Electron、安装器、代码签名、自动更新、设置界面。
- 不做 macOS / Linux / ARM64。
- 不迁移、不复制、不读取用户现有的 `data/workbench.db`。
- 不改领域模型、命令、schema；不新增业务 API 端点。
- 不新增数据导入功能。

## 约束

- `data/workbench.db` 绝不触碰；验收库只读；测试只用一次性 `data/workbench.e2e.db`。
- Node 运行时复用构建机的 `process.execPath`（当前 v24.14.1，`engines: >=24`），不联网下载。
- 启动器用 Windows 自带 `.NET Framework 4.x` 的 `csc.exe` 编译（WinExe，无控制台）；找不到 `csc.exe` 时构建失败并说明原因。
- 未签名 exe 首次运行会有 SmartScreen 提示；提供 `启动.bat` 作为无提示路径。
- 目录名 / 文件名含中文；zip 用 Windows 自带 `Compress-Archive`。

## 架构

```
release/个人任务工作台/
├─ 个人任务工作台.exe   启动器（C# WinExe + WinForms 托盘）
├─ 启动.bat             备用启动（控制台可见，无 SmartScreen 提示）
├─ 退出.bat             停止正在运行的实例
├─ node.exe             Node 运行时（≈91 MB）
├─ app/
│   ├─ server.mjs       服务端打包产物（esbuild，ESM，external: node:sqlite）
│   ├─ web/             vite build 产物
│   ├─ runtime.json     构建元数据（node 版本、构建时间、git 提交）
│   └─ THIRD-PARTY-LICENSES.txt
├─ logs/                运行日志（启动器写入）
├─ data/                首次运行自动创建；workbench.db 在此
└─ 使用说明.txt
release/个人任务工作台-portable.zip
```

### 服务端改动（最小）

`src/server/index.ts`：

- `WORKBENCH_PORT`：默认 3210（不变）。
- `WORKBENCH_WEB_ROOT`：传给 `createApp` 的 `webRoot`；未设置时保持 `dist/web`（不变）。
- `WORKBENCH_PORTABLE=1`（便携模式总开关）开启三件事：
  - **端口占用回退**：请求端口被占用时改为监听端口 0（系统分配空闲端口），而不是退出。开发模式不启用，`npm start` / e2e 在端口被占时仍然失败退出（行为不变）。
  - **就绪信号**：监听成功后向 stdout 打印一行 `WORKBENCH_READY {"url":"http://127.0.0.1:<实际端口>"}`，并在程序目录写 `runtime.pid`（进程号）与 `runtime.url`（实际 URL）；SIGINT / SIGTERM / 正常退出时删除这两个文件。
  - 异常退出时文件可能残留；启动器与 `退出.bat` 都把"pid 不存在"视为陈旧文件。
- `WORKBENCH_OPEN_BROWSER=1`（仅 `启动.bat` 用）：监听成功后用系统默认浏览器打开 URL。

`src/server/app.ts`：

- 来源校验在现有白名单（3210 / 5173）之外，再接受"本机实际监听端口"的 `http://127.0.0.1:<port>` 与 `http://localhost:<port>`（端口从 `app.server.address()` 读取）。Host 仍须是回环地址，安全边界不放宽。

### 启动器 `个人任务工作台.exe`（`launcher/Program.cs`）

**不变量：已有存活实例时，绝不启动第二个服务端**（两个进程写同一个 SQLite 库会互相报错、出现版本冲突）。

1. 工作目录设为 exe 所在目录。
2. **已有实例检测**（先于一切启动动作）：读 `runtime.pid` / `runtime.url`。
   - pid 存活且该进程确实是本目录的 `node.exe`（比对 `MainModule.FileName`，忽略大小写）→ 等 `GET <url>/api/health` 最多 30 秒：
     - 健康 → 打开 / 前置窗口后退出（不重复起服务）；
     - 等待期间该进程退出 → 删除陈旧文件，按第 3 步重新启动；
     - 30 秒后仍不健康 → 弹出消息框「已有实例在运行但未响应，请从托盘退出后重试」并退出，**不启动第二个服务端**。
   - pid 不存在，或不是本目录的 `node.exe`（pid 被别的程序复用）→ 视为陈旧文件，删除后继续。
3. 启动 `node.exe app\server.mjs`：`CreateNoWindow`，stdout / stderr 重定向写入 `logs/server.log`；环境变量 `WORKBENCH_PORTABLE=1`、`WORKBENCH_PORT=3210`、`WORKBENCH_WEB_ROOT=app/web`。
4. **等就绪行**（最多 30 秒，按条件等待，不靠 sleep 猜时间）。超时或 node 提前退出 → 弹出消息框显示 `logs/server.log` 末尾，结束 node，退出。
5. **打开窗口**：从注册表 `App Paths\msedge.exe`（HKCU / HKLM）或常见路径找到 Edge → `msedge.exe --app=<url> --window-size=1440,900`；找不到 Edge → 默认浏览器打开 URL。打开前先查重：已有标题以「个人任务工作台」开头的顶层窗口就把它前置（`SetForegroundWindow`），不再开新窗口——重复双击不会堆出一排窗口。
6. **托盘图标**（运行时用 `System.Drawing` 画，不依赖外部 ico 文件）：菜单「打开窗口」「退出」。node 进程因任何原因退出 → 启动器随之退出。
7. **退出**：结束 node 进程，删除 `runtime.pid` / `runtime.url`，退出。
8. **启动器单实例**（命名 Mutex）只防"两个启动器同时冷启动"：抢不到锁的一方不弹「已在运行」，而是等同第 2 步的窗口期（最多 30 秒）让对方写出 `runtime.url` 并健康，然后打开 / 前置窗口后退出；超时才提示。

### `启动.bat`

先做同样的实例检查（`runtime.pid` 存在且 `tasklist /FI "PID eq <pid>"` 能查到该进程）→ 已运行就打开 `runtime.url` 并提示"已在运行，已打开窗口"后退出；否则 `WORKBENCH_PORTABLE=1`、`WORKBENCH_OPEN_BROWSER=1` 启动 `node.exe app\server.mjs`（控制台保持可见，Ctrl+C 停止）。

### 构建脚本 `scripts/build-portable.mjs`（`npm run portable`）

1. `vite build` → `dist/web`。
2. esbuild 打包 `src/server/index.ts` → `app/server.mjs`（`platform: node`、`format: esm`、`target: node24`、`external: ['node:sqlite']`、`metafile` 用于收集依赖）。
3. 复制 `dist/web` → `app/web`；复制 `process.execPath` → `node.exe`；若 `C:\Windows\System32` 中存在 `vcruntime140.dll` / `vcruntime140_1.dll` / `msvcp140.dll`，一并复制到 `node.exe` 旁边（应用本地部署，保证干净系统也能启动）。
4. `csc.exe /nologo /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll launcher\Program.cs` → `个人任务工作台.exe`。
5. 生成 `THIRD-PARTY-LICENSES.txt`，覆盖**实际随包分发的全部第三方内容**：所有生产依赖（服务端的 fastify / @fastify/static / zod 及其传递依赖，前端的 react / react-dom / lucide-react / @tanstack/react-virtual 及其传递依赖）的 `LICENSE` 文件，用 `npm ls --omit=dev --all --json`（或等价的 node_modules 遍历）收集后拼接；`node.exe` 单独一行声明（Node.js，MIT，https://nodejs.org ）。
6. 写 `启动.bat`、`退出.bat`、`使用说明.txt`、`app/runtime.json`。
7. `Compress-Archive` → `release/个人任务工作台-portable.zip`。
8. 不创建 `data/`，不带任何数据库。

`release/` 加入 `.gitignore`。

### 打包失败的退路

若打包后的 `server.mjs` 运行失败（例如 fastify / pino 的动态 require），退路是不打包依赖：把服务端编译成 CommonJS（`app/server/*.js` + `package.json {"type":"commonjs"}`）并复制生产依赖 `node_modules`。服务端代码不使用 `import.meta`（webRoot 一律来自环境变量或 cwd），两条路都成立。实现者先走打包路线并实测；失败才启用退路，并在报告里说明。

## 验证

- **服务端单测 pin（RED-first）**：默认行为不变；`WORKBENCH_PORTABLE=1` 时端口被占回退、就绪行、`runtime.pid` / `runtime.url` 写入与清理、实际端口的来源被接受、`WORKBENCH_WEB_ROOT` 生效。
- **便携冒烟脚本** `scripts/smoke-portable.mjs`（`npm run portable:smoke`，不进 `npm run check`）：把 `release/个人任务工作台` 复制到临时目录 → 启动 `个人任务工作台.exe` → 按 `/api/health` 就绪 → Playwright（channel chrome）走一遍真实界面（新建任务、编辑、撤销）→ 断言数据落在临时目录的 `data/workbench.db`、仓库的 `data/workbench.db` mtime 未变 → 第二次启动同一个 exe：node 进程数不变（没有第二个服务端）、第二个启动器以退出码 0 结束 → 在 exe 已运行且服务健康时再跑一次 `启动.bat`：同样不新增 node 进程 → `退出.bat` 停止且 runtime 文件被清理。
- **人工验收**：把 zip 解到另一个目录双击运行；最好在一台没装 Node 的电脑上试。

## 风险

- **未签名 exe** 的 SmartScreen / 杀软提示无法消除；说明里写清处理步骤，`启动.bat` 兜底。
- **打包后的 pino / fastify 动态 require**：见退路。
- **端口 3210 被占用**时自动换端口：窗口用实际端口，不影响使用。
- **zip 内中文文件名**：Windows 自带解压缩可正确处理；第三方解压工具可能乱码（说明里建议用系统自带解压）。

## 施工者审查后我补的裁定（2026-12-11）

独立"施工者"审完设计后提了三个缺口，都不需要你决定，我按下面定了：

1. **重复双击 exe = 打开 / 前置窗口后退出**，不弹「已在运行」。托盘图标被收进溢出区时，用户仍能靠再双击把窗口找回来；已有标题以「个人任务工作台」开头的窗口时只前置，不堆新窗口。
2. **任何情况下都不起第二个服务端**：pid 存活但健康检查未通过时，先等 30 秒；等不到就提示并退出，绝不另起一个进程。`启动.bat` 也先查 `runtime.pid` 再决定是打开窗口还是启动。
3. **第三方许可清单覆盖整个包**：服务端依赖、前端依赖都列进去，`node.exe` 单独一行声明。

## 留给实现者

- 托盘图标的具体画法、消息框文案、`使用说明.txt` 的措辞。
- `runtime.json` 的字段。
- 冒烟脚本里具体的界面操作步骤（复用现有 e2e 的选择器习惯）。
