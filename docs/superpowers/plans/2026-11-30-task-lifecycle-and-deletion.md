# Task Lifecycle Closure and Permanent Deletion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为现有工作台补齐废弃、恢复、重开、归档取消和带多次确认的永久删除，并保证状态、关联数据、历史、撤销及所有视图形成闭环。

**Architecture:** 在现有 `CommandService` 中实现生命周期和删除命令，使用共享纯函数计算唯一删除范围；SQLite、变更集和撤销继续作为唯一持久化与恢复机制。React 检查器提供生命周期操作和独立的两步删除对话框，工作区在成功后清理失效选择、比较、关注和焦点状态。

**Tech Stack:** Node.js 24+、TypeScript、React 19、Fastify、Zod、`node:sqlite`、Vitest、Testing Library、Playwright；不新增运行时依赖。

**Spec:** `docs/superpowers/specs/2026-11-30-task-lifecycle-and-deletion-design.md`

## Global Constraints

- 所有写入必须经过 `CommandService.execute(actor, envelope)`、Zod 校验、业务校验、工作区版本检查和一次原子提交。
- `Lifecycle` 为 `inbox | active | done | archived | discarded`；既有 `archived` 数据不得迁移为 `discarded`。
- `task.archive` 只接受 `inbox` / `active`；`done` 必须先重开，`discarded` 只能恢复或永久删除。
- `discarded` 默认从日常视图隐藏，不可推进、拖曳或接受未完成子任务，也不能被当作已完成前置任务。
- 永久删除命令只能是 `{ type: 'task.delete'; taskId: string; confirmation: '永久删除' }`，且必须作为一个 envelope 中唯一的 operation。
- 只有 `HUMAN_ACTOR` 对应的本地所有者可永久删除；AI 不得通过直接调用服务绕过此限制。
- 删除覆盖目标及全部后代、相关依赖和进展记录；树外相关任务不得删除，指向被删任务的树外 `originTaskId` 只清空并留痕。
- 永久删除不得删除任何历史变更集；删除前快照为撤销保留，界面不得宣称这是审计数据擦除。
- 删除确认后发生版本冲突时不得自动重试；对话框必须回到第一步并清空确认文本。
- 使用中文界面标签和可操作错误信息，命令及类型名称保持英文。
- 遵循现有 Node.js 版本、测试栈和本地回环 API 边界；测试不得使用或重置 `data/workbench.db`。
- 每个提交的信息末尾按环境要求添加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## Review Focus

1. **异常父子循环、重复 ID 或缺失根任务：** 删除影响计算必须终止、去重且不改输入；由 Task 3 的 `task-deletion-impact` 循环、缺失根和不可变性测试固定。
2. **跨子树关联与来源引用：** 只能删除目标子树数据，外部关联任务保留且来源引用可撤销恢复；由 Task 3 的影响测试和 Task 4 的级联/撤销测试固定。
3. **非所有者、错误确认文本、批量夹带和过期 revision：** 都必须零写入；由 Task 4 的权限、schema、sole-operation 和冲突测试固定。
4. **删除当前选中、比较或关注任务，以及确认期间并发更新：** 界面不得保留死链接或复用旧确认；由 Task 6 的工作区清理和版本变化重置测试固定。
5. **键盘、移动端、取消和重复点击：** 不应意外删除、逃逸焦点或提交两次；由 Task 5、Task 6 和 Task 7 的组件及真实浏览器测试固定。

---

### Task 1: 生命周期命令与转换规则

**Files:**
- Modify: `src/shared/model.ts:1-3`
- Modify: `src/shared/commands.ts:22-46,118-179`
- Modify: `src/server/command-service.ts:255-467`
- Modify: `src/web/components/inspector/InspectorOverview.tsx:16-18`
- Modify: `src/web/components/HistoryPanel.tsx:51-69`
- Test: `tests/task-lifecycle-commands.test.ts`
- Test: `tests/progress-commands.test.ts`
- Test: `tests/review-command-rules.test.ts`

**Interfaces:**
- Consumes: 现有 `CommandService`、`Task`、`Actor`、`HUMAN_ACTOR` 和 `tests/harness.ts` 的 `createCommandHarness`。
- Produces:
  ```ts
  type Lifecycle = 'inbox' | 'active' | 'done' | 'archived' | 'discarded'
  type Operation =
    | { type: 'task.discard'; taskId: string; reason?: string }
    | { type: 'task.restore'; taskId: string }
    | { type: 'task.reopen'; taskId: string }
    // 以及既有操作
  ```
- Produces: `discarded` 的中文标签“已废弃”，供后续投影和界面任务使用。

- [x] **Step 1: 写生命周期命令的失败测试**

在 `task-lifecycle-commands.test.ts` 覆盖：`active → discarded → active`、`archived → discarded`、`archived → active`、`done → active`；恢复/重开保留 `stageId` 和其他字段。断言废弃原因保存在 `operations[0].reason`，每次 `revision`、`updatedAt` 和 `changeset` 正常更新。

再覆盖拒绝规则：`done` 不能直接废弃或归档，`discarded` 不能归档，`active` 不能恢复/重开，`discarded` 不能直接完成；每次拒绝后快照、revision、历史长度和 `commitCount` 不变。把现有 `done` / `archived` 的阶段变更、新建子任务和移动保护用例扩展为 `discarded`。增加 AI 可执行可审计的废弃/恢复测试。

- [x] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/task-lifecycle-commands.test.ts`

Expected: FAIL，新操作未通过 schema 或没有对应命令实现。

- [x] **Step 3: 实现模型、schema 和状态转换**

在 `commands.ts` 为三个操作添加严格 Zod schema；在 `command-service.ts` 按设计转换表实现，并让现有 `task.archive` 只接受 `inbox` / `active`。为已完成直接废弃等拒绝路径提供明确中文提示。

把 `done || archived` 的阶段、父任务、移动和完成限制扩展为包含 `discarded`；文案根据实际状态区分“已完成”“已归档”“已废弃”。补齐两个现有 `Record<Task['lifecycle'], string>` 的 `discarded` 标签，使类型检查保持通过。

- [x] **Step 4: 验证领域规则及回归**

Run: `npm test -- tests/task-lifecycle-commands.test.ts tests/progress-commands.test.ts tests/review-command-rules.test.ts && npm run typecheck`

Expected: 所有测试 PASS，TypeScript 无错误。

- [x] **Step 5: 提交**

```bash
git add src/shared/model.ts src/shared/commands.ts src/server/command-service.ts src/web/components/inspector/InspectorOverview.tsx src/web/components/HistoryPanel.tsx tests/task-lifecycle-commands.test.ts tests/progress-commands.test.ts tests/review-command-rules.test.ts
git commit -m "feat: add explicit task lifecycle transitions"
```

### Task 2: 已废弃状态的统一投影

**Files:**
- Modify: `src/shared/availability.ts`
- Modify: `src/shared/agenda.ts`
- Modify: `src/shared/progress-summary.ts`
- Modify: `src/web/workspace/filter-tasks.ts:121-146`
- Modify: `src/web/components/FilterBar.tsx:109-116`
- Modify: `src/web/components/BoardCard.tsx`
- Modify: `src/web/components/BoardColumn.tsx:34`
- Modify: `src/web/components/ParentRollup.tsx`
- Modify: `src/web/components/create/GuidedCreateDialog.tsx:297-304`
- Modify: `src/web/components/inspector/InspectorRelations.tsx`
- Modify: `src/web/components/inspector/InspectorProgress.tsx:127-145`
- Modify: `src/web/views/BoardView.tsx:84-99`
- Test: `tests/lifecycle-projections.test.ts`
- Test: `tests/availability.test.ts`
- Test: `tests/agenda.test.ts`
- Test: `tests/filter-tasks.test.ts`
- Test: `tests/progress-summary.test.ts`
- Test: `tests/board-stage-layout.test.tsx`
- Test: `tests/structure-board-views.test.tsx`
- Test: `tests/task-map-workspace.test.tsx`
- Test: `tests/gantt-workspace.test.tsx`
- Test: `tests/export.test.ts`
- Test: `tests/history-view.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `Lifecycle` 和 `discarded` 状态。
- Produces: `ProgressSummary` 增加 `discarded: number` 和 `archived: number`；其余字段不变。
- Produces: 已废弃前置原因 `前置任务 <id> 已废弃但未完成，请解决此冲突`；筛选项文案为 `包含已完成、已废弃和归档`。

- [x] **Step 1: 写投影失败测试**

用同一快照放置 `active`、`done`、`discarded`、`archived` 任务，断言：默认筛选只返回活动任务，`includeCompleted: true` 返回全部；`buildAgenda` 不包含三种非活动任务；废弃任务 availability 为 `inactive`，废弃前置任务给出上述冲突原因。

断言父级汇总分别统计 `done`、`discarded`、`archived`，不再把二者合并成“已归档”。补充看板废弃徽章、禁用阶段/拖曳/新建子任务、JSON 与 Markdown 导出保留 `discarded` 的断言，并更新 `ProgressSummary` 的精确等值测试。

- [x] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/lifecycle-projections.test.ts tests/filter-tasks.test.ts tests/progress-summary.test.ts tests/board-stage-layout.test.tsx`

Expected: FAIL，废弃任务仍被当作活动任务或汇总缺少独立计数。

- [x] **Step 3: 实现统一投影规则**

在现有非活动判断中显式包含 `discarded`，扩展 agenda、availability、筛选、WIP、父级 inactive/验收显示、看板拖曳和创建父级选项。`summarizeTaskProgress` 直接统计 `discarded` 与 `archived`，`ParentRollup` 分别显示数量；筛选使用约定文案。任务地图和甘特继续消费同一 `visibleTaskIds`，不新增视图私有状态。导出结构不增加副本，只验证现有序列化包含新状态。

- [x] **Step 4: 验证所有受影响投影**

Run: `npm test -- tests/lifecycle-projections.test.ts tests/availability.test.ts tests/agenda.test.ts tests/filter-tasks.test.ts tests/progress-summary.test.ts tests/board-stage-layout.test.tsx tests/structure-board-views.test.tsx tests/task-map-workspace.test.tsx tests/gantt-workspace.test.tsx tests/export.test.ts tests/history-view.test.tsx && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误。

- [x] **Step 5: 提交**

```bash
git add src/shared src/web tests
git commit -m "feat: project discarded tasks consistently"
```

### Task 3: 共享删除影响计算

**Files:**
- Create: `src/shared/task-deletion.ts`
- Test: `tests/task-deletion-impact.test.ts`

**Interfaces:**
- Consumes: `WorkspaceSnapshot`、`Task`、`Dependency`、`ProgressEntry`。
- Produces:
  ```ts
  export interface TaskDeletionImpact {
    rootTaskId: string
    tasks: Task[]
    dependencies: Dependency[]
    progressEntries: ProgressEntry[]
    originTasksToDetach: Task[]
  }
  export function getTaskDeletionImpact(
    snapshot: WorkspaceSnapshot,
    rootTaskId: string,
  ): TaskDeletionImpact | null
  ```
- `tasks` 包含根及全部后代并按原快照顺序去重；`dependencies` 覆盖任一端在删除集合中的关系；`originTasksToDetach` 只含集合外任务。根不存在时返回 `null`。

- [x] **Step 1: 写影响范围失败测试**

构造根、子、孙、外部来源任务、外部关联任务及混合关系，精确断言四组实体 ID。另测：缺失根返回 `null`；异常父子循环和重复 ID 不死循环且结果不重复；普通关联的外部任务不进入 `tasks`；调用前后快照深度相等。

- [x] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/task-deletion-impact.test.ts`

Expected: FAIL，模块或导出尚不存在。

- [x] **Step 3: 实现纯计算函数**

用 `childrenByParent` 邻接表和 `visited` 集合遍历子树，再按原快照顺序筛选实体；不得修改传入快照。所有关联计算使用同一个删除 ID 集合，避免 UI 与服务端产生不同范围。

- [x] **Step 4: 验证函数**

Run: `npm test -- tests/task-deletion-impact.test.ts && npm run typecheck`

Expected: PASS，TypeScript 无错误。

- [x] **Step 5: 提交**

```bash
git add src/shared/task-deletion.ts tests/task-deletion-impact.test.ts
git commit -m "feat: calculate task deletion impact"
```

### Task 4: 原子永久删除、持久化与撤销

**Files:**
- Modify: `src/shared/commands.ts`
- Modify: `src/server/command-service.ts`
- Modify: `src/server/app.ts:53-65`
- Modify: `src/server/sqlite-store.ts`
- Test: `tests/task-deletion-commands.test.ts`
- Test: `tests/task-deletion-sqlite.test.ts`
- Test: `tests/api.test.ts`
- Test: `tests/undo.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `getTaskDeletionImpact(snapshot, rootTaskId)` 和 `TaskDeletionImpact`。
- Produces: `{ type: 'task.delete'; taskId: string; confirmation: '永久删除' }` 及严格 schema。
- Produces: `SQLiteStore.close(): void`，用于文件持久化测试可靠关闭并重开数据库；不改变 `Store` 接口。

- [x] **Step 1: 写权限、确认和零写入失败测试**

覆盖：AI actor 即使有正确文本也抛 `PermissionDenied`；缺失、空白、全角/半角变体及带多余空格的文本均被拒绝；`task.delete` 与其他操作同批被拒绝；目标不存在和 stale `expectedRevision` 被拒绝。每种情况断言任务、依赖、进展、revision、历史和提交计数不变。API 测试断言非法确认文本得到 400 和中文提示 `请输入准确的确认文本“永久删除”。`。

- [x] **Step 2: 写级联、撤销和文件重开失败测试**

级联测试精确断言：根/子/孙及关联依赖、进展被删除；外部关联任务保留；外部 `originTaskId` 变为 `null`；无关依赖和进展保留；变更集含完整 `before/null-after` 记录。

随后执行 `changeset.undo`，断言整棵树、依赖、进展和来源引用恢复，后续无关编辑仍存在；修改被清理来源引用后再撤销应产生冲突。文件测试用临时目录创建 `SQLiteStore`，删除后 `close()` 并重开确认删除及历史仍存在，再撤销、重开确认恢复，最后清理临时目录。

- [x] **Step 3: 运行测试并确认失败**

Run: `npm test -- tests/task-deletion-commands.test.ts tests/task-deletion-sqlite.test.ts tests/api.test.ts`

Expected: FAIL，`task.delete` 尚未支持且 `close()` 尚不存在。

- [x] **Step 4: 实现受保护的原子删除**

添加操作 schema、唯一操作限制和 owner 校验，在 `app.ts` 映射确认文本错误。调用共享影响函数，将删除任务、依赖和进展记录为 `after: null`；对树外来源任务使用现有 `recordTask` 清空引用。一次性更新 draft 并提交，确保 `changedTaskIds` 包含被删和被清理来源的任务。

只在测试暴露缺口时调整通用撤销逻辑；不得为删除新增绕过变更集的特殊恢复通道。为 `SQLiteStore` 增加幂等安全的关闭行为，不更改现有事务语义。

- [x] **Step 5: 验证删除、撤销和存储回归**

Run: `npm test -- tests/task-deletion-impact.test.ts tests/task-deletion-commands.test.ts tests/task-deletion-sqlite.test.ts tests/undo.test.ts tests/sqlite-store.test.ts tests/api.test.ts && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误。

- [x] **Step 6: 提交**

```bash
git add src/shared/commands.ts src/server/command-service.ts src/server/app.ts src/server/sqlite-store.ts tests/task-deletion-commands.test.ts tests/task-deletion-sqlite.test.ts tests/api.test.ts tests/undo.test.ts
git commit -m "feat: add owner-confirmed task deletion"
```

### Task 5: 检查器生命周期与危险操作入口

**Files:**
- Create: `src/web/components/inspector/LifecycleActions.tsx`
- Modify: `src/web/components/inspector/TaskInspector.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/task-lifecycle-ui.test.tsx`
- Test: `tests/task-inspector.test.tsx`
- Test: `tests/responsive-accessibility.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `task.discard`、`task.restore`、`task.reopen` 和既有 `task.archive`。
- Produces:
  ```ts
  export interface LifecycleActionsProps {
    task: Task
    submitting: boolean
    submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
    onRequestDelete: (taskId: string) => void
    onDirtyChange: (dirty: boolean) => void
  }
  ```
- `TaskInspector` 增加可选 `onRequestDelete?: (taskId: string) => void`，由 App 在下一任务接入；提供回调时渲染生命周期区域。

- [x] **Step 1: 写状态入口和命令失败测试**

分别渲染 `active`、`archived`、`discarded`、`done`，只显示设计允许的按钮：归档/废弃、恢复/废弃、恢复、重开；所有状态均有独立危险区域的 `永久删除任务`。

断言普通操作产生正确 operation 和中文 reason；废弃先展开 `废弃原因（可选）`，`确认废弃` 发送修剪后的 `reason`，空原因发送 `undefined`，`取消废弃` 不写数据。失败不得显示成功通知，快速重复点击只能提交一次；删除入口只调用 `onRequestDelete(task.id)`，不直接提交删除命令。

- [x] **Step 2: 运行测试并确认失败**

Run: `npm test -- tests/task-lifecycle-ui.test.tsx`

Expected: FAIL，组件和入口尚不存在。

- [x] **Step 3: 实现生命周期区域**

在 `LifecycleActions` 中实现与状态匹配的操作、废弃原因表单、pending 防重入和成功/失败反馈；把未保存原因接入检查器 dirty guard。普通区域使用现有按钮样式，永久删除置于视觉分离的危险区域，不提供删除快捷键。

在 `TaskInspector` 的非编辑视图挂载该区域，保留现有概览、进展和关系布局；为新增区域补充响应式与焦点可见样式。

- [x] **Step 4: 验证检查器回归**

Run: `npm test -- tests/task-lifecycle-ui.test.tsx tests/task-inspector.test.tsx tests/responsive-accessibility.test.tsx && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误。

- [x] **Step 5: 提交**

```bash
git add src/web/components/inspector/LifecycleActions.tsx src/web/components/inspector/TaskInspector.tsx src/web/styles.css tests/task-lifecycle-ui.test.tsx tests/task-inspector.test.tsx
git commit -m "feat: expose task lifecycle actions"
```

### Task 6: 两步删除对话框与工作区清理

**Files:**
- Create: `src/web/components/inspector/DeleteTaskDialog.tsx`
- Modify: `src/web/App.tsx`
- Modify: `src/web/workspace/WorkspaceContext.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/delete-task-dialog.test.tsx`
- Test: `tests/task-deletion-workspace.test.tsx`
- Test: `tests/workspace-shell.test.tsx`
- Test: `tests/responsive-accessibility.test.tsx`
- Test: `tests/scroll-lock.test.tsx`

**Interfaces:**
- Consumes: Task 3 的 `TaskDeletionImpact`，Task 4 的 `task.delete`，Task 5 的 `onRequestDelete`。
- Produces:
  ```ts
  export interface DeleteTaskDialogProps {
    impact: TaskDeletionImpact
    workspaceRevision: number
    submitting: boolean
    error?: string | null
    onConfirm: (confirmation: '永久删除') => Promise<boolean>
    onClose: () => void
    onRestoreFocus: () => void
  }
  ```
- `WorkspaceContextValue` 增加 `removeDeletedTasksFromWorkspace(taskIds: readonly string[]): void`：清理失效的当前选择、检查器 action、比较集合和关注 ID；若当前目标筛选指向被删任务，则清空该条件并取消已应用筛选标记，不修改已保存筛选。

- [x] **Step 1: 写两步确认与可访问性失败测试**

第一步必须显示根及所有后代标题、依赖/进展数量和树外来源清理列表；继续前不得调用确认。第二步最终按钮对空值、`永久删除 `、`永久 删除` 等输入禁用，仅精确 `永久删除` 可用。

覆盖两步取消、Escape、背景点击、焦点圈定与恢复、移动端滚动锁、pending 防重复提交、失败保留上下文。以相同任务和不同 `workspaceRevision` 重新渲染时，必须回到第一步并清空文本。

- [x] **Step 2: 写 App 集成与工作区清理失败测试**

模拟真实快照更新，断言成功命令严格为：
```ts
[{ type: 'task.delete', taskId: impact.rootTaskId, confirmation: '永久删除' }]
```
成功后关闭对话框/失效检查器，清除已删任务的 selected、compare 和 focus，重置指向已删根任务的看板根筛选，清除失效的新建提示与依赖图 reveal 请求，保留其他任务状态，显示 `已永久删除 <N> 项任务，可在修改历史中撤销`，并把焦点放到幸存任务或视图标题。

模拟 `RevisionConflictError` 和刷新后的新 revision，断言不自动再次 POST、确认流程回到第一步；取消及校验失败均不产生删除写入。

- [x] **Step 3: 运行测试并确认失败**

Run: `npm test -- tests/delete-task-dialog.test.tsx tests/task-deletion-workspace.test.tsx`

Expected: FAIL，对话框和工作区清理接口尚不存在。

- [x] **Step 4: 实现对话框与焦点/提交管理**

沿用 `GuidedCreateDialog` 的 Escape、Tab 圈定、滚动锁和焦点恢复模式，并同样由 App 在 `inert` 背景之外渲染，实现 `review | confirm` 两步状态；提交中禁止关闭和重复执行。影响列表可滚动但必须包含全部待删任务。

- [x] **Step 5: 接入 App 和工作区状态**

App 保存 `deleteTaskId`，从最新快照计算 impact，并以 `taskId:workspaceRevision` 作为对话框 key，使版本变化重置确认。将删除对话框纳入背景 `inert`、检查器 `obscured` 和全局快捷键屏蔽；成功后调用 `removeDeletedTasksFromWorkspace`，重置失效的 `boardFilters.rootId`，清除相关 `creationNotice` / `graphReveal`，失败保留错误，冲突刷新后必须重新完成两步。

使用现有检查器关闭焦点恢复机制，并为目标已删除的情况提供幸存任务/视图标题兜底。增加危险对话框、影响列表、长标题和移动端样式。

- [x] **Step 6: 验证交互与工作区回归**

Run: `npm test -- tests/delete-task-dialog.test.tsx tests/task-deletion-workspace.test.tsx tests/workspace-shell.test.tsx tests/task-inspector.test.tsx tests/responsive-accessibility.test.tsx tests/scroll-lock.test.tsx && npm run typecheck`

Expected: 全部 PASS，TypeScript 无错误。

- [x] **Step 7: 提交**

```bash
git add src/web/App.tsx src/web/workspace/WorkspaceContext.tsx src/web/components/inspector/DeleteTaskDialog.tsx src/web/styles.css tests/delete-task-dialog.test.tsx tests/task-deletion-workspace.test.tsx tests/workspace-shell.test.tsx tests/scroll-lock.test.tsx
git commit -m "feat: add guarded task deletion workflow"
```

### Task 7: 真实浏览器闭环、文档与整体验证

**Files:**
- Create: `e2e/task-lifecycle.spec.ts`
- Modify: `package.json:16-18`
- Modify: `README.md`
- Modify: `e2e/README.md`
- Modify: `docs/superpowers/specs/2026-11-30-task-lifecycle-and-deletion-design.md`
- Modify: `docs/superpowers/plans/2026-11-30-task-lifecycle-and-deletion.md`

**Interfaces:**
- Consumes: 前六个任务的完整 UI、命令和撤销接口。
- Uses: `e2e/fixtures.ts` 的隔离数据库路径、`e2e/reset-database.ts` 的 guarded reset 和现有 `submitCommand`/snapshot 断言模式。

- [x] **Step 1: 写真实 SQLite 生命周期闭环场景**

通过 UI 创建含子任务的目标和一个树外关联任务，验证废弃原因、默认隐藏、显式筛选恢复、归档/恢复、完成/重开。随后验证永久删除第一步取消和错误确认文本均不发送命令，正确完成两步后根及后代从 API 快照消失而外部关联任务保留。

进入修改历史，断言删除原因、删除前记录和审计历史仍存在；请求 JSON/Markdown 导出并确认不含已删任务。再点击 `撤销此变更`，验证整棵树及关系通过真实 API 恢复。监听 `pageerror` 并要求为空；保存关键状态截图。

- [x] **Step 2: 将场景加入真实验收命令**

把 `e2e/task-lifecycle.spec.ts` 加入 `package.json` 的 `e2e:real`，保持原有场景不变。README 说明生命周期操作、两步确认、删除范围、owner 限制、版本冲突重新确认，以及“永久删除仍保留审计快照用于撤销”的准确边界。

- [x] **Step 3: 运行新增真实浏览器场景**

Run: `npm run e2e -- e2e/task-lifecycle.spec.ts`

Expected: 新场景 PASS，使用隔离的 `data/workbench.e2e.db`，无页面异常。

- [x] **Step 4: 运行完整验证**

Run: `npm run check && npm run e2e:real && npm run e2e`

Expected: typecheck、全部单元/组件测试、生产构建、真实闭环和完整浏览器套件均 PASS。若环境缺少 Playwright 支持文件，按 README 使用 `npm run e2e:setup`，不得下载浏览器或改用用户数据库。

- [x] **Step 5: 记录实际结果并检查工作区**

仅在命令真实通过后更新计划复选框和验收记录；任何跳过或失败都必须如实记录。运行 `git diff --check` 和 `git status --short`，确认没有测试数据库、截图或临时文件进入提交。

- [x] **Step 6: 提交**

```bash
git add e2e/task-lifecycle.spec.ts package.json README.md docs/superpowers/specs/2026-11-30-task-lifecycle-and-deletion-design.md docs/superpowers/plans/2026-11-30-task-lifecycle-and-deletion.md e2e/README.md
git commit -m "test: prove complete task lifecycle workflow"
```

## 验收记录（2026-12-01）

任务 1–6 已由 SDD ledger 和独立复审确认完成；本记录只记载任务 7 实际运行的命令。所有复选框仅在下列质量门通过后更新。`data/workbench.e2e.db` 是唯一被测试读写/重置的数据库；`data/workbench.db` 未被使用。系统 Chrome 与 Playwright 支持文件已存在，因此未运行 `npm run e2e:setup`，也未下载浏览器。

| 命令 | 实际结果 |
| --- | --- |
| `npm run typecheck` | PASS（新增场景写入后、断言修正后各一次；`tsc --noEmit` 无错误） |
| `npm run e2e -- e2e/task-lifecycle.spec.ts` | 最终 PASS：**1 passed (8.6s)**，无 `pageerror`；8 张关键截图已通过 `testInfo.outputPath` 保存并逐张打开复查 |
| `npm run check && npm run e2e:real && npm run e2e` | PASS，复合命令 exit 0；`FULL_VERIFICATION_EXIT=0` |
| `npm run check` | typecheck PASS；**56 个测试文件 / 660 项测试通过**；Vite 生产构建 **92 modules transformed，built in 124ms** |
| `npm run e2e:real` | **10 passed (38.5s)**，1 worker，包含新的 `task-lifecycle.spec.ts`，原有场景未改 |
| `npm run e2e` | **115 passed (2.2m)**，1 worker，系统 Chrome，全量浏览器套件无失败 |
| `git diff --check` | 无空白错误；仅仓库既有的 `LF will be replaced by CRLF` 提示（README、package.json、e2e/README、设计文档） |
| `git status --short` | 只显示本次待提交的 6 个文本文件（含未跟踪的新场景）；无测试数据库、截图、视频或临时日志进入暂存 |

如实记录的失败与修正（均非产品缺陷）：

1. 新增场景第一次启动失败：`http://127.0.0.1:3210/api/health is already used`。端口由 2026-11-28 遗留的 `npm start` 开发服务器进程树占用；仅停止该进程树并确认端口空闲后重跑，未修改 Playwright 配置或既有场景。
2. 第二次运行只失败在最终撤销断言：测试错误地要求 SQLite 原始数组顺序等于创建顺序。`buildUndoPlan` 逆序重插实体，但子任务 `order` 字段保留且所有投影按 `order` 排序；已改为比较排序后的 ID/标题/`order`，并补充根任务与树外任务的 `order` 断言。第三次运行通过。
3. `npm run check` 保留既有非致命告警：Node SQLite 实验特性、jsdom `Window's scrollTo()`、Vite 500 kB chunk 提示；均不影响 PASS 结论。完整输出见 `.superpowers/sdd/2026-11-30-task-lifecycle-and-deletion/task-7-full-verification.log`。

额外文档改动：`e2e/README.md` 原先只列出两个真实 SQLite 场景，现补充 `task-lifecycle.spec.ts` 的 reset 边界和闭环证据，避免真实验收文档落后于 `e2e:real`。所有截图名为 `lifecycle-created-tree-1440x900.png`、`lifecycle-discarded-hidden-1440x900.png`、`lifecycle-filter-restore-1440x900.png`、`lifecycle-delete-review-1440x900.png`、`lifecycle-delete-confirmation-1440x900.png`、`lifecycle-deleted-state-1440x900.png`、`lifecycle-history-audit-1440x900.png`、`lifecycle-restored-board-1440x900.png`。提交 SHA 及最终工作区状态见 `.superpowers/sdd/2026-11-30-task-lifecycle-and-deletion/task-7-report.md`。
