# 每日完成情况 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 左侧第 3 个 tab「每日完成情况」按天列出完成了几个任务、一级/二级/三级……各几个、具体是哪几个，任务按层级缩进，顶部有近 14 天趋势。

**Architecture:** 规则是 `src/web/view-models/daily-completions.ts` 里的纯函数：从快照里取现在已完成的任务，从 `/api/changesets` 里找每个任务最近一次有效的「变为已完成」时间，按本机日期分组、算层级、排序。新视图 `DailyPanel` 接进现有的 `WORKSPACE_VIEWS` / 导航 / 数字键 / `renderView`，不改服务端。

**Tech Stack:** TypeScript、React 19（`src/web`）；Vitest + Testing Library（`tests/`，jsdom）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-15-daily-completions-design.md`

**执行方式：** 用户 2026-12-15 已说「可以，开始实现」——本会话内联执行，不派子代理。

## Global Constraints

- 不改服务端命令、schema、撤销历史；不加任务字段；数据只从快照和 `/api/changesets` 算。
- 只统计现在是已完成的任务；完成日期取历史里最近一次有效的「变为已完成」，不是 `updatedAt`。
- 层级为 0 的不显示；五级及以上合并成一档；层级颜色用 `#0f4a96` / `#2370cd` / `#519ced` / `#84b9f3`，合并档用灰色。
- 新功能不做手机端适配。
- RED-first：先写失败的 pin 再实现；既有 pin 按新行为诚实迁移，断言强度不降。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 门禁 `npm run check` + 全量 `WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## Review Focus

1. 完成之后再编辑任务（改标题、改排序），任务跑到编辑那天。→ Task 1 pin `dates a task by its latest effective transition to done, not by later edits`。
2. 撤销、重做、逐条撤销完成之后，日期和有无都跟着变。→ Task 1 pins `ignores transitions in undone changesets`、`keeps the completion a per-operation undo did not revert`、`uses the newest completion after a reopen`。
3. 上级被删除或数据成环时，层级和路径计算不死循环。→ Task 1 pin `computes levels and ancestor paths`。
4. 层级为 0 的显示出来，或五级以上各占一档。→ Task 1 pin `lists only levels that have completions and folds five and deeper`。
5. 点任务行没回工作台、没打开卡片。→ Task 2 pin `opens a task from a row`。

---

### Task 1: 纯函数

**Files:**
- Create: `src/web/view-models/daily-completions.ts`
- Test: `tests/daily-completions.test.ts`（新建）

**Interfaces:**
- Consumes: `Task`、`WorkspaceSnapshot`（`src/shared/model.ts`）；`ChangeSet`、`EntityChange`（`src/shared/commands.ts`）；`makeTask`（`tests/factories.ts`）。
- Produces（`src/web/view-models/daily-completions.ts`）：
  - `export interface DailyCompletionTask { task: Task; level: number; path: string[]; completedAt: string }`——`path` 是上级标题，从最上层到直接上级。
  - `export interface DailyCompletionLevel { level: number; count: number }`——`level: 5` 表示五级及以上。
  - `export interface DailyCompletionDay { date: string; tasks: DailyCompletionTask[]; total: number; levels: DailyCompletionLevel[] }`——`date` 是本机日期 `YYYY-MM-DD`；`levels` 只含有完成的层级，升序。
  - `localDateKey(date: Date): string`
  - `taskLevel(tasks: readonly Task[], taskId: string): number`——1 + 已知上级的个数；上级缺失或成环时到此为止。
  - `ancestorPath(tasks: readonly Task[], taskId: string): string[]`
  - `effectiveChangeSets(changeSets: readonly ChangeSet[]): ChangeSet[]`——去掉被「整条撤销」杀掉的变更集（和 `HistoryPanel` 的链式规则一致：按 `workspaceRevision` 降序一遍，新记录杀旧记录，被杀的记录不再杀更旧的）。
  - `completionTimes(tasks: readonly Task[], changeSets: readonly ChangeSet[]): Map<string, string>`——每个现在已完成的任务 → 完成时间（ISO）。在有效变更集里按 `workspaceRevision` 降序找该任务最近一条 `before.lifecycle !== after.lifecycle` 的变更；`after.lifecycle === 'done'` 取该变更集的 `createdAt`；找不到用 `task.updatedAt`。
  - `buildDailyCompletions(tasks: readonly Task[], changeSets: readonly ChangeSet[]): DailyCompletionDay[]`——只取 `lifecycle === 'done'` 的任务，按完成日期分组，日期降序；组内按上级链（每层的 `order`，再比 id）排序；`levels` 由 `taskLevel` 汇总，5 及以上合并为 5。
  - `summarizeRecentDays(days: readonly DailyCompletionDay[], today: Date, windowDays = 14): { dates: string[]; counts: number[]; total: number; levels: DailyCompletionLevel[] }`——`dates` 是含今天在内往前的 `windowDays` 个本机日期，升序。
  - `levelLabel(level: number): string`——一级、二级……十级、十一级。

- [ ] **Step 1: 写失败的 pin**

`tests/daily-completions.test.ts`（用 `makeTask` 和一个构造 `ChangeSet` 的小工厂）：

1. `counts only tasks that are done now`——已完成 A、有历史但现在是进行中的 B、已完成后归档的 C、已废弃的 D：结果只有 A。
2. `dates a task by its latest effective transition to done, not by later edits`——12-10 完成，12-12 改标题（前后都是 done），12-13 改排序：日期仍是 12-10。
3. `ignores transitions in undone changesets`——12-10 完成，12-11 整条撤销，12-12 再撤销这次撤销（重做）：日期是 12-10。
4. `keeps the completion a per-operation undo did not revert`——一个批次完成 A、B，12-11 逐条撤销第 2 个操作：只剩 A。
5. `uses the newest completion after a reopen`——12-10 完成，12-11 重开，12-12 再完成：日期 12-12。
6. `falls back to updatedAt when history has no completion record`——没有变更集：日期取 `updatedAt` 的本机日期。
7. `computes levels and ancestor paths`——四层链的层级是 1、2、3、4，最深一层的 `path` 是上三级标题；上级不存在的任务算一级、路径为空；两个任务互为上级时不循环。
8. `orders a day by ancestor chain so children follow their parent`——同一天里：上级、它的子任务（按 order）、子任务的子任务紧跟在后面。
9. `lists only levels that have completions and folds five and deeper`——一天里层级为 2、2、3、5、6：`levels` 是 `[{2,2},{3,1},{5,2}]`。
10. `summarizes the last 14 days`——今天 12-15，有 12-10（3 个）、12-12（4 个）、12-14（2 个）、12-15（3 个）、12-01（5 个）：`dates` 14 个且以 12-15 结尾，`counts` 对应，`total` 是 12，`levels` 是这 14 天的合计。
11. `labels levels in Chinese numerals`——1→一级，3→三级，10→十级，12→十二级。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/daily-completions.test.ts`。预期：模块不存在。

- [ ] **Step 3: 实现**

按 Interfaces 实现。`npx vitest run tests/daily-completions.test.ts` 全绿；`npm run typecheck` 通过。

---

### Task 2: 视图接线 + 面板

**Files:**
- Create: `src/web/components/DailyPanel.tsx`
- Modify: `src/web/workspace/types.ts`（`WORKSPACE_VIEWS`）、`src/web/components/WorkspaceNav.tsx`（`WORKSPACE_NAV_ITEMS`）、`src/web/workspace/keyboard.ts`（`VIEW_KEYS`）、`src/web/App.tsx`（`renderView`、无结果守卫、焦点恢复）、`src/web/styles.css`
- Test: `tests/daily-view.test.tsx`（新建）；迁移 `tests/workspace-state.test.ts`、`tests/workspace-shell.test.tsx`、`tests/app-shell.test.tsx`、`tests/workspace-view.test.tsx` 及全量跑出来受影响的既有 pin

**Interfaces:**
- Consumes: Task 1 的纯函数；`getChangeSets`（`src/web/api.ts`）；`HistoryPanel` 的加载/错误/重试写法。
- Produces：
  - `WORKSPACE_VIEWS = ['workspace', 'gantt', 'daily', 'history', 'archive'] as const`；`WORKSPACE_NAV_ITEMS` 在 `history` 之前插入 `{ id: 'daily', label: '每日完成情况' }`；`VIEW_KEYS`：`1` 工作台、`2` 甘特图、`3` daily、`4` history、`5` archive。
  - `DailyPanelProps { snapshot: WorkspaceSnapshot; workspaceRevision: number; onOpenTask: (taskId: string) => void }`。`DailyPanel` 在挂载和 `workspaceRevision` 变化时加载变更集；渲染 `<section className="daily-panel" aria-label="每日完成情况内容">`：
    - 摘要 `<section className="daily-summary" aria-label="近 14 天完成情况">`：标签「近 14 天完成」、`<p className="daily-hero"><strong>{total}</strong><span>个任务</span></p>`、`<ul className="daily-levels">`（只列有完成的层级）、`<ul className="daily-trend" aria-label="每日完成数">`（14 个 `<li className="daily-trend-col">`，每个带 `aria-label` 和 `title`「12月10日：3 个」，柱子高度按 `count / max` 算，今天的加 `is-today`；只有最大值和今天显示数值）。
    - 每天 `<section className="daily-day" aria-label="12月15日，完成 3 个任务">`：`.daily-day-head`（日期 `h3`、星期、「今天」标记、`<strong>{total}</strong>个任务`）、`.daily-split`（`role="img"` + `aria-label`「二级 2 个，三级 1 个」，每段 `flex: count`）、`.daily-levels`、`.daily-tasks`（每行 `<button type="button" className="daily-task" style={{ '--depth': level - 1 }}>`，内含 `.daily-task-level`、`.daily-task-title`、`.daily-task-path`）。
    - 默认显示最近 30 个日期，按钮「显示更早的记录」展开全部；没有已完成任务时显示「还没有完成的任务。」；加载中 `role="status"`，出错显示重试按钮。
  - App：`renderView()` 的 `case 'daily'` 渲染 `<DailyPanel snapshot={workbench.snapshot} workspaceRevision={workbench.snapshot.revision} onOpenTask={(taskId) => { changeView('workspace'); openTask(taskId) }} />`；「无结果」守卫和焦点恢复对 `history`、`archive`、`daily` 一视同仁。

- [ ] **Step 1: 写失败的 pin**

`tests/daily-view.test.tsx`（新建，jsdom；App 级，`vi.mock('../src/web/api')` 的 `getSnapshot` / `getChangeSets` / `executeCommand`，照 `tests/archive-view.test.tsx` 的写法）。种子：一个四层任务树，若干已完成任务和对应变更集。

1. `shows 每日完成情况 as the third nav item and opens it with 3 and ?view=daily`——导航五项且第三项是「每日完成情况」；`?view=daily` 直达；按 `3` 切到该视图（后两条放 `tests/workspace-state.test.ts` / `tests/workspace-shell.test.tsx`）。
2. `lists each day with its count, level split and tasks`——点导航后：每天的标题、总数、层级数字（没有完成的层级不出现）、任务行（层级标签、标题、上级路径）。
3. `indents each level and keeps children under their parent`——行的 `--depth` 依次是 0、1、2；子任务紧跟上级。
4. `shows the 14-day summary with total, level totals and trend`——`daily-hero` 的数字、14 根柱、今天那根带 `is-today`。
5. `opens a task from a row`——点任务行：`onOpenTask` 收到该任务 id（App 级：URL 回到 `workspace` 且选中了该任务）。
6. `shows an empty state when nothing is completed`。
7. `stays listed while a search matches nothing`——`?view=daily&q=zzz` 仍显示。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/daily-view.test.tsx tests/workspace-state.test.ts tests/workspace-shell.test.tsx tests/app-shell.test.tsx tests/workspace-view.test.tsx`。预期：新增 pin 失败；导航数量、视图列表、数字键的既有 pin 也失败（待迁移）。

- [ ] **Step 3: 实现**

按 Interfaces 接线并实现 `DailyPanel`，在 `styles.css` 里加 `.daily-*` 样式（照 `.superpowers/mockups/daily-completions-mockup.html` 的布局：卡片、8px 拆分条、24px 一格的缩进和竖线、趋势柱）。

- [ ] **Step 4: 迁移既有 pin**

导航项从 4 个变 5 个、视图列表多 `daily`、数字键 `3/4/5` 改成 daily/history/archive、滚动记忆的视图键多 `daily`；跑全量 `npx vitest run`，把因导航变化而失败的既有 pin 按新行为迁移，逐个记进报告。

- [ ] **Step 5: 确认 GREEN**

`npx vitest run` 全绿；`npm run typecheck` 通过。

---

### Task 3: 真实应用旅程、门禁

**Files:**
- E2E: `e2e/daily-completions.spec.ts`（新建）；迁移因导航变化而失败的既有旅程
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 1、Task 2 的行为；现有 e2e 夹具（`e2e/fixtures.ts`、`e2e/reset-database.ts`、`e2e/default-show-completed.spec.ts` 里的 `apiCommand` 写法）。

- [ ] **Step 1: 写真实应用旅程**

`e2e/daily-completions.spec.ts`（真实 SQLite 一次性库）：

1. `[daily-completions] the third tab lists today's completions by level with indented tasks`——种子：目标 → 两个步骤，其中一个步骤带一个子步骤；完成步骤 A 和它的子步骤；打开「每日完成情况」：今天一张卡片，总数 2，「二级 1 · 三级 1」，两行按层级缩进；导航里它是第 3 项。
2. `[daily-completions] a reopened task leaves the daily list`——通过 `/api/commands` 重开步骤 A → 刷新 → 只剩子步骤那一条。
3. `[daily-completions] a completed parent is listed above its completed child`——种子：上级和它的子任务都完成 → 上级在前、子任务紧跟其后并缩进一格。
4. `[daily-completions] clicking a task opens its card in the workspace`——点任务行 → 回到任务工作台，任务检查器打开。
5. 每条旅程存截图，结束后拷进 `.superpowers/mockups/daily-*.png`。

- [ ] **Step 2: 跑真实应用**

先确认 3299 空闲。`WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/daily-completions.spec.ts` 全绿。

- [ ] **Step 3: 门禁**

`npm run check` 全绿；`WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿。跑完确认 3299 无监听。

- [ ] **Step 4: 更新 README**

加一段「每日完成情况」的说明（位置、统计口径、层级、点任务行）。

- [ ] **Step 5: 报告**

实现内容、RED / GREEN 证据、迁移的既有 pin 与旅程、门禁输出、截图路径、与设计的出入。是否提交与发布由用户决定。
