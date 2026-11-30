# Local Workbench

A local, single-owner task workbench for hierarchical goals, development workflows, execution lists, dependencies, explicit-date Gantt projections, change history, undo, and exports.

## Requirements

- **Node.js 24 or newer** (the app uses Node's built-in `node:sqlite` module).
- npm (included with Node.js).

## Install and run for development

From the project root:

```sh
npm install
npm run dev
```

Open **http://127.0.0.1:5173**. The development command starts both the API server on `127.0.0.1:3210` and the Vite web server on port 5173; Vite proxies `/api` requests to the API server.

## Verify and run the production build

```sh
npm run check
npm start
```

`npm run check` runs TypeScript typechecking, the complete test suite, and the production web build. `npm start` serves the API and the built workbench at **http://127.0.0.1:3210**. Run `npm run build` again after source changes if you use `npm start` without `npm run check`.

Useful smoke endpoints after `npm start`:

- `GET http://127.0.0.1:3210/api/health` returns `{"status":"ok"}`.
- `GET http://127.0.0.1:3210/` serves the built workbench.

The migration acceptance scenario can also be run on its own:

```sh
npm test -- tests/migration-scenario.test.ts
```

## Guided task workflow

- **新建任务** asks for what needs to be done first. Notes, decomposition, ordering, and relationships are optional. Use **更多 → 新建开发任务** only for the development workflow.
- A sequential decomposition creates real child tasks and finish-to-start dependencies in one undoable batch. Related tasks are non-blocking links. A parent remains active until all leaf steps are complete and the owner explicitly confirms it.
- **继续拆解** appends direct sibling steps. Sequential groups connect the former tail to the new steps; parallel groups remain non-blocking. A completed or archived parent must be explicitly reopened before accepting unfinished work.
- The Board has **阶段看板** and **依赖总览** modes. In the graph, click a node to trace it, press Enter for details, use the wheel/trackpad, +/−/0, or the toolbar to zoom/fit, drag blank space or use arrow keys to pan, and use the minimap or relation list as equivalent navigation. Explicit creation reveal overrides an offscreen saved transform; ordinary refresh/Back restores it.
- External waiting is available from a task's **设置等待** action; advanced planning fields remain in **编辑详情**.

## Database location and backup

By default, data is stored in **`data/workbench.db`**, relative to the directory from which the server is started. Set **`WORKBENCH_DB_PATH`** to use another SQLite file. Parent directories are created automatically.

PowerShell example:

```powershell
$env:WORKBENCH_DB_PATH = "C:\workbench-data\my-workbench.db"
npm run dev
```

POSIX shell example:

```sh
WORKBENCH_DB_PATH=/path/to/my-workbench.db npm run dev
```

To back up, **stop the app and both development servers first**, then copy the SQLite database file to a safe location. Restore it by copying the backup back to the configured path while the app is still stopped. Do not copy the live database as the backup procedure.

## Exports

Use **导出 JSON** or **导出 Markdown** in the workbench header, or download directly from:

- `GET /api/export/json` (`workbench.json`): versioned JSON (`schemaVersion: 1`) containing the current tasks, dependencies, and progress entries with stable IDs.
- `GET /api/export/markdown` (`workbench.md`): a Markdown task hierarchy with stable task IDs, stages, lifecycle states, explicit planned dates, dependencies, criteria, and checklists.

Exports reflect the current snapshot; they do not include the changeset history.

## Current AI and connector boundaries

This foundation has **no natural-language AI assistant/adapter, MCP server, repository/CI connector, or external verification job**. External references and evidence are records entered through commands; the app does not fetch or independently verify them. There is no team collaboration service and no automatic scheduler. Gantt dates come only from explicit task dates.

The domain model can attribute command batches to an AI actor for future integrations. AI notes do not advance stages, AI-suggested dependencies do not block readiness, AI cannot complete tasks, and only the local owner can change AI progress policy or undo human changes. The current browser HTTP API always acts as the local owner; it is not an authenticated multi-user or AI integration endpoint. Any future connector must use `CommandService` rather than bypassing domain validation.

## Tests

```sh
npm test
```

The suite includes an end-to-end DMF → KMS/SDF migration scenario using the real in-memory SQLite store, command service, readiness and Gantt projections, JSON/Markdown exports, and owner-safe undo of an AI batch.

Browser tests require Node.js 24+ and installed system Chrome. Normal runs download nothing. If Playwright's local FFmpeg/support files are absent, provision only those support files (never browsers), then run through the environment wrapper:

```sh
npm run e2e:setup
npm run e2e
```

Useful acceptance commands:

```sh
npm run e2e:real                       # built app + real API/CommandService + isolated SQLite
npm run e2e:real -- --repeat-each=2    # deterministic reset/repeatability proof
npm run e2e:visual                     # curated desktop/tablet/mobile visuals and states
npm run e2e -- e2e/scale.spec.ts e2e/accessibility.spec.ts
npm run e2e:check                      # fresh support registry + smoke + retained-video probe
npm run check                          # typecheck + unit tests + production build
```

`npm run e2e:check` recreates a temporary support-binary directory, verifies Playwright selects it during module initialization, and checks both the smoke test and retained failure video. It installs no browsers and removes its temporary probe files afterward; provisioning FFmpeg/support files may require a one-time platform-appropriate download when they are not cached.

**Database warning:** browser tests use only the guarded, disposable **`data/workbench.e2e.db`**. The test server resets that dedicated file at startup and between stateful scenarios; it never reads or resets **`data/workbench.db`**. There is no production reset endpoint or generic reset command. See [`e2e/README.md`](e2e/README.md) for the exact realpath guards, deleted tables, fixture boundaries, failure/recovery scenarios, artifact locations, and platform requirements.

The ten-check executable evidence matrix is in [`docs/superpowers/reports/2026-11-19-ux-acceptance.md`](docs/superpowers/reports/2026-11-19-ux-acceptance.md).
