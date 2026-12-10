# Plan: 逐条操作撤销 + Ctrl+Y 重做（2026-12-10）

## Spec authority

User conversation 2026-12-10：用户反馈「你这撤销的粒度也太大了，一次只能打包撤销好几个操作吗。另外要有 ctrl + Z 和 ctrl + Y 的配合」，并在选项中拍板：
1. **支持逐条操作撤销**（一次提交里的多条操作可以逐条撤销；引用完整性不满足时如实拒绝；撤销条仍默认撤整次提交，但会列明包含哪几条）。
2. **重做只要 Ctrl+Y**（不加 Ctrl+Shift+Z 别名）。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 不新增命令类型：扩展既有 `changeset.undo`，增加**可选** `operationIndex?: number`（schema `.strict()` 需同步）；其余命令、领域模型、完成门槛、`changeset.undo` 的"唯一操作／所有者专属"规则不变。
- 变更集以 JSON 存储 → 新增归属字段**无需数据库迁移**；**旧变更集**（无归属字段）按操作撤销时如实拒绝（"该变更记录过旧，无法按操作撤销；请整条撤销"），整条撤销照常可用。
- 归属语义：服务端为每条 `EntityChange` 记录"触碰过它的操作下标集合"；`task.complete` 触发的自动推进及其系统留痕归属于该 `task.complete` 操作。
- 逐条撤销规则：只选择"归属集合恰好等于该下标"的变更；若该操作触碰的任一实体同时被同批其他操作触碰 → 如实拒绝（"该操作与其他操作修改了同一实体，无法单独撤销"）；对选中子集复用既有 revision 冲突检查与 `assertReferencesRemainValid`（会产生孤儿引用时如实拒绝）。
- 撤销条（卡片）行为不变：仍撤整次提交；当本次提交含多条操作时追加安静后缀「含 N 条操作」（提示历史里有更细粒度）。修改历史里对"多操作且有归属"的变更集展开逐条操作，每条给「撤销此操作」。
- 重做：Ctrl+Y（仅此一个快捷键，不加 Ctrl+Shift+Z）；**输入框/文本域/select/contenteditable 内不拦截**（保留原生文本重做）；重做＝对"最近一次撤销所产生的变更集"再执行一次 `changeset.undo`；冲突如实提示。
- 客户端槽位规则：普通命令成功 → `undoTarget=新变更集, redoTarget=null`；任何成功的撤销（含历史逐条）→ `undoTarget=null, redoTarget=该撤销产生的变更集 id`；重做成功 → `undoTarget=该重做产生的变更集 id, redoTarget=null`（Z↔Y 交替）。
- 可发现性：撤销成功后提示改为「已撤销 · 重做 (Ctrl+Y)」（约 10s 自动消失，错误提示保留至确认）；修改历史提示行改为「Ctrl+Z 撤销上一步 · Ctrl+Y 重做」。
- 不回归：撤销条挂载作用域（只在产生它的那张卡片上）、`task`-null 不显示、提示清理、焦点保持、axe、chip 完成入口与 Esc 作用域与「完成任务」文案、父任务自动推进、默认显示已完成、瘦身后的 ⋯、agenda/图不变量、chunk 拆分、deflake 等待、openCardMenu mount-wait、卡片 620、tokens/对比度/空字段不占位/mobile 44px。
- `data/workbench.db` 绝不触碰；验收 demo 库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；Playwright channel 'chrome'。
- RED-first：每个新行为先在 BASE pin 到失败；既有 pin 只诚实迁移，不弱化。
- main 直接提交；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；端口协议（3210 由 demo 持有，需 e2e 时申请 → 等 go-ahead → 报 "e2e done"）；门禁 `npm run check` + `npm run e2e` 全绿；实现者不派子代理/fork。**证据截图先拷进 `.superpowers/mockups/` 再删工作区。**

## Task 1: 服务端按操作归属 + 逐条撤销

**Files:** `src/shared/commands.ts`（`EntityChange.operationIndexes?: number[]`、`changeset.undo.operationIndex?`、`ChangeSet.undoOperationIndex?`）、`src/server/command-service.ts`（执行循环记录归属；撤销分支支持子集）、`src/server/undo.ts`（`buildUndoPlan` 泛化到变更子集，冲突与引用完整性检查复用）、tests。

- B1. 执行循环按操作下标记录归属：`recordTask`/`recordDependency`/`recordProgress` 把当前操作下标并入该实体变更的 `operationIndexes`（同一实体被多操作触碰时集合含多个下标，`before` 取首次、`after` 取最终，语义不变）；自动推进副作用归属于触发它的操作。
- B2. `changeset.undo` 带 `operationIndex` 时：校验下标范围；收集该下标触碰的变更；若其中任一变更的归属集合含其他下标 → 拒绝；否则对选中子集生成逆变更（沿用既有 revision 冲突检查与 `assertReferencesRemainValid`），产生新变更集 `undoOf=原 id`、`undoOperationIndex=下标`。
- B3. 无归属字段的旧变更集：带 `operationIndex` 时如实拒绝；整条撤销不变。
- B4. 整条撤销路径逐字不变（唯一操作、所有者专属、冲突文案）。

**Pins（RED on BASE）:** 多操作提交后每条变更带正确归属；单操作触碰的实体可单独撤销且结果与"只做那条操作前"一致；共享实体拒绝；孤儿引用拒绝（如先撤 `task.create` 而留着引用它的 `dependency.add`）；下标越界拒绝；旧变更集拒绝；`task.complete`＋自动推进作为一条操作整体撤销；整条撤销与既有 pin 全绿。

## Task 2: 客户端逐条撤销入口 + Ctrl+Y 重做

**Files:** `src/web/useWorkbench.ts`（`undoTarget`/`redoTarget` 槽位、`undoLast`/`redoLast`、成功/冲突提示）、`src/web/App.tsx`（Ctrl+Y 全局捕获＋`isEditedTarget` 守卫、提示行）、`src/web/components/HistoryPanel.tsx`（逐条操作列表与「撤销此操作」、提示行文案）、`src/web/components/inspector/TaskInspector.tsx`（「含 N 条操作」后缀、撤销成功后的重做提示）、tests、e2e。

- B1. 历史：多操作且有归属的变更集展开逐条操作（用既有操作标签），每条「撤销此操作」→ 提交 `changeset.undo { changeSetId, operationIndex }`；已撤销的变更集/已逐条撤销过的操作不再给按钮；冲突如实显示。
- B2. 撤销条：整次提交不变；`operations.length > 1` 时追加「含 N 条操作」。
- B3. Ctrl+Y：全局捕获，**可编辑控件内不拦截**；对 `redoTarget` 提交 `changeset.undo`（唯一操作）；槽位按 Global Constraints 规则流转；成功后提示「已重做」；冲突如实提示且保留 `redoTarget`。
- B4. 可发现性文案：撤销成功提示「已撤销 · 重做 (Ctrl+Y)」（约 10s）；历史提示行「Ctrl+Z 撤销上一步 · Ctrl+Y 重做」。
- B5. 撤销条挂载作用域、`task`-null 守卫、提示清理、焦点保持等既有行为逐字不变。

**Pins（RED on BASE）:** 历史逐条撤销成功/冲突/共享实体拒绝；撤销条「含 N 条操作」后缀；Ctrl+Y 在 body/按钮上触发重做、在 input/textarea/select/contenteditable 内不触发；Z→Y→Z 槽位流转（Y 之后 Z 能撤掉重做）；重做冲突保留目标；提示文案；既有撤销/完成/自动推进/默认显示/⋯ 瘦身 pin 全绿。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) 历史里多操作变更集展开逐条、(b) 逐条撤销一条后的状态、(c) 撤销条「含 N 条操作」与撤销后的「重做 (Ctrl+Y)」提示、(d) Ctrl+Y 重做后状态；截图同时拷进 `.superpowers/mockups/`。

**Report:** `<workspace>/task-2-report.md`（Task 1 另出 `task-1-report.md`）。Return: status + commits + one-line test summary + concerns。
