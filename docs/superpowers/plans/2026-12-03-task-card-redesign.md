# 任务悬浮卡片 redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把右侧窄缝任务检查器换成悬浮卡片：任务本身当英雄区、4 真实状态、下一步派生自步骤、展开即编辑、⋯ 只留生命周期＋关系、再点/Esc/点空白关闭并取消高亮；全应用 scrub 黑话（证据→进展、删需要澄清/强制下一步）。

**Architecture:** 纯呈现＋view-model。不改 domain/command/data。复用现有 inspector 子组件（InspectorProgress/GoalChildren/InspectorRelations/InspectorActivity/LifecycleActions/QuickActions/SectionEditor）装进卡片折叠区；新增派生下一步 view-model；WorkspaceContext/DependencyGraph 增加选中 toggle-off。

**Tech Stack:** React 19 + TS + Vite；Vitest + Testing Library（tests/）；Playwright（e2e/，channel chrome，1 worker）。

**Spec:** `docs/superpowers/specs/2026-12-03-task-card-redesign-design.md`（已批准）；视觉源 `.superpowers/mockups/task-card.html`。

## Global Constraints

- 不改 domain/command/data；不新增命令。纯呈现＋view-model。
- 设计 tokens 不变；文本对比 ≥4.5:1（警示文本 #b45309）；axe 4.14（generic div/span 不挂 aria-label；44px 触控）。
- 保留键盘（j/k/x/Enter/1-3//）、虚拟化（120）、聚焦★/比较/WIP/审计/干预信息、阶段推进+阻塞确认、完成覆盖、步骤排序、甘特/历史。
- 数据隔离：测试只用 data/workbench.e2e.db（guarded）/workbench.acceptance.db；data/workbench.db 永不触碰。系统 Chrome。
- 门禁：每任务 `npm run check` 绿；涉及视图/交互的任务（2/3/4）还须 `npm run e2e` 绿。跑 e2e 前停验收服务（TaskStop + 确认 3210 空闲，必要时杀 lingering node）。
- Git commit 结尾 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；main 直接提交已授权。
- 移动端 ≤800px 卡片为全屏 sheet（保留现 dialog/焦点陷阱/scroll-lock 行为）。

## Review Focus

1. **选中生命周期**：再点同一图节点→取消选中＋关卡片＋清高亮；Esc/点空白同样；点不同节点/行→切换卡片内容。脏表单关闭仍要确认。
2. **状态语义**：只有 4 状态；阻塞=任务前置（硬、有边）、等待=人（软、跟进、无边）、阻塞优先；未来=日期提示、缺下一步=灰色可选提示，均非状态；无"需要澄清"。
3. **下一步派生**：目标→第一个未完成子步骤（自动、可点跳转）；叶子→可选手动、空着灰提示不警告。
4. **展开即编辑**：进展分区内联记进展（note+可选链接+提交）、等待分区内联设/解等待、步骤↑↓排序；提交走现有命令、脏_guard 保留。
5. **⋯ 门控**：只露当前合法生命周期动作（done 先重开才能归档/废弃；archived/discarded 用恢复；discarded 先恢复才能完成）；永久删除二次确认；管理关系面板可增删依赖。
6. **不丢能力/不降测试**：旧 inspector DOM/label 的 unit+e2e pin 迁到卡片，不删覆盖；虚拟/键盘/axe/视觉基线不降。

## File Structure

- `src/web/view-models/execution-row.ts` — 派生下一步＋4 状态＋去 needsClarification/需要澄清；`ExecutionRowData` 改 `missingNextAction`＋`nextActionLabel`＋`nextIsAuto`。
- `src/web/view-models/next-action.ts`（新建）— `deriveNextAction(snapshot, task)`。
- `src/web/components/ConciseRow.tsx`／`ConciseList.tsx` — 用派生下一步；chips/排序去 clarification。
- `src/web/components/inspector/TaskInspector.tsx` — 重构为悬浮卡片（英雄区＋主操作＋⋯＋折叠区）。
- `src/web/components/inspector/CardSections.tsx`（新建）— 折叠区容器＋内联 composer（进展/等待）＋步骤排序＋历史。
- `src/web/components/inspector/CardMenu.tsx`（新建）— ⋯（管理关系/完整编辑器＋门控生命周期）。
- `src/web/components/inspector/InspectorProgress.tsx`／`InspectorRelations.tsx`／`LifecycleActions.tsx` — 复用/微调（内联化、门控）。
- `src/web/workspace/WorkspaceContext.tsx`／`src/web/components/board/DependencyGraph.tsx`／`src/web/App.tsx` — 选中 toggle-off＋关闭清高亮＋卡片布局挂载。
- `src/web/styles.css` — 卡片悬浮/折叠/ composer 样式；删 dock 窄缝样式。
- `tests/`、`e2e/` — 迁移（见各任务）。

---

### Task 1: 派生下一步＋4 状态＋去黑话（view-model＋清单）

**Files:**
- Create: `src/web/view-models/next-action.ts`
- Modify: `src/web/view-models/execution-row.ts`、`src/web/components/ConciseRow.tsx`、`src/web/components/ConciseList.tsx`
- Test: `tests/concise-list.test.tsx`、`tests/execution-row*.test.ts`（或新建 `tests/next-action.test.ts`）

**Interfaces:**
- Produces: `deriveNextAction(snapshot, task): { label: string; auto: boolean; stepId: string | null }`——有子步骤→按序第一个 `lifecycle!=='done'` 子任务标题（auto=true, stepId=该子 id）；叶子→`task.nextAction.trim()`（auto=false, stepId=null；空→label=''）。
- Produces: `ExecutionRowData` 去掉 `needsClarification`，增 `missingNextAction: boolean`（仅叶子且 nextAction 空）、`nextActionLabel: string`、`nextIsAuto: boolean`；`statusLabel` 仅 4 状态（ready→可推进/waiting→等待中/blocked→阻塞/inactive→已结束），未来作日期提示不进 statusLabel。
- Consumes: `getAvailability`、`isClosedLifecycle`、`classifyExecutionRow`（attention band/chip 分类）及 `ConciseList` 内的 `matchesChip`；清单顺序由 `nestExecutionRows` 按 `task.order` + id 的手动顺序决定（`compareTasksByOrder`），attention 只作 band/chip 筛选，不再排序。

- [ ] **Step 1: 写失败测试** — deriveNextAction：目标返回第一个未完成子步骤(auto=true)；全完成→label=''；叶子返回手动 nextAction(auto=false)；叶子空→label=''。buildExecutionRow：done+空 nextAction→statusLabel 已结束、missingNextAction=false；叶子空→missingNextAction=true 但 statusLabel 仍按 availability（非需要澄清）；chips「需要处理」不含仅缺下一步的任务。
- [ ] **Step 2: 运行验证失败** — `npm test -- tests/next-action.test.ts tests/concise-list.test.tsx` Expected: FAIL。
- [ ] **Step 3: 实现** — next-action.ts；execution-row 去 needsClarification/需要澄清、改字段；`classifyExecutionRow`/`matchesChip` 去 clarification（需要处理=intervention/blocked/waiting-overdue），顺序改为 `task.order` 手动排序、不再有 attention sort；ConciseRow 用 nextActionLabel＋missingNextAction 灰提示（不橙、不警告）。
- [ ] **Step 4: 运行验证通过＋全量** — `npm run check` Expected: 绿。
- [ ] **Step 5: Commit** — `feat: derive next action from steps and reduce status to four real states`。

---

### Task 2: 悬浮卡片壳＋英雄区＋选中 toggle-off＋折叠区（只读内容）

**Files:**
- Modify: `src/web/components/inspector/TaskInspector.tsx`、`src/web/workspace/WorkspaceContext.tsx`、`src/web/components/board/DependencyGraph.tsx`、`src/web/App.tsx`、`src/web/styles.css`
- Create: `src/web/components/inspector/CardSections.tsx`
- Test: `tests/task-inspector.test.tsx`、`tests/workspace-view.test.tsx`、`e2e/inspector-layout.spec.ts`

**Interfaces:**
- Consumes: Task 1 派生下一步；现有 InspectorProgress/GoalChildren/InspectorActivity/InspectorOverview。
- Produces: 卡片 `.task-card`（悬浮 overlay，desktop right；≤800px 全屏 sheet 保留 dialog/焦点陷阱/scroll-lock）；英雄区 `.task-card-hero`（status pill 4 状态＋title＋desc 内联 edit＋derived next＋due＋✕）；`.task-card-actions`（一个 contextual primary＋⋯ 占位）；`.task-card-sections` 折叠区（进展与验收/等待与阻塞/步骤/修改历史，默认收起带摘要徽标，展开显示现有只读内容）。
- Produces: 选中 toggle-off——App graph onSelectTask：`id===state.selectedTask ? selectTask(null) : selectTask(id,{inspector:false})`；关闭卡片（✕/Esc/点空白）→ `selectTask(null)` 清高亮（脏表单仍 confirm）。

- [ ] **Step 1: 写失败测试** — 渲染卡片：英雄区含 status pill/标题/描述/派生下一步/截止；折叠区默认收起（aria-expanded=false）；点图节点 A 再点 A→selectedTask=null＋卡片关闭；Esc/点空白→关闭＋清高亮；点不同节点→切换内容；≤800px role=dialog。
- [ ] **Step 2: 运行验证失败** — 对应测试 Expected: FAIL。
- [ ] **Step 3: 实现** — TaskInspector 重构卡片壳＋英雄区＋CardSections 折叠（复用只读子组件）；WorkspaceContext/App/DependencyGraph toggle-off＋关闭清高亮；styles 卡片悬浮/折叠；删 dock 窄缝布局（App 不再给 inspector 留列）。
- [ ] **Step 4: 运行验证通过＋全量＋e2e** — `npm run check`＋停验收后 `npm run e2e`（inspector-layout 迁移后）绿。
- [ ] **Step 5: Commit** — `feat: floating task card with hero, collapsed sections and selection toggle-off`。

---

### Task 3: 展开即编辑＋⋯ 门控生命周期＋管理关系＋scrub 黑话

**Files:**
- Modify: `src/web/components/inspector/CardSections.tsx`、`TaskInspector.tsx`、`InspectorProgress.tsx`、`InspectorRelations.tsx`、`LifecycleActions.tsx`、`QuickActions.tsx`
- Create: `src/web/components/inspector/CardMenu.tsx`
- Test: `tests/task-inspector.test.tsx`、`tests/inspector-relations.test.tsx`、`e2e/workbench-flow.spec.ts`、`e2e/task-lifecycle.spec.ts`

**Interfaces:**
- Consumes: 现有命令 task.progress/evidence(→记进展)/waiting/stage.change/complete/archive/restore/reopen/discard/dependency.remove/create、task.move。
- Produces: 进展分区内联 composer（textarea note＋可选链接＋提交进展→现有 progress/evidence 命令）；等待分区内联（person＋follow-up＋保存等待/解除等待→waiting 命令）；步骤↑↓（task.move，复用 GoalChildren）；⋯ CardMenu＝{管理关系, 打开完整编辑器}＋门控生命周期组（canArchive/canRestore/canReopen/canDiscard 同 LifecycleActions；永久删除二次确认）；管理关系→InspectorRelations 可编辑面板（增删依赖）。
- Produces: scrub——quickActions nav 删除（progress/evidence/waiting 按钮）；标签 证据→进展/进展记录、添加证据→记进展；无需要澄清/强制下一步 nag。

- [ ] **Step 1: 写失败测试** — 展开进展分区→内联 composer 存在，填 note+链接提交→命令 payload 正确；展开等待→设/解等待提交；步骤↑↓→task.move；⋯ 按 lifecycle 只露合法动作（done→重开 primary＋永久删除；active→完成/归档/废弃/永久删除；archived→恢复/废弃/永久删除）；管理关系面板增删依赖；无"添加证据/需要澄清"文案。
- [ ] **Step 2: 运行验证失败** — Expected: FAIL。
- [ ] **Step 3: 实现** — CardSections 内联 composer；CardMenu 门控；InspectorRelations 可编辑面板；scrub 标签；删 quickActions nav。
- [ ] **Step 4: 运行验证通过＋全量＋e2e** — `npm run check`＋`npm run e2e`（workbench-flow/task-lifecycle 迁移后）绿。
- [ ] **Step 5: Commit** — `feat: inline editing, gated lifecycle menu and relation management in task card`。

---

### Task 4: e2e/unit 系统迁移＋全量门禁＋视觉基线

**Files:**
- Modify/Delete: `tests/task-inspector.test.tsx`、`tests/inspector-relations.test.tsx`、`tests/workspace-view.test.tsx`、`e2e/inspector-layout.spec.ts`、`e2e/accessibility.spec.ts`、`e2e/visual-regression.spec.ts`、`e2e/comparison-keyboard.spec.ts`、`e2e/generic-task-workflow.spec.ts` 等旧 inspector DOM/label pin
- Modify: `src/web/styles.css`（死 dock CSS 清理）

**Interfaces:**
- Consumes: Task 2/3 卡片 DOM/label。
- Produces: 仓库无旧 inspector dock/quickActions/需要澄清 引用；能力（记进展/等待/阶段/完成/生命周期/关系/步骤/键盘/axe/虚拟）经卡片仍可达且有 pin；`npm run check`＋`npm run e2e` 全绿；视觉基线按需更新（卡片为新表面）。

- [ ] **Step 1: 写/改失败测试** — 旧 inspector pin 迁卡片（英雄区/折叠/内联/⋯/toggle）；删仅旧 dock 专属断言；保留能力断言。
- [ ] **Step 2: 运行验证失败** — Expected: FAIL。
- [ ] **Step 3: 迁移＋清死 CSS** — grep 确认无旧引用；styles 清 dock 死规则。
- [ ] **Step 4: 全量门禁** — `npm run check`＋停验收后 `npm run e2e` 全绿；视觉基线更新（卡片表面）。
- [ ] **Step 5: Commit** — `refactor: migrate inspector tests to floating task card and clean dead dock css`。

---

## Self-Review

**1. Spec coverage：** 决策 1 悬浮/toggle（T2）、2 英雄区（T2）、3 四状态（T1）、4 派生下一步（T1）、5 折叠内联（T2 壳/T3 编辑）、6 ⋯ 门控（T3）、7 关系提示+管理（T2 提示/T3 面板）、8 scrub（T1/T3）、9 保留能力（各任务+T4）。
**2. Step scan：** 每步单一动作；测试步给断言、代码步给签名/复用源、验证步给命令+Expected。
**3. Type consistency：** deriveNextAction/ExecutionRowData 新字段跨 T1→T2/T3 一致；CardSections/CardMenu 签名 T2→T3 一致；toggle-off 经 selectTask(null) 复用现有 API。
**4. Review Focus：** 6 条各有 owning task 测试。
**5. Proportion：** 以签名＋断言＋复用源为主；测试迁移量大（T4）按系统迁移。

## Execution Handoff

4 任务强耦合（T1→T2→T3→T4）。推荐 **subagent-driven**（每任务新鲜实现＋复审），与 Phase 2 同模式；T2/T3 触及交互与命令复用、T4 测试迁移重，是主要风险面。