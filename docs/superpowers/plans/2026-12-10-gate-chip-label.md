# Plan: 验收关口 chip 可见文案改为「完成任务」（2026-12-10）

## Spec authority

User conversation 2026-12-10：在我提出"chip 可见文字仍是「阶段：待验收 ▾」，想改成直接显示「完成任务」是一行改动"后，用户在下一步选项中拍板 **「chip 直接写「完成任务」」**。范围＝仅验收关口 chip 的**可见文案**（行为不变）。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 只改可见文案与相关 pin；**不改任何行为**：chip 仍是 button、仍是 `changeAction('complete')` 同一通道、一次确认 broker、既有 aria-label/title（含可见文字，满足 label-in-name）、`data-inspector-action="complete"`、键盘可达、44px 触控目标、卡片 620 定宽。
- 非验收阶段 chip 与已关闭任务的静态 chip 逐字不变。
- 不新增命令；不改领域/schema/完成门槛；不触碰自动推进（Task 1）、Esc 作用域（Task 2 修复）、默认显示已完成（Task 3）、agenda/图不变量、chunk 拆分、deflake、openCardMenu mount-wait、axe/tokens/对比度/空字段不占位/mobile。
- `data/workbench.db` 绝不触碰；验收 demo 库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；Playwright channel 'chrome'。
- RED-first：文案 pin 先在 BASE 失败；既有断言旧文案的 pin 诚实迁移（等强或更强），逐条记录。
- main 直接提交；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；端口协议（3210 由 demo 持有，需 e2e 时申请 → 等 go-ahead → 报 "e2e done"）；门禁 `npm run check` + `npm run e2e` 全绿；实现者不派子代理/fork。

## Task 1: 验收关口 chip 文案

**Files:** `src/web/components/inspector/TaskInspector.tsx`（gate chip 可见文案与 ▾）、tests（`tests/task-inspector.test.tsx` 可见文案 pin 等）、e2e（断言 chip 文案的旅程，如 `e2e/parent-auto-acceptance.spec.ts` / `e2e/stage-chip-completion.spec.ts` / `inspector-layout` 等——先全量搜索找全）。

- B1. 验收关口（未关闭 + 当前阶段 `requiresOwnerCompletion`）时 chip 可见文案为 **「完成任务」**，**不显示 ▾**（该 caret 暗示下拉而实际不存在）。
- B2. 无障碍名/title 保持含可见文字（现有 `完成任务：当前阶段 待验收` 即可），`data-inspector-action="complete"` 不变；点击/键盘/焦点恢复语义不变。
- B3. 非验收阶段 chip（`阶段：X ▾`）与已关闭静态 chip 逐字不变。
- B4. 迁移所有断言旧可见文案的既有 pin：改为断言 gate=「完成任务」、非 gate=「阶段：X ▾」双态（等强或更强），逐条记录；不弱化任何行为断言。

**Pins（RED on BASE）:** gate chip 可见文本为「完成任务」且无 ▾；非 gate chip 逐字不变；closed 静态 chip 不变；既有 chip 行为 pin（点击进确认完成、Esc、broker、payload）保持绿。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) 待验收卡片 chip 显示「完成任务」，(b) 非验收阶段 chip 未变，(c) 点 chip 仍打开「确认完成」面板。

**Report:** `<workspace>/task-1-report.md`。Return: status + commits + one-line test summary + concerns.
