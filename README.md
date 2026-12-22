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

- **新建任务** first opens **选择流程模板**: pick **开发流程** (nine stages, from 明确目标与拆分 to 待验收) or **简单流程** (执行 → 待验收). The picker preselects the last used template (开发流程 on first use), supports arrow keys, Escape/取消 and 「下一步」. The chosen template opens the guided create dialog, which asks for what needs to be done first; notes, decomposition, ordering, and relationships are optional.
- A sequential decomposition creates real child tasks and finish-to-start dependencies in one undoable batch. Related tasks are non-blocking links. A parent remains active until all leaf steps are complete and the owner explicitly confirms it.
- **新建前置任务 / 新建后续任务** defaults the new task's parent to the source task's parent (editable in 「属于某个上级任务」), so related work stays under the same goal. For an existing task, the card's **关系** section → **更改上级** changes only its parent through `task.move`; dependencies and related links stay as they are.
- **继续拆解** appends direct sibling steps that run after every existing tail: the first new step waits for all steps without a following sibling, and the new steps chain in order. Archived or discarded tails are skipped; completed tails are not. A completed or archived parent must be explicitly reopened before accepting unfinished work.
- The Board has **阶段看板** and **依赖总览** modes. In the graph, click a node to trace it, press Enter for details, use the wheel/trackpad, +/−/0, or the toolbar to zoom/fit, drag blank space or use arrow keys to pan, and use the minimap or relation list as equivalent navigation. **放大界面** widens and heightens the graph panel, **放大到全屏** fills the app window, and **还原** (or Esc from inside the graph) brings back the previous layout, scroll position and zoom. Explicit creation reveal overrides an offscreen saved transform; ordinary refresh/Back restores it. A node or parent box draws a thin progress bar with `当前/总数` when its task has entered progress; the graph shows no status words, only the stage label.
- The concise list on the right nests each goal's steps under it. A row with displayed children has a fold control that hides or shows its whole subtree, and **全部折叠 / 全部展开** fold or unfold every parent. The folded state is remembered in the browser (first use: everything expanded); revealing a task from the graph or after creating it expands the parents that hide it. Each row shows either the entered progress (a thin bar with `当前/总数`) or, when there is none, a status word (进行中 / 等待中 / 阻塞中); a done row keeps its 已完成 pill. Clicking the bar or the word opens two small inputs (当前 / 总数) in place; they are saved as they are typed, and Enter, Esc or leaving the editor only closes it. With no total there is no bar (the current value is kept); with a total and an empty current the bar shows 0. Rows no longer show a next action or a focus control.
- External waiting is entered in the card's **等待与阻塞** section; advanced planning fields are in **打开完整编辑器**.

## Task lifecycle and permanent deletion

In the task inspector, active tasks can be **归档** or **废弃** (with an optional reason); completed tasks can be **重开**, and archived or discarded tasks can be **恢复** to active. Archived and discarded tasks leave the concise list, the dependency graph and the Gantt view, whatever the search or filters say. They are listed in the left navigation's **归档** view (已归档 / 已废弃, shortcut `5`), where every row has **恢复**; the task card keeps its own **恢复** for a task that is still open. Completed tasks stay visible unless **更多筛选 → 隐藏已完成** (or `?completed=0`) is set.

**Dependency graph: hiding completed nodes.** A completed node or parent box has a **隐** button at its top-right, left of the drag grip ⋮, that removes it from the dependency graph only; its list row is unchanged. Hiding a completed parent box also hides the completed steps inside it and keeps the unfinished ones. The toolbar's **隐藏已完成** switch, the only hide control there, hides every completed node; turning it off brings them back except the individually hidden ones, which show a **图里已隐藏** control on their own row in the concise list; clicking it brings the task back into the graph. Toggling the switch never changes the individual hidden state. The state is remembered in the browser (not in undo history or exports); reopening a task un-hides it.

**危险操作 → 永久删除任务** uses two cancellable steps: the first lists the target, every descendant, and the dependency/progress counts, plus any outside task whose `originTaskId` will be detached; the second requires typing exactly `永久删除` before the final button becomes enabled. Deleting removes the selected task and its entire descendant tree, deletes dependencies with either endpoint in that tree and their progress entries, and clears outside source references. It does **not** delete an outside task merely related to the tree.

`task.delete` accepts only the exact confirmation text and only the local owner; the browser API always acts as that owner, while AI or a non-owner actor cannot delete even with the right text. If the workspace changes after confirmation, the command fails with a version conflict: the dialog returns to step 1, clears the confirmation, and requires the owner to re-confirm against the latest snapshot; it never retries automatically.

**永久删除 is not audit erasure.** It removes tasks from the current workspace, ordinary queries and JSON/Markdown exports, but the delete reason, complete before-record snapshots and earlier history remain in **修改历史** / `/api/changesets`. Clicking **撤销此变更** on that entry restores the full tree, dependencies, progress records and detached source references through `changeset.undo`. `npm run e2e:real` includes the real-browser lifecycle/deletion/undo acceptance scenario.

## Daily completions

The left navigation's third tab, **每日完成情况** (shortcut `3`, `?view=daily`), lists the days with completions, newest first (the latest 30 by default; **显示更早的记录** shows the rest): how many tasks were completed, how many at each level (一级 = a task with no parent, 二级 = its child, and so on; levels with no completions are not shown, and 五级及以上 are folded into one), and which tasks they were, indented by level under their parent. The summary on top covers the last 14 days: total, level totals and one bar per day. Only tasks that are completed now are counted, and a task is dated by the last time it was marked completed (from the change history, so later edits do not move it, and neither does undoing a permanent delete); reopening a task removes it. The view ignores the search and filters. Clicking a task opens its card in the workspace.

## Progress, dates and Gantt levels

**Progress is entered by the user.** A task has two optional whole numbers, 进度当前值 and 进度总数 (both empty = no progress; otherwise the total is at least 1, an empty current counts as 0, and a current above the total fills the bar). Progress is display-only: it never affects completion, stage advance or ordering, and it is not drawn in the Gantt chart. It is saved through `task.update`, so Ctrl+Z / Ctrl+Y undo and redo it. The same two fields are in the task card's full editor. The task card itself has a 进度 row under its header: ＋ 添加进度 until a total exists, then a bar with the fraction; clicking it opens the same two inputs in place. On a list row the status word (进行中 / 等待中 / 阻塞中) is the entry: clicking it opens the two number inputs in place. Once filled, the row and the dependency-graph node or parent band show a pill bar with the fraction inside it.

**Read-only dates have no year.** Dates and times shown as text read `11月28日` (or `11月28日 17:12`); editable date inputs keep the full `YYYY-MM-DD` value. The hard deadline is called **截止** everywhere in the interface (the soft deadline is still 软截止).

**The Gantt chart is split by level.** 一级 (tasks with no parent), 二级, 三级 … each get their own chart; the toolbar buttons switch between the levels that have tasks, and the chart opens on 一级. A chart shows only that level's tasks and the dependencies between them; links that cross levels are not drawn. The time axis, conflicts, critical path and relationship navigator all belong to the selected level.

## Autosave and undo

**Editing an existing field saves itself.** The task title, description and dates, step and acceptance-criterion names, the waiting fields, the full editor's fields and the inline progress numbers are saved on every keystroke. There is no save button and no "unsaved changes" prompt when the card is closed, another task is selected or the page is closed; switching away or closing the page sends what is still queued. A failed save keeps the typed text in its editor with a **未保存** marker beside it and retries every 5 seconds; that editor stays open until the change is saved. **Ctrl+S** sends what is still waiting.

**Undo and redo.** Inside a text input, Ctrl+Z / Ctrl+Y are the browser's own text undo / redo. Outside inputs they undo / redo the last saved change of the workbench (the task card floats a quiet **撤销 (Ctrl+Z)** pill at its top right after a change, and with the card closed the notice floats at the bottom of the window; no undo notice takes space in the page, so nothing moves when one appears). The undo and redo stacks are stored in `data/workbench.db`, so they still work after a refresh or a restart. Continuous typing in one field is merged into a single undo step; a new step starts when the field is left or idle for 3 seconds. **修改历史** can also undo an earlier entry.

**Upgrading from an earlier release.** The undo and redo stacks start empty in this release, so Ctrl+Z cannot undo changes made before the upgrade (修改历史 still lists them). Undoing a single entry in 修改历史 drops the redo stack, so there is nothing for Ctrl+Y afterwards.

**Still explicit.** Adding a record (a progress note, a human report, a new task, a step, an acceptance criterion) and action commands (stage, relations, discard, permanent deletion, undo) are submitted on purpose. Typed text in the three record forms (记录进展, 记进展（外部来源）, 确认完成) is kept per task while the page stays open: closing the card and reopening it shows the text again, and only a successful submit or **取消操作** clears it.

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
