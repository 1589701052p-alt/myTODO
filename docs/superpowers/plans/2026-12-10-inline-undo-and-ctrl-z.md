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
