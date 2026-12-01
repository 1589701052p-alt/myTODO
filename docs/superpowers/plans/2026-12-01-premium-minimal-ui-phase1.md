# 高级简约 UI · Phase 1（核心日常面）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把高级简约设计语言落到核心日常面——看板（B 档卡片＋贴合视口）、执行清单（安静列表）、目标汇总、顶部/搜索筛选，去掉空占位与冗词，降低视觉密度。

**Architecture:** 纯呈现改动：组件 JSX 文案/结构＋CSS token。不动 `src/shared` 领域逻辑、`src/server`、命令与数据。干预信息（阻塞/等待/证据冲突/到期）以色点＋一行事实保留主视图可见；次要信息收进详情/⋯菜单；键盘与无障碍语义保留。

**Tech Stack:** React 19、TypeScript、Vite、Vitest、Testing Library、Playwright；不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-01-premium-minimal-ui-design.md`

**前置：** 字段解耦（`docs/superpowers/plans/2026-12-01-inspector-field-decoupling.md`）已批准、须先独立执行完成。本计划不碰检查器编辑链路。Phase 2（详情/地图/甘特/历史）另出计划，排在字段解耦之后。

## Global Constraints

- 纯呈现：只改 `src/web` 组件 JSX/CSS；不改 `src/shared`/`src/server`/命令/数据模型。
- 不删功能：所有能力仍可达（详情/⋯菜单）；干预信息主视图可见。
- 无障碍不回归：aria-label/visually-hidden/键盘路径（聚焦切换、x 比较、阶段菜单、j/k 导航、焦点圈定）保留。
- 性能不回归：虚拟化、120 任务/200 依赖/600 进展、1440×900 首屏 ≥12 执行行、筛选 <100ms。
- 中文标签；命令/类型名英文。
- 测试不得读写 `data/workbench.db`；仅隔离库。
- 断言冗词的现有测试同步更新为断言新呈现＋保留的无障碍语义。
- 每个提交信息末尾添加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## Review Focus

1. **干预信息被降噪藏掉：** 阻塞/等待/证据冲突/到期任务仍一眼可见（色点＋一行事实），不得只剩 ⋯ 菜单。由 Task 4 的干预可见性测试固定。
2. **去空占位误删真实信息：** 有截止/证据/必需验收时仍显示；仅空值不显示。由 Task 4 的「有值显示／空值隐藏」成对测试固定。
3. **键盘/焦点回归：** 聚焦切换、x 比较、阶段菜单、行导航仍直接可达。由 Task 4 保留 comparison-keyboard 与 agenda 键盘测试固定。
4. **看板适配破坏拖曳/阶段变更：** 隐藏空阶段默认开但可展开；拖曳与阶段菜单仍工作；横滚定位条不修改任务。由 Task 2 的 board-layout 测试固定。
5. **性能/虚拟化回归：** 长清单仍虚拟化、首屏 ≥12 行。由 Task 4 运行 scale/execution-layout e2e 固定。

---

### Task 1: 视觉 token 与看板卡片 B 档

**Files:**
- Modify: `src/web/styles.css`（新增 `:root` 视觉 token；`.board-card*` 样式）
- Modify: `src/web/components/BoardCard.tsx:150-231`
- Test: `tests/board-card-simplification.test.tsx`

**Interfaces:**
- Consumes: `Task`、`getAvailability`、`summarizeTaskProgress`、现有 `formatNextAction`/`formatTaskTitle`。
- Produces: CSS token（`--bg:#f7f8fa; --surface:#fff; --border:#e6e9f0; --text:#1f2937; --text-2:#6b7280; --text-3:#9ca3af; --accent:#4f46e5; --ok:#22c55e; --warn:#f59e0b; --info:#3b82f6; --alert:#ef4444; --muted:#d1d5db; --radius:12px`）；B 档卡片＝状态点＋标题＋下一步＋一行关键事实。

- [ ] **Step 1: 写失败测试**

在 `board-card-simplification.test.tsx` 新增/更新断言：卡片不含文本「执行状态：」「拖动」；含状态点（`[data-status-dot]` 或 `.board-card-dot`）；下一行动直接显示（无「下一行动：」前缀，除非与标题不同）；关键事实行仅显示真实存在的一项（有 hardDue 显示截止、无则不显示「未设置」）；关系/证据/清单/添加关系收进 `<details>` 或 ⋯，不在主卡面堆叠。保留拖曳 handle 的 aria-label 与键盘可达。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/board-card-simplification.test.tsx`
Expected: FAIL（仍含「执行状态：」「拖动」与堆叠字段）。

- [ ] **Step 3: 实现 token 与 B 档卡片**

`styles.css` 增 `:root` token 并把 `.board-card*` 改用 token（弱边框、12px 圆角、轻阴影、层级字号）。`BoardCard.tsx`：状态行改为色点（`availability.status` 映射 token 色）＋去掉「执行状态：」前缀；「拖动」文字按钮改为 grip 图标（保留 aria-label/键盘）；下一行动去前缀；事实行只 join 真实存在项；关系/证据/清单/添加关系移入折叠区。保留 `data-task-id`/`data-primary-task`/拖曳/阶段 select/打开。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/board-card-simplification.test.tsx tests/structure-board-views.test.tsx && npm run typecheck`
Expected: PASS，typecheck 无错误。

- [ ] **Step 5: 提交**

```bash
git add src/web/styles.css src/web/components/BoardCard.tsx tests/board-card-simplification.test.tsx
git commit -m "feat: minimal board card with visual tokens"
```

### Task 2: 看板贴合视口（聚焦空阶段＋弹性列宽＋横滚定位条）

**Files:**
- Modify: `src/web/views/BoardView.tsx:61,119-148,196-217`
- Modify: `src/web/components/BoardColumn.tsx`
- Modify: `src/web/styles.css:770,1097`（`.board-stages` 列宽）
- Test: `tests/board-stage-layout.test.tsx`
- Test: `e2e/board-layout.spec.ts`

**Interfaces:**
- Consumes: Task 1 token；现有 `BoardColumn`/`WORKFLOWS`/`getWorkflow`。
- Produces: `hideEmpty` 默认 `true`；`.board-stages` 弹性列宽 `grid-auto-columns: minmax(min(220px,100%),1fr)`；溢出时渲染阶段定位条（按钮 `scrollIntoView`，不改任务）。

- [ ] **Step 1: 写失败测试**

`board-stage-layout.test.tsx`：默认隐藏空阶段（空列不渲染）；勾选「显示空阶段」后空列出现；有任务列弹性平分容器。`e2e/board-layout.spec.ts`：更新旧的「必须溢出」断言为「默认聚焦有任务阶段、可展开」；展开后横滚定位条存在且点击滚动到对应列、不产生写命令。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/board-stage-layout.test.tsx`
Expected: FAIL（hideEmpty 默认 false）。

- [ ] **Step 3: 实现适配**

`BoardView.tsx`：`useState(true)` 默认隐藏空阶段；筛选区文案降噪（见 Task 5）；当 `.board-stages` scrollWidth>clientWidth 时渲染阶段定位条（每阶段一个按钮，onClick `scrollIntoView({inline:'start'})`）。`styles.css`：列宽改弹性 minmax。保留拖曳 DndContext 与阶段变更逻辑。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/board-stage-layout.test.tsx tests/structure-board-views.test.tsx && npm run typecheck && npm run e2e -- e2e/board-layout.spec.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/views/BoardView.tsx src/web/components/BoardColumn.tsx src/web/styles.css tests/board-stage-layout.test.tsx e2e/board-layout.spec.ts
git commit -m "feat: fit board to viewport with focused stages"
```

### Task 3: 目标汇总紧凑与看板说明降噪

**Files:**
- Modify: `src/web/components/ParentRollup.tsx:107-159`
- Modify: `src/web/views/BoardView.tsx:146-148,166-170`
- Test: `tests/structure-board-views.test.tsx`

**Interfaces:**
- Consumes: `summarizeTaskProgress`、Task 1 token。
- Produces: 目标汇总主视图压成「标题＋一行进度（done/total · ready 可推进）」；阶段分布/总计明细/步骤顺序/证据收进 `<details>`；干预（证据冲突/待确认完成）仍主视图可见。

- [ ] **Step 1: 写失败测试**

`structure-board-views.test.tsx`：汇总主视图含一行进度；不含展开的「总计 … 已废弃 … 已归档」明细（收进 details）；证据冲突/「所有步骤已完成，待确认完成」仍可见；步骤顺序可展开且上移/下移仍工作。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/structure-board-views.test.tsx`
Expected: FAIL（明细仍主视图堆叠）。

- [ ] **Step 3: 实现紧凑汇总**

`ParentRollup.tsx`：主视图保留标题＋一行进度＋干预提示；阶段分布/总计/availability 明细/步骤顺序/证据详情移入 details。`BoardView.tsx`：视图说明句改 visually-hidden；目标汇总区说明句去除。保留新建子任务/查看目标/打开下一行动入口。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/structure-board-views.test.tsx tests/lifecycle-projections.test.tsx && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/ParentRollup.tsx src/web/views/BoardView.tsx tests/structure-board-views.test.tsx
git commit -m "feat: compact goal rollup and quiet board copy"
```

### Task 4: 执行清单安静列表

**Files:**
- Modify: `src/web/components/TaskRow.tsx:94-145`
- Modify: `src/web/views/AgendaView.tsx:75-90,343-360`
- Modify: `src/web/styles.css`（`.execution-row*` 列表化）
- Test: `tests/agenda-execution.test.tsx`
- Test: `tests/comparison-keyboard.test.tsx`
- Test: `e2e/execution-scanning.spec.ts`

**Interfaces:**
- Consumes: `ExecutionRowData`、`FocusToggle`、`QuickActionButton`、Task 1 token。
- Produces: 安静行＝色点＋标题＋一行下一步＋右侧关键事实 chip（仅真实存在）＋⋯菜单；去「目标：独立任务」「截止：未设置」「暂无外部证据」「必需完成条件：未设置」空占位；4 按钮→主操作＋⋯；干预（等待/阻塞/前置/到期）以一行事实保留可见。

- [ ] **Step 1: 写失败测试**

`agenda-execution.test.tsx`：空值不渲染「暂无外部证据」「截止：未设置」「目标：独立任务」「必需完成条件：未设置」；有 hardDue/证据/必需验收时仍显示对应 chip；干预行含等待/阻塞/前置一行事实且色点为 alert/warn；⋯菜单含证据/等待/详情入口。`comparison-keyboard.test.tsx`：聚焦切换与 x 比较仍直接可达（不藏进 ⋯）。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/agenda-execution.test.tsx`
Expected: FAIL（空占位仍在）。

- [ ] **Step 3: 实现安静行**

`AgendaView.tsx`：`dueLabel` 无值返回 `null`、`evidenceLabel` 无证据返回 `null`、`goalLabel` 根任务返回 `null`、`criteriaLabel` 无必需验收返回 `null`；去掉 7 列 `execution-column-header`（改 visually-hidden 表头供屏幕阅读器）；controls 说明句 visually-hidden。`TaskRow.tsx`：列表化布局（色点＋标题＋下一步＋事实 chip＋⋯）；空值不渲染；证据/等待/详情收进 ⋯（保留 aria）；保留 FocusToggle/compare/x 键盘/前置链接/干预事实区。`styles.css`：`.execution-row` 改安静列表行。

- [ ] **Step 4: 验证（含键盘与性能）**

Run: `npm test -- tests/agenda-execution.test.tsx tests/comparison-keyboard.test.tsx tests/agenda-application-intent.test.tsx && npm run typecheck && npm run e2e -- e2e/execution-scanning.spec.ts`
Expected: PASS；虚拟化/首屏行数不回归。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/TaskRow.tsx src/web/views/AgendaView.tsx src/web/styles.css tests/agenda-execution.test.tsx tests/comparison-keyboard.test.tsx e2e/execution-scanning.spec.ts
git commit -m "feat: quiet execution list without empty placeholders"
```

### Task 5: 顶部与搜索筛选降噪

**Files:**
- Modify: `src/web/components/AppHeader.tsx:24`
- Modify: `src/web/components/FilterBar.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/workspace-shell.test.tsx`

**Interfaces:**
- Consumes: 现有 `AppHeader` 溢出菜单、`FilterBar`、Task 1 token。
- Produces: `sync-note` 长句移除（同步状态收进 tooltip/aria）；搜索收进图标展开框；筛选标签去冗词（placeholder/aria 保留）；「更多筛选/清除/筛选库」文案降噪。

- [ ] **Step 1: 写失败测试**

`workspace-shell.test.tsx`：顶部不含「聚焦窗口时同步 · 每 3 秒自动同步」长句（同步状态仍可经 aria/tooltip 获取）；导出/同步仍在「更多操作」菜单可达；搜索/筛选控件 aria-label 保留。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/workspace-shell.test.tsx`
Expected: FAIL（长句仍在）。

- [ ] **Step 3: 实现降噪**

`AppHeader.tsx`：删 `sync-note` 长句，同步状态以 title/aria 表达。`FilterBar.tsx`：搜索图标化、筛选标签用 placeholder/aria、清除/更多筛选文案精简。保留全部筛选功能与键盘。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/workspace-shell.test.tsx tests/filter-tasks.test.ts && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/AppHeader.tsx src/web/components/FilterBar.tsx src/web/styles.css tests/workspace-shell.test.tsx
git commit -m "feat: quiet header and search filters"
```

## 整体验证（Phase 1 完成后）

Run: `npm run check && npm run e2e`
Expected: typecheck、全部单元/组件、生产构建 PASS；完整浏览器套件 PASS（系统 Chrome，隔离库）。随后整分支独立复审。Phase 2（详情/地图/甘特/历史）另出计划。