# 高级简约 UI · Phase 2（详情/地图/甘特/历史）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把已批准的高级简约设计语言（6 规则＋token）套用到剩余界面——任务详情概览、任务地图、甘特图、修改历史，去空占位与整句说明，降低密度。

**Architecture:** 纯呈现：组件 JSX 文案/结构＋CSS token。不动领域/命令/数据。详情基于已落地的字段解耦（outcome 只读遗留）。干预/审计信息保留可见；整句说明转 visually-hidden 供屏幕阅读器。

**Tech Stack:** React 19、TypeScript、Vitest、Testing Library、Playwright；不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-01-premium-minimal-ui-design.md`（§9 各界面应用）

**前置：** Phase 1 已完成（HEAD 1e43370）。字段解耦已落地。

## Global Constraints

- 纯呈现：只改 `src/web` JSX/CSS；不动 `src/shared`/`src/server`/命令/数据。
- 不删功能/审计信息：历史 diff、地图层级提醒、甘特冲突保留；空占位去除不误删真实值。
- 无障碍不回归：aria/visually-hidden/键盘保留。
- 中文标签；测试不得读写 `data/workbench.db`。
- 断言冗词的测试同步更新。
- 提交署名 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## Review Focus

1. **去空占位误删真实值：** 详情有日期/预估时仍显示；仅 null 不显示。由 Task 1 成对测试固定。
2. **地图干预信息被藏：** 层级提醒/证据冲突/缺字段徽章保留可见。由 Task 2 测试固定。
3. **历史审计完整性：** diff 行/撤销/原因保留；仅说明句降噪。由 Task 4 运行 history-view 固定。
4. **甘特冲突/排期信息保留：** 仅说明句降噪，冲突列表不动。由 Task 3 运行 gantt-workspace 固定。
5. **无障碍说明可达：** view-description 转 visually-hidden 后屏幕阅读器仍可获取。由 aria/文本存在断言固定。

---

### Task 1: 详情概览去空占位

**Files:**
- Modify: `src/web/components/inspector/InspectorOverview.tsx:20-22,42-54`
- Test: `tests/task-inspector.test.tsx`

**Interfaces:**
- Consumes: `Task`、现有 dl 结构、`.inspector-muted`。
- Produces: `inspector-facts` dl 仅渲染真实存在的项（日期 null/预估 null 不渲染「未设置」行）；优先级与必需验收保留。

- [ ] **Step 1: 写失败测试**

`task-inspector.test.tsx` 新增：一个无日期/无预估的任务，概览 dl 不含「未设置」；有 hardDue/estimateMinutes 的任务仍显示对应值。

```ts
it('omits unset facts from the overview while keeping real values', () => {
  const bare = makeTask({ id: 'bare', title: '空任务', nextAction: '推进' })
  const snap: WorkspaceSnapshot = { revision: 1, tasks: [bare], dependencies: [], progressEntries: [] }
  const view = renderInspector({ task: bare, snapshot: snap })
  expect(screen.queryByText('未设置')).not.toBeInTheDocument()
  view.unmount()
  const full = makeTask({ id: 'full', title: '满任务', hardDue: '2026-12-01', estimateMinutes: 60, nextAction: '推进' })
  renderInspector({ task: full, snapshot: { revision: 1, tasks: [full], dependencies: [], progressEntries: [] } })
  expect(screen.getByText('2026-12-01')).toBeInTheDocument()
  expect(screen.getByText('60 分钟')).toBeInTheDocument()
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/task-inspector.test.tsx -t "omits unset facts"`
Expected: FAIL（dl 仍含「未设置」）。

- [ ] **Step 3: 实现去空项**

`InspectorOverview.tsx`：把 dl 内日期/预估项改为条件渲染（值非 null 才渲染该行）；删除 `dateValue` 的「未设置」回退用法（保留函数或inline）。优先级、必需验收保留。outcome 只读遗留行不动。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/task-inspector.test.tsx && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/inspector/InspectorOverview.tsx tests/task-inspector.test.tsx
git commit -m "feat: omit unset facts from inspector overview"
```

### Task 2: 任务地图降噪

**Files:**
- Modify: `src/web/components/GoalTreeNode.tsx:181-185`
- Modify: `src/web/views/TaskMapView.tsx:277-279`
- Modify: `src/web/styles.css`（map token）
- Test: `tests/task-map-workspace.test.tsx`

**Interfaces:**
- Consumes: `formatLatestEvidence`、现有 map 结构。
- Produces: 节点无证据时不渲染「暂无外部证据」；有证据/冲突仍显示；地图 view-description 转 visually-hidden。

- [ ] **Step 1: 写失败测试**

`task-map-workspace.test.tsx`：无证据节点不含「暂无外部证据」；有证据节点仍显示来源；层级提醒/冲突保留。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/task-map-workspace.test.tsx`
Expected: FAIL（仍含「暂无外部证据」）。

- [ ] **Step 3: 实现降噪**

`GoalTreeNode.tsx`：map-leaf-evidence 仅当 latestEvidence 存在渲染（去掉「暂无外部证据」回退）；冲突提醒保留。`TaskMapView.tsx`：view-description 改 visually-hidden。map 徽章/层级提醒不动。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/task-map-workspace.test.tsx tests/structure-board-views.test.tsx && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/GoalTreeNode.tsx src/web/views/TaskMapView.tsx src/web/styles.css tests/task-map-workspace.test.tsx
git commit -m "feat: quiet task map nodes and description"
```

### Task 3: 甘特图降噪

**Files:**
- Modify: `src/web/views/GanttView.tsx:230-232`
- Modify: `src/web/styles.css`（gantt token）
- Test: `tests/gantt-workspace.test.tsx`

**Interfaces:**
- Consumes: 现有 gantt 结构。
- Produces: gantt view-description 转 visually-hidden；冲突/排期/图例保留。

- [ ] **Step 1: 写失败测试**

`gantt-workspace.test.tsx`：说明句不在可见文本（visually-hidden），但冲突列表/排期摘要保留。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/gantt-workspace.test.tsx`
Expected: FAIL（说明句仍可见 className view-description）。

- [ ] **Step 3: 实现降噪**

`GanttView.tsx`：view-description 改 visually-hidden。其余不动。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/gantt-workspace.test.tsx && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/views/GanttView.tsx src/web/styles.css tests/gantt-workspace.test.tsx
git commit -m "feat: quiet gantt description"
```

### Task 4: 修改历史降噪

**Files:**
- Modify: `src/web/components/HistoryPanel.tsx:267-269`
- Modify: `src/web/styles.css`（history token）
- Test: `tests/history-view.test.tsx`

**Interfaces:**
- Consumes: 现有 history 结构。
- Produces: history view-description 转 visually-hidden；diff/撤销/原因/审计保留。

- [ ] **Step 1: 写失败测试**

`history-view.test.tsx`：说明句 visually-hidden；diff 行与撤销按钮保留。

- [ ] **Step 2: 运行确认失败**

Run: `npm test -- tests/history-view.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现降噪**

`HistoryPanel.tsx`：view-description 改 visually-hidden。审计内容不动。

- [ ] **Step 4: 验证**

Run: `npm test -- tests/history-view.test.tsx && npm run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/HistoryPanel.tsx src/web/styles.css tests/history-view.test.tsx
git commit -m "feat: quiet history description"
```

## 整体验证（Phase 2 完成后）

Run: `npm run check && npm run e2e`
Expected: 全部 PASS。随后整分支独立复审（范围 1e43370..HEAD）。