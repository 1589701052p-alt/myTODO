# 归档移出工作台 + 依赖图隐藏已完成节点 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 已归档、已废弃的任务从清单、依赖图、甘特图里消失，只能从左侧「归档」入口恢复；依赖图里已完成的节点可以单个隐藏，也可以用工具条右端的「隐藏已完成」总开关一键隐藏。

**Architecture:** 归档、废弃的移除只改一个地方：`applyTaskFilter` 永远不返回 `archived` / `discarded`，`includeCompleted` 只管 `done`；清单、依赖图、甘特图共用这个可见集合。恢复入口是新的 `ArchivePanel`，作为第四个视图接进现有的 `WORKSPACE_VIEWS`、导航、数字键和 `renderView`。依赖图的隐藏状态由 `useGraphHidden` 管（存在浏览器 localStorage），在 `WorkspaceView` 里构图之前算好要排除的任务，传给 `buildDependencyGraph` 的第三个参数；`DependencyGraph` 只负责画「隐」「显」按钮、工具条开关和提示条。

**Tech Stack:** TypeScript、React 19（`src/web`）；Vitest + Testing Library（`tests/`，jsdom）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-15-graph-hide-completed-design.md`

**执行方式：** 用户要求先评审方案——本计划写完后先给用户评审，得到「开始实现」再执行；执行时在本会话内联进行，不派子代理。

## Global Constraints

- 不改服务端命令、schema、撤销历史；归档、废弃、重开、恢复的语义不变；任务卡片上的「恢复」保留。
- 不做清单行的隐藏按钮；不做跨设备同步；归档、废弃时不校验子任务。
- 隐藏状态只存在浏览器本地，不进撤销历史，不随任务导出。
- 总开关的切换任何时候都不改变任何任务的单独隐藏记录。
- RED-first：先写失败的 pin 再实现；既有 pin 按新行为诚实迁移，断言强度不降，并在报告里列出。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 新功能不做手机端适配（≤800px 的既有样式不动）。
- 门禁 `npm run check` + 全量 `WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## 计划替设计补的决定（评审时重点看）

1. 甘特图和清单、依赖图共用同一个可见集合，所以归档、废弃的任务在甘特图里也消失。
2. 「隐藏一个已完成的父框时，它下面已完成的后代一起隐藏」指位于这个父框之内的已完成后代，即到父框为止的祖先链全部已完成的后代。中间隔着未完成任务的后代留在那个未完成任务的框里，不隐藏。
3. 随上级隐藏的后代不算「单独隐藏」：不记进隐藏记录，「已隐藏 N」不数它，「已隐藏」打开时它只是灰色、没有按钮，取消上级的隐藏它就回来。隐藏父框时，它后代里已有的单独隐藏记录会被清掉（否则取消上级后子任务还藏着）。
4. 定位一个被隐藏的任务：被单独隐藏（或随上级隐藏）的，去掉对应记录；只是被总开关藏住的，关掉总开关。两种都不碰别的任务的单独隐藏记录。「所选任务已隐藏」提示条里的「取消隐藏」同样处理。
5. 「已隐藏 N」打开时，被总开关藏住的节点仍然藏着（设计规则 5）。
6. 归档页两个分组始终显示并带数量，空的分组显示「暂无」；不做搜索、排序、批量恢复。

## Review Focus

1. 归档、废弃的任务在清单和图里找不到，又没有地方恢复 → 归档入口必须列出全部，不受搜索、筛选影响，恢复后回到工作台。→ Task 1 pins `lists archived and discarded tasks…`、`restores a task through task.restore`、`stays listed while a search matches nothing`。
2. 上级被归档、废弃之后，未完成的子任务跟着消失 → 子任务照常显示并上提为顶层。→ Task 1 pin `promotes unfinished children of an archived parent…`；依赖图里隐藏已完成父框同理 → Task 2 pin `hides the completed steps inside a hidden box and keeps the unfinished ones`。
3. 来回切总开关把单独隐藏的记录冲掉，或关掉总开关后单独隐藏的任务全冒出来 → Task 2 pins `master switch hides every completed node and leaves the hidden set untouched`、`已隐藏 N draws the hidden nodes dimmed…`。
4. 点「隐藏」顺手选中节点、触发追溯、开始拖动或打开卡片 → Task 2 pin `hides a completed node without selecting it or touching the list`。
5. 任务重开、删除之后隐藏记录悬空；定位一个被隐藏的任务没反应 → Task 2 pins `keeps only done tasks that still exist`、`unhides a reopened task`、`reveals a hidden task on request`。

---

### Task 1: 归档与废弃移出工作台 + 「归档」入口

**Files:**
- Modify: `src/web/workspace/filter-tasks.ts`（`applyTaskFilter`）、`src/web/components/FilterBar.tsx:120-127`（复选框文案）、`src/web/workspace/types.ts:3`（`WORKSPACE_VIEWS`）、`src/web/components/WorkspaceNav.tsx:4-8`（`WORKSPACE_NAV_ITEMS`）、`src/web/workspace/keyboard.ts:16-20`（`VIEW_KEYS`）、`src/web/App.tsx`（`renderView` 875 / 910，焦点恢复 847）、`src/web/styles.css`（`.archive-*`）
- Create: `src/web/components/ArchivePanel.tsx`
- Test: `tests/filter-tasks.test.ts`、`tests/archive-view.test.tsx`（新建）、`tests/workspace-shell.test.tsx`、`tests/workspace-state.test.ts`；迁移 `tests/default-show-completed-pins.test.tsx` 及全量跑出来受影响的既有 pin

**Interfaces:**
- Consumes: `Task`、`WorkspaceSnapshot`（`src/shared/model.ts`）；`Workbench['submitCommand']`（`src/web/useWorkbench.ts`）；`applyTaskFilter`（`src/web/workspace/filter-tasks.ts`）；`parseWorkspaceUrl` / `serializeWorkspaceUrl`（`src/web/workspace/url-state.ts`）。
- Produces：
  - `applyTaskFilter(snapshot, query, now)`：`lifecycle` 为 `archived` 或 `discarded` 的任务一律不返回（不受搜索和任何筛选影响）；`!filter.includeCompleted` 只排除 `lifecycle === 'done'`。
  - `WORKSPACE_VIEWS = ['workspace', 'gantt', 'history', 'archive'] as const`；`WORKSPACE_NAV_ITEMS` 追加 `{ id: 'archive', label: '归档' }`；`VIEW_KEYS` 追加 `'4': 'archive'`。`url-state.ts` 的 `validView` 走 `WORKSPACE_VIEWS`，`?view=archive` 自动可用。
  - `ArchivePanelProps { snapshot: WorkspaceSnapshot; submitCommand: Workbench['submitCommand']; submitting?: boolean }`。`ArchivePanel` 渲染 `<section className="archive-panel" aria-label="归档内容">`，里面两个 `<section className="archive-group" aria-label="已归档">` / `aria-label="已废弃"`，标题带数量；每行 `<li className="archive-row" data-archive-task-id={task.id}>`：标题、`updatedAt` 的 `<time>`、按钮「恢复」（`aria-label="恢复：<标题>"`，`disabled={submitting}`），点击调用 `submitCommand([{ type: 'task.restore', taskId }], '恢复任务')`。组内按 `updatedAt` 降序、再按 id 排；空的组显示「暂无」。
  - App：`renderView()` 新增 `case 'archive'` 渲染 `<ArchivePanel snapshot={workbench.snapshot} submitCommand={workbench.submitCommand} submitting={workbench.submitting} />`；「无结果」守卫和焦点恢复对 `history` 与 `archive` 一视同仁（都跳过守卫、都只聚焦视图标题）。

- [ ] **Step 1: 写失败的 pin**

`tests/filter-tasks.test.ts` 新增：

1. `never returns archived or discarded tasks, whatever the filter says`——同一份快照（含 active、done、archived、discarded 四个任务），分别用默认筛选、`includeCompleted: false`、匹配归档任务标题的搜索、目标筛选，返回的 id 都不含归档和废弃任务。
2. `hides done tasks only when includeCompleted is false`——默认返回 done 任务；`includeCompleted: false` 时不返回。

`tests/archive-view.test.tsx`（新建，jsdom；App 级用 `vi.mock('../src/web/api')` 的 `getSnapshot` / `executeCommand`，照 `tests/default-show-completed-pins.test.tsx` 的写法）：

3. `lists archived and discarded tasks in two groups with 恢复 on every row`——点主导航「归档」→ `role=region`「归档内容」里两个分组各列出对应任务，每行有 `恢复：<标题>` 按钮。
4. `restores a task through task.restore`——点「恢复：归档任务」→ `executeCommand` 收到 `operations: [{ type: 'task.restore', taskId }]`。
5. `shows both groups with a count and an empty hint when nothing is archived`——没有归档、废弃任务时两个分组标题仍在，各显示「暂无」。
6. `stays listed while a search matches nothing`——在归档视图里输入一个匹配不到任何任务的搜索词，归档、废弃任务仍全部列出。
7. `opens from the nav, the 4 key and ?view=archive`——（`tests/workspace-shell.test.tsx` / `tests/workspace-state.test.ts`）导航有四项且第四项是「归档」；`parseWorkspaceUrl('/?view=archive').view === 'archive'` 且序列化往返不丢；按 `4` 得到 `{ type: 'switch-view', view: 'archive' }`。
8. `shows the archive view even when no task passes the filter`——所有未归档任务都被搜索过滤掉时，归档视图仍显示（不出「无结果」）。
9. `promotes unfinished children of an archived parent to top-level rows and nodes`——上级归档、未完成子任务：子任务的清单行不带 `is-nested`，依赖图里有它的 target，上级没有。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/filter-tasks.test.ts tests/archive-view.test.tsx tests/workspace-shell.test.tsx tests/workspace-state.test.ts`。预期：新增 pin 失败；`tests/filter-tasks.test.ts` 里既有的 `默认保留完成、废弃和归档任务…` 也失败（它断言的是旧行为）。

- [ ] **Step 3: 实现**

按 Interfaces 改 `applyTaskFilter`（`isClosedLifecycle` 在该文件不再使用时删掉 import）、FilterBar 文案改为「隐藏已完成」、新建 `ArchivePanel.tsx`、接线 `types.ts` / `WorkspaceNav.tsx` / `keyboard.ts` / `App.tsx`，在 `styles.css` 里加 `.archive-panel`、`.archive-group`、`.archive-row` 的基本样式（参照 `.history-panel` 的间距和字号）。

- [ ] **Step 4: 迁移既有 pin**

`tests/filter-tasks.test.ts` 的 `默认保留完成、废弃和归档任务…` 改为新行为（归档、废弃永不返回；已完成默认保留、勾选才隐藏）。`tests/default-show-completed-pins.test.tsx`：复选框名字改为「隐藏已完成」；归档、废弃的行和节点在默认、`?completed=0`、勾选三种状态下都不存在；已完成的断言保持原强度。然后跑全量 `npx vitest run`，把因「归档、废弃仍显示」而失败的既有 pin（如 `tests/lifecycle-projections.test.tsx`、`tests/concise-list.test.tsx`、`tests/gantt-workspace.test.tsx`、`tests/task-map-workspace.test.tsx`、`tests/workspace-view.test.tsx`、`tests/task-lifecycle-ui.test.tsx`、`tests/history-view.test.tsx`、`tests/scene-restoration.test.tsx`）按新行为迁移，逐个记进报告。

- [ ] **Step 5: 确认 GREEN**

`npx vitest run` 全绿；`npm run typecheck` 通过。

---

### Task 2: 依赖图隐藏已完成节点

**Files:**
- Create: `src/web/view-models/graph-hidden.ts`、`src/web/components/board/use-graph-hidden.ts`
- Modify: `src/web/components/board/dependency-graph-storage.ts`（隐藏状态存取）、`src/web/view-models/dependency-graph.ts:599`（`buildDependencyGraph` 第三个参数）、`src/web/components/board/DependencyGraph.tsx`（props、工具条、提示条、grips 层、`stateClass`）、`src/web/views/WorkspaceView.tsx:124-130, 227-240`（接线与定位）、`src/web/styles.css`
- Test: `tests/graph-hidden.test.ts`（新建）、`tests/dependency-graph.test.ts`、`tests/graph-hide-completed.test.tsx`（新建）

**Interfaces:**
- Consumes: `Task`（`src/shared/model.ts`）；`buildDependencyGraph`（`src/web/view-models/dependency-graph.ts`）；`loadGraphPositions` 同文件的 localStorage 兜底写法；`tests/workspace-view.test.tsx` 的 `renderWorkspaceView` 夹具。
- Produces（`src/web/view-models/graph-hidden.ts`，纯函数）：
  - `export interface GraphHiddenState { hiddenTaskIds: string[]; hideCompleted: boolean }`
  - `export interface ResolvedGraphHidden { explicit: Set<string>; derived: Set<string>; effective: Set<string>; pruned: GraphHiddenState }`
  - `resolveGraphHidden(tasks, state): ResolvedGraphHidden`——`explicit` = 记录里仍存在且 `lifecycle === 'done'` 的 id；`derived` = `explicit` 任务的已完成后代里，到它为止的祖先链全部已完成的那部分（不含 `explicit` 自身）；`effective` = `explicit ∪ derived ∪ (hideCompleted ? 全部 done : ∅)`；`pruned` = `{ hiddenTaskIds: explicit 排序后的数组, hideCompleted }`。
  - `hideTask(state, tasks, taskId): GraphHiddenState`——`taskId` 存在且 done 才加入；去掉它所有后代在记录里的 id；`hideCompleted` 不变。
  - `unhideTask(state, tasks, taskId): GraphHiddenState`——`taskId` 在记录里就去掉它；不在就去掉离它最近的、在记录里的上级；`hideCompleted` 不变。
- Produces（`dependency-graph-storage.ts`）：
  - `export const GRAPH_HIDDEN_STORAGE_KEY = 'local-workbench.graph.hidden'`
  - `loadGraphHidden(storage?: Storage | null): GraphHiddenState`——localStorage；存的是 `{ version: 1, hiddenTaskIds, hideCompleted }`；读不到、损坏、类型不对都退化为 `{ hiddenTaskIds: [], hideCompleted: false }`。
  - `saveGraphHidden(state, storage?: Storage | null): void`
- Produces（`src/web/components/board/use-graph-hidden.ts`）：
  - `export interface GraphHiddenController { explicit: ReadonlySet<string>; derived: ReadonlySet<string>; excluded: ReadonlySet<string>; dimmed: ReadonlySet<string>; hideCompleted: boolean; showHidden: boolean; hiddenCount: number; hiddenKind(taskId: string): 'individual' | 'completed' | null; hide(taskId: string): void; unhide(taskId: string): void; setHideCompleted(next: boolean): void; setShowHidden(next: boolean): void }`
  - `useGraphHidden(tasks: readonly Task[]): GraphHiddenController`——状态初值来自 `loadGraphHidden()`，每次变化 `saveGraphHidden`；`pruned` 与当前状态不同（记录被清）时用 effect 把状态换成 `pruned`。`showHidden` 是 `useState(false)`，不持久化。`excluded` = `showHidden` 关时为 `effective`；开时为 `effective − (explicit ∪ derived)`。`dimmed` = `showHidden` 开时 `explicit ∪ derived`，否则空集。`hiddenCount` = `explicit.size`。`hiddenKind` 只在该任务当前不画（`excluded` 里有）时返回：`explicit`/`derived` → `'individual'`，否则 `hideCompleted` 且 done → `'completed'`，否则 `null`。`unhide(taskId)`：`'individual'` → `unhideTask`；`'completed'` → `setHideCompleted(false)`；`null` → 不动。
- Produces（`buildDependencyGraph(snapshot, visibleTaskIds?, graphHiddenTaskIds?)`）：第三个参数里的任务不进 `nodes`、`groups`、`edges`、`taskIds`，也不算进 `hiddenRelationTaskCount`（它们不是被筛选隐藏的）。
- Produces（`DependencyGraphProps` 新增可选 `hidden?: { dimmedTaskIds: ReadonlySet<string>; explicitlyHiddenTaskIds: ReadonlySet<string>; hideCompleted: boolean; showHidden: boolean; hiddenCount: number; selectedHidden: 'individual' | 'completed' | null; onHideTask(taskId: string): void; onUnhideTask(taskId: string): void; onHideCompletedChange(next: boolean): void; onShowHiddenChange(next: boolean): void }`）。不传时没有隐藏相关界面。
- Produces（`WorkspaceView`）：`const graphHidden = useGraphHidden(snapshot.tasks)`；`buildDependencyGraph(snapshot, baseTaskIds, graphHidden.excluded)`；`revealRequest` 变化且 `graphHidden.hiddenKind(revealRequest.taskId)` 非空时先 `graphHidden.unhide(revealRequest.taskId)`（图重建后 `DependencyGraph` 现有的定位 effect 会自己重试）；把 `hidden` 对象传给 `DependencyGraph`（`dimmedTaskIds: graphHidden.dimmed`、`explicitlyHiddenTaskIds: graphHidden.explicit`），`selectedHidden` = `selectedId ? graphHidden.hiddenKind(selectedId) : null`。

- [ ] **Step 1: 写失败的 pin**

`tests/graph-hidden.test.ts`（纯函数，用 `makeTask`）：

1. `keeps only done tasks that still exist`——记录里有 done 任务、active 任务、已不存在的 id：`explicit` 只含 done 任务，`pruned.hiddenTaskIds` 等于它（排序后）。
2. `derives the done descendants that sit inside a hidden box`——P(done) ← C(done) ← G(done)，P ← U(active) ← D(done)：隐藏 P 时 `derived` = {C, G}，U、D 不在 `derived` 也不在 `effective`。
3. `master switch adds every done task without changing the records`——`hideCompleted: true` 时 `effective` 含全部 done 任务；`pruned.hiddenTaskIds` 与原记录相同。
4. `hideTask drops the records of its descendants`——C 已在记录里，`hideTask(P)` → 记录只剩 P。
5. `unhideTask removes the nearest hidden ancestor when the task has no record`——记录里有 P，`unhideTask(C)`（C 的上级是 P）→ 记录为空；`hideCompleted` 不变。
6. `persists and degrades safely`——`saveGraphHidden` 后 `loadGraphHidden` 读回相同状态；localStorage 里是损坏的 JSON 时返回默认空状态。

`tests/dependency-graph.test.ts` 新增：

7. `leaves graph-hidden tasks out of nodes, groups and edges`——A、B 之间有依赖，B 在第三个参数里：模型里没有 B，A–B 的边也没有。
8. `does not count graph-hidden endpoints as filter-hidden neighbours`——同上，`hiddenRelationTaskCount` 为 0；B 改为被 `visibleTaskIds` 排除时为 1（现有行为不变）。
9. `keeps unfinished children of a graph-hidden done parent as top-level targets`——隐藏 done 上级 P，未完成的子任务 U 仍在 `taskIds` 里，且没有包住它的组。

`tests/graph-hide-completed.test.tsx`（新建，jsdom，用 `renderWorkspaceView`）。种子：`goal`（active）带 `step-done`（done）、`step-open`；`solo-done`（done 顶层）、`solo-open`（active 顶层）；`box-done`（done 顶层）带 `box-step-done`（done）、`box-step-open`（active）。每个用例前清空 localStorage。

10. `offers 隐藏 on completed graph targets only`——`[data-graph-hide="solo-done"]`、`[data-graph-hide="step-done"]` 存在且 `aria-label` 为 `隐藏已完成节点：<标题>`；`solo-open`、`goal` 没有。
11. `hides a completed node without selecting it or touching the list`——点 `[data-graph-hide="solo-done"]` → `[data-graph-target="solo-done"]` 消失；`onSelectTask` 没被调用；`.concise-row[data-task-id="solo-done"]` 还在。
12. `remembers hidden nodes across a reload`——隐藏后卸载、重新渲染，节点仍不画。
13. `master switch hides every completed node and leaves the hidden set untouched`——先单独隐藏 `solo-done`；点「隐藏已完成」→ 所有 done 节点不画，`goal`、`step-open`、`solo-open` 还在；再点一次 → `step-done`、`box-done` 回来，`solo-done` 仍不画，「已隐藏 1」仍在。
14. `已隐藏 N draws the hidden nodes dimmed and 取消隐藏 restores them`——隐藏 `solo-done` 后点「已隐藏 1」→ 节点回来且带 `is-graph-hidden` 类，按钮 `aria-label` 为 `取消隐藏：<标题>`；点它 → 节点不再带 `is-graph-hidden`，「已隐藏」按钮消失。
15. `hides the completed steps inside a hidden box and keeps the unfinished ones`——点 `[data-graph-hide="box-done"]` → `box-done`、`box-step-done` 不画，`box-step-open` 仍画；「已隐藏 1」。
16. `unhides a reopened task`——隐藏 `solo-done` 后用 `lifecycle: 'active'` 的新快照重渲染 → 节点回来；localStorage 里的记录不再含它。
17. `reveals a hidden task on request`——隐藏 `solo-done` 后用 `revealRequest={{ taskId: 'solo-done', nonce: 1 }}` 重渲染 → 节点回来。
18. `shows 所选任务已隐藏 with 取消隐藏 when the selection is hidden`——隐藏 `solo-done` 且 `selectedTaskId="solo-done"` → 出现 `role=status` 的「所选任务已隐藏」；点「取消隐藏」→ 节点回来，提示消失。
19. `turns the master switch off when the selection is hidden by it`——单独隐藏 `solo-done`，打开「隐藏已完成」，选中 `step-done` → 提示出现；点「取消隐藏」→ 「隐藏已完成」的 `aria-pressed` 变回 `false`，`step-done` 回来，`solo-done` 仍不画。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/graph-hidden.test.ts tests/dependency-graph.test.ts tests/graph-hide-completed.test.tsx`。预期：三个文件都失败（模块不存在 / 行为未变）。

- [ ] **Step 3: 实现纯函数、存取和 hook**

按 Interfaces 实现 `graph-hidden.ts`、`loadGraphHidden` / `saveGraphHidden`、`use-graph-hidden.ts`。`npx vitest run tests/graph-hidden.test.ts` 全绿。

- [ ] **Step 4: 接入构图、图组件和样式**

- `buildDependencyGraph` 加第三个参数 `graphHiddenTaskIds?: ReadonlySet<string>`：过滤可见任务时一并排除；`hiddenNeighbors` 的两个分支跳过在 `graphHiddenTaskIds` 里的端点。
- `DependencyGraph`：
  - 工具条在 `.dependency-graph-size` 之后加 `<div className="dependency-graph-hide-controls" role="group" aria-label="隐藏已完成节点">`：按钮「隐藏已完成」（`aria-pressed={hidden.hideCompleted}`）和——仅当 `hidden.hiddenCount > 0` 时——按钮「已隐藏 {hidden.hiddenCount}」（`aria-pressed={hidden.showHidden}`）。
  - 提示条：`hidden.selectedHidden` 非空时，在现有「关联端点被当前筛选隐藏」提示条旁边渲染 `<div className="dependency-graph-hidden" role="status">`，内容「所选任务已隐藏」和按钮「取消隐藏」（调 `onUnhideTask(selectedId)`）。
  - grips 层：每个 `completed` 的 target——不在 `dimmedTaskIds` 里就画「隐」按钮（`data-graph-hide={taskId}`、`aria-label="隐藏已完成节点：<标题>"`）；在 `explicitlyHiddenTaskIds` 里的画「显」按钮（`aria-label="取消隐藏：<标题>"`）；其余在 `dimmedTaskIds` 里的（随上级隐藏）不画。位置在 ⋮ 左边（`gx - hitWorld - 4 / gripScale`，同一 `gy`），命中区 `hitWorld × hitWorld`，用 `.dependency-graph-hide-hit` / `.dependency-graph-hide-visual` 照搬 grip 的两层写法；`role="button"`、`tabIndex={0}`，`onClick`、`onPointerDown`、`onKeyDown`（Enter / 空格）都 `stopPropagation`，不触发选中、追溯、拖动。
  - `stateClass(taskId)` 在 `dimmedTaskIds` 命中时追加 ` is-graph-hidden`。
  - 帮助文字末尾加一句：「已完成的框/节点右上角「隐」把它从图里隐藏（只影响依赖图）；工具条「隐藏已完成」一键隐藏全部已完成节点；「已隐藏 N」临时以灰色显示被单独隐藏的节点。」
- `WorkspaceView` 按 Interfaces 接线。`DependencyGraph` 不传 `hidden` 的既有用法保持不变。
- `styles.css`：`.dependency-graph-hide-controls`（与 `.dependency-graph-size` 同样的 flex 布局）、`.dependency-graph-hide` 的 hit / visual / 文字样式（照 `.dependency-graph-grip*`）、`.dependency-graph-target.is-graph-hidden { opacity: 0.45 }`。

- [ ] **Step 5: 确认 GREEN 且不回归**

`npx vitest run tests/graph-hidden.test.ts tests/dependency-graph.test.ts tests/graph-hide-completed.test.tsx tests/dependency-graph-view.test.tsx tests/dependency-graph-geometry.test.ts tests/graph-size-controls.test.tsx tests/graph-row-independence-pins.test.ts tests/graph-fix-wave-pins.test.tsx tests/graph-fixwave-pins.test.tsx tests/graph-orientation-displacement-pins.test.tsx tests/graph-tidy-layout-pins.test.tsx tests/workspace-view.test.tsx tests/concise-list-collapse.test.tsx tests/default-show-completed-pins.test.tsx` 全绿；`npm run typecheck` 通过。

---

### Task 3: 真实应用旅程、门禁

**Files:**
- E2E: `e2e/archive-view.spec.ts`（新建）、`e2e/graph-hide-completed.spec.ts`（新建）；迁移 `e2e/default-show-completed.spec.ts`、`e2e/task-lifecycle.spec.ts` 等
- Modify: `README.md:51-53`

**Interfaces:**
- Consumes: Task 1、Task 2 的行为；现有 e2e 夹具（`e2e/fixtures.ts` 的 `e2eDatabasePath`、`e2e/reset-database.ts` 的 `resetE2EDatabase`、以及 `e2e/default-show-completed.spec.ts` 里的 `apiCommand` 写法）。

- [ ] **Step 1: 写真实应用旅程**

`e2e/archive-view.spec.ts`（真实 SQLite 一次性库；种子：`keep`（进行中）、`arch`（已归档）带进行中的子任务 `arch-child`、`disc`（已废弃）、`done`（已完成））：

1. `[archive-view] archived and discarded tasks leave list and graph; 归档 restores them`——首页：清单行和图节点里都没有 `arch`、`disc`（搜索 `arch` 的标题也一样没有）；`arch-child` 的清单行可见且没有 `data-parent-task-id`；点主导航「归档」→ 两个分组列出 `arch`、`disc`；点「恢复：<arch 标题>」→ 回工作台 → `arch` 的行和节点出现，`arch-child` 变回嵌套。
2. `[archive-view] the filter checkbox only hides completed tasks`——「更多筛选」里的复选框名字是「隐藏已完成」；勾上 → `done` 的行和节点消失，`keep`、`arch-child` 仍在；`?completed=0` 同样只影响 `done`。

`e2e/graph-hide-completed.spec.ts`（种子：`goal`（进行中）带 `a`（已完成）、`b`（进行中）、`c`（已完成））：

3. `[graph-hide] hiding a completed node removes it from the graph only`——点 `[data-graph-hide="a"]` → 图里没有 `a`；清单行 `a` 还在；没有打开任务检查器；刷新后 `a` 仍不画。
4. `[graph-hide] the master switch hides every completed node and keeps the hidden one`——点「隐藏已完成」→ 图里只剩 `goal` 和 `b`；再点一次 → `c` 回来、`a` 仍不画、「已隐藏 1」在。
5. `[graph-hide] 已隐藏 shows hidden nodes and 取消隐藏 restores them`——点「已隐藏 1」→ `a` 的节点带 `is-graph-hidden`；点 `[data-graph-hide="a"]`（「取消隐藏」）→ 不再带该类，「已隐藏」按钮消失。
6. `[graph-hide] reopening a hidden task brings its node back`——单独隐藏 `a` 后通过 `/api/commands` 提交 `task.reopen a` → 刷新 → `a` 的节点回来。
7. `[graph-hide] hiding a completed parent hides its completed steps but keeps unfinished ones`——种子换成 done 的父框带 done 和 active 两个子任务；隐藏父框 → 父框和 done 子任务不画，active 子任务仍画。
8. 每条旅程存视口截图（不用整页截图），结束后拷进 `.superpowers/mockups/archive-*.png`、`graph-hide-*.png`。

迁移既有旅程：`e2e/default-show-completed.spec.ts`（归档、废弃对照任务在清单和图里始终不出现；复选框改名且只管已完成）、`e2e/task-lifecycle.spec.ts`（废弃、归档后任务不在清单里，不再靠勾选框把行翻出来；恢复走「归档」入口，卡片上的「恢复」若仍可用则保留一条走卡片的断言；「树外已归档子任务」那段对照按新行为改写）。其余引用了主导航、复选框名字或归档行的旅程（`e2e/generic-task-workflow.spec.ts`、`e2e/accessibility.spec.ts`、`e2e/smoke.spec.ts`、`e2e/visual-regression.spec.ts` 等）按实际失败逐个迁移，断言强度不降。

- [ ] **Step 2: 跑真实应用**

先确认 3299 空闲。`WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/archive-view.spec.ts e2e/graph-hide-completed.spec.ts` 全绿，再跑迁移过的 `e2e/default-show-completed.spec.ts`、`e2e/task-lifecycle.spec.ts`。

- [ ] **Step 3: 门禁**

`npm run check` 全绿；`WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿。跑完确认 3299 无监听。

- [ ] **Step 4: 更新 README**

`README.md` 的 `Task lifecycle and permanent deletion` 一节按新行为改写（归档、废弃的任务不在清单、依赖图、甘特图里，从左侧「归档」恢复；更多筛选的「隐藏已完成」只管已完成），并补一段依赖图隐藏已完成节点的说明。

- [ ] **Step 5: 报告**

实现内容、RED / GREEN 证据、迁移的既有 pin 与旅程、门禁输出、截图路径、与设计的出入。是否提交与发布由用户决定。
