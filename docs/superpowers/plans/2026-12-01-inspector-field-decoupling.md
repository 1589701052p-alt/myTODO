# 检查器字段解耦（期望结果退出主编辑）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把已批准的"一个概念只问一次"原则落实到编辑/概览视图——编辑表单收敛为"下一行动＋补充说明"，期望结果（outcome）退出检查器主编辑、仅作只读遗留保留。

**Architecture:** 仅改检查器编辑链路（`inspector-operations.ts` 的 draft/可编辑集/字段构造）与编辑表单 `SectionEditor.tsx`，使保存绝不 emit outcome；概览 `InspectorOverview.tsx` 把旧 outcome 降级为只读"期望结果（旧）"。命令层、模型、导出、历史的 outcome 全部保持不变；顺带清理已不再产生的 `missing-outcome` 死代码。

**Tech Stack:** TypeScript、React 19、Vitest、Testing Library；不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-01-inspector-field-decoupling-design.md`

## Global Constraints

- 所有写入经 `CommandService.execute(actor, envelope)`；检查器只是不再 emit outcome 字段，不新增绕过变更集的通道。
- 命令层 outcome 兼容不变：`task.create` / `task.update` 仍接受 outcome（`commands.ts` / `command-service.ts` / `export.ts` / `HistoryPanel.tsx` 不改）。
- 旧 outcome 数据保留、导出、历史、撤销不回归；不删除、不迁移、保存不得静默清空或覆盖。
- 不破坏 `QuickActions.tsx` 等待编辑链路（复用 `makeEditorDraft` / `buildTaskEditOperations`，只取 `waitingFor`）。
- 中文界面标签；命令与类型名保持英文。
- 测试不得读写 `data/workbench.db`；仅用隔离库。
- 每个提交信息末尾添加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## Review Focus

1. **保存含旧 outcome 的任务时静默清空/覆盖 outcome：** 任何编辑提交都不得包含 outcome patch。由 Task 1 的 `inspector-operations` "excludes the legacy outcome" 测试与 `task-inspector` 并发用例的精确 patch 断言固定。
2. **移除 outcome 后 QuickActions 等待链路损坏：** 等待提交仍只 emit `waitingFor`，typecheck 通过。由 Task 1 保留的 waiting 测试与 `npm run typecheck` 固定。
3. **空/纯空白 outcome 在概览出现空遗留行：** 仅当 `outcome.trim()` 非空才显示。由 Task 2 的概览空值测试固定。
4. **移除 `missing-outcome` 类型致 `Record` 标签/徽章投影 typecheck 失败或警告回归：** 无"缺少期望结果"警告、typecheck 通过。由 Task 2 运行 `dependency-relations` / `structure-board-views` / `task-map` 测试与 typecheck 固定。
5. **命令层 outcome 兼容被误删（AI/旧调用 `task.update outcome`）：** 命令层测试不改且仍 PASS。由 Task 1 验证步骤运行 `command-service.test.ts` / `dependencies.test.ts` 固定。

---

### Task 1: outcome 退出检查器编辑链路

**Files:**
- Modify: `src/web/components/inspector/inspector-operations.ts:16,37,49,92`
- Modify: `src/web/components/inspector/SectionEditor.tsx:86-88`
- Test: `tests/inspector-operations.test.ts`
- Test: `tests/task-inspector.test.tsx:581-619`

**Interfaces:**
- Consumes: `Task`（模型仍含 outcome）、`TaskCreateInput` / `TaskPatch`（outcome 可选，不变）、现有 `makeEditorDraft` / `buildTaskEditOperations`。
- Produces: `EditorDraft` 不再含 `outcome`；`editableTaskKeys` 不再含 `'outcome'`；`makeEditorDraft` 返回值不含 outcome；`buildTaskEditOperations` 任何 activeKeys 组合都不 emit outcome patch。`SectionEditor` 编辑表单标签为 `补充说明（可选）`（写入 description）与 `下一行动`，无 `期望结果` 可编辑框。

- [ ] **Step 1: 写失败测试**

在 `tests/inspector-operations.test.ts` 顶部 import 增加 `editableTaskKeys`，并新增用例：

```ts
it('excludes the legacy outcome from the editable inspector fields', () => {
  expect(editableTaskKeys).not.toContain('outcome')
  expect(makeEditorDraft(makeTask({ outcome: '旧结果' }))).not.toHaveProperty('outcome')
  const opening = makeTask({ outcome: '旧结果', nextAction: '旧行动' })
  const draft = { ...makeEditorDraft(opening), nextAction: '新行动' }
  expect(buildTaskEditOperations(opening, draft, opening.criteria, opening.checklist)).toEqual([
    { type: 'task.update', taskId: opening.id, patch: { nextAction: '新行动' } },
  ])
})
```

同文件第一个用例（`diffs against the immutable opening task...`）删除 draft 中的 `outcome: '不应由等待区段 emitted',` 一行（outcome 不再是编辑字段）；opening 仍保留 `outcome: '打开时结果'` 作为遗留数据，其余断言不变。

在 `tests/task-inspector.test.tsx` 的 `keeps concurrent fields and items outside the active edit unemitted` 用例中：opening 增加 `description: '原始说明'`，refreshed 增加 `description: '其他窗口说明'`（两者仍保留各自 outcome 值作为遗留数据）；把第 613 行替换为：

```ts
expect(screen.getByLabelText('补充说明（可选）')).toHaveValue('原始说明')
```

保存断言（仅 emit `{ nextAction: '本地修改的行动' }`）保持不变。

- [ ] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/inspector-operations.test.ts tests/task-inspector.test.tsx`

Expected: FAIL——`editableTaskKeys` 仍含 outcome；编辑表单仍是 `任务描述` 标签且存在 `期望结果` 框，`getByLabelText('补充说明（可选）')` 找不到。

- [ ] **Step 3: 实现编辑链路移除 outcome**

`inspector-operations.ts`：从 `EditorDraft` 接口删除 `outcome: string`；从 `editableTaskKeys` 数组删除 `'outcome'`；从 `makeEditorDraft` 返回对象删除 `outcome` 行；从 `buildEditorFields` 返回对象删除 `outcome: draft.outcome` 行。`buildEditorFields` 返回类型仍为 `TaskCreateInput`（outcome 可选，创建路径由命令层缺省为 `''`）。

`SectionEditor.tsx`：删除第 87 行 `期望结果` textarea；把第 86 行标签文案 `任务描述` 改为 `补充说明（可选）`（仍绑定 `draft.description`）；保留第 88 行 `下一行动`。其余字段与顺序不变。`QuickActions.tsx` 不改（仅用 waiting 字段，移除 outcome 后 typecheck 仍通过）。

- [ ] **Step 4: 验证编辑链路与命令层兼容**

Run: `npm test -- tests/inspector-operations.test.ts tests/task-inspector.test.tsx tests/command-service.test.ts tests/dependencies.test.ts && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误；命令层 outcome 用例（`command-service` / `dependencies`）未改且仍通过。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/inspector/inspector-operations.ts src/web/components/inspector/SectionEditor.tsx tests/inspector-operations.test.ts tests/task-inspector.test.tsx
git commit -m "refactor: retire outcome from inspector edit chain"
```

### Task 2: 旧 outcome 只读遗留展示与 missing-outcome 死代码清理

**Files:**
- Modify: `src/web/components/inspector/InspectorOverview.tsx:41`
- Modify: `src/shared/task-map.ts:3-7`
- Modify: `src/web/components/GoalTreeNode.tsx:17-22`
- Test: `tests/task-inspector.test.tsx`

**Interfaces:**
- Consumes: `Task.outcome`（模型字段不变）、现有 `.inspector-muted` 样式（`styles.css:4528`，复用，不新增 CSS）、`TaskMapBadge` 联合类型。
- Produces: 概览仅在 `task.outcome.trim()` 非空时渲染只读 `<p className="inspector-muted"><strong>期望结果（旧）：</strong>{task.outcome}</p>`，置于 `inspector-facts` dl 之后（降级，不与下一行动/补充说明并列）；`TaskMapBadge` 不再含 `'missing-outcome'`，`GoalTreeNode` badgeLabels 同步删除该键。

- [ ] **Step 1: 写失败测试**

在 `tests/task-inspector.test.tsx` 概览相关 describe 中新增：

```ts
it('shows a legacy outcome read-only only when present', () => {
  const task = makeTask({ id: 'legacy', title: '旧任务', outcome: '旧期望结果', nextAction: '旧行动' })
  const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
  renderInspector({ task, snapshot })
  const inspector = screen.getByRole('complementary', { name: '任务检查器：旧任务' })
  expect(inspector).toHaveTextContent('期望结果（旧）：旧期望结果')
})

it('omits the legacy outcome line when outcome is empty or whitespace', () => {
  for (const outcome of ['', '   ']) {
    const task = makeTask({ id: 'no-outcome', title: '无结果任务', outcome, nextAction: '行动' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
    const view = renderInspector({ task, snapshot })
    expect(screen.queryByText(/期望结果（旧）/)).not.toBeInTheDocument()
    view.unmount()
  }
})
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/task-inspector.test.tsx -t "legacy outcome"`

Expected: FAIL——概览仍显示 `期望结果：`（无"（旧）"），`期望结果（旧）：旧期望结果` 断言不通过。

- [ ] **Step 3: 实现只读遗留展示与死代码清理**

`InspectorOverview.tsx`：删除第 41 行原 `期望结果` 行；在 `inspector-facts` dl 之后新增仅当 `task.outcome.trim()` 非空时渲染的 `<p className="inspector-muted"><strong>期望结果（旧）：</strong>{task.outcome}</p>`。

`task-map.ts`：从 `TaskMapBadge` 联合删除 `'missing-outcome'`（`getBadges` 本就不产生它，无需改逻辑）。

`GoalTreeNode.tsx`：从 `badgeLabels: Record<TaskMapBadge, string>` 删除 `'missing-outcome': '缺少期望结果'` 键（与类型同步，保持 typecheck）。

- [ ] **Step 4: 验证概览、徽章投影与回归守卫**

Run: `npm test -- tests/task-inspector.test.tsx tests/task-map.test.ts tests/dependency-relations.test.ts tests/structure-board-views.test.tsx && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误；`dependency-relations`（空遗留 outcome 不产生 missing-outcome）与 `structure-board-views`（无"缺少期望结果"文本）回归守卫仍通过。

- [ ] **Step 5: 提交**

```bash
git add src/web/components/inspector/InspectorOverview.tsx src/shared/task-map.ts src/web/components/GoalTreeNode.tsx tests/task-inspector.test.tsx
git commit -m "refactor: show legacy outcome read-only and drop dead badge"
```

## 整体验证（两个任务完成后）

Run: `npm run check && npm run e2e`

Expected: typecheck、全部单元/组件测试、生产构建 PASS；完整浏览器套件 PASS（系统 Chrome，隔离 `data/workbench.e2e.db`，不访问 `data/workbench.db`）。随后做一次整分支独立复审。