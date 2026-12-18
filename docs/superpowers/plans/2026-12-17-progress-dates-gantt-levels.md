# 用户填写的进度、日期不带年份、甘特图分级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 任务多两个可空的进度数字（用户自己填）；清单行删掉「下一行动」和「聚焦」，改显示进度条或状态词；依赖图节点只画进度条、不画状态词；只读日期不写年份、「硬截止」改叫「截止」；甘特图按层级分成几张图，按钮切换。

**Architecture:** 进度是 `Task` 上两个可空整数，经现有 `task.update` 命令读写（可撤销），服务端在合并 patch 后校验这一对。显示规则都是纯函数或小组件：日期格式在 `src/shared/date-display.ts`，层级在 `src/web/view-models/task-level.ts` 与 `gantt-level.ts`。甘特图不逐行过滤，而是给 `buildGantt` / `computeGanttLayout` / 依赖导航喂一份「只含本级任务和本级依赖」的快照。

**Tech Stack:** TypeScript、React 19（`src/web`）、Fastify + node:sqlite（`src/server`）、zod（`src/shared/commands.ts`）；Vitest + Testing Library（`tests/`，jsdom）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-17-progress-dates-gantt-levels-design.md`

## Global Constraints

- 进度只用于显示：不参与完成判定、阶段推进、排序；甘特图里不画进度条；图里不出现状态词；「软截止」不改名。
- 旧数据没有 `progressCurrent` / `progressTotal`，按没有进度处理；SQLite 里任务是整条 JSON，不需要迁移。
- 可编辑的日期输入框保留完整日期；只读显示才去年份。
- 新界面不加说明段落、括号备注、帮助文案；不做手机端适配，既有移动端样式不动。
- 不加 npm 依赖（`lucide-react` 已在）。
- RED-first：先写失败的 pin 再实现；既有 pin 按新行为诚实迁移，断言强度不降。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 门禁 `npm run check` + 全量 `$env:WORKBENCH_E2E_PORT='3299'; npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## Review Focus

1. 旧任务没有进度字段，或只带其中一个；只填一半的修改。→ Task 1 pins `treats a task stored without progress fields as having no progress`、`rejects a patch that leaves one side empty`。
2. 就地编辑器里的非法输入（当前 > 总数、总数 0、只填一个、小数）、Esc、失焦、提交失败。→ Task 4 pins `rejects … without submitting`、`cancels on Escape and on leaving the editor`、`keeps the editor open when the save fails`。
3. 不存在的日期（`2026-02-30`）、非日期字符串、带时间的戳。→ Task 2 pins `returns an impossible or unrecognised date unchanged`、`formats a timestamp in local time without the year`。
4. 甘特图里父级缺失或成环、选中的层级变空、跨级依赖。→ Task 6 pins `treats a task whose parent is missing as level one`、`never loops on a parent cycle`、`falls back to the lowest level with tasks when the selected level empties`、`draws only same-level dependency lines`。
5. 撤销与重做进度：填了再撤销、清空再撤销。→ Task 1 pin `undoes and redoes a progress change` + Task 8 的 Ctrl+Z 旅程。

---

### Task 1: 进度字段（shared + server）

**Files:**
- Create: `src/shared/progress-pair.ts`
- Modify: `src/shared/model.ts`、`src/shared/commands.ts`、`src/server/command-service.ts`、`src/server/export.ts`、`tests/factories.ts`
- Test: `tests/progress-pair.test.ts`（新建）、`tests/command-service.test.ts`（新增 pin + 迁移建任务字面量）；typecheck 会带出 `tests/e2e-database-reset.test.ts`、`e2e/execution-fixture.ts` 里的 `Task` 字面量

**Interfaces:**
- Consumes: `Task`（`src/shared/model.ts`）、`taskPatchSchema` / `EditableTaskKey`（`src/shared/commands.ts`）、`ValidationError`（`src/server/invariants.ts`）、`createCommandHarness`（`tests/harness.ts`）、`makeTask`（`tests/factories.ts`）。
- Produces:
  - `src/shared/progress-pair.ts`：`export const PROGRESS_PAIR_ERROR = '进度需同时填写当前值和总数；总数至少为 1，当前值在 0 到总数之间'`；`export function progressPairError(current: number | null | undefined, total: number | null | undefined): string | null`——合法返回 `null`：两边都是 null/undefined（没有进度），或两边都是整数且 `total >= 1`、`0 <= current <= total`；其余一律返回 `PROGRESS_PAIR_ERROR`。
  - `Task` 增加 `progressCurrent: number | null`、`progressTotal: number | null`。
  - `EditableTaskKey` 增加 `'progressCurrent' | 'progressTotal'`；`taskPatchSchema` 增加 `progressCurrent: nullableCountSchema.optional()`、`progressTotal: nullableCountSchema.optional()`，其中 `const nullableCountSchema = z.number().int().nonnegative().nullable()`。
  - `command-service.ts`：`assertValidProgress(task: Task): void`——`progressPairError` 非空时 `throw new ValidationError(...)`；在 `createTask` 的 `assertValidPlannedRange(task)` 之后和 `task.update` 的 `assertValidPlannedRange(draftTask)` 之后各调用一次。建任务默认值 `progressCurrent: null`、`progressTotal: null`。
  - `export.ts` 的 `copyTask` 复制这两个字段。

- [ ] **Step 1: 写失败的 pin**

`tests/progress-pair.test.ts`（新建）：

1. `accepts an empty pair as no progress`——`(null, null)`、`(undefined, undefined)`、`(null, undefined)` 都是 `null`。
2. `accepts whole-number pairs within range`——`(0, 1)`、`(3, 5)`、`(5, 5)` 都是 `null`。
3. `rejects a half-filled pair`——`(3, null)`、`(null, 5)`、`(3, undefined)`、`(undefined, 5)` 都返回 `PROGRESS_PAIR_ERROR`。
4. `rejects totals below one and currents outside the total`——`(0, 0)`、`(0, -1)`、`(6, 5)`、`(-1, 5)`。
5. `rejects fractions and NaN`——`(1.5, 5)`、`(3, 5.5)`、`(NaN, 5)`、`(3, NaN)`。

`tests/command-service.test.ts` 新增：

6. `creates a task without progress by default`——把既有建任务字面量 pin 加上 `progressCurrent: null, progressTotal: null`。
7. `stores a progress pair through task.update`——改成 3/5 后存储的任务是 3/5，其余字段不变。
8. `clears progress when both values are set to null`。
9. `rejects a half-filled, out-of-range or zero-total progress pair`——`(3, null)`、`(6, 5)`、`(0, 0)` 各抛 `ValidationError` 且消息是 `PROGRESS_PAIR_ERROR`；存储不变。
10. `rejects a negative or fractional progress value at the envelope`——`(-1, 5)`、`(1.5, 5)` 被拒绝，存储不变。
11. `rejects a patch that leaves one side empty`——没有进度的任务只补 `{ progressTotal: 5 }` 被拒；3/5 的任务只补 `{ progressCurrent: null }` 被拒。
12. `treats a task stored without progress fields as having no progress`——用 `makeTask` 造任务后删掉这两个键：改标题成功，再补完整的 3/5 成功。
13. `undoes and redoes a progress change`——改成 3/5 → `changeset.undo` → 回到 null/null → 再撤销这次撤销 → 又是 3/5；3/5 → 清空 → 撤销 → 回到 3/5。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/progress-pair.test.ts tests/command-service.test.ts`。预期：模块不存在；建任务字面量 pin 因多出字段失败。

- [ ] **Step 3: 实现**

按 Interfaces 实现。`npx vitest run tests/progress-pair.test.ts tests/command-service.test.ts tests/export.test.ts` 全绿。

- [ ] **Step 4: 补齐类型并跑全量**

`npm run typecheck`：把 `tests/e2e-database-reset.test.ts`、`e2e/execution-fixture.ts` 的 `Task` 字面量补上两个字段（`null`）。再 `npx vitest run` 看还有哪些既有 pin 因新字段失败，一并迁移。

---

### Task 2: 只读日期不写年份、「硬截止」改「截止」

**Files:**
- Create: `src/shared/date-display.ts`
- Modify: `src/web/view-models/execution-row.ts`、`src/web/view-models/task-display.ts`、`src/web/view-models/gantt-layout.ts`、`src/shared/gantt.ts`、`src/shared/agenda.ts`、`src/web/components/GanttTaskList.tsx`、`src/web/components/GanttTimeline.tsx`、`src/web/components/HistoryPanel.tsx`、`src/web/components/ArchivePanel.tsx`、`src/web/components/inspector/TaskInspector.tsx`、`src/web/components/inspector/CardSections.tsx`、`src/web/components/inspector/SectionEditor.tsx`、`src/web/components/inspector/InspectorProgress.tsx`、`src/web/components/inspector/InspectorActivity.tsx`
- Test: `tests/date-display.test.ts`（新建）；迁移 `tests/next-action.test.ts`、`tests/agenda.test.ts`、`tests/concise-list.test.tsx`、`tests/gantt-view.test.tsx`、`tests/gantt-workspace.test.tsx`、`tests/gantt-layout.test.ts`、`tests/card-visible-editable.test.tsx`、`tests/task-inspector.test.tsx`、`tests/responsive-accessibility.test.tsx`、`tests/lifecycle-projections.test.tsx`、`tests/parent-auto-acceptance-kind-pins.test.tsx`

**Interfaces:**
- Consumes: `Task` 日期字段（`YYYY-MM-DD` 或 null）、ISO 时间戳。
- Produces（`src/shared/date-display.ts`）：
  - `export function formatShortDate(value: string | null | undefined): string`——`YYYY-MM-DD` 且是真实日历日 → `M月D日`（`2026-11-28` → `11月28日`，`2026-01-05` → `1月5日`）；null/undefined → `''`；其余（不匹配、不存在的日期如 `2026-02-30`）原样返回。只用字符串和 `Date.UTC` 往返校验，不经过本地时区。
  - `export function formatShortDateTime(value: string | null | undefined, withSeconds = false): string`——可解析的时间戳 → 本机时间 `M月D日 HH:mm`（`withSeconds` 为真时 `M月D日 HH:mm:ss`，24 小时制，时分补零）；null/undefined → `''`；解析不了原样返回。

显示文案（实现和 pin 都以此为准）：

| 位置 | 新文案 |
|---|---|
| 清单行 `dueLabel` | `截止：11月28日` / `软截止：11月28日` / `计划结束：11月28日` / `未来 · 计划开始：11月28日` |
| 卡片 hero `dueLine` / 跟进 | `截止 11月28日` / `软提醒 11月28日` / `计划结束 11月28日` / `未来 · 计划开始：11月28日` / `跟进 11月28日`；`aria-label` `编辑截止：截止 12月1日` |
| 卡片等待行、等待徽标 | `.card-row-when` 文本 `11月20日`（`dateTime`、`title` 保留原值）；徽标 `等待 王检视 · 跟进 11月20日` |
| 卡片动态（精确模式） | `11月19日 18:00`（本机时间）、`记录于 11月19日 18:00` |
| `formatLatestEvidence` | `观察时间：11月19日 18:00` |
| `InspectorProgress` / `InspectorActivity`（无生产引用） | `观察时间：11月19日 18:00`、`记录时间：11月19日 18:00` |
| 甘特任务列表 | `11月18日 → 11月19日（2 天）` |
| 甘特时间轴刻度、任务条 `aria-label` | 刻度 `11月18日`（`tick.date` 仍是 `YYYY-MM-DD`）；`打开任务条：X；11月18日 至 11月19日，2 天` |
| `shared/gantt.ts` 消息 | `任务 X 的计划开始 11月22日 晚于计划结束 11月21日`；`任务 X 的计划结束 11月22日 晚于截止 11月21日`；`任务 X 的截止日期无效：…`；`后续任务 Y 的计划开始 11月20日 未晚于前置任务 X 的包含结束日 11月19日`；无效日期原样保留（`计划开始日期无效：2026-02-30`） |
| `shared/agenda.ts` 理由 | `截止：11月20日` |
| 修改历史 | 时间戳 `11月28日 17:12:05`（保留秒）；日期字段值 `11月28日`；`自 11月1日`；`observedAt` `11月28日 17:12`；字段名 `hardDue: '截止'` |
| 归档 | 时间戳 `11月28日 17:12` |
| 编辑详情 | 标签 `硬截止` → `截止`（`type="date"` 的值不动） |

- [ ] **Step 1: 写失败的 pin**

`tests/date-display.test.ts`（新建）：

1. `formats a calendar date without the year and without a timezone shift`——`2026-11-28` → `11月28日`，`2026-01-05` → `1月5日`，`2026-12-31` → `12月31日`。
2. `returns an impossible or unrecognised date unchanged`——`2026-02-30`、`2026-13-01`、`2026-1-5`、`11月28日` 原样；`''`、null、undefined → `''`。
3. `formats a timestamp in local time without the year`——期望值用 `new Date(iso)` 的本机 getter 现算；`withSeconds` 为真时带 `:ss`。
4. `returns an unparseable timestamp unchanged`。
5. `keeps 硬截止 out of the source tree`——遍历 `src/` 下文本文件（`readFileSync` + 目录递归），任何文件都不含 `硬截止`。

- [ ] **Step 2: 迁移既有 pin（先按上表改期望值）**

`硬截止：2999-12-31` → `截止：12月31日`；`未来 · 计划开始：2999-01-01` → `未来 · 计划开始：1月1日`；`计划结束：2026-11-14` → `计划结束：11月14日`；`截止 2026-12-05` → `截止 12月5日`；`软提醒 2026-12-06` → `软提醒 12月6日`；`跟进 2026-12-06` → `跟进 12月6日`；`2026-11-18 → 2026-11-19（2 天）` → `11月18日 → 11月19日（2 天）`；刻度 `2026-11-01` → `11月1日`（`tests/gantt-layout.test.ts` 的 `label`，`date` 不变）；`晚于硬截止 2026-11-21` → `晚于截止 11月21日`；`硬截止：2026-11-20`（agenda）→ `截止：11月20日`；`.card-row-when` 的 `2026-11-20` / `2030-01-02` → `11月20日` / `1月2日`；动态精确时间的 ISO 断言改为本机 `M月D日 HH:mm`（用 `new Date(iso)` 现算）。日期输入框的 `toHaveValue('2026-11-18')` 一律不动。

- [ ] **Step 3: 跑 pin 确认 RED**

`npx vitest run tests/date-display.test.ts tests/next-action.test.ts tests/agenda.test.ts tests/concise-list.test.tsx tests/gantt-view.test.tsx tests/gantt-workspace.test.tsx tests/gantt-layout.test.ts tests/card-visible-editable.test.tsx tests/task-inspector.test.tsx tests/responsive-accessibility.test.tsx`。

- [ ] **Step 4: 实现**

按 Interfaces 实现 `date-display.ts`，再把上表每个位置换成格式化后的值（历史/归档的时间戳改用 `formatShortDateTime(value, true)` / `formatShortDateTime(value)`）。

- [ ] **Step 5: 验证**

上列测试全绿；`npm run typecheck` 通过；`Get-ChildItem src -Recurse -File | Select-String '硬截止'` 无输出。

---

### Task 3: 清单行清理（下一行动、聚焦）

**Files:**
- Delete: `src/web/components/FocusToggle.tsx`、`src/web/view-models/wip-limit.ts`、`tests/agenda-application-intent.test.tsx`
- Modify: `src/web/view-models/next-action.ts`、`src/web/view-models/execution-row.ts`、`src/web/components/ConciseRow.tsx`、`src/web/components/VirtualTaskList.tsx`、`src/web/components/ConciseList.tsx`、`src/web/views/WorkspaceView.tsx`、`src/web/workspace/preferences.ts`、`src/web/workspace/WorkspaceContext.tsx`、`src/web/workspace/types.ts`、`src/web/styles.css`
- Test: 迁移 `tests/concise-list.test.tsx`、`tests/next-action.test.ts`、`tests/workspace-preferences.test.ts`、`tests/workspace-shell.test.tsx`、`tests/workspace-state.test.ts`、`tests/task-deletion-workspace.test.tsx`、`tests/workspace-view.test.tsx`、`tests/responsive-accessibility.test.tsx`、`tests/card-visible-editable.test.tsx`、`tests/concise-list-collapse.test.tsx`

**Interfaces:**
- Consumes: 现有 `ExecutionRowData`、`WorkspacePreferences`、`ConciseList` / `VirtualTaskList` / `ConciseRow` 的 props。
- Produces:
  - `next-action.ts` 删掉 `nextActionDisplayText`，保留 `deriveNextAction`、`orderedSteps`（卡片仍在用）。
  - `ExecutionRowData` 去掉 `nextActionLabel`、`nextIsAuto`、`missingNextAction`（`statusLabel` 这一步先留着，Task 4 换掉）。
  - `ExecutionSections` = `{ intervention, ready, waitingBlocked, future }`；`SECTION_ORDER = ['intervention', 'ready', 'waitingBlocked', 'future']`；`classifyExecutionRow(row: ExecutionRowData): ExecutionSectionKey`；`nestExecutionRows(rows: ExecutionRowData[]): ExecutionRowData[]`；`BAND_BY_RANK` 依次为 `intervention`、`ready`、`waitingBlocked`、`future`、`closed`，`ATTENTION_RANK` 对应 0–3，`CLOSED_RANK = SECTION_ORDER.length`。
  - `WorkspacePreferences` = `{ version: 1; collapsedTaskIds: string[]; savedFilters: SavedFilter[] }`；`loadPreferences` 不再读 `focusTaskIds`（旧存储里有也忽略），`savePreferences` 不再写它，`setTaskFocused` 删除；`WorkspaceContext` 不再暴露 `setTaskFocused`，删除任务时只清理 `collapsedTaskIds`。
  - `ConciseListProps` 去掉 `getNavigationSequence`（`WorkspaceView` 自己仍在用，不再传给清单）；`VirtualTaskListProps` 去掉 `onToggleFocus`；`ConciseRowProps` 去掉 `onToggleFocus`。
  - 清单上方不再有「当前聚焦 N 项」「WIP 上限」和超限提示；聚焦恢复用的 layout effect 整体删除（`revealTask` 和导航注册保留）。

- [ ] **Step 1: 改 pin（RED）**

1. `tests/concise-list.test.tsx`：行内容 pin 改成 `shows only status, title and due; no next action and no focus control`——行里没有 `下一行动`、没有 `.concise-next-action`、没有 `.focus-toggle`、没有名为 `/聚焦/` 的按钮；新增 `has no focus count, WIP limit or over-limit warning`——没有 `当前聚焦`、`WIP 上限`、`role="alert"`；删掉所有聚焦/WIP/下一行动 pin；`simpleRow()` 去掉三个字段；`data-attention-band` 不再出现 `focus`。
2. `tests/next-action.test.ts`：删掉断言行数据里 `missingNextAction` / `nextActionLabel` / `nextIsAuto` 的两个 pin。
3. `tests/workspace-preferences.test.ts`：删掉 `setTaskFocused` 的 import 和 pin，新增 `ignores a stored focusTaskIds`——存储里有 `focusTaskIds: ['task-1']` 时 `loadPreferences` 正常返回且保存后不含该键。
4. `tests/workspace-shell.test.tsx`、`tests/workspace-state.test.ts`、`tests/task-deletion-workspace.test.tsx`、`tests/concise-list-collapse.test.tsx`：去掉 `focusTaskIds` / `setTaskFocused` 相关的种子和断言（折叠的清理 pin 保留）。
5. `tests/workspace-view.test.tsx`：删掉 `is-focused`、`data-attention-band="focus"`、`.concise-focus-count` 的断言。
6. `tests/responsive-accessibility.test.tsx`：删掉 `.concise-next-action` 标题断言；`tests/card-visible-editable.test.tsx`：删掉 `.concise-row.is-nested .concise-next-action` 的 CSS 断言。
7. 删除 `tests/agenda-application-intent.test.tsx`（它只测聚焦恢复）。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/concise-list.test.tsx tests/next-action.test.ts tests/workspace-preferences.test.ts tests/workspace-shell.test.tsx tests/workspace-state.test.ts tests/task-deletion-workspace.test.tsx tests/workspace-view.test.tsx`。

- [ ] **Step 3: 实现**

按 Interfaces 删除；`styles.css` 删掉 `.focus-toggle`、`.concise-list-wip`、`.concise-focus-count`、`.concise-wip-limit*`、`.concise-wip-warning`、`.concise-row.is-focused`、`.concise-row-actions`、`.concise-next-action*` 规则。

- [ ] **Step 4: 验证**

`npx vitest run` 全量 + `npm run typecheck`，把残留引用清干净。

---

### Task 4: 清单行进度槽（进度条 / 状态词 + 就地填写）

**Files:**
- Modify: `src/web/view-models/execution-row.ts`、`src/web/components/ConciseRow.tsx`、`src/web/components/VirtualTaskList.tsx`、`src/web/components/ConciseList.tsx`、`src/web/styles.css`
- Test: `tests/concise-progress.test.tsx`（新建）；迁移 `tests/concise-list.test.tsx`（`simpleRow()`）、`tests/next-action.test.ts`（`statusLabel` → `statusWord`）

**Interfaces:**
- Consumes: Task 1 的 `progressCurrent` / `progressTotal` 与 `progressPairError`；`Operation`（`src/shared/commands.ts`）；`ConciseList` 已有的 `submitCommand` prop。
- Produces:
  - `execution-row.ts`：`export const STATUS_WORDS: Record<Availability, string> = { ready: '进行中', waiting: '等待中', blocked: '阻塞中', inactive: '已完成' }`；`ExecutionRowData` 把 `statusLabel` 换成 `statusWord: string`（`STATUS_WORDS[availability.status]`），新增 `progressCurrent: number | null`、`progressTotal: number | null`（`task.progressCurrent ?? null`）。
  - `ConciseRowProps` 新增 `submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>`；`VirtualTaskList` 透传。
  - DOM 约定：
    - 槽位是一个 `<button type="button" className="concise-progress">`，`aria-label` 为 `进度 3/5：<标题>`（有进度）或 `填写进度：<标题>`（没有）。没有 `submitCommand` 时渲染成同内容的 `<span className="concise-progress">`（不可点）。
    - 有进度：`<span className="concise-progress-bar" aria-hidden="true"><span className="concise-progress-fill" style={{ width: '<current/total*100>%' }} /></span><span className="concise-progress-text">3/5</span>`。
    - 没有进度、未结束：`<span className="concise-progress-status">进行中</span>`。
    - 已结束且没有进度：不渲染槽位，保留现有「已完成」标签，不重复状态词。
    - 行里删掉隐藏的 `状态：…` 文本。
    - 编辑器 `<span className="concise-progress-editor" onClick={stopPropagation}>`：两个 `<input type="number" min="0" step="1" inputMode="numeric" aria-label="进度当前值" autoFocus />` 和 `aria-label="进度总数"`（`min="1"`），中间一个 `aria-hidden` 的 `/`；错误 `<span className="concise-progress-error" role="alert">`。
    - 键盘与失焦：任一输入框里 Enter 保存（`preventDefault` + `stopPropagation`），Esc 取消；焦点离开整个编辑器（`relatedTarget` 不在编辑器内）取消，在两个输入框之间移动不取消。
    - 保存：两个都空 → patch `{ progressCurrent: null, progressTotal: null }`；否则两个都必须是纯数字整数（`/^\d+$/`），不合法或 `progressPairError` 非空 → 显示错误、不提交、编辑器保持打开；合法 → `submitCommand([{ type: 'task.update', taskId, patch: { progressCurrent, progressTotal } }], '更新进度')`，返回 true 关闭编辑器，false 显示 `进度未保存，请重试。` 并保持打开。
  - CSS：`.concise-progress*`——条高 4px、宽 56px，轨道 `#dfe5ec`，填充 `#2370cd`；状态词 12px `#5b6472`；输入框宽 56px；错误文字红色。

- [ ] **Step 1: 写失败的 pin**

`tests/concise-progress.test.tsx`（新建，jsdom；用 `WorkspaceProvider` + `ConciseRow` 和 `makeTask`，照 `tests/concise-list.test.tsx` 的写法）：

1. `shows a status word when the task has no progress`——可推进 → `进行中`，被前置依赖阻塞 → `阻塞中`，`waitingFor` → `等待中`。
2. `shows only the 已完成 pill on a done row without progress`——没有 `.concise-progress`，有「已完成」。
3. `shows a bar and current/total when progress is set`——文本 `3/5`，填充宽度 `60%`。
4. `opens the two-number editor with the current values and saves on Enter`——点槽位出现两个输入框（值 `3`、`5`）；改成 `4`、`6` 回车 → `submitCommand` 收到 `[{ type: 'task.update', taskId, patch: { progressCurrent: 4, progressTotal: 6 } }]` 和 `'更新进度'`，编辑器关闭。
5. `removes progress when both fields are cleared and saved`——patch 是两个 `null`。
6. `rejects invalid pairs without submitting`——`7/5`、`3/0`、只填当前值、`1.5/5` 各自显示 `role="alert"`、不调用 `submitCommand`、编辑器仍打开。
7. `cancels on Escape and on leaving the editor`——Esc 后编辑器关闭且未提交；第一个输入框 blur 到第二个输入框不取消；blur 到外部取消。
8. `keeps the editor open when the save fails`——`submitCommand` 返回 false → 错误文本 `进度未保存，请重试。`，编辑器仍在。
9. `never opens the task card from the progress control`——点槽位、点编辑器内部，`onSelectTask` 不被调用。
10. `renders a non-interactive slot without a command pipeline`——不传 `submitCommand` 时是 `span`，没有按钮。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/concise-progress.test.tsx`。

- [ ] **Step 3: 实现**

按 Interfaces 实现；迁移 `tests/concise-list.test.tsx` 的 `simpleRow()` 和 `tests/next-action.test.ts` 的 `statusLabel` 断言（`可推进`→`进行中`、`等待中`→`等待中`、`阻塞`→`阻塞中`、`已结束`→`已完成`）。

- [ ] **Step 4: 验证**

`npx vitest run tests/concise-progress.test.tsx tests/concise-list.test.tsx tests/next-action.test.ts` 全绿；`npm run typecheck`。

---

### Task 5: 依赖图只画进度条、不画状态词

**Files:**
- Modify: `src/web/view-models/dependency-graph.ts`、`src/web/components/board/DependencyGraph.tsx`、`src/web/styles.css`
- Test: `tests/dependency-graph.test.ts`、`tests/dependency-graph-view.test.tsx`、`tests/parent-title-band-pins.test.tsx`、`tests/graph-fix-wave-pins.test.tsx`

**Interfaces:**
- Consumes: Task 1 的进度字段；现有 `taskFacts`、`DependencyGraphNode`、`DependencyGraphGroup`、`measureBandText`、`fitBandTitle`。
- Produces:
  - `export interface DependencyGraphProgress { current: number; total: number }`；`TaskFacts`、`DependencyGraphNode`、`DependencyGraphGroup` 各加 `progress: DependencyGraphProgress | null`——两个字段都是数字时取 `{ current, total }`，否则 `null`。
  - 节点：meta 行只画 `node.stageLabel`；有进度时在同一行右侧画进度条——文字 `<text className="dependency-progress-text" x={node.width - 12} y="49" textAnchor="end">3/5</text>`，文字宽度 `measureBandText(text, 10)`；轨道 `<rect className="dependency-progress-track" x={node.width - 12 - textWidth - 6 - 56} y="45" width="56" height="4" rx="2" />`，填充 `<rect className="dependency-progress-fill" … width={56 * current / total} />`。
  - 节点 `aria-label`：`图节点：<短标题> <阶段>[ 进度 3/5] 点击追溯 · Enter 打开详情编辑器`；`<title>`：`<标题>；<阶段>[；进度 3/5]`。
  - 父框标题带：不再有 `.dependency-graph-band-meta` 文字，也不再有可用性词。有进度时在 `reservedRight` 左侧画同样的条和文字（文字右端 `metaX = group.x + group.width - reservedRight`，基线 `textY`，条右端 `metaX - textWidth - 6`，条 `y = textY - 4`）；标题可用宽度有进度时为「条左端 − 8 − textX」，没有时为「`metaX − 8 − textX`」。`aria-label`：`图节点：<标题> <阶段>[ 进度 3/5] 点击追溯 · Enter 打开详情编辑器 <截断后的标题>`。
  - 删除 `availabilityLabels` 和 `formatAvailabilityStatus` 的引用；`ready` / `waiting` / `blocked` / `inactive` 的 class 名保留（颜色不变）。
  - CSS：`.dependency-progress-track { fill: #dfe5ec }`、`.dependency-progress-fill { fill: #2370cd }`、`.dependency-progress-text { font-size: 10px; fill: #5b6472 }`。

- [ ] **Step 1: 写失败的 pin / 迁移既有 pin（RED）**

1. `tests/dependency-graph.test.ts` 新增 `carries progress facts onto nodes and groups`——3/5 的任务 → `{ current: 3, total: 5 }`；没有进度的任务和缺字段的旧任务 → `null`。
2. `tests/dependency-graph-view.test.tsx` 新增：
   - `shows no status words on nodes or bands`——每个 `[data-graph-target]` 的文本和 `aria-label` 都不含 `可推进|等待|阻塞|已结束|进行中|等待中|阻塞中`，`.dependency-graph-band-meta` 数量为 0。
   - `draws a progress bar with current/total on a node that has progress`——填充宽度 `33.6`（56×3/5）、文字 `3/5`。
   - `draws a progress bar on a parent band that has progress`。
   - `draws no bar for tasks without progress`。
   - 既有 `/图节点：准备装备.*可推进/` 改为 `/^图节点：准备装备 执行 点击追溯/`。
3. `tests/parent-title-band-pins.test.tsx`：删掉 `band(parent).textContent` 匹配可用性词的断言；class 名断言保留。
4. `tests/graph-fix-wave-pins.test.tsx`：把「标题与 meta 不重叠」改成 `keeps a long band title clear of the progress bar`——有进度的长标题带：标题右端 + 8 ≤ 条左端；`titleWidth <= maxWidth` 保留。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/dependency-graph.test.ts tests/dependency-graph-view.test.tsx tests/parent-title-band-pins.test.tsx tests/graph-fix-wave-pins.test.tsx`。

- [ ] **Step 3: 实现并验证**

按 Interfaces 实现；上列测试全绿；`npm run typecheck`。

---

### Task 6: 甘特图按层级分图

**Files:**
- Create: `src/web/view-models/task-level.ts`、`src/web/view-models/gantt-level.ts`
- Modify: `src/web/view-models/daily-completions.ts`、`src/web/views/GanttView.tsx`、`src/web/styles.css`
- Test: `tests/gantt-level.test.ts`（新建）；迁移 `tests/gantt-workspace.test.tsx`、`tests/gantt-view.test.tsx`、`tests/gantt-layout.test.ts`（只受 Task 2 影响的刻度文案）

**Interfaces:**
- Consumes: `taskLevel` / `ancestorPath` / `levelLabel`（从 `daily-completions.ts` 移出）、`buildGantt`（`src/shared/gantt.ts`）、`computeGanttLayout`、`GanttTaskList`、`GanttTimeline`。
- Produces:
  - `src/web/view-models/task-level.ts`：`ancestorTasks(tasks, taskId): Task[]`、`taskLevel(tasks, taskId): number`、`ancestorPath(tasks, taskId): string[]`、`levelLabel(level): string`（一级、二级……）。`daily-completions.ts` 改为从它导入并 `export { taskLevel, ancestorPath, levelLabel }`，既有 import 不用改。
  - `src/web/view-models/gantt-level.ts`：
    - `ganttLevels(snapshot: WorkspaceSnapshot, visibleTaskIds?: ReadonlySet<string>): number[]`——可显示任务里出现过的层级，升序去重。
    - `scopeSnapshotToLevel(snapshot: WorkspaceSnapshot, level: number, visibleTaskIds?: ReadonlySet<string>): WorkspaceSnapshot`——`{ ...snapshot, tasks: 该层级且可显示的任务, dependencies: 两端都在这些任务里的依赖 }`，`progressEntries` 不动。
  - `GanttView`：
    - `levels = ganttLevels(snapshot, visibleTaskIds)`；`selectedLevel: number | null`（不持久化）；`level = selectedLevel 在 levels 里 ? selectedLevel : (levels[0] ?? 1)`。
    - `scoped = scopeSnapshotToLevel(snapshot, level, visibleTaskIds)`；`projection = buildGantt(scoped)`、`layout = computeGanttLayout(projection.rows, zoom)`、`entries` 直接来自 `projection`（不再二次过滤）、`conflictCounts` / `criticalTitles` / `RelationshipNavigator` 都用 `scoped`；`GanttTimeline dependencies={scoped.dependencies}`。
    - `GanttTaskList` 仍拿完整 `snapshot`（执行状态要按全量依赖算）。
    - 工具条新增 `<div className="gantt-level-controls" role="group" aria-label="任务层级">`，`levels` 非空时每个层级一个 `<button type="button" aria-pressed={level === candidate}>`，文字 `levelLabel(candidate)`；摘要里的「全域冲突」改为「本级冲突」。
    - 导航注册、滚动、缩放逻辑不变。

- [ ] **Step 1: 写失败的 pin**

`tests/gantt-level.test.ts`（新建）：

1. `lists only levels that have eligible tasks, ascending`——根 A、子 B、孙 C；`visibleTaskIds` 排除 C → `[1, 2]`。
2. `scopes tasks and same-level dependencies to one level`——A→B 跨级、B1→B2 同级：第 1 级只有 A 且依赖为空；第 2 级是 B1、B2 且只含 B1→B2。
3. `treats a task whose parent is missing as level one`。
4. `never loops on a parent cycle`——A 的上级是 B、B 的上级是 A：两者层级相同且有限。

`tests/gantt-workspace.test.tsx` 新增（直接渲染 `GanttView`）：

5. `shows only level-one tasks by default`——根 R、子 C1/C2、孙 G：默认只有 R 一行；按钮是 一级（`aria-pressed="true"`）、二级、三级，没有四级。
6. `switches to another level with the toolbar buttons`——点「二级」后是 C1、C2，二级按下、一级松开。
7. `draws only same-level dependency lines`——R→C1 跨级、C1→C2 同级：一级图里 `[data-dependency-id]` 为 0 条，二级图里只有 C1→C2 一条。
8. `narrows the axis, conflicts and critical path to the selected level`——二级的任务排在 2027 年、一级在 2026 年 11 月：一级图的时间轴没有 2027 年的刻度（替换掉「保留全域范围」的旧 pin，按新行为写）。
9. `falls back to the lowest level with tasks when the selected level empties`——选中二级后重渲染一份没有二级任务的快照：回到一级，一级按下。
10. `shows the empty state and no level buttons without tasks`。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/gantt-level.test.ts tests/gantt-workspace.test.tsx tests/gantt-view.test.tsx`。

- [ ] **Step 3: 实现**

按 Interfaces 实现。迁移 `tests/gantt-workspace.test.tsx`、`tests/gantt-view.test.tsx` 里因「默认只显示一级」而变的行数、关键路径、导航 pin（断言强度不降：改成显式选层级或按层级断言）。

- [ ] **Step 4: 验证**

`npx vitest run tests/gantt-level.test.ts tests/gantt-workspace.test.tsx tests/gantt-view.test.tsx tests/daily-completions.test.ts tests/daily-view.test.tsx` 全绿；`npm run typecheck`。

---

### Task 7: 任务卡片里的进度字段、历史里的字段名

**Files:**
- Modify: `src/web/components/inspector/inspector-operations.ts`、`src/web/components/inspector/SectionEditor.tsx`、`src/web/components/HistoryPanel.tsx`
- Test: `tests/inspector-operations.test.ts`、`tests/task-inspector.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `progressPairError`；现有 `EditorDraft` / `editableTaskKeys` / `makeEditorDraft` / `buildEditorFields` / `buildTaskEditOperations`。
- Produces:
  - `EditorDraft` 增加 `progressCurrent: string`、`progressTotal: string`；`editableTaskKeys` 末尾加 `'progressCurrent', 'progressTotal'`；`makeEditorDraft` 用 `task?.progressCurrent?.toString() ?? ''`；`buildEditorFields` 用 `'' → null`，否则 `Number`。
  - `export function editorProgressError(draft: EditorDraft): string | null`——对 `buildEditorFields(draft)` 的两个值调 `progressPairError`。
  - `SectionEditor`：日期与工作量之后新增 `<fieldset><legend>进度</legend><div className="inspector-form-grid">`，里面 `<label>进度当前值<input type="number" min="0" step="1" /></label>` 和 `<label>进度总数<input type="number" min="1" step="1" /></label>`；`save` 在提交前先查 `editorProgressError(draft)`，非空就 `setSaveError(...)` 并返回。
  - `HistoryPanel` 的 `fieldLabels` 增加 `progressCurrent: '进度当前值'`、`progressTotal: '进度总数'`。

- [ ] **Step 1: 写失败的 pin（RED）**

`tests/inspector-operations.test.ts` 新增：

1. `carries progress into the draft as strings`——3/5 → `{ progressCurrent: '3', progressTotal: '5' }`；null → `''`。
2. `emits both progress keys only when they change`——没改时 patch 里没有这两个键；改成 4/6 时 patch 是 `{ progressCurrent: 4, progressTotal: 6 }`；两个清空时是 `{ progressCurrent: null, progressTotal: null }`。
3. `reports an invalid progress pair in the draft`——`editorProgressError` 对 `7/5`、只填一个返回 `PROGRESS_PAIR_ERROR`，对空和 3/5 返回 `null`。

`tests/task-inspector.test.tsx` 新增：

4. `edits progress in the task card`——打开「编辑详情」看到「进度当前值」「进度总数」两个输入框；填 3 和 5 保存 → 提交 `task.update` patch `{ progressCurrent: 3, progressTotal: 5 }`。
5. `refuses an invalid progress pair in the task card`——填 7 和 5 保存 → 显示错误、不提交。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/inspector-operations.test.ts tests/task-inspector.test.tsx`。

- [ ] **Step 3: 实现并验证**

按 Interfaces 实现；上列测试全绿；`npm run typecheck`。

---

### Task 8: 真实应用旅程、文档、门禁

**Files:**
- Create: `e2e/progress-inline.spec.ts`、`e2e/gantt-levels.spec.ts`、`e2e/dates-no-year.spec.ts`
- Modify: 受影响的既有 e2e（见 Step 2）、`README.md`
- Test: 三个新 spec + 全量 e2e

**Interfaces:**
- Consumes: `e2e/fixtures.ts` 的 `e2eDatabasePath`、`e2e/reset-database.ts` 的 `resetE2EDatabase`、`e2e/inline-undo.spec.ts` 的 `commandResponse` + `Control+z` 写法、`e2e/graph-hide-completed.spec.ts` 的 `apiCommand` 种子写法。
- Produces: 三条常设旅程和 `.superpowers/mockups/` 里的截图。

- [ ] **Step 1: 写三个新 spec（先 RED）**

每个 spec：`test.beforeEach(() => resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath }))`，用 `apiCommand` 种子，`page.on('pageerror')` 收集错误并断言为空，截图存 `testInfo.outputPath` 并拷进 `.superpowers/mockups/`。

`e2e/progress-inline.spec.ts`——`[progress] 状态词 → 就地填 3/5 → 进度条 → 刷新仍在 → 撤销 → 回到状态词`：

- 种子：目标 goal；步骤 a（可推进）、b（被 a 依赖阻塞）、c（`waitingFor` 王检视）、d（已完成）；goal 自身也填 2/4。
- 行：a 显示 `进行中`、b `阻塞中`、c `等待中`；d 只有「已完成」且没有 `.concise-progress`；任何行都没有 `下一行动`；没有 `聚焦` 按钮、`当前聚焦`、`WIP 上限`。
- 点 a 的 `.concise-progress` → 填 `3`、`5` → Enter → `.concise-progress-text` 为 `3/5`，编辑器消失，卡片未打开；`/api/snapshot` 里 a 是 3/5。
- 刷新后仍是 `3/5`。
- 依赖图：a 的节点有 `.dependency-progress-fill` 和 `3/5`，goal 的标题带有 `2/4`；所有 `[data-graph-target]` 文本里没有状态词。
- Ctrl+Z（先 `commandResponse(page)` 再 `keyboard.press('Control+z')`）→ a 回到 `进行中`，快照里是 null/null。
- 填 4/6 后按 Esc → 仍是 `进行中`，快照不变；填 7/6 后 Enter → `role="alert"` 可见，快照不变；两个清空后 Enter → 仍是 `进行中`，快照不变。
- 卡片：打开 a → 编辑详情 → 填 1 和 4 → 保存 → 行显示 `1/4`。

`e2e/gantt-levels.spec.ts`——`[gantt-levels] 默认一级，按钮切换，跨级依赖不画`：

- 种子：根 r1（2026-11-01→03）、根 r2、子 c1、c2（父 r1）、孙 g1（父 c1），都排期；依赖 r1→c1（跨级）、c1→c2（同级）。
- `/?view=gantt`：按钮只有 一级、二级、三级；一级按下；任务行只有 r1、r2。
- 点「二级」→ 行是 c1、c2，`[data-dependency-id]` 恰好 1 条（c1→c2）。
- 点「三级」→ 行是 g1，依赖线 0 条。

`e2e/dates-no-year.spec.ts`——`[dates] 只读日期不带年份，没有「硬截止」，日期输入框照常保存`：

- 种子：一个 `hardDue: '2026-11-28'`、排期 11-18→11-19、`waitingFor.nextFollowUp: '2026-11-20'` 的任务；一个归档任务；一次改标题（给历史一条记录）。
- 工作台行是 `截止：11月28日`；甘特刻度文本全部匹配 `/^\d{1,2}月\d{1,2}日$/`；卡片 `.task-card-due` 是 `截止 11月28日`，`.card-row-when` 是 `11月20日`；归档行 `<time>` 匹配 `/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/`；历史 `<time>` 匹配 `/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}:\d{2}$/`。
- 四个视图里 `getByText('硬截止')` 都是 0。
- 卡片上点截止 → 输入框里是 `2026-11-28` → 改成 `2026-12-01` 保存 → 行显示 `截止：12月1日`。

- [ ] **Step 2: 迁移受影响的既有 e2e**

按新行为改期望（断言强度不降）：`e2e/execution-scanning.spec.ts`（`.concise-next-action`、`.concise-due` 文案）、`e2e/nested-hierarchy-sweep.spec.ts`（下一行动、标题带）、`e2e/scale.spec.ts`（`.focus-toggle`、下一行动、`.card-row-when`）、`e2e/workbench-flow.spec.ts`（下一行动、`.card-row-when`、动态精确时间）、`e2e/execution-layout.spec.ts`（聚焦按钮与种子）、`e2e/card-second-wave-pins.spec.ts`（focus band / 计数）、`e2e/parent-title-band.spec.ts`（`.dependency-graph-band-meta` 改成进度条不重叠）、`e2e/gantt-layout.spec.ts`（刻度文案、新增的层级按钮）、`e2e/inspector-layout.spec.ts`（hero / 动态时间）；`board-dependency-graph`、`generic-task-workflow`、`graph-size-controls`、`list-collapse`、`task-lifecycle` 里按 `图节点：…可推进` 之类匹配的 `aria-label` 正则改成不含状态词。

- [ ] **Step 3: 跑新 spec（RED→GREEN）**

`$env:WORKBENCH_E2E_PORT='3299'; npm run e2e -- e2e/progress-inline.spec.ts e2e/gantt-levels.spec.ts e2e/dates-no-year.spec.ts`。

- [ ] **Step 4: 更新 README**

英文 README：第 47–48 行（依赖图、清单行）补上「节点只画进度条、不画状态词」「行上显示进度条或状态词，点它就地填当前/总数；没有下一行动和聚焦」；在「Daily completions」之后加一节 `## Progress, dates and Gantt levels`（进度由用户填、只用于显示、可撤销；只读日期不写年份、「截止」；甘特图按层级分图、按钮切换、默认一级、跨级依赖不画）；第 97 行附近「Gantt dates come only from explicit task dates」保留。

- [ ] **Step 5: 门禁**

`npm run check` 全绿；`$env:WORKBENCH_E2E_PORT='3299'; npm run e2e` 全量全绿；截图已在 `.superpowers/mockups/`。跑完确认 3210 / 3290 / 3299 上没有残留监听。

- [ ] **Step 6: 独立评审**

用 Agent 工具派一个全新上下文的评审（`opus`），给它设计文档、计划和 `git diff`；重点让它查 Review Focus 五条、撤销/重做后的状态是否仍过命令路径校验、层级 scoping 是否漏了某条派生数据。按评审意见修复并重跑门禁。
