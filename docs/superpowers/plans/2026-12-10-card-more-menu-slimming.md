# Plan: 卡片 ⋯ 弹层瘦身——去掉概览与下一行动、任务关系与外部引用（2026-12-10）

## Spec authority

User conversation 2026-12-10：用户验收时反馈「任务悬浮卡片里，点那3个点怎么会弹出这么多信息啊，下一行动这些没必要出现啊，步骤里都有覆盖。任务关系与外部引用也没必要啊，关系里有覆盖啊。」→ 范围＝**卡片 ⋯ 展开区里的信息面板全部移除**，只保留操作。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 只做**移除信息面板**：`⋯` 展开区不再渲染 `InspectorOverview`（概览与下一行动：状态行、可用性原因、下一行动、描述、事实表、子项进展、等待事实、阻塞人员、记录时间）与关系块（`InspectorRelations` 只读副本＋`InspectorMoreMenu` 更多任务操作）。
- **保留全部操作**：⋯ 的 CardMenu 分组（最近动态／重置位置／打开完整编辑器／查看完整修改历史／生命周期组）、高级操作按钮组（记录进展／记进展（外部来源）／设置等待／推进阶段）、`LifecycleActions`、以及 ⋯ 后的「最近动态」折叠面板——行为、标签、data 属性、键盘与焦点恢复、一次确认 broker 全部不变。
- 不新增任何 UI（不把被移除的信息挪到别处）；可见的「关系」分区与「步骤」分区保持原样（关系管理：新建子任务／前置／后续／关联、移除关系，仍在关系分区）。
- 不新增命令；不改领域/schema/完成门槛；不触碰自动推进、chip 完成入口与 Esc 作用域、默认显示已完成、agenda/图不变量、chunk 拆分、deflake、openCardMenu mount-wait、卡片 620 定宽、axe/tokens/对比度/空字段不占位/mobile 44px。
- `data/workbench.db` 绝不触碰；验收 demo 库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；Playwright channel 'chrome'。
- RED-first：先在 BASE 上让"⋯ 展开区不含概览/关系面板"的 pin 失败；所有依赖被移除 DOM 的既有 pin **诚实迁移**（改断言到仍然存在的界面或等价的 API 级数据断言，等强或更强），逐条记录，不弱化、不删除行为断言。
- main 直接提交；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；端口协议（3210 由 demo 持有，需 e2e 时申请 → 等 go-ahead → 报 "e2e done"）；门禁 `npm run check` + `npm run e2e` 全绿；实现者不派子代理/fork。

## Task 1: ⋯ 展开区去信息面板

**Files:** `src/web/components/inspector/TaskInspector.tsx`（`task-card-advanced` 块，~:1072-1108）、tests、e2e。

- B1. `moreOpen` 展开区不再渲染 `InspectorOverview` 与关系块（`InspectorRelations`＋`InspectorMoreMenu`）；保留高级操作按钮组、`LifecycleActions`、CardMenu 分组与最近动态面板。
- B2. 不再需要的 import / `relationsSectionOpen` 状态若仅服务于该块则一并清理（保持行为不变：关系分区展开状态仍由 CardSections 维护）。
- B3. 迁移既有 pin（先全量搜索找全）：
  - `e2e/acceptance-unblock-stage-reason.spec.ts:177`（`.inspector-availability-reasons`）→ 改断言卡片「等待与阻塞」分区的阻塞文案；
  - `e2e/workbench-flow.spec.ts:324,410`（`.inspector-child-summary`）、`:452,461`（`.inspector-status-line` 可推进）、`:463`（reasons count 0）、`:546-547`（状态行 进行中/待验收）→ 改断言到仍存在的界面（hero 可用性文案、阶段 chip、等待与阻塞分区）或等价的 API 级数据断言（`getAvailability` / `summarizeTaskProgress`），保持语义检查不丢；
  - `e2e/card-crosswire-pins.spec.ts:218`、`e2e/inspector-layout.spec.ts:822,834`、`tests/task-inspector.test.tsx:967,978,3078`、`tests/card-crosswire-pins.test.tsx:184`、`tests/task-lifecycle-ui.test.tsx:481`（关系 landmark / 概览相关）→ 核对语义并迁移（⋯ 不再产生第二个关系 landmark；关系分区仍唯一）。
  - 逐条记录"旧断言 → 新断言 → 为何等强或更强"。
- B4. 不得为迁就 pin 而新增界面或把信息搬回别处；若某信息移除后 UI 上不再可见（如子项进展 ready/waiting/blocked 明细），在报告中列明。

**Pins（RED on BASE）:** ⋯ 展开后不出现「概览与下一行动」标题、`.inspector-overview`、`.inspector-status-line`、`.inspector-availability-reasons`、`.inspector-child-summary`、第二个「任务关系与外部引用」landmark、「更多任务操作」；操作按钮组、最近动态面板、关系分区仍可用；全部既有行为 pin 迁移后保持绿。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) ⋯ 展开态（只有操作＋最近动态入口，无信息面板），(b) 关系分区仍完整可用（含新建/移除关系），(c) 步骤分区与等待与阻塞分区未受影响。**截图先拷进 `.superpowers/mockups/` 再删工作区**（流程教训）。

**Report:** `<workspace>/task-1-report.md`。Return: status + commits + one-line test summary + concerns.
