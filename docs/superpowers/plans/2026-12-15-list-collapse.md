# 右侧清单分级折叠 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 右侧任务清单里，每个有下级的行可以收起 / 展开自己的整棵下级；收起状态存在浏览器本地，下次打开还在；首次默认全部展开。

**Architecture:** 纯客户端改动。折叠是纯函数：`nestExecutionRows` 的结果（先序、带 `nestedUnder`）再过一道 `foldExecutionRows`，按「显示出来的上级里有没有被收起」决定每行去留，并给留下的行标上 `hasChildren / collapsed / hiddenCount`。记忆走现有偏好（`local-workbench.workspace-preferences.v1`）新增的 `collapsedTaskIds`。定位被藏住的任务时，先展开它的各级上级再滚动。

**Tech Stack:** React 19 + TypeScript + Vite（`src/web`）；Vitest + Testing Library（`tests/`，jsdom）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-15-list-collapse-design.md`

**执行方式：** 用户 2026-12-15 已说「就按 A 做」——本会话内联执行，不派子代理。

## Global Constraints

- 不改服务端、命令、schema；不改排序、拖动微调、聚焦与 WIP、chips、只看所选上下游、关系列表、依赖图。
- 收起状态只认「显示出来的上级」：上级被筛选掉时，该行是顶层行，不受收起影响。
- 偏好 `version` 仍是 1；旧数据没有 `collapsedTaskIds` 时按空处理；存取只序列化既定字段。
- **不做移动端专用工作**（用户 2026-12-12：「这个应用不用考虑手机」）：不写 390px 旅程、不加 44px 触控目标组；既有移动端样式不动。新控件在 ≤800px 隐藏，不为它们做 44px 触控目标（既有移动端 pin 要求所有控件 ≥44px）。
- RED-first：先写失败的 pin 再实现。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 门禁 `npm run check` + 全量 `WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## Review Focus

1. 在图里点了被收起藏住的任务 → 清单必须自动展开上级并定位，不能什么都不发生。→ Task 2 pin `expands hidden ancestors when a reveal asks for a hidden row` + e2e。
2. 收起父任务后再展开，子任务自己之前的收起状态不能被顺手改掉。→ Task 1 pin `keeps a collapsed child's own state` + Task 2 pin。
3. 刷新 / 重新打开后状态还在；旧偏好数据没有这个字段时全部展开。→ Task 1 pin + Task 2 pin + e2e。
4. 上级被筛选掉时，孤零零的子行不能因为「它爸收起了」而消失。→ Task 1 pin `leaves a row whose parent is not displayed untouched`。
5. 任务被删除后，它的收起记录不能一直留在偏好里。→ Task 1 pin `drops collapsed ids of deleted tasks`。

---

### Task 1: 折叠纯函数 + 记忆

**Files:**
- Create: `src/web/view-models/execution-fold.ts`
- Modify: `src/web/workspace/types.ts:41-45`（`WorkspacePreferences`）、`src/web/workspace/preferences.ts`、`src/web/workspace/WorkspaceContext.tsx`（两个动作 + 删除时清理）
- Test: `tests/execution-fold.test.ts`（新建）、`tests/workspace-preferences.test.ts`（新增）、`tests/task-deletion-workspace.test.tsx`（新增一条）

**Interfaces:**
- Consumes: `ExecutionRowData`（`src/web/view-models/execution-row.ts`；`nestedUnder` 是显示出来的上级 id，顶层为 `null`/`undefined`）、`nestExecutionRows` 的先序输出。
- Produces:
  - `export interface FoldedRow extends ExecutionRowData { hasChildren: boolean; collapsed: boolean; hiddenCount: number }`
  - `export function foldExecutionRows(rows: readonly ExecutionRowData[], collapsedTaskIds: readonly string[]): FoldedRow[]`——返回所有「显示出来的上级都没有被收起」的行，顺序不变；`hasChildren` = 清单里有行的 `nestedUnder` 指向它；`collapsed` = 它在 `collapsedTaskIds` 里且 `hasChildren`；`hiddenCount` = 它当前藏住的行数（未收起时为 0）。
  - `export function hiddenAncestors(rows: readonly ExecutionRowData[], collapsedTaskIds: readonly string[], taskId: string): string[] | null`——该行不在清单里返回 `null`；否则返回当前把它藏住的各级上级 id（由近到远），没有则 `[]`。
  - `WorkspacePreferences.collapsedTaskIds: string[]`；`createDefaultPreferences()` 为 `[]`。
  - `export function setTaskCollapsed(preferences: WorkspacePreferences, taskId: string, collapsed: boolean): WorkspacePreferences`；`export function setCollapsedTaskIds(preferences: WorkspacePreferences, taskIds: readonly string[]): WorkspacePreferences`。
  - `loadPreferences` / `savePreferences` / `withSavedFilters` 都带上 `collapsedTaskIds`（去重、去空白、丢弃非字符串，与 `focusTaskIds` 同一套清洗）。
  - `WorkspaceContextValue` 新增 `setTaskCollapsed: (taskId: string, collapsed: boolean) => boolean`、`setCollapsedTaskIds: (taskIds: readonly string[]) => boolean`（走 `commitPreferences`，保存失败时沿用现有 `preferenceError`）；`removeDeletedTasksFromWorkspace` 同时清掉被删任务的 `collapsedTaskIds`。

- [x] **Step 1: 写失败的 pin**

`tests/execution-fold.test.ts`（用 `makeTask` + `buildExecutionRows` + `nestExecutionRows` 造三级树：`goal` → `sub` → `step-1`，`goal` → `step-2`；`visibleTaskIds` 传全部 id）：

1. `keeps every row and marks parents when nothing is collapsed`——`foldExecutionRows(rows, [])` 的 id 顺序与 `rows` 相同；`goal`、`sub` 的 `hasChildren` 为 `true`、`collapsed` 为 `false`、`hiddenCount` 为 `0`；`step-1` 的 `hasChildren` 为 `false`。
2. `hides the whole subtree of a collapsed parent and counts it`——收起 `goal`：只剩 `['goal']`；`goal.collapsed` 为 `true`，`hiddenCount` 为 `3`。
3. `keeps a collapsed child's own state`——只收起 `sub`：ids 为 `['goal', 'sub', 'step-2']`；`sub.collapsed` 为 `true`、`hiddenCount` 为 `1`；`goal.collapsed` 为 `false`。
4. `leaves a row whose parent is not displayed untouched`——清单里只有 `step-1`（`visibleTaskIds` 不含 `goal`、`sub`）：收起 `goal` 后 `step-1` 仍在，且 `hasChildren` 为 `false`。
5. `ignores ids that are not displayed parents`——收起 `step-1`：所有行都还在。
6. `hiddenAncestors lists every displayed ancestor that hides the row`——收起 `goal` 时 `hiddenAncestors(rows, ['goal'], 'step-1')` 为 `['goal']`（`sub` 没收起就不算）；`goal`、`sub` 都收起时为 `['sub', 'goal']`（由近到远）；对可见的 `goal` 返回 `[]`；对不在清单里的 id 返回 `null`。

`tests/workspace-preferences.test.ts` 新增：

1. `remembers collapsed parents across a simulated browser restart`——`setTaskCollapsed` 收起两个再展开一个，`savePreferences` → `loadPreferences` 后 `collapsedTaskIds` 与预期一致。
2. `treats stored preferences without collapsed ids as all expanded`——只有 `version / focusTaskIds / savedFilters` 的旧数据 → `collapsedTaskIds` 为 `[]`。
3. `sanitizes malformed collapsed ids`——`[' a ', 'a', '', 42, 'b']` → `['a', 'b']`。
4. `keeps collapsed ids through saved-filter edits`——`renameSavedFilter` / `updateSavedFilter` / `deleteSavedFilter` 之后 `collapsedTaskIds` 不变。
5. `setCollapsedTaskIds replaces the whole set`——传 `['x', 'x', ' y ']` 得 `['x', 'y']`，传 `[]` 清空。

`tests/task-deletion-workspace.test.tsx` 新增：`drops collapsed ids of deleted tasks`——种子里带 `collapsedTaskIds: ['root', 'child', 'survivor']`，删除 `root`、`child` 后 `readWorkspacePreferences().collapsedTaskIds` 为 `['survivor']`。

- [x] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/execution-fold.test.ts tests/workspace-preferences.test.ts tests/task-deletion-workspace.test.tsx`。预期：新增 pin 全部失败（模块不存在 / 字段缺失）。

- [x] **Step 3: 实现**

按 Interfaces 实现 `execution-fold.ts`、偏好与 context 动作。祖先链沿 `nestedUnder` 向上走，用 `seen` 集合防环。`npx vitest run tests/execution-fold.test.ts tests/workspace-preferences.test.ts tests/task-deletion-workspace.test.tsx tests/workspace-state.test.ts tests/workspace-view.test.tsx tests/concise-list.test.tsx tests/concise-list-reorder.test.tsx` 全绿；`npm run typecheck` 通过。

---

### Task 2: 清单界面、定位时自动展开、真实应用旅程、门禁

**Files:**
- Modify: `src/web/components/ConciseList.tsx`、`src/web/components/VirtualTaskList.tsx`、`src/web/components/ConciseRow.tsx`、`src/web/workspace/task-navigation.ts`、`src/web/App.tsx`（`focusRegisteredTask` 的门槛）、`src/web/views/WorkspaceView.tsx`（`revealListRow` 的门槛）、`src/web/styles.css`、`README.md`
- Test: `tests/concise-list-collapse.test.tsx`（新建）
- E2E: `e2e/list-collapse.spec.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `foldExecutionRows`、`hiddenAncestors`、`setTaskCollapsed`、`setCollapsedTaskIds`。
- Produces:
  - `ConciseList`：`displayRows = foldExecutionRows(nestExecutionRows(...), preferences.collapsedTaskIds)`；`logicalTaskIds` 与 `siblingIdsByParent` 都基于 `displayRows`（只看可见行）。
  - 注册给上层的导航多一个方法：`LogicalTaskNavigation.expandTask?: (taskId: string) => boolean`——任务不在清单里返回 `false`；在但被藏住时展开它的各级上级（写进偏好）并返回 `true`；本来可见返回 `true`。
  - `revealTask(taskId)`：行不在可见列表时先 `expandTask`，再等新行渲染出来（最多 3 次 `afterVirtualMount()`，用 ref 读最新的 `logicalTaskIds`），然后照旧滚动、找行。
  - `App.focusRegisteredTask` 与 `WorkspaceView.revealListRow` 的门槛改成：`taskIds` 里有就直接走；没有则 `expandTask?.(taskId) === true` 才走，否则放弃。`revealListRow` 在点击当下就同步展开（不等两帧）：任务卡片打开会把焦点移进卡片，导航序号随之变化，延后展开会被取消。
  - 新任务：`ConciseList` 记住上一份快照的任务 id；出现新 id 且它被收起的上级藏住时，展开这些上级（覆盖卡片「添加步骤」这类没有定位路径的创建）。
  - `VirtualTaskList` 新增 `onToggleCollapse?: (taskId: string, collapsed: boolean) => void`，并把 `hasChildren / collapsed / hiddenCount` 传给 `ConciseRow`。
  - `ConciseRow` 新增 props `hasChildren?: boolean`、`collapsed?: boolean`、`hiddenCount?: number`、`onToggleCollapse?`；有下级时在状态点左侧渲染 `<button className="concise-row-fold" aria-expanded={!collapsed} aria-label={`${collapsed ? '展开' : '收起'}下级：${data.title}`}>`（▸ / ▾）；没有下级的行渲染 `<span className="concise-row-fold is-empty" aria-hidden="true">` 占位。收起时箭头旁显示数字 `<span className="concise-fold-count">`，按钮的 `aria-label` 与 `title` 写全「已收起 N 项」——宽药丸会把标题挤成一个字。
  - 筛选行右端新增 `<div className="concise-fold-actions" role="group" aria-label="清单折叠">`，内含「全部折叠」（把快照里所有有子任务的任务 id 设为收起）与「全部展开」（清空）两个按钮。
  - CSS：`.concise-row-fold`（至少 20×20 的小按钮，透明底，收起时随数字变宽）、`.concise-row-fold.is-empty`（同宽占位）、`.concise-fold-count`（箭头旁的数字）、`.concise-fold-actions`（`margin-left: auto`）。≤800px 时 `.concise-row-fold` 与 `.concise-fold-actions` 隐藏，`ConciseList` 用 `useMediaQuery('(max-width: 800px)')` 在该宽度下不应用收起状态（没有控件就不能藏行）。

- [x] **Step 1: 写失败的 pin**

`tests/concise-list-collapse.test.tsx`（jsdom，照 `tests/concise-list.test.tsx` 的写法渲染 `WorkspaceProvider > ConciseList`，三级树 `goal → sub → step-1`、`goal → step-2`）：

1. `expands everything by default`——`rowIds` 是完整先序；`goal`、`sub` 各有 `aria-expanded="true"` 的折叠按钮，`step-1`、`step-2` 没有。
2. `collapses a parent's whole subtree and shows the hidden count`——点 `goal` 的折叠按钮 → `rowIds` 为 `['goal']`，按钮 `aria-expanded="false"`，该行文本含「已收起 3 项」；再点 → 全部回来。
3. `keeps each level's own state`——先收 `sub`，再收 `goal`，再展开 `goal` → `sub` 仍是收起的（`rowIds` 为 `['goal', 'sub', 'step-2']`）。
4. `remembers the collapsed state across a remount`——收 `goal` → `localStorage` 的偏好里 `collapsedTaskIds` 为 `['goal']` → `unmount` 后重新渲染 → `rowIds` 为 `['goal']`。
5. `collapses and expands every parent with the two buttons`——点「全部折叠」→ 只剩顶层行；点「全部展开」→ 全部行；`localStorage` 里 `collapsedTaskIds` 为 `[]`。
6. `shows a newly added parent expanded`——`rerender` 一个带下级的新任务 → 它可见且折叠按钮是展开的。
7. `expands hidden ancestors when a reveal asks for a hidden row`——用 `onRegisterTaskNavigation` 拿到导航；收 `goal` → `navigation.taskIds` 不含 `step-1`；`navigation.expandTask('step-1')` 返回 `true` → `rowIds` 含 `step-1`；`navigation.expandTask('missing')` 返回 `false`。
8. `does not open the task when the fold button is clicked`——`onSelectTask` 未被调用。
9. `expands the collapsed parents of a newly created task`——收 `goal` 后 `rerender` 一份多了 `new-step`（`sub` 的子任务）的快照 → 六行都在，`collapsedTaskIds` 为 `[]`。
10. `shows every row at phone widths, where the fold controls are hidden`——偏好里已收起 `goal`，`matchMedia('(max-width: 800px)')` 为真时渲染 → 所有行都在，`collapsedTaskIds` 仍是 `['goal']`。

- [x] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/concise-list-collapse.test.tsx`。预期：8 条全红。

- [x] **Step 3: 实现界面**

按 Interfaces 实现。`npx vitest run tests/concise-list-collapse.test.tsx tests/concise-list.test.tsx tests/concise-list-reorder.test.tsx tests/workspace-view.test.tsx tests/workspace-shell.test.tsx tests/agenda-application-intent.test.tsx tests/task-deletion-workspace.test.tsx tests/gantt-workspace.test.tsx` 全绿；`npm run typecheck` 通过。

- [x] **Step 4: README**

`README.md` 描述清单的那一条补一句：父任务行可以收起 / 展开下级，状态会被记住，首次全部展开。

- [x] **Step 5: 写真实应用旅程**

`e2e/list-collapse.spec.ts`（真实 SQLite 一次性库；种子：`goal` → `sub` → `step-1`，`goal` → `step-2`）：

1. `collapses a goal, remembers it across a reload and expands it again`——打开工作台，四个行都在；点 `goal` 的折叠按钮 → 只剩 `goal` 一行且显示「已收起 3 项」；`page.reload()` → 仍是收起；再点 → 四行回来。
2. `reveals a hidden step when its node is clicked in the graph`——收 `goal`；在依赖图点 `step-1` 的节点 → 清单里 `step-1` 出现且为选中行；刷新后 `goal` 是展开的（展开被记住）。
3. `collapses and expands everything`——「全部折叠」→ 只剩顶层行；「全部展开」→ 四行；刷新后仍是展开。
4. `expands a collapsed goal when a step is added to it from the card`——收 `goal`；点 `goal` 行打开卡片 → 步骤区「添加步骤」填「新步骤」回车 → 清单变回六行、含「新步骤」，`collapsedTaskIds` 为 `[]`。
5. 每条旅程存一张清单区域截图。

- [x] **Step 6: 跑真实应用**

`WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/list-collapse.spec.ts` 全绿（先确认 3299 空闲）。截图拷进 `.superpowers/mockups/list-collapse-*.png`。

- [x] **Step 7: 门禁**

`npm run check` 全绿；`WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿。跑完确认 3299 无监听。

- [ ] **Step 8: 报告**

实现内容、RED / GREEN 证据、门禁输出、截图路径、与设计的出入。是否提交与发布由用户决定。
