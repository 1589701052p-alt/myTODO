# 计划：验收关口保留「选阶段」与「完成任务」（2026-12-11）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在验收关口卡片上同时提供「完成任务」与「阶段：待验收 ▾」两个入口，并让阶段表单能如实退回更早阶段（记录写「退回至X」）。

**Architecture:** 纯客户端改动。`TaskInspector` 在关口阶段额外渲染一个阶段选择按钮（新类名 `task-card-stage-picker`，不占用 `task-card-stage-chip`）；`QuickActions` 的 `StageForm` 按方向切换文案与 summary / reason。服务端、命令、schema 不变。

**Tech Stack:** React 19 + TypeScript + Vite（`src/web`）；Vitest（`tests/`）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-11-gate-stage-regress-design.md`

## Global Constraints

- 不改服务端、命令、schema、迁移；不新增命令类型。
- `data/workbench.db` 绝不触碰；验收库 `data/workbench.acceptance.db` 只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，`WORKBENCH_E2E=1`）；Playwright channel 'chrome'，不下载浏览器。
- 完成入口行为不变：文本「完成任务」、`aria-label` / `title` 为 `完成任务：当前阶段 ${stageLabel}`、`data-inspector-action="complete"`、点击打开同一个完成面板、Esc 作用域不变。
- 非关口阶段按钮逐字不变：文本 `阶段：${stageLabel} ▾`、`title` 为 `点击推进到：${nextStage.label}`、`aria-label` 为 `推进阶段：${stageLabel} → ${nextStage.label}`、点击推进 + 既有确认。
- 关闭态卡片仍是静态 span `阶段：${stageLabel} ▾`（`data-static="true"`）。
- `.task-card-stage-chip` 在任何状态下都只匹配一个元素（关口 = 完成按钮；非关口 = 阶段按钮；关闭态 = 静态 span）。因此既有按该类名的选择器与"只有一个 chip"的 pin 不迁移。
- 阶段表单往前方向逐字不变：「确认推进」「任务阶段已推进。」「推进至${label}」「人工推进阶段」；被阻塞时推进的确认只在往前时出现；未改选择时的提示不变。
- RED-first；既有 pin 只诚实迁移，不弱化（expect 计数不得下降）。
- 不回归：撤销条挂载作用域、`task`-null 守卫、提示清理、焦点保持、chip 完成入口与 Esc 作用域、父任务自动推进、默认显示已完成、瘦身后的 ⋯、agenda / 图不变量、chunk 拆分、deflake 等待、openCardMenu mount-wait、卡片 620、tokens / 对比度 / 空字段不占位 / mobile 44px。
- main 直接提交；每个提交带 trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 端口协议：3210 由验收 demo 持有；需要 e2e 时先向 main 申请 → 等明确 go-ahead → 跑 → 报 "e2e done"。
- 门禁 `npm run check` + `npm run e2e` 全绿；实现者不派子代理 / fork。**证据截图先拷进 `.superpowers/mockups/` 再删工作区。**

## Review Focus

1. 两个按钮并存时的 Esc：焦点在卡片外按 Esc 只取消已打开的表单，不会点到任一按钮，也不会重新打开另一个面板。→ Task 1 e2e。
2. 退回后下游重新阻塞：之前因本任务处于关口而可推进的下游，退回后变回阻塞，列表 / 图如实反映。→ Task 1 e2e。
3. 退回后的撤销条：显示「人工退回阶段 · 撤销 (Ctrl+Z)」；撤销后阶段回到待验收、下游重新可推进。→ Task 1 e2e。
4. 没改选择就提交：不发命令，只提示未变化。→ Task 1 单测 + e2e。
5. 退回非相邻的更早阶段（开发流程：待验收 → 实现）：同样记录「退回至实现」，没有相邻限制。→ Task 1 e2e。

---

### Task 1: 关口双入口 + 方向正确的阶段表单

**Files:**
- Modify: `src/web/components/inspector/TaskInspector.tsx:1011-1025`（meta 行渲染）
- Modify: `src/web/components/inspector/QuickActions.tsx:278-324`（`StageForm`）
- Modify: `src/web/styles.css:3401-3427, 4327`（新类名共用 chip 形状；mobile 44px 组）
- Test: `tests/gate-stage-regress-pins.test.tsx`（新建）；迁移 `tests/task-inspector.test.tsx`、`tests/card-visible-editable.test.tsx`、`tests/card-crosswire-pins.test.tsx` 以及其它引用 `推进至阶段` 的测试
- E2E: `e2e/gate-stage-regress.spec.ts`（新建常设旅程）；迁移引用 `推进至阶段` 的既有 e2e

**Interfaces:**
- Consumes: 现有 `getWorkflow` / `getStageRank` / `formatTaskStage`；现有 `StageForm` props；现有测试 harness（`tests/card-visible-editable.test.tsx` 的 `renderCard` / `makeTask` 或 `tests/task-inspector.test.tsx` 的 `renderLiveCard` / `gateTask`）。
- Produces:
  - 关口阶段选择按钮 `button.task-card-stage-picker`：文本 `阶段：${stageLabel} ▾`，`title="点击选择阶段（可退回更早阶段）"`，`aria-label="选择阶段：${stageLabel}（可退回更早阶段）"`，`data-inspector-action="stage"`，`onClick` 打开阶段表单。
  - `StageForm` 的 select 标签文本「调整阶段」。
  - 退回方向（目标阶段 rank 小于当前）：提交按钮「确认退回」；操作 `summary` 为 `退回至${stage.label}`；变更集 reason 为 `人工退回阶段`；成功提示「任务阶段已退回。」。

- [ ] **Step 1: 写失败的单测 pin**

新建 `tests/gate-stage-regress-pins.test.tsx`，五个测试（用现有 harness；断言用精确文本）：

1. `shows both the completion chip and a stage picker at the acceptance gate`——关口任务：`.task-card-stage-chip` 恰好 1 个且文本为「完成任务」；`.task-card-stage-picker` 恰好 1 个，文本 `阶段：待验收 ▾`，`title` / `aria-label` 为上面的精确串，`data-inspector-action="stage"`；点击它触发 `onActionChange('stage')` 并出现 `getByLabelText('调整阶段')`。
2. `never renders the stage picker on a non-gate or closed card`——非关口任务 `.task-card-stage-picker` 为 0、`.task-card-stage-chip` 为 1 且文本 `阶段：执行 ▾`；关闭态任务为 0 且 `.task-card-stage-chip` 是 `data-static="true"` 的 span。
3. `regresses to an earlier stage with 退回 wording and no confirm`——关口任务打开表单，选 `work`：`window.confirm` 未被调用；提交按钮文本「确认退回」；点击后 `submitCommand` 被调用为 `[{ type: 'task.stage.change', taskId, stageId: 'work', source: 'human-report', summary: '退回至执行' }], '人工退回阶段'`；出现「任务阶段已退回。」。
4. `keeps forward wording byte-identical under the neutral label`——非关口任务打开表单，选下一阶段：按钮「确认推进」；`submitCommand` 的 `summary` 为 `推进至${label}`、reason 为 `人工推进阶段`；出现「任务阶段已推进。」。
5. `submits nothing when the stage is unchanged`——关口任务打开表单不改选择直接提交：`submitCommand` 未被调用。

- [ ] **Step 2: 跑 pin 确认 RED**

运行 `npx vitest run tests/gate-stage-regress-pins.test.tsx`。预期 5 个失败：找不到 `.task-card-stage-picker`、找不到标签「调整阶段」、按钮是「确认推进」、summary 是「推进至执行」、提示是「任务阶段已推进。」。把输出存进工作区日志。

- [ ] **Step 3: 写 e2e 常设旅程（先失败）**

新建 `e2e/gate-stage-regress.spec.ts`，用 guarded `resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })`、真实 SQLite + 真实 API、1440x900、`pageerror` 断言为空。种子：G（simple 流程，阶段 `acceptance`）、D（依赖 G 的 finish-to-start、source `human-report` 下游）、V（dev 流程，阶段 `acceptance`）。步骤与断言：

1. 打开 G 卡片：`.task-card-stage-chip` 文本「完成任务」，`.task-card-stage-picker` 文本 `阶段：待验收 ▾`；截图 `gate-regress-a-two-entries.png`。
2. 点 `.task-card-stage-picker`：`getByLabel('调整阶段')` 可见。焦点移到 `.workspace-search input[type="search"]`，按 Escape：表单消失、URL 的 `action` 参数为空、卡片仍在（Review Focus 1）。重新打开。
3. 不改选择直接提交：出现「阶段未变化，无需推进。」，没有 `/api/commands` POST（Review Focus 4）。
4. 选「执行」：按钮「确认退回」；点击后 POST 的 `operations` 为 `[{ type: 'task.stage.change', taskId: G, stageId: 'work', source: 'human-report', summary: '退回至执行' }]`、`reason` 为 `人工退回阶段`；快照里 G 的 `stageId` 为 `work`；`getAvailability(D)` 的 `status` 为 `blocked`（Review Focus 2）；卡片上 `.task-card-stage-picker` 为 0、`.task-card-stage-chip` 文本 `阶段：执行 ▾`；截图 `gate-regress-b-after-regress.png`。
5. 撤销条含「人工退回阶段」；按 Ctrl+Z：G 的 `stageId` 回到 `acceptance`，`getAvailability(D)` 的 `status` 回到 `ready`（Review Focus 3）。
6. 打开 V 卡片 → 点 `.task-card-stage-picker` → 选 `implement` → 「确认退回」→ POST 的 `summary` 为 `退回至实现`（Review Focus 5）。

- [ ] **Step 4: 申请端口并确认 e2e RED**

向 main 申请 3210；拿到 go-ahead 后运行 `npm run e2e -- e2e/gate-stage-regress.spec.ts`。预期失败（找不到 `.task-card-stage-picker` / 标签「调整阶段」）。存日志。

- [ ] **Step 5: 提交 pin**

`git add tests/gate-stage-regress-pins.test.tsx e2e/gate-stage-regress.spec.ts` 并提交：`test: pin gate stage picker and directional stage form (RED-first)`，带 trailer。

- [ ] **Step 6: 实现 `StageForm` 的方向文案**

`src/web/components/inspector/QuickActions.tsx` 的 `StageForm`：
- `const regressing = getStageRank(task.templateId, stageId) < getStageRank(task.templateId, task.stageId)`。
- select 的标签文本改为「调整阶段」。
- 提交按钮：`regressing ? '确认退回' : '确认推进'`。
- 操作 `summary`：`${regressing ? '退回' : '推进'}至${stage.label}`；reason：`regressing ? '人工退回阶段' : '人工推进阶段'`。
- 成功提示：`regressing ? '任务阶段已退回。' : '任务阶段已推进。'`。
- 帮助文案在原句后追加一句「选择更早的阶段会记录一次退回。」。
- 未变化提示、被阻塞时推进的确认、取消按钮、表单标题 span 都不变。

- [ ] **Step 7: 实现关口阶段选择按钮与样式**

`src/web/components/inspector/TaskInspector.tsx` 的 meta 行：在现有阶段 / 完成按钮之后、截止之前，仅当 `ownerCompletionGate` 为真时渲染：

```tsx
<button
  type="button"
  className="task-card-stage-picker"
  data-inspector-action="stage"
  title="点击选择阶段（可退回更早阶段）"
  aria-label={`选择阶段：${stageLabel}（可退回更早阶段）`}
  disabled={stagePending || submitting}
  onClick={() => changeAction('stage')}
>阶段：{stageLabel} ▾</button>
```

`src/web/styles.css`：把 `.task-card-stage-picker` 加入 `.task-card-stage-chip` 的基础规则、hover / focus-visible 规则和 mobile 44px 组；再加一条 `.task-card-stage-picker { color: var(--text-2); }`（安静色，突出完成入口；对比度仍须 ≥4.5:1）。

- [ ] **Step 8: 诚实迁移既有 pin**

- 所有 `推进至阶段` 选择器（单测 `getByLabelText` / `queryByLabelText`、e2e `getByLabel`）改为 `调整阶段`，包括存在性断言与"不存在"断言。涉及文件以仓库搜索为准（已知：`tests/task-inspector.test.tsx`、`tests/card-visible-editable.test.tsx`、`tests/card-crosswire-pins.test.tsx`、`e2e/board-layout.spec.ts`、`e2e/card-crosswire-pins.spec.ts`、`e2e/generic-task-workflow.spec.ts`、`e2e/inspector-layout.spec.ts`、`e2e/task-lifecycle.spec.ts`）。
- `tests/task-inspector.test.tsx` 中"meta 行保持原有子元素"的精确列表，在关口用例里加入 `'task-card-stage-picker'`（位于 `'task-card-stage-chip'` 之后），并更新注释说明这是用户新裁定（两个入口并存）。
- `tests/card-visible-editable.test.tsx` 中"完成 chip 是唯一 chip、没有新元素"的断言与注释：改为断言 `.task-card-stage-chip` 恰好 1 个（完成入口）且 `.task-card-stage-picker` 恰好 1 个（阶段入口）。
- 计数 pin `querySelectorAll('.task-card-stage-chip')).toHaveLength(1)` 不动。

- [ ] **Step 9: 单测与 check 转绿**

运行 `npx vitest run tests/gate-stage-regress-pins.test.tsx tests/task-inspector.test.tsx tests/card-visible-editable.test.tsx tests/card-crosswire-pins.test.tsx` → 全绿；再运行 `npm run check` → typecheck、全部单测、构建全绿。

- [ ] **Step 10: e2e 转绿并跑完整门禁**

（3210 已 go-ahead）运行 `npm run e2e -- e2e/gate-stage-regress.spec.ts` → 通过；再运行完整 `npm run e2e` → 全绿。截图拷进 `.superpowers/mockups/`（前缀 `gate-regress-`）。向 main 报 "e2e done"。

- [ ] **Step 11: 提交实现**

`git add` 全部生产与迁移文件并提交：`feat: keep stage picker beside completion at the acceptance gate`，带 trailer。工作树干净。

- [ ] **Step 12: 写报告**

在 `<workspace>/task-1-report.md` 记录：实现内容、RED / GREEN 证据、每处 pin 迁移的理由、门禁输出、自验截图路径、疑虑。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。
