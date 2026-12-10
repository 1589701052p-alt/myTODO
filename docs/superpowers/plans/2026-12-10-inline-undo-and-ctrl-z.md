# Plan: 即时内联撤销 + Ctrl/Cmd+Z 撤销上一步（2026-12-10）

## Spec authority

User conversation 2026-12-10：用户提出「既然有修改历史，那为什么没有回退操作呢？至少有一个回退上一步的操作啊。否则，点了推进到待验收，就回不去了…要考虑到用户的误操作啊」，并在形状选择中答 **「需要即时内联撤销，最好也做一个 ctrl + Z 的快捷键撤销」**，随后补充 **「而且还得让用户知道有这个快捷键的存在」**。

已核实事实：服务端已有 `changeset.undo`（`src/shared/commands.ts:49`；仅本地所有者、必须是唯一操作；`buildUndoPlan` 生成反向变更，实体此后被改动则抛 `UndoConflict`）；每次命令返回 `{ revision, changeSetId, changedTaskIds }`（`command-service.ts:771-775`）；界面只在 **修改历史**（`HistoryPanel.tsx:249`）逐条提供撤销；卡片的 `submitCommand` 属性只返回 `Promise<boolean>`，**需要把 changeSetId 透出来**。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 不新增命令、不改领域/schema：复用既有 `changeset.undo`。
- 内联撤销条：卡片每次**成功**变更后出现一条安静的单行提示（例：`已推进到待验收 · 撤销 (Ctrl+Z)`），自动消失（约 10s），非阻塞、非大按钮（遵循「可见即可改」与去杂偏好）；`aria-live="polite"`；不造成布局跳动（卡片 grow-height 机制内）；mobile 触控目标 ≥44px（沿用既有样式模式）。
- Ctrl/Cmd+Z：全局监听；**焦点在 input/textarea/select/contenteditable 时不拦截**（保留浏览器原生文本撤销）；触发"撤销最近一次本会话用户变更"。撤销成功后清空可撤销目标（不做 redo，避免误触）；`UndoConflict` 时如实提示（如「无法撤销：该任务此后已被修改」），不得静默失败。
- **可发现性**：撤销条文案必须带快捷键字样；修改历史面板加一行静态提示「Ctrl+Z 撤销上一步」（历史是撤销的大本营，一行帮助文字，不新增组件）。
- 不破坏：修改历史逐条撤销、broker 一次确认、chip 完成入口与 Esc 作用域、自动推进（其与完成同 changeset，撤销一并回滚）、默认显示已完成、agenda/图不变量、chunk 拆分、deflake、openCardMenu mount-wait、卡片 620 定宽、axe/tokens/对比度/空字段不占位/mobile 44px。
- `data/workbench.db` 绝不触碰；验收 demo 库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；Playwright channel 'chrome'。
- RED-first：新行为先在 BASE pin 到失败；既有 pin 只诚实迁移，不弱化。
- main 直接提交；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；端口协议（3210 由 demo 持有，需 e2e 时申请 → 等 go-ahead → 报 "e2e done"）；门禁 `npm run check` + `npm run e2e` 全绿；实现者不派子代理/fork。**证据截图先拷进 `.superpowers/mockups/` 再删工作区。**

## Task 1: 透传 changeSetId + 内联撤销条 + Ctrl/Cmd+Z + 可发现性

**Files:** 提交通道（`src/web/App.tsx` / `src/web/workspace/WorkspaceContext.tsx` 中 `submitCommand` 的实现处——先定位）、`src/web/components/inspector/TaskInspector.tsx`（撤销条渲染与 props）、`src/web/components/HistoryPanel.tsx`（提示行）、tests、e2e。

- B1. 提交通道把成功结果的 `changeSetId` 与可读标签（reason/操作类型）透出；维护 `lastUndoable = { changeSetId, label } | null`（仅本会话成功命令；撤销命令本身不成为新目标）。
- B2. 卡片顶部（hero 下方、sections 之上）渲染撤销条：`{label} · 撤销 (Ctrl+Z)`；点击或快捷键 → 提交 `[{ type: 'changeset.undo', changeSetId }]`（唯一操作）→ 成功后刷新快照、清空 lastUndoable、提示已撤销；`UndoConflict`/校验失败 → 如实提示，不清空状态。
- B3. 全局 `keydown`：`Ctrl/Cmd+Z`（无 shift）在焦点**不在**可编辑控件时 `preventDefault` 并执行撤销；可编辑控件内不拦截。
- B4. 修改历史面板加一行静态帮助文字「Ctrl+Z 撤销上一步」。
- B5. 行为不变更：既有逐条撤销、完成门槛、自动推进、chip 入口、默认显示等全部原样；撤销条只是新增的安静提示。

**Pins（RED on BASE）:**
- 成功变更后出现撤销条且文案含 `撤销` 与 `Ctrl+Z`；点击提交恰为 `[{ type:'changeset.undo', changeSetId }]`（唯一操作）。
- `Ctrl+Z` 在焦点位于 body/按钮时触发撤销；在 input/textarea 内**不**触发应用级撤销。
- 撤销成功后 `lastUndoable` 清空（再次 Ctrl+Z 不重复提交）。
- 冲突路径：实体此后被改动时显示如实提示且不清空（可用两条命令构造）。
- 端到端：撤销"完成最后一个子任务"的那次变更 → 父任务阶段与子任务完成一并回滚（自动推进同 changeset）。
- 修改历史逐条撤销与新快捷键并存不冲突；提示行存在。
- 不回归：chip 完成入口、Esc、默认显示、卡片 620/axe/mobile。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) 推进阶段后的撤销条，(b) 点撤销后阶段回退，(c) Ctrl+Z 路径与冲突提示；截图同时拷进 `.superpowers/mockups/`。

**Report:** `<workspace>/task-1-report.md`。Return: status + commits + one-line test summary + concerns.

## Task 2: ⋯ 瘦身遗留清理（死资产＋测试质量）

上一增量（⋯ 瘦身，`f5b06d2..677b9fc`）复审 **Ready**、零 Critical/Important，带出三个 Minor；用户常设口径「遗留的也修了吧」，本任务一并清掉：

- B1. **删除死资产**：`src/web/components/inspector/InspectorOverview.tsx`、`InspectorMoreMenu.tsx`、它们在 `src/web/styles.css` 的选择器块、`tests/inspector-overview.test.tsx`、只为其存在的样式保留 pin（`tests/card-visible-editable.test.tsx:352`），以及 `InspectorRelations.tsx` 已无调用方的 `readOnly` 分支。删除前全仓 grep 确认无其他引用（含 e2e/测试选择器）。删除必须是"清理"而非"弱化"：不得顺手改动任何仍在用的关系分区/卡片行为。
- B2. **修掉同义反复的 fixture 自检**：以下断言读的是测试自己刚构造/路由的本地 fixture，任何生产改动都不会让它失败——`tests/task-inspector.test.tsx:1201`（`outcome`）、`tests/responsive-accessibility.test.tsx:173`（`waitingFor.since/note`）、`e2e/scale.spec.ts:469-470`、`e2e/execution-scanning.spec.ts:255-256`。改为在有真实 DB 的场景从 `/api/snapshot` 读取并断言（真实持久化），纯单元场景则**明确标注为 fixture 文档**而非"数据存活"断言。不得删除任何断言。
- B3. **陈旧证据名与重复断言**：`e2e/workbench-flow.spec.ts:335` 仍写出 `02-real-inspector-child-summary-1440x900.png`（面板已不存在）→ 改名或加注；`e2e/acceptance-unblock-stage-reason.spec.ts:176-179` 在 `openCardMenu` 前后重复断言同一段等待分区文案 → 去重并注明第二次读取是"⋯ 展开态"检查。
- B4. 全量门禁绿；不回归任何既有 pin。

- B5. **撤销增量（Task 1）复审带出的 5 个 Minor，一并修**（用户常设口径「遗留的也修了吧」）：
  1. `src/web/useWorkbench.ts:186-188` + `App.tsx:957-960`：成功提示「已撤销上一步变更」目前对**任何**成功的 `changeset.undo` 都发，包括修改历史里对旧变更的逐条撤销——措辞不准确且给 B5 声称未改的路径加了状态行。改为只在 `undoLast()` 成功后发该提示（或对非会话撤销用中性措辞），历史逐条撤销路径行为保持原样。
  2. `TaskInspector.tsx:1022-1027`：成功/错误提示在卡片打开时**不会自动消失、也没有关闭控件**（`clearUndoStatus` 只在卡片关闭时接到 `App.tsx:960`），「已撤销」提示会一直占一行。成功提示改为定时消失（约 10s，与撤销条一致）；错误提示保留到用户确认/下一次成功命令。
  3. `App.tsx:958`：`.undo-feedback` 对 `undoStatus.kind === 'error'` 仍用 `role="status"`（卡片内是 `role="alert"`）。错误改用 `role="alert"`。
  4. `e2e/inline-undo.spec.ts:198,203`：`expect.poll(() => extraCommands).toBe(0)` 首次轮询即通过，Ctrl+Z 之后迟到的 POST 抓不到。改为在一次已等待的页面动作/事件循环刷新之后再断言。
  5. `tests/inline-undo-pins.test.tsx:80-102` 注释声称覆盖 select/contenteditable，实际只测了 input/textarea/button → 补 `it.each` 覆盖 select/contenteditable/[role=textbox]；报告里"真实原因"的说法被夸大（实际用的是既有通用 `UNDO_CONFLICT_MESSAGE`，`src/web/api.ts:16`）→ 修正报告措辞，不改历史路径的错误呈现。

**Pins:** 死资产删除后无引用残留（可加一条"源码中不再出现 InspectorOverview/InspectorMoreMenu 渲染"的 pin）；B2 的断言改为真实快照读取后仍能 RED 于真实回归（至少对其一做变异证明：临时改服务端返回或数据，断言失败）；B3 改名后产物名与断言一致；B5 各项各补/改一条 pin（历史逐条撤销不再发"已撤销上一步变更"；成功提示会自动消失；错误用 `role="alert"`；迟到 POST 能被抓到；select/contenteditable 守卫覆盖）。

**Self-verify:** `npm run check` + `npm run e2e` 全绿；截图非必需（无 UI 变化）。

**Report:** `<workspace>/task-2-report.md`。Return: status + commits + one-line test summary + concerns.
