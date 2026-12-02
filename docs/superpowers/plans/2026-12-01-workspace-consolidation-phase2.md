# 工作台整合 Phase 2：图＋简洁清单同屏与导航三合一 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把执行清单/看板/任务地图三个 tab 合成一个「任务工作台」：左依赖图＋右简洁清单同屏并列、选中联动；清单极简（状态点·标题·下一行动·截止）＋筛选 chips＋注意力排序；导航收敛为 工作台/甘特/历史；移除旧视图与死代码。

**Architecture:** 纯呈现＋导航重构，不改 domain/command/data。先**增量**搭建（全局工作流筛选→简洁清单→工作台视图，旧视图仍在），再**收敛**导航，最后**移除**旧视图。复用 `buildDependencyGraph`/`traceDependencyGraph`/`DependencyGraph`、`AgendaView.buildRow` 的数据产出、`VirtualTaskList` 虚拟化、`FocusToggle`/`CompareTray`。共享选中经 `WorkspaceContext.selectTask`/`state.selectedTask`。

**Tech Stack:** React 19 + TS + Vite；Vitest + Testing Library（`tests/`）；Playwright（`e2e/`，channel `chrome`，1 worker）。

**Spec:** `docs/superpowers/specs/2026-12-01-workspace-consolidation-design.md`（§5.1/§5.2/§5.3/§5.5/§5.6/§7，已批准；§5.4 生命周期裁决见 Phase 1）

## Global Constraints

- 不改 domain/command/data；不新增命令。纯呈现＋导航。
- 设计 tokens：`--bg #f7f8fa`、`--surface #fff`、`--border #e6e9f0`、`--text #1f2937`、`--text-2 #6b7280`、`--text-3 #9ca3af`、`--accent #4f46e5`、`--ok #22c55e`、`--warn #f59e0b`、`--alert #ef4444`、`--muted #d1d5db`、`--radius 12px`。文本对比度 ≥4.5:1（警示文本用 #b45309 而非 #f59e0b）。
- 可访问性：axe-core 4.14（generic div/span 不挂 aria-label；color-contrast 4.5:1）。保留键盘（j/k/x/Enter/数字切 tab/`/`搜索）、虚拟化（120 任务）、干预/审计信息。
- 数据隔离：测试只用 `data/workbench.e2e.db`（guarded reset）/`data/workbench.acceptance.db`；`data/workbench.db` 永不触碰。浏览器测试用系统 Chrome。
- Git commit 结尾 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；main 直接提交已授权。
- 空字段不显示占位（字段级）；分区级真实 empties 可保留。
- **每个任务结束须 `npm run check`（tsc+unit+build）绿；涉及视图/导航的任务（4/5）还须 `npm run e2e` 绿。** e2e webServer 占用 3210——跑 e2e 前先停验收服务（`TaskStop` + 确认端口空闲，必要时杀 lingering node）。

## Review Focus

1. **图↔清单范围一致**：开启「包含已完成」时两 pane 同时纳入已结束任务；点图节点必有对应行或打开目标详情（无死点击）。
2. **选中联动**：点叶子节点→清单行高亮＋滚动定位；点行→图节点高亮＋追溯；上游绿/下游黄两边同步。
3. **目标节点点击**：清单无对应行时打开目标只读详情＋高亮/过滤其子叶，不报错。
4. **注意力排序＋chips**：需要干预/澄清浮顶；chips 互斥过滤；「只看所选上下游」可叠加，邻域跟随追溯范围。
5. **导航/URL/键盘收敛**：旧 `?view=execution/board/map` 兼容映射到工作台；数字键 1/2/3＝工作台/甘特/历史；创建后定位到工作台图；滚动记忆按新视图键。
6. **移除不丢能力**：聚焦/WIP/比较/甘特/历史/步骤排序/完成闭环仍在；虚拟化/键盘/axe 不降。

## File Structure

- `src/web/workspace/types.ts` — `FilterState.templateId`；`WORKSPACE_VIEWS` 收敛。
- `src/web/workspace/url-state.ts` — workflow 参数；旧 view 映射；默认 workspace。
- `src/web/workspace/filter-tasks.ts` — `applyTaskFilter` 按 templateId 过滤。
- `src/web/workspace/keyboard.ts` — `VIEW_KEYS` 收敛。
- `src/web/components/FilterBar.tsx` — 工作流 select。
- `src/web/components/ConciseRow.tsx`（新建）— 简洁行。
- `src/web/components/VirtualTaskList.tsx` — 增 `rowVariant`。
- `src/web/components/ConciseList.tsx`（新建）— chips＋注意力排序＋WIP＋聚焦/比较。
- `src/web/views/WorkspaceView.tsx`（新建）— 图＋清单联动。
- `src/web/components/WorkspaceNav.tsx` — 3 项。
- `src/web/App.tsx` — renderView/创建定位/滚动/键盘收敛；移除旧视图引用。
- 移除：`src/web/views/AgendaView.tsx`、`BoardView.tsx`、`TaskMapView.tsx`、`src/web/components/ParentRollup.tsx`、`GoalTreeNode.tsx`、`GoalSummary.tsx`、`BoardColumn.tsx`、`BoardCard.tsx`、`board/DependencyGraph` 保留（工作台用）。`board-filters.ts` 移除（工作流筛选移全局）。
- `tests/`、`e2e/` — 系统改写（见各任务）。

---

### Task 1: 全局工作流筛选

**Files:**
- Modify: `src/web/workspace/types.ts`（`FilterState`/`DEFAULT_FILTER_STATE`/`normalizeFilterState`）
- Modify: `src/web/workspace/url-state.ts`（`workflow` 参数）
- Modify: `src/web/workspace/filter-tasks.ts`（`applyTaskFilter`）
- Modify: `src/web/components/FilterBar.tsx`（工作流 select）
- Test: `tests/filter-tasks.test.ts`（或现有筛选测试）、`tests/workspace-shell.test.tsx`

**Interfaces:**
- Produces: `FilterState.templateId: 'all' | WorkflowId`（默认 `'all'`）；`normalizeFilterState` 校验 `templateId`（非法→`'all'`）；URL `workflow=development|simple`（`all` 省略）；`applyTaskFilter` 当 `templateId!=='all'` 时仅留 `task.templateId===templateId`；FilterBar「更多筛选」内增「按工作流」select（全部工作流/开发流程/简单流程）。

- [ ] **Step 1: 写失败测试** — `applyTaskFilter` 带 `filter.templateId='development'` 仅返回 development 任务；`normalizeFilterState({templateId:'bogus'})→'all'`；URL 往返 `workflow=simple`。
- [ ] **Step 2: 运行验证失败** — `npm test -- tests/filter-tasks.test.ts`（或对应文件）Expected: FAIL。
- [ ] **Step 3: 实现** — types 增字段＋默认＋normalize；url-state parse/serialize `workflow`；applyTaskFilter 增 templateId 分支；FilterBar select（`setFilter({templateId})`）。
- [ ] **Step 4: 运行验证通过＋全量** — `npm run check` Expected: 绿（旧视图仍用 board 局部筛选，不受影响）。
- [ ] **Step 5: Commit** — `feat: add global workflow filter`。

---

### Task 2: 简洁清单（ConciseRow ＋ chips ＋ 注意力排序 ＋ WIP）

**Files:**
- Create: `src/web/components/ConciseRow.tsx`
- Modify: `src/web/components/VirtualTaskList.tsx`（`rowVariant?: 'dense' | 'concise'`，默认 dense）
- Create: `src/web/components/ConciseList.tsx`
- Test: `tests/concise-list.test.tsx`（新建）

**Interfaces:**
- Consumes: `ExecutionRowData`（TaskRow）；`AgendaView.buildRow` 的产出逻辑（抽出为共享 `buildExecutionRow(snapshot, selectors, item, now)` 供 AgendaView 与 ConciseList 复用，或 ConciseList 内复用 `getSnapshotPerformanceSelectors`＋`buildAgenda`）；`FocusToggle`；`useWorkspace`（selectTask/toggleCompareTask/setTaskFocused/preferences/state）；`groupRows` 优先级判定（抽出共享）。
- Produces: `ConciseRow({ data, onToggleFocus })` 渲染 `article.concise-row[data-task-id][data-primary-task][tabindex=0]`：状态点（availability 色）＋标题＋下一行动（截断）＋截止（仅有）＋FocusToggle＋比较按钮；行点击/Enter→`selectTask(id,{inspector:true})`；x→比较。`VirtualTaskList` `rowVariant='concise'` 渲染 ConciseRow。`ConciseList({ snapshot, visibleTaskIds, selectedTaskId, onSelectTask, onRegisterTaskNavigation, getNavigationSequence })`：顶部 chips（全部/需要处理/可推进/等待，互斥）＋「只看所选上下游」开关（Task 3 接线）；注意力排序（干预/澄清浮顶，复用 groupRows 判定）；WIP 提醒＋上限输入（localStorage `local-workbench.agenda.wip-limit`）；CompareTray；虚拟化。

- [ ] **Step 1: 写失败测试** — ConciseRow 只含状态点/标题/下一行动/截止（无阶段/证据/目标列）；聚焦★可点；x 加比较；点击行调 selectTask。ConciseList 默认注意力排序（干预任务在可推进前）；chips「需要处理」仅留干预/澄清；WIP 超上限出提醒。
- [ ] **Step 2: 运行验证失败** — `npm test -- tests/concise-list.test.tsx` Expected: FAIL。
- [ ] **Step 3: 实现 ConciseRow ＋ VirtualTaskList.rowVariant** — ConciseRow 复用 FocusToggle/compare；`data-primary-task`；键盘 Enter/x。VirtualTaskList 按 rowVariant 选行组件（行高估计沿用）。
- [ ] **Step 4: 实现 ConciseList** — 抽出共享 buildRow/groupRows（从 AgendaView 提取到 `view-models/execution-row.ts`，AgendaView 改引用，保持其行为不变）；chips 状态；注意力排序；WIP；CompareTray；`onRegisterTaskNavigation`（logicalTaskIds＋revealTask）。
- [ ] **Step 5: 运行验证通过＋全量** — `npm run check` Expected: 绿（AgendaView 行为不变）。
- [ ] **Step 6: Commit** — `feat: add concise task list with chips and attention sort`。

---

### Task 3: 工作台视图（图＋清单同屏联动）

**Files:**
- Create: `src/web/views/WorkspaceView.tsx`
- Modify: `src/web/workspace/types.ts`（`WORKSPACE_VIEWS` 增 `'workspace'`）
- Modify: `src/web/components/WorkspaceNav.tsx`（临时增 workspace 项，旧项仍在）
- Modify: `src/web/App.tsx`（renderView 增 workspace case）
- Test: `tests/workspace-view.test.tsx`（新建）

**Interfaces:**
- Consumes: `buildDependencyGraph(snapshot, visibleTaskIds)`；`DependencyGraph`（props: model/selectedTaskId/onSelectTask/onEditTask/revealRequest/onRevealComplete/onClearFilters）；`traceDependencyGraph(model, selectedId)`；`ConciseList`；`useWorkspace`。
- Produces: `WorkspaceView({ snapshot, visibleTaskIds, selectedTaskId, onSelectTask, onEditTask, onClearFilters, revealRequest, onRevealComplete, onRegisterTaskNavigation, getNavigationSequence })`：左 `.workspace-graph`（DependencyGraph）右 `.workspace-list`（ConciseList）；共享 `selectedTaskId`；点图节点→`onSelectTask`（叶子）或 `onEditTask`（目标/父，清单无行）；清单选中→图追溯高亮；「只看所选上下游」开关过滤清单到 `traceDependencyGraph` 邻域（含自身＋related，跟随图追溯范围）；范围由 `visibleTaskIds` 驱动（含已完成时两 pane 一致）。

- [ ] **Step 1: 写失败测试** — 渲染 WorkspaceView：图节点数＝可见任务；点叶子节点→对应 concise-row 高亮（is-selected）；点行→图节点 is-selected；点目标节点→调 onEditTask；「只看所选上下游」开启后清单仅留邻域；包含已完成时图与清单都含已结束任务。
- [ ] **Step 2: 运行验证失败** — `npm test -- tests/workspace-view.test.tsx` Expected: FAIL。
- [ ] **Step 3: 实现 WorkspaceView** — 布局 grid/flex（左 ~56% 右 ~44%，窄屏堆叠）；graphModel useMemo；选中联动；邻域过滤；目标节点判定（`snapshot.tasks.some(t=>t.parentId===id)`）→onEditTask。
- [ ] **Step 4: 接线导航临时项** — types WORKSPACE_VIEWS 增 workspace；WorkspaceNav 临时增项；App renderView workspace case（传 selectTask/openTask/clearFilters/graphReveal）。
- [ ] **Step 5: 运行验证通过＋全量** — `npm run check` Expected: 绿。
- [ ] **Step 6: Commit** — `feat: add workspace view with graph-list linkage`。

---

### Task 4: 导航三合一＋创建/键盘/滚动收敛

**Files:**
- Modify: `src/web/workspace/types.ts`（`WORKSPACE_VIEWS=['workspace','gantt','history']`；`DEFAULT_WORKSPACE_VIEW_STATE.view='workspace'`）
- Modify: `src/web/workspace/url-state.ts`（`validView` 默认 workspace；旧 execution/board/map→workspace 映射）
- Modify: `src/web/workspace/keyboard.ts`（`VIEW_KEYS={'1':'workspace','2':'gantt','3':'history'}`）
- Modify: `src/web/components/WorkspaceNav.tsx`（3 项：任务工作台/甘特图/修改历史）
- Modify: `src/web/App.tsx`（renderView 仅 workspace/gantt/history；创建定位→workspace 图；移除 boardFilters/boardHideEmpty/executionControlsHost；scroll-memory 键收敛）
- Modify: `src/web/workspace/scroll-memory.ts`（视图键）
- Test: 改写 `tests/workspace-shell.test.tsx`、`tests/url-state.test.ts`、`tests/keyboard*.test.ts`、`tests/guided-create-dialog.test.tsx` 等导航/创建/键盘 pin。

**Interfaces:**
- Consumes: Task 3 WorkspaceView；`saveDependencyGraphScene`（创建定位用 mode:'dependencies'）。
- Produces: 默认视图 workspace；旧 URL view 兼容映射；数字键 1/2/3；创建成功→`view:'workspace'`＋graphReveal 定位根任务；App 不再持有 board 局部状态。

- [ ] **Step 1: 写失败测试** — `parseWorkspaceUrl('?view=board')→view:'workspace'`；`serializeWorkspaceUrl` 默认省略 view；VIEW_KEYS 1/2/3→workspace/gantt/history；nav 仅 3 按钮；创建后 URL view=workspace＋selected=根。
- [ ] **Step 2: 运行验证失败** — 对应测试 Expected: FAIL。
- [ ] **Step 3: 实现收敛** — types/url/keyboard/nav；App renderView 收敛＋创建定位改写（`updateState view:'workspace'`，graphReveal）；移除 board 局部状态/executionControlsHost；scroll-memory 键。
- [ ] **Step 4: 改写导航/创建/键盘测试** — 旧 view pin 改 workspace；创建定位断言改 workspace 图。
- [ ] **Step 5: 运行验证通过＋全量＋e2e** — `npm run check` 绿；停验收服务后 `npm run e2e`（导航/创建/键盘相关 spec 改写后）绿。
- [ ] **Step 6: Commit** — `feat: converge navigation to workspace/gantt/history`。

---

### Task 5: 移除旧视图＋死代码清理＋测试系统改写

**Files:**
- Delete: `src/web/views/AgendaView.tsx`、`BoardView.tsx`、`TaskMapView.tsx`、`src/web/components/ParentRollup.tsx`、`GoalTreeNode.tsx`、`GoalSummary.tsx`、`BoardColumn.tsx`、`BoardCard.tsx`、`src/web/views/board-filters.ts`
- Modify: `src/web/App.tsx`（移除旧 import/case）；`src/web/styles.css`（死 CSS 清理：board-card/parent-rollup/task-map/execution-row 等不再使用者）
- Modify/Delete tests: `tests/agenda-execution`、`board-card-simplification`、`board-stage-layout`、`structure-board-views`、`task-map-workspace`、`execution-scanning`（部分迁到 concise-list/workspace-view）等；e2e `board-layout`、`board-dependency-graph`（图保留→迁工作台）、`execution-layout`、`execution-scanning`、`comparison-keyboard`、`workbench-flow`、`generic-task-workflow`、`task-lifecycle`、`visual-regression`、`accessibility` 等改写。
- 保留：`DependencyGraph`/`dependency-graph.ts`/`CompareTray`/`FocusToggle`/`VirtualTaskList`/`GanttView`/`HistoryPanel`/inspector/*。

**Interfaces:**
- Consumes: Task 4 收敛后的导航。
- Produces: 仓库无旧视图引用；`npm run check`＋`npm run e2e` 全绿；能力（聚焦/WIP/比较/排序/完成/甘特/历史/图）经工作台或检查器仍可达。

- [ ] **Step 1: 写/改失败测试** — 工作台承接原执行/看板/地图的关键断言（干预可见、图追溯、比较、聚焦、虚拟化 120 任务、键盘 j/k/x/Enter）；移除旧视图专属测试或迁写。
- [ ] **Step 2: 运行验证失败** — Expected: FAIL（旧引用仍在/新断言未达）。
- [ ] **Step 3: 移除旧视图＋死代码** — 删文件；App 去引用；styles.css 清死规则（grep 确认无引用）。
- [ ] **Step 4: 系统改写 unit＋e2e** — 旧 view/分组/拖动/地图树 pin 迁到工作台/简洁清单/检查器；图 e2e 迁工作台；视觉基线按需更新。
- [ ] **Step 5: 全量门禁** — `npm run check` 绿；停验收服务后 `npm run e2e` 全绿（116 量级）。
- [ ] **Step 6: Commit** — `refactor: remove legacy views and consolidate tests on workspace`。

---

## Self-Review

**1. Spec coverage：** §5.1 导航（T4）、§5.2 布局/联动/范围一致/只看上下游（T3）、§5.3 简洁清单/chips/排序/WIP/聚焦/比较（T2）、§5.5 去留（拖动移除 T5、目标汇总移除 T5、地图树移除 T5、工作流筛选全局 T1、甘特/历史保留 T4）、§5.6 无命令变更（全程）。步骤排序/完成闭环已在 Phase 1。

**2. Step scan：** 每步单一动作；测试步给断言，代码步给签名/复用源，验证步给命令＋Expected。

**3. Type consistency：** `FilterState.templateId`（T1）→applyTaskFilter/FilterBar/url 一致；`WORKSPACE_VIEWS` 先增 workspace（T3）后收敛（T4）；`ConciseRow`/`VirtualTaskList.rowVariant`/`ConciseList`/`WorkspaceView` 签名跨 T2/T3 一致；共享 `buildExecutionRow`/`groupRows` 抽取（T2）供 AgendaView（T5 删）与 ConciseList。

**4. Review Focus：** 6 条各有 owning task 测试（范围一致/联动 T3、目标点击 T3、排序 chips T2、导航 URL 键盘 T4、移除不丢能力 T5）。

**5. Proportion：** 计划以签名＋断言＋复用源为主；测试改写量大（T4/T5），按 §7 系统迁移而非转写代码。

## Execution Handoff

Phase 2 共 5 任务，**规模大、测试改写重**（T4/T5 触及数十个 unit/e2e）。任务链强耦合（T1→T2→T3→T4→T5）。鉴于长度与 compaction 风险，推荐 **subagent-driven**（每任务新鲜实现＋复审）或 Native＋ledger 严格续接。增量任务（T1-T3）风险低；收敛/移除（T4-T5）是主要风险面。