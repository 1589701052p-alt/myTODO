# 工作台整合 Phase 1：详情与行动重组 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把任务检查器默认态重组为干净只读详情，写操作收进独立快速行动（新增推进阶段/确认完成）与 ⋯ 菜单（生命周期/关系），并把步骤排序迁入目标详情——为 Phase 2 工作台整合夯实详情基础。

**Architecture:** 纯呈现层重组，不改 domain/command/data。沿用现有 `TaskInspector` dock/dialog、`QuickActions` 表单模式、`SectionEditor`（已含 criteria/checklist 勾选）。新增 `WorkspaceAction` 'stage'/'complete'；默认态只读化；目标节点详情承载有序子任务＋上移/下移（迁移 `ParentRollup.moveStep`）。现有五个 tab 不动。

**Tech Stack:** React 19 + TypeScript + Vite；Vitest + Testing Library（`tests/`）；Playwright（`e2e/`，channel `chrome`，1 worker）。

**Spec:** `docs/superpowers/specs/2026-12-01-workspace-consolidation-design.md`（§5.4/§5.5/§9，已批准）

## Global Constraints

- 不改 domain/command/data 层；不新增命令。推进阶段沿用 `task.stage.change`、完成沿用 `task.complete`、排序沿用 `task.move`（经 `buildSequenceReorderOperations`）、关系移除沿用 `dependency.remove`。
- 设计 tokens：`--bg #f7f8fa`、`--surface #fff`、`--border #e6e9f0`、`--text #1f2937`、`--text-2 #6b7280`、`--text-3 #9ca3af`、`--accent #4f46e5`、`--ok #22c55e`、`--warn #f59e0b`、`--info #3b82f6`、`--alert #ef4444`、`--muted #d1d5db`、`--radius 12px`。
- 可访问性：axe-core 4.14（`aria-prohibited-attr`：generic div/span 不挂 aria-label；`color-contrast` 4.5:1）。
- 反目标：详情默认态必须保留干预/审计信息（等待对象/阻塞人员/可用性原因/审计轨迹）；不得丢失完成闭环。
- 数据隔离：测试只用 `data/workbench.e2e.db`（guarded reset）与 `data/workbench.acceptance.db`；`data/workbench.db` 永不读/seed/reset/复制/删除。浏览器测试用系统 Chrome（channel `chrome`），不下载浏览器。
- Git commit 结尾 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；main 直接提交已授权。
- 空字段不显示占位（沿用 premium-minimal 规则）。

## Review Focus

1. **确认完成 + 必需条件未满足 + 空 override**：必须报错阻止，不得静默 `task.complete`（Task 1 测试）。
2. **推进阶段到更高阶段且任务 blocked**：必须经 `confirmBlockedException('推进', blocked)` 闸门（Task 1 测试）。
3. **推进阶段到 acceptance 阶段**：不得完成任务（`requiresOwnerCompletion`）；完成只能由确认完成触发（Task 1 测试）。
4. **只读重组后干预/审计仍可见**：等待对象/阻塞人员/可用性原因/审计轨迹在默认态保留（Task 2 测试）。
5. **目标排序边界/submitting**：首项上移、末项下移禁用；submitting 时禁用；不产生非法 `task.move`（Task 3 测试）。

## File Structure

- `src/web/workspace/types.ts` — `WORKSPACE_ACTIONS` 增 'stage'/'complete'。
- `src/web/components/inspector/QuickActions.tsx` — 新增 `StageForm`/`CompleteForm`，`actionHeadings` 增项。
- `src/web/components/inspector/TaskInspector.tsx` — quickActions 增 stage/complete；默认态只读重组；⋯ 菜单。
- `src/web/components/inspector/InspectorProgress.tsx` — 拆出只读进展（证据/清单/条件进度），移除内联完成面板与一键勾选。
- `src/web/components/inspector/InspectorRelations.tsx` — 增只读模式（隐藏新建/移除）。
- `src/web/components/inspector/InspectorMoreMenu.tsx`（新建）— ⋯ 菜单：生命周期＋新建相关任务＋管理关系。
- `src/web/components/inspector/GoalChildren.tsx`（新建）— 目标详情有序子任务＋上移/下移＋待完成提示。
- `tests/task-inspector.test.tsx`、`tests/inspector-operations.test.tsx` — 改写/新增。

---

### Task 1: 推进阶段 + 确认完成 快速行动

**Files:**
- Modify: `src/web/workspace/types.ts:4`（`WORKSPACE_ACTIONS`）
- Modify: `src/web/components/inspector/QuickActions.tsx`（`StageForm`/`CompleteForm`/`actionHeadings`/render）
- Modify: `src/web/components/inspector/TaskInspector.tsx:38-42,259-270`（quickActions 数组与 nav）
- Test: `tests/task-inspector.test.tsx`

**Interfaces:**
- Consumes: `WorkspaceAction`（types）；`buildCompletionOperation(taskId: string, needsOverride: boolean, overrideReason: string): Operation`（inspector-operations）；`confirmBlockedException(action: string, blocked: boolean): boolean`；`getWorkflow(templateId)`/`getStageRank(templateId, stageId)`（shared/workflows）；`Operation` `task.stage.change`（`{ type, taskId, stageId, source: 'human-report', summary }`）。
- Produces: `WorkspaceAction` 含 `'stage' | 'complete'`；`QuickActions` 对 `action==='stage'` 渲染 `StageForm`、`'complete'` 渲染 `CompleteForm`；`TaskInspector` quickActions 含 stage（开放任务恒显）与 complete（`task.stageId==='acceptance' && !isClosedLifecycle(task.lifecycle)` 时显）。

- [ ] **Step 1: 写失败测试 — 推进阶段提交 task.stage.change**

在 `tests/task-inspector.test.tsx` 增：打开检查器→点「推进阶段」→选目标阶段→提交，断言 `executeCommand` 收到 `operations:[{ type:'task.stage.change', taskId, stageId:<所选>, source:'human-report', summary:<含阶段名> }]`。

- [ ] **Step 2: 运行验证失败**

Run: `npm test -- tests/task-inspector.test.tsx -t 推进阶段`
Expected: FAIL（无「推进阶段」按钮 / action 未定义）

- [ ] **Step 3: 实现 StageForm + types + nav**

`types.ts`：`WORKSPACE_ACTIONS = ['progress','evidence','waiting','details','stage','complete'] as const`。
`QuickActions.tsx`：`StageForm`（阶段 select 用 `StageOptions`，提交 `task.stage.change`；若 `getStageRank(templateId, stageId) > getStageRank(templateId, task.stageId)` 先 `confirmBlockedException('推进', blocked)`）；`actionHeadings` 增 `stage:'推进阶段'`；render 增分支。`QuickActionsProps.action` 类型仍 `Exclude<WorkspaceAction,'details'>`。
`TaskInspector.tsx`：quickActions 数组增 `{ action:'stage', label:'推进阶段' }`。

- [ ] **Step 4: 运行验证通过**

Run: `npm test -- tests/task-inspector.test.tsx -t 推进阶段`
Expected: PASS

- [ ] **Step 5: 写失败测试 — 推进阶段 blocked 闸门 + acceptance 不完成**

增两断言：(a) blocked 任务推进到更高阶段时 `confirmBlockedException` 被调用（mock 返回 false 则不提交）；(b) 推进到 acceptance 阶段后任务 lifecycle 不变为 done（`task.stage.change` 不含完成）。

- [ ] **Step 6: 运行验证失败 → 实现 → 通过**

Run: `npm test -- tests/task-inspector.test.tsx -t 推进阶段`
Expected: 先 FAIL（闸门/断言缺失），补齐后 PASS。

- [ ] **Step 7: 写失败测试 — 确认完成 + override 闸门**

增：acceptance 任务点「确认完成」→必需条件未满足时须填覆盖原因；空原因提交→报错且 `executeCommand` 未调用；填原因→提交 `task.complete`（经 `buildCompletionOperation(taskId, true, reason)`）。条件全满足时直接提交 `buildCompletionOperation(taskId, false, '')`。

- [ ] **Step 8: 运行验证失败**

Run: `npm test -- tests/task-inspector.test.tsx -t 确认完成`
Expected: FAIL（无「确认完成」快速行动）

- [ ] **Step 9: 实现 CompleteForm + nav 门控**

`QuickActions.tsx`：`CompleteForm` 迁移 `InspectorProgress` 完成面板逻辑（`needsOverride = task.criteria.some(c=>c.required && !c.satisfied)`；override textarea；`confirmBlockedException('完成', blocked)`；`buildCompletionOperation`）；`actionHeadings` 增 `complete:'确认完成'`；render 增分支。
`TaskInspector.tsx`：quickActions 增 complete，仅当 `task.stageId==='acceptance' && !isClosedLifecycle(task.lifecycle)` 显示（沿用现面板门控）。

- [ ] **Step 10: 运行验证通过 + 全量**

Run: `npm test -- tests/task-inspector.test.tsx`
Expected: PASS（含既有测试；既有完成面板测试此阶段仍绿，Task 2 再迁移）

- [ ] **Step 11: Commit**

```bash
git add src/web/workspace/types.ts src/web/components/inspector/QuickActions.tsx src/web/components/inspector/TaskInspector.tsx tests/task-inspector.test.tsx
git commit -m "feat: add stage-advance and owner-completion quick actions

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 详情默认只读重组 + ⋯ 菜单

**Files:**
- Modify: `src/web/components/inspector/InspectorProgress.tsx`（只读化）
- Modify: `src/web/components/inspector/InspectorRelations.tsx`（增 `readOnly?: boolean`）
- Create: `src/web/components/inspector/InspectorMoreMenu.tsx`
- Modify: `src/web/components/inspector/TaskInspector.tsx:298-331`（默认态重组）
- Test: `tests/task-inspector.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 stage/complete 快速行动；`InspectorOverview`（只读事实，含等待/阻塞/可用性原因）；`InspectorActivity`（审计）；`LifecycleActions`（props: task/submitting/submitCommand/onRequestDelete/onDirtyChange）；`InspectorRelations` 写操作（onCreateRelated/onRemoveRelation）。
- Produces: `InspectorProgress` 默认只读（证据＋清单/条件进度，无 checkbox/完成面板）；`InspectorRelations` `readOnly` 隐藏新建/移除；`InspectorMoreMenu`（⋯）承载 `LifecycleActions`＋新建相关任务＋「管理关系」（展开完整 `InspectorRelations` 含移除）；`TaskInspector` 默认态＝只读事实＋只读进展＋只读关系＋审计，写操作全在快速行动/⋯。

- [ ] **Step 1: 写失败测试 — 默认态只读且干预/审计保留**

改写/增断言：打开检查器默认态——
- 含：可用性状态/原因、下一行动、等待对象、阻塞人员、审计轨迹（InspectorActivity）、关系链接。
- 不含：完成面板「确认完成」按钮（已在快速行动）、执行清单/完成条件 checkbox、生命周期「归档/废弃」按钮、「新建子任务」按钮、关系「移除」按钮。
- 快速行动 nav 含：记录进展/添加证据/设置等待/推进阶段/编辑详情（acceptance 任务另含确认完成）。

- [ ] **Step 2: 运行验证失败**

Run: `npm test -- tests/task-inspector.test.tsx -t 默认态`
Expected: FAIL（默认态仍含内联写操作）

- [ ] **Step 3: InspectorProgress 只读化**

移除 checklist/criteria `<input type=checkbox>` 与完成面板；保留最近外部证据（只读）＋清单/条件**进度文本**（如「执行清单 2/3」「完成条件 1/2 必需已满足」，空则不显示）。移除 `buildChecklistToggleOperation`/`buildCriterionToggleOperation`/`buildCompletionOperation` 引用与 `overrideReason` 状态。`onDirtyChange` 不再需要（默认只读）——保留 props 兼容或移除（建造者定，调用方 TaskInspector 同步）。

- [ ] **Step 4: InspectorRelations 只读模式 + InspectorMoreMenu**

`InspectorRelations` 增 `readOnly?: boolean`：true 时隐藏「新建相关任务」按钮组与每行「移除」。
新建 `InspectorMoreMenu`：一个 ⋯  disclosure/menu，内含 `LifecycleActions`（原样）＋「新建相关任务」按钮组（child/predecessor/successor/related，调 `onCreateRelated`）＋「管理关系」（展开完整 `InspectorRelations` 含移除，调 `onRemoveRelation`）。aria 标签合规（menu 用 button/disclosure，不给 generic div 挂 aria-label）。

- [ ] **Step 5: TaskInspector 默认态重组**

默认态（`!activeAction`）渲染：`InspectorOverview`（只读事实）＋只读 `InspectorProgress`＋`InspectorRelations readOnly`＋`InspectorActivity`＋`InspectorMoreMenu`（承载生命周期/关系写）。快速行动 nav 不变（Task 1）。移除默认态内联的 `LifecycleActions`/完整 `InspectorRelations` 写操作（移入 ⋯）。`InspectorProgress` 的 `onDirtyChange` 调用同步调整。

- [ ] **Step 6: 运行验证通过**

Run: `npm test -- tests/task-inspector.test.tsx -t 默认态`
Expected: PASS

- [ ] **Step 7: 写失败测试 — ⋯ 菜单写操作可达 + dirty 守卫**

增：⋯ 菜单内「归档/废弃/新建子任务/移除关系」可达并提交对应命令；废弃原因 dirty 时关闭检查器触发 confirm（沿用 `registerSelectionGuard`）；生命周期按钮焦点恢复沿用。

- [ ] **Step 8: 运行验证失败 → 实现 → 通过 + 全量**

Run: `npm test -- tests/task-inspector.test.tsx`
Expected: 先 FAIL（⋯ 断言），补齐后全量 PASS。改写既有 pin 旧默认态的测试（完成面板/勾选/生命周期/关系位置）。

- [ ] **Step 9: Commit**

```bash
git add src/web/components/inspector/InspectorProgress.tsx src/web/components/inspector/InspectorRelations.tsx src/web/components/inspector/InspectorMoreMenu.tsx src/web/components/inspector/TaskInspector.tsx tests/task-inspector.test.tsx
git commit -m "feat: recompose inspector default into read-only detail with more-menu writes

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 目标详情步骤排序

**Files:**
- Create: `src/web/components/inspector/GoalChildren.tsx`
- Modify: `src/web/components/inspector/TaskInspector.tsx`（目标节点默认态挂 GoalChildren）
- Test: `tests/task-inspector.test.tsx`（或新建 `tests/goal-children.test.tsx`）

**Interfaces:**
- Consumes: `buildSequenceReorderOperations(snapshot: WorkspaceSnapshot, parentId: string, orderedChildIds: string[]): Operation[]`（`components/create/create-operations`）；`summarizeTaskProgress`；`isClosedLifecycle`；`formatTaskTitle`；`onSelectTask`/`onEditTask`。
- Produces: `GoalChildren`（props: task/snapshot/submitCommand/submitting/onSelectTask）——有序子任务列表（按 `order` 排序）＋每项上移/下移（`moveStep` 迁移自 `ParentRollup`）＋「所有步骤已完成，待确认完成」提示（`awaitingAcceptance` 逻辑迁移）。`TaskInspector` 当 `task` 有子任务时默认态渲染 `GoalChildren`。

- [ ] **Step 1: 写失败测试 — 目标详情有序子任务 + 排序提交**

增：打开目标节点检查器→默认态含有序子任务列表（按 order）＋上移/下移；点某项「下移」→`executeCommand` 收到 `buildSequenceReorderOperations(snapshot, parentId, <交换后顺序>)`，reason「调整步骤顺序」。

- [ ] **Step 2: 运行验证失败**

Run: `npm test -- tests/task-inspector.test.tsx -t 步骤排序`
Expected: FAIL（目标详情无排序 UI）

- [ ] **Step 3: 实现 GoalChildren + 挂载**

新建 `GoalChildren`：迁移 `ParentRollup` 的 `children`（按 order 排序）、`moveStep(index, direction)`（边界/submitting 守卫＋`buildSequenceReorderOperations`）、`awaitingAcceptance`（叶子全 done 且父未关闭）提示。子任务名可点（`onSelectTask`）。`TaskInspector` 默认态当 `snapshot.tasks.some(t=>t.parentId===task.id)` 时渲染 `GoalChildren`（置于只读事实后）。

- [ ] **Step 4: 运行验证通过**

Run: `npm test -- tests/task-inspector.test.tsx -t 步骤排序`
Expected: PASS

- [ ] **Step 5: 写失败测试 — 边界/submitting 守卫 + 待完成提示**

增：首项「上移」disabled、末项「下移」disabled；submitting 时全部 disabled；叶子全 done 时显示「所有步骤已完成，待确认完成」。

- [ ] **Step 6: 运行验证失败 → 实现 → 通过 + 全量**

Run: `npm test -- tests/task-inspector.test.tsx`
Expected: 先 FAIL，补齐后全量 PASS。

- [ ] **Step 7: Commit**

```bash
git add src/web/components/inspector/GoalChildren.tsx src/web/components/inspector/TaskInspector.tsx tests/task-inspector.test.tsx
git commit -m "feat: rehome step reordering into goal detail

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review

**1. Spec coverage：** §5.4 只读详情（Task 2）、快速行动 stage/complete（Task 1）、⋯ 菜单生命周期/关系（Task 2）、目标排序（Task 3）、干预/审计保留（Task 2 Review Focus 4）。§5.5 的「推进阶段迁入详情」「完成闭环」「排序保留」覆盖。全局工作流筛选与看板局部筛选移除属 Phase 2（工作台整合），不在本计划。

**2. Step scan：** 每步单一动作；测试步给断言，代码步给签名/迁移源，验证步给命令+Expected。

**3. Type consistency：** `WorkspaceAction` 'stage'/'complete'（Task 1）→ `QuickActions`/`TaskInspector` 一致；`buildCompletionOperation`/`buildSequenceReorderOperations` 签名取自现有调用；`InspectorRelations.readOnly`（Task 2）→ `InspectorMoreMenu` 管理关系用完整模式。

**4. Review Focus：** 5 条各有 owning task 测试（override 闸门/blocked 闸门/acceptance 不完成/干预审计保留/排序边界）。

**5. Proportion：** 计划以签名+断言+迁移源为主，不转写代码体；与 spec §5.4/§5.5 相称。

## Execution Handoff

Plan 1 共 3 任务，接口耦合中等（Task 1→2 共享 TaskInspector/QuickActions；Task 3 独立）。Phase 2（工作台整合）将在 Plan 1 落地后另写。推荐 **Native**（沿用用户既定方式）：任务少、迁移源明确，ledger 保证可恢复；末尾一次独立复审。