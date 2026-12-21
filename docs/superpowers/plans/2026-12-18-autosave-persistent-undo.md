# 全站自动保存与可持久撤销 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 编辑任何已有字段都自动保存（没有保存键、没有「要不要保存」的确认），每个字都落库，切走、关页面、刷新都不丢；撤销栈与重做栈持久化在 `data/workbench.db`，刷新或重启后 Ctrl+Z / Ctrl+Y 仍然有效，同一处的连续输入合并成一步撤销。

**Architecture:** 客户端新增一个串行保存队列（同一时刻一个请求在途，待发项按合并键「后者覆盖前者」），编辑器在每次输入时入队；服务端在同一个事务里写变更集和两个持久栈，并按合并键把连续输入并进栈顶那一步；撤销状态由服务端给出，客户端不再把它只放在内存里。输入框内 Ctrl+Z 保持浏览器自带的文本撤销，输入框外才是应用级撤销。

**Tech Stack:** TypeScript、React 19、Fastify、node:sqlite、Vitest、Playwright（系统 Chrome）。

**Spec:** `docs/superpowers/specs/2026-12-18-autosave-undo-progress-design.md`（A 节）。前置：先完成 `docs/superpowers/plans/2026-12-18-progress-gantt-filters.md`（进度规则 `normalizeProgressPair` / `hasProgress` / `progressFraction` / `PROGRESS_VALUE_ERROR` 由它提供）。

## Global Constraints

- 不新增依赖；不下载任何东西。
- `data/workbench.db` 是用户数据，任何测试、脚本、构建都不得读写它；单元测试用 `tests/harness.ts` 的 `MemoryStore` 或临时目录，e2e 只用受保护的 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）。
- e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得占用或探测 3210。
- 编辑已有字段全部自动保存；新增一条记录（进展记录、人工汇报、新建任务、添加步骤、添加验收条件）和动作类命令（阶段、关系、废弃、永久删除、撤销）仍是显式提交。
- 输入框（input / textarea）里 Ctrl+Z / Ctrl+Y 是浏览器自带的文本撤销 / 重做；输入框之外才是应用级撤销 / 重做。
- 界面里不放说明性长文字；文案以本计划给出的字面为准。
- 不做移动端适配；既有移动端样式不动。
- 本计划没有提交步骤：不提交、不推送、不发布，除非用户要求。

## Review Focus

- 打字后立刻关页面（pagehide）：待发修改仍以 keepalive 发出。→ Task 3、Task 4
- 保存失败后继续输入：队列不丢项，5 秒后重试成功。→ Task 3
- 两个标签页：另一个标签页改了同一任务后按 Ctrl+Z：提示「撤销记录已变化，请再按一次」，不撤销错的东西。→ Task 2
- 历史页撤销更早的记录后，再在同一字段输入：不并进旧的一步。→ Task 2
- 标题清空后失焦：恢复上一次保存的标题，不保存空标题。→ Task 5
- 同一字段停手 3 秒后继续输入：新的一步撤销。→ Task 5

---

### Task 1: 共享类型：合并键、栈标记、撤销状态

**Files:**
- Modify: `src/shared/commands.ts`
- Test: `tests/command-service.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `UndoStep = { changeSetId: string; reason: string; operationCount: number; operationTypes: string[] }`
  - `UndoState = { undo: UndoStep | null; redo: UndoStep | null }`
  - `CommandResult` 增加必填字段 `undoState: UndoState`
  - `ChangeSet` 增加可选字段 `coalesceKey?: string`、`updatedAt?: string`
  - `changeset.undo` 操作增加可选字段 `fromStack: 'undo' | 'redo'`；`commandEnvelopeSchema` 增加可选字段 `coalesceKey`（1–120 字符）。两者仍然 `.strict()`。

- [ ] **Step 1: 写失败测试**

`tests/command-service.test.ts` 加一个 describe：

```ts
describe('command envelope additions', () => {
  it('accepts a coalesce key and a stack marker', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    const result = harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0, reason: '编辑任务', coalesceKey: 'task-1:title:1',
      operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '新标题' } }],
    })
    expect(result.changeSetId).toBeTruthy()
    expect(result.undoState).toHaveProperty('undo')
    expect(result.undoState).toHaveProperty('redo')
  })

  it('rejects an overlong coalesce key and an unknown stack marker', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    expect(() => harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0, coalesceKey: 'x'.repeat(121),
      operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '新标题' } }],
    })).toThrow()
    expect(() => harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-set-1', fromStack: 'sideways' as 'undo' }],
    })).toThrow()
  })
})
```

（`undoState` 在这一步先由服务端临时返回 `{ undo: null, redo: null }`，Task 2 换成真实栈。）

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/command-service.test.ts`
Expected: FAIL —— 信封是 `.strict()`，未知键被拒；`result.undoState` 不存在。

- [ ] **Step 3: 实现**

`src/shared/commands.ts`：按 Interfaces 加类型与 schema 字段。`src/server/command-service.ts`：两处 `return { revision, changeSetId, changedTaskIds }` 都加上 `undoState: { undo: null, redo: null }`（Task 2 替换）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/command-service.test.ts tests/api.test.ts`
Expected: PASS。

---

### Task 2: 服务端：持久撤销栈、合并、保留 1000 条

**Files:**
- Modify: `src/server/store.ts`、`src/server/sqlite-store.ts`、`tests/harness.ts`、`src/server/undo.ts`、`src/server/command-service.ts`、`src/server/app.ts`
- Test: `tests/command-service.test.ts`、`tests/sqlite-store.test.ts`、`tests/api.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `UndoState`、`coalesceKey`、`fromStack`。
- Produces:
  - `Store` 增加 `getStack(kind: 'undo' | 'redo'): string[]`（栈底在前，栈顶在末尾）；`commit(expectedRevision, changeSet, options?: CommitOptions)`，`CommitOptions = { replaceChangeSetId?: string; undoStack?: string[]; redoStack?: string[] }`。
  - `src/server/undo.ts` 导出 `class UndoStackChanged extends Error`。
  - `CommandService.undoState(): UndoState`。
  - `GET /api/undo-state` 返回 `UndoState`。

- [ ] **Step 1: 写失败测试**

`tests/command-service.test.ts` 加 describe（`harness` 上的 `service` / `store` 来自 `createCommandHarness`）：

```ts
describe('CommandService persistent undo stack', () => {
  const update = (title: string): Operation => ({ type: 'task.update', taskId: 'task-1', patch: { title } })

  it('undoes the newest change from a service that starts later', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1', title: '原标题' })])
    const first = harness.execute([update('新标题')])
    const restarted = new CommandService(harness.store)
    expect(restarted.undoState().undo).toMatchObject({ changeSetId: first.changeSetId, reason: '' })
    restarted.execute(HUMAN_ACTOR, { expectedRevision: 1, operations: [{ type: 'changeset.undo', changeSetId: first.changeSetId, fromStack: 'undo' }] })
    expect(stored(harness, 'task-1').title).toBe('原标题')
    expect(restarted.undoState()).toMatchObject({ undo: null, redo: { changeSetId: expect.any(String) } })
  })

  it('redoes through the redo stack', () => { /* 撤销后带 fromStack: 'redo' 再撤销一次，标题回到新标题，undo 栈顶是第一条的 id */ })
  it('refuses a stack undo that is no longer on top', () => { /* 两条命令后对第一条带 fromStack: 'undo'：抛 UndoStackChanged，commitCount 不变，两个栈不变 */ })
  it('drops the redo stack after a new change', () => { /* 撤销后执行新命令：redo 为 null */ })
  it('merges consecutive edits with the same coalesce key into one step', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1', title: '原标题' })])
    harness.service.execute(HUMAN_ACTOR, { expectedRevision: 0, coalesceKey: 'task-1:title:1', operations: [update('a')] })
    const second = harness.service.execute(HUMAN_ACTOR, { expectedRevision: 1, coalesceKey: 'task-1:title:1', operations: [update('ab')] })
    expect(harness.store.listChangeSets()).toHaveLength(1)
    expect(second.changeSetId).toBe(harness.store.listChangeSets()[0].id)
    harness.execute([{ type: 'changeset.undo', changeSetId: second.changeSetId, fromStack: 'undo' }])
    expect(stored(harness, 'task-1').title).toBe('原标题')
  })
  it('starts a new step for a different coalesce key', () => { /* 同上但第二次键不同：两条变更集 */ })
  it('does not merge into a step whose task changed since', () => { /* 合并一次 → 历史页方式撤销更早的一条同任务记录 → 再带同一键输入：不合并，撤销栈有两条 */ })
  it('removes a history undo from the stack and clears redo', () => { /* 不带 fromStack 撤销一条：撤销栈不含它，redo 为空 */ })
})
```

`tests/sqlite-store.test.ts` 加：两个栈在关闭重开后仍在（用临时目录里的库文件）；提交超过 1000 条后 `listChangeSets()` 长度为 1000，栈里没有已被清掉的 id。`tests/api.test.ts` 加：`GET /api/undo-state` 返回栈顶；`POST /api/commands` 响应里 `result.undoState` 存在；对已不在栈顶的 `fromStack` 撤销返回 409 且 `error` 为「撤销记录已变化，请再按一次」。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/command-service.test.ts tests/sqlite-store.test.ts tests/api.test.ts`
Expected: FAIL —— `getStack` / `undoState` / `UndoStackChanged` 不存在。

- [ ] **Step 3: 存储层**

- `src/server/store.ts`：`Store` 加 `getStack`，`commit` 加第三个可选参数 `CommitOptions`。
- `src/server/sqlite-store.ts`：建表 `undo_stack(position INTEGER PRIMARY KEY, changeset_id TEXT NOT NULL)` 与 `redo_stack`（同构）；`getStack` 按 position 升序读；`commit` 在同一事务里：有 `replaceChangeSetId` 时 `UPDATE changesets SET json = ? WHERE id = ?`（找不到则报错），否则 `INSERT`；给了栈就清空两张栈表再按顺序写入；提交后执行 `DELETE FROM changesets WHERE id NOT IN (SELECT id FROM changesets ORDER BY rowid DESC LIMIT 1000)`，并从两个栈里删掉已不存在的 id。
- `tests/harness.ts`：`MemoryStore` 实现同样的语义（两个数组、替换、按 id 过滤保留最新 1000 条）。

- [ ] **Step 4: 命令服务**

`src/server/undo.ts` 加 `UndoStackChanged`。`src/server/command-service.ts`：

- `undoState()`：读两个栈，各自取栈顶的变更集，组成 `{ changeSetId, reason: changeSet.reason ?? '', operationCount: operations.length, operationTypes: 去重后的 type }`。
- 撤销路径（`undoOperation` 分支）：按 Step 1 的用例实现三条规则——带 `fromStack` 且目标不是该栈栈顶 → `throw new UndoStackChanged()`；`fromStack: 'undo'` → 弹出并压入重做栈；`fromStack: 'redo'` → 弹出并把 `original.undoOf` 压回撤销栈；不带 → 从撤销栈移除该 id、重做栈清空。`this.store.commit(parsed.expectedRevision, changeSet, { undoStack, redoStack })`。
- 普通路径：算出 `changeSet` 之后读撤销栈顶 `top` 与 `topSet`；满足全部条件才合并——`parsed.coalesceKey` 存在、`topSet` 存在且 `!topSet.undoOf`、`topSet.coalesceKey === parsed.coalesceKey`、同一操作者（`actor.type` 与 `actor.id` 相同）、`timestamp - (topSet.updatedAt ?? topSet.createdAt) ≤ 5 分钟`、两条改动的实体集合相同（`entityType:entityId` 一一对应）、`topSet.changes` 里每个实体的当前 `revision` 等于它的 `after.revision`（`after` 为 null 时当前也必须不存在）。合并时写入 `{ ...topSet, workspaceRevision: revision, operations: changeSet.operations, changes: changeSet.changes.map((change) => ({ ...change, before: topSet 对应实体的 before, operationIndexes: undefined })), updatedAt: timestamp, coalesceKey }`，`commit(..., { replaceChangeSetId: top, undoStack: 原撤销栈, redoStack: [] })`，返回的 `changeSetId` 是 `top`；否则 `commit(..., { undoStack: [...undoStack, changeSet.id], redoStack: [] })`。
- 两处返回都带 `undoState: this.undoState()`。

`src/server/app.ts`：加 `app.get('/api/undo-state', () => service.undoState())`；错误处理里 `UndoStackChanged` → 409 `{ error: '撤销记录已变化，请再按一次' }`。

- [ ] **Step 5: 运行测试确认通过**

Run: `npx vitest run tests/command-service.test.ts tests/sqlite-store.test.ts tests/api.test.ts tests/task-deletion-sqlite.test.ts`
Expected: PASS。

---

### Task 3: 客户端保存队列

**Files:**
- Create: `src/web/auto-save-queue.ts`
- Test: `tests/auto-save-queue.test.ts`

**Interfaces:**
- Consumes: `Operation`（`src/shared/commands.ts`）。
- Produces:
  - `AutoSaveStatus = 'pending' | 'failed'`
  - `AutoSaveItem = { coalesceKey: string; operations: Operation[]; reason: string; retryable: boolean }`
  - `createAutoSaveQueue(options: { send: (item: AutoSaveItem, options: { keepalive: boolean }) => Promise<boolean>; onStatus?: (coalesceKey: string, status: AutoSaveStatus | 'saved') => void; onError?: (item: AutoSaveItem, message: string) => void; retryDelayMs?: number }): AutoSaveQueue`
  - `AutoSaveQueue = { enqueue(item: AutoSaveItem): void; flush(options?: { keepalive?: boolean }): Promise<void>; hasPending(): boolean }`

- [ ] **Step 1: 写失败测试**

`tests/auto-save-queue.test.ts`（`vi.useFakeTimers()`），用可控的 `send`：

```ts
  it('sends one item at a time in first-in order', async () => { /* 两个不同键先后入队：send 第二次调用发生在第一次 resolve 之后 */ })
  it('replaces a pending item with the same key and keeps its place', async () => { /* 键 a 在途时入队 a1、b、a2：发出的顺序是 a、b、a2，a2 的 operations 是最新的 */ })
  it('retries a failed retryable item after five seconds and reports it', async () => { /* send 第一次 false：onStatus(key,'failed')、onError 调用；推进 5 秒后 send 再次被调用；成功后 onStatus(key,'saved') */ })
  it('retries a failed item on the next enqueue', async () => { /* 失败后不入队新项，推进 1 秒，再入队另一键：失败的那项先发 */ })
  it('drops a failed item that is not retryable', async () => { /* onError 调用一次，之后不再发 */ })
  it('flush waits for the item in flight and sends the rest with keepalive', async () => { /* 在途时 flush({ keepalive: true })：在途与待发项的 send 都收到 { keepalive: true }，flush 在全部完成后兑现 */ })
  it('reports pending when an item is queued', () => { /* enqueue 后 onStatus(key, 'pending') */ })
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/auto-save-queue.test.ts`
Expected: FAIL —— 模块不存在。

- [ ] **Step 3: 实现**

队列状态：`inFlight: AutoSaveItem | null`、`pending: Map<string, AutoSaveItem>`、`order: string[]`、`waiters: Array<() => void>`、`retryTimer`。`enqueue`：同键替换并保留原位置，否则追加；`onStatus(key, 'pending')`；`pump()`。`pump()`：有在途或无待发时返回（无待发时兑现所有 waiter）；取出队首，置为在途，调用 `send(item, { keepalive })`；成功 → `onStatus(key, 'saved')`，在途清空，继续 `pump()`；失败 → `onStatus(key, 'failed')`，`onError(item, '修改尚未保存，正在重试')`；`retryable` 则放回队首并设 5 秒定时器重试，否则丢弃；继续 `pump()`。`flush({ keepalive })`：记下 keepalive 标志后 `pump()`，返回在「无在途且无待发」时兑现的 Promise。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/auto-save-queue.test.ts`
Expected: PASS。

---

### Task 4: useWorkbench 接线

**Files:**
- Modify: `src/web/api.ts`、`src/web/useWorkbench.ts`
- Test: `tests/use-workbench-auto-save.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `UndoState`；Task 3 的 `createAutoSaveQueue`、`AutoSaveItem`、`AutoSaveStatus`。
- Produces:
  - `api.ts`：`executeCommand(envelope: CommandEnvelope, init?: RequestInit)`、`getUndoState(): Promise<UndoState>`。
  - `Workbench` 增加 `autoSave: (item: AutoSaveItem) => void`、`flushAutoSave: (options?: { keepalive?: boolean }) => Promise<void>`、`autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>`、`autoSaveSlow: boolean`。`lastUndoable` 与 `redoTarget` 保留字段名，改为由 `undoState` 推导：`lastUndoable = undoState.undo ? { changeSetId, label: reason || '上一步变更', operationCount, operationLabels: operationTypes.map((type) => operationLabel({ type } as Operation)) } : null`，`redoTarget = undoState.redo?.changeSetId ?? null`。

- [ ] **Step 1: 写失败测试**

`tests/use-workbench-auto-save.test.tsx`：mock `../src/web/api`（`getSnapshot`、`executeCommand`、`getUndoState`），用一个探针组件拿到 `useWorkbench()` 的返回值：

```tsx
function Probe({ onReady }: { onReady: (workbench: Workbench) => void }) {
  const workbench = useWorkbench()
  useEffect(() => onReady(workbench), [workbench, onReady])
  return null
}
```

用例：
- `sends each change through the queue with its coalesce key`：连续 `autoSave` 两次不同键，`executeCommand` 收到带 `coalesceKey` 的信封各一次。
- `merges changes to one key while a request is in flight`：第一次 `executeCommand` 悬而未决时再 `autoSave` 同键两次；resolve 后第二次调用的信封是最新值。
- `sends what is left with keepalive when the page hides`：`flushAutoSave({ keepalive: true })` 时 `executeCommand` 的第二个参数是 `{ keepalive: true }`。
- `undoes the server's top step after a reload`：`getUndoState` 返回一个 `undo` 步骤；`undoLast()` 发出的操作是 `{ type: 'changeset.undo', changeSetId, fromStack: 'undo' }`。
- `reports a stale stack undo instead of undoing something else`：`executeCommand` 以 409「撤销记录已变化，请再按一次」拒绝；`undoStatus` 为 `{ kind: 'error', message: '撤销记录已变化，请再按一次' }`，并重新调用 `getUndoState`。
- `keeps explicit commands behind the queue`：在途的自动保存未完成时调用 `submitCommand`，它等到自动保存完成后再发。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/use-workbench-auto-save.test.tsx`
Expected: FAIL —— `autoSave` 等不存在。

- [ ] **Step 3: 实现**

`src/web/api.ts`：`executeCommand` 把 `init` 传给 `fetch`；加 `getUndoState`。`src/web/useWorkbench.ts`：

- 持有 `queueRef = useRef(createAutoSaveQueue({ send: sendAutoSave, onStatus, onError }))`，`autoSaveStatus` 状态表（`pending` / `failed`，`saved` 时删除该键）。
- `sendAutoSave(item, { keepalive })`：读 `snapshotRef.current`（没有则返回 false）；`executeCommand({ expectedRevision: current.revision, reason: item.reason, operations: item.operations, coalesceKey: item.coalesceKey }, { keepalive })`；成功 → `acceptSnapshot(response.snapshot)`、`acceptUndoState(response.result.undoState)`，返回 true；`RevisionConflictError` → `await refreshSnapshot(true)` 后用新 revision 再发一次；其他错误 → `onError(item, messageFor(error, '修改尚未保存，正在重试'))`，返回 false。
- `autoSaveSlow`：一项在途超过 2 秒时为 true，完成后为 false。
- `submitCommand`：在 `if (submittingRef.current) return false` 之前加 `await queueRef.current.flush()`。
- `undoLast` / `redoLast`：目标来自 `undoStateRef.current`；操作带 `fromStack: 'undo'` / `'redo'`；409 且消息是「撤销记录已变化，请再按一次」时设置 `undoStatus` 并 `refreshUndoState()`。
- 启动时 `void refreshUndoState()`；`refreshSnapshot` 里快照 revision 变化时 `void refreshUndoState()`；`document` 的 `visibilitychange`（hidden）与 `window` 的 `pagehide` 触发 `flushAutoSave`（pagehide 带 keepalive）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/use-workbench-auto-save.test.tsx tests/app-offscreen-commands.test.tsx tests/task-map-workspace.test.tsx tests/agenda-view.test.tsx`
Expected: PASS（后四个文件 mock 了 `../src/web/api`，需要给 `getUndoState` 补 mock 返回 `{ undo: null, redo: null }`）。

- [ ] **Step 5: 全量单元测试**

Run: `npm test`
Expected: 通过；因 `CommandResult.undoState` 变必填而类型报错的测试替身一并补上。

---

### Task 5: 字段自动保存 hook 与卡片标题 / 描述 / 截止

**Files:**
- Create: `src/web/components/inspector/use-field-auto-save.ts`
- Modify: `src/web/components/inspector/TaskInspector.tsx`、`src/web/App.tsx`
- Test: `tests/field-auto-save.test.tsx`、`tests/task-inspector.test.tsx`、`tests/card-visible-editable.test.tsx`

**Interfaces:**
- Consumes: Task 3 的 `AutoSaveItem`、`AutoSaveStatus`；Task 4 的 `Workbench.autoSave`、`Workbench.autoSaveStatus`。
- Produces:
  - `FieldAutoSave = { change: (operations: Operation[], reason: string) => void; commit: () => void; status: 'idle' | AutoSaveStatus }`
  - `useFieldAutoSave(coalesceKey: string, autoSave: (item: AutoSaveItem) => void, autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>, idleMs = 3000): FieldAutoSave`。队列里的键是 `${coalesceKey}:${会话号}`；`commit()` 与停手 `idleMs` 都会换会话号；`status` 查 `autoSaveStatus` 里当前会话键。
  - `TaskInspectorProps` 增加 `autoSave: (item: AutoSaveItem) => void` 与 `autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>`。

- [ ] **Step 1: 写失败测试**

`tests/field-auto-save.test.tsx`（`renderHook`）：
- `sends every change under one key until commit`
- `starts a new key after commit`
- `starts a new key after three idle seconds`
- `reports pending and failed from the status map`

`tests/task-inspector.test.tsx` 加 describe `task card hero auto-save`（`renderInspector` 补传 `autoSave` / `autoSaveStatus`）：
- `saves each typed title character without a save button`：输入「新的标题」后 `autoSave` 被调用 4 次，每次 `operations` 是 `[{ type: 'task.update', taskId, patch: { title: 当前文本 } }]`，`coalesceKey` 以 `${taskId}:title:` 开头；`queryByRole('button', { name: '保存标题' })` 为 null。
- `keeps the last saved title when the field is cleared and left`：清空后失焦，`autoSave` 没有收到空标题，标题显示恢复为 `task.title`。
- `sends the trimmed title when the field is left with spaces`。
- `saves the description as it is typed`：描述输入后 `autoSave` 收到 `patch: { description }`；没有「保存描述」按钮。
- `saves a changed due date at once`：「截止」输入框改为 `2026-12-31` 后 `autoSave` 收到 `heroDuePatch` 的结果。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/field-auto-save.test.tsx tests/task-inspector.test.tsx`
Expected: FAIL —— hook 不存在；保存标题按钮仍在。

- [ ] **Step 3: 实现 hook**

`use-field-auto-save.ts`：会话号用 ref；`change` 里重置 3 秒定时器并入队 `{ coalesceKey: `${coalesceKey}:${session}`, operations, reason, retryable: true }`；`commit` 换会话号并清定时器。

- [ ] **Step 4: 改造 hero**

`TaskInspector.tsx`：

- 三个字段各一个 `useFieldAutoSave`（键 `${task.id}:title`、`:description`、`:due`）。
- 输入时：更新 `heroDraft.value` 并 `change([{ type: 'task.update', taskId: task.id, patch }], reason)`；`patch` 为 `{ title: value }`（空字符串不发）、`{ description: value }`、`heroDuePatch(task, dueField, value || null)`；reason 沿用「编辑任务标题 / 编辑任务描述 / 编辑任务截止」。
- 收起（Esc、Enter、失焦、表单提交）：`commit()`；标题去空格后为空 → 直接收起（显示上一次保存的标题）；去空格后与原文不同 → 再发一次去空格的值；描述同理去首尾空格。
- 删除 `saveHero`、`cancelHeroEdit`、`heroDirty`、`heroPending`、hero 的 `confirmDiscard`，以及「保存标题 / 保存描述 / 保存截止」「取消标题 / 取消描述 / 取消截止」按钮。描述编辑器的 Ctrl+Enter 改为收起。

- [ ] **Step 5: 运行测试并迁移**

Run: `npx vitest run tests/field-auto-save.test.tsx tests/task-inspector.test.tsx tests/card-visible-editable.test.tsx`
Expected: 迁移前失败的用例都是断言 hero 的保存 / 取消按钮或旧草稿逻辑的；改成新行为（无按钮、输入即存）。改完直到全绿。

---

### Task 6: 完整编辑器自动保存

**Files:**
- Modify: `src/web/components/inspector/SectionEditor.tsx`、`src/web/components/inspector/inspector-operations.ts`、`src/web/components/inspector/TaskInspector.tsx`
- Test: `tests/task-inspector.test.tsx`、`tests/inspector-operations.test.ts`

**Interfaces:**
- Consumes: Task 5 的 `useFieldAutoSave`、`AutoSaveItem`、`AutoSaveStatus`。
- Produces: `SectionEditorProps = { task: Task; submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>; autoSave: (item: AutoSaveItem) => void; autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>; onCancel: () => void }`（去掉 `submitting`、`onSaved`、`onDirtyChange`、`registerForm`）。

- [ ] **Step 1: 写失败测试**

`tests/task-inspector.test.tsx` 加 describe `task card full editor auto-save`：
- `saves each field as it changes`：打开完整编辑器，改标题 → `autoSave` 收到 `patch: { title }`；改优先级 → `patch: { priority: 'high' }`；改计划开始 → `patch: { plannedStart: '2026-12-01' }`；没有「保存修改」按钮。
- `saves a criterion text as it is typed`：`criterion.upsert` 带完整条件对象。
- `adds a criterion only when asked`：点「添加完成条件」后才有 `criterion.upsert`，文本框输入不发命令。
- `shows the whole-number hint without saving`：进度当前值输入 `1.5` → 显示「请输入非负整数」，`autoSave` 未被调用。
- `keeps the last saved title when it is cleared and the editor is left`。

`tests/inspector-operations.test.ts`：删掉 `editorProgressError` 相关用例。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/task-inspector.test.tsx tests/inspector-operations.test.ts`
Expected: FAIL —— 「保存修改」按钮仍在，字段改动不发命令。

- [ ] **Step 3: 实现**

`SectionEditor.tsx`：草稿仍是本地状态；每个字段一个 `useFieldAutoSave`（键 `${task.id}:${字段名}`）；字段变化时 `change([{ type: 'task.update', taskId: task.id, patch: { [key]: buildEditorFields(nextDraft)[key] } }], '编辑任务')`；标题为空不发；进度字段先过 `editorProgressValueError`，有错只显示不发送；完成条件的文本、必需、已满足变化发 `criterion.upsert`（整条）；清单项发 `checklist.upsert`；「添加完成条件」「添加清单项」走 `submitCommand`；表单失焦（焦点离开整个表单）时对所有字段 `commit()`，标题去空格（为空则恢复上一次保存的值）。按钮区只留「关闭编辑器」（`data-inspector-action="details"`，调用 `onCancel`）；删掉两段说明文字与「Ctrl/Cmd+S 保存，Esc 取消」。

- [ ] **Step 4: 运行测试并迁移**

Run: `npx vitest run tests/task-inspector.test.tsx tests/inspector-operations.test.ts`
Expected: 迁移前失败的用例断言「保存修改 / 取消编辑 / 没有需要保存的修改 / 任务详情已保存」；按新行为改写或删除，直到全绿。

---

### Task 7: 等待与阻塞四字段；删除「设置等待与跟进」；「调整阶段」选中即生效

**Files:**
- Modify: `src/web/components/inspector/CardSections.tsx`、`src/web/components/inspector/QuickActions.tsx`、`src/web/components/inspector/TaskInspector.tsx`、`src/web/workspace/types.ts`、`src/web/workspace/url-state.ts`
- Test: `tests/task-inspector.test.tsx`、`tests/responsive-accessibility.test.tsx`、`tests/workspace-state.test.ts`、`tests/card-visible-editable.test.tsx`

**Interfaces:**
- Consumes: Task 5 的 `useFieldAutoSave`；`CardSections` 的 `SectionBodyProps` 增加 `autoSave` 与 `autoSaveStatus`。
- Produces: `WORKSPACE_ACTIONS` 不再含 `'waiting'`。

- [ ] **Step 1: 写失败测试**

`tests/task-inspector.test.tsx`：
- `saves the waiting fields as they are typed`：等待谁输入「王检视」→ `autoSave` 收到 `patch: { waitingFor: { person: '王检视', since: 今天, nextFollowUp: null, note: '' } }`；等待开始改日期 → 再次收到；等待说明输入 → 再次收到；没有「保存等待」按钮。
- `waits for the person before saving the rest`：先填跟进日期 → `autoSave` 未被调用；填上等待谁 → 被调用。
- `clears the wait at once`：点「解除等待」→ `submitCommand` 收到 `patch: { waitingFor: null }`。
- `applies a chosen stage at once`：在「调整阶段」里选另一个阶段 → `submitCommand` 收到 `task.stage.change`；没有「确认推进 / 确认退回」按钮。
- `has no 设置等待与跟进 action`：`queryByRole('button', { name: /等待与跟进/ })` 为 null。

`tests/responsive-accessibility.test.tsx`：等待区的四个输入各有无障碍名（等待谁（人名）、等待开始、跟进日期、等待说明）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/task-inspector.test.tsx tests/responsive-accessibility.test.tsx`
Expected: FAIL —— 「保存等待」「确认推进」按钮仍在，只有两个等待输入。

- [ ] **Step 3: 实现**

- `CardSections.tsx` 的 `WaitingBody`：状态加 `since`、`note`；四个输入；`useFieldAutoSave(`${task.id}:waiting`)`；每次变化用 `buildTaskEditOperations(task, draft, task.criteria, task.checklist, ['waitingFor'])` 的结果入队（等待对象为空而其他字段有值时不入队；`since` 为空用 `localDateInput(new Date())`）；「解除等待」保留为显式 `submitCommand`；删掉「保存等待」与 `CardComposer` 的提交。
- `QuickActions.tsx`：删掉 `WaitingForm` 与 `actionHeadings.waiting`；`StageForm` 的 `<select>` 变化时直接 `submit([task.stage.change…], reason)`（保留 `confirmBlockedException`），删掉两个按钮与 `onDirtyChange`。
- `TaskInspector.tsx`：删掉 `data-inspector-action="waiting"` 的入口。
- `src/web/workspace/types.ts`：`WORKSPACE_ACTIONS` 去掉 `'waiting'`；`src/web/workspace/url-state.ts`：解析 `action` 时不再接受 `waiting`。

- [ ] **Step 4: 运行测试并迁移**

Run: `npm test`
Expected: 迁移前失败的用例断言旧按钮、旧动作或两个输入的等待区；按新行为改写，直到全绿。

---

### Task 8: 关系与行内改名

**Files:**
- Modify: `src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/inspector/CardSections.tsx`
- Test: `tests/task-inspector.test.tsx`、`tests/card-visible-editable.test.tsx`、`tests/create-related-parent-pins.test.tsx`

**Interfaces:**
- Consumes: Task 5 的 `useFieldAutoSave`。
- Produces: `InlineTextEditor` 的 props 变为 `{ id: string; value: string; label: string; inputLabel: string; onChange: (value: string) => void; className?: string }`（不再有 `onSubmit`）。

- [ ] **Step 1: 写失败测试**

`tests/task-inspector.test.tsx`：
- `applies a chosen parent at once`：上级下拉选另一个任务 → `submitCommand` 收到 `task.move`；没有「确认」「取消」按钮。
- `adds a relation at once`：关系区选一个任务添加 → `submitCommand` 收到 `dependency.add`。
- `saves a step name as it is typed`：点步骤名进入输入，键入 → `autoSave` 收到 `task.update` 的 `patch: { title }`；回车收起；没有「取消」按钮。
- `saves a criterion name as it is typed`：`criterion.upsert`。
- `keeps the last saved step name when it is cleared and left`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/task-inspector.test.tsx tests/card-visible-editable.test.tsx`
Expected: FAIL —— 确认 / 取消按钮仍在，改名靠回车提交。

- [ ] **Step 3: 实现**

- `InspectorRelations.tsx`：上级选择、新增关系、调整关系三处，去掉确认 / 取消按钮，选择变化即调用 `submitCommand`。
- `CardSections.tsx` 的 `InlineTextEditor`：内部草稿 + `useFieldAutoSave`；每次输入 `onChange(draft)`；回车、Esc、失焦收起（`commit()`；去空格后为空则恢复 `value`，与原文不同则再发一次去空格的值）；删掉隐藏提交按钮、「取消」按钮与 `CardComposer` 包装。步骤名与验收条件名的 `onChange` 分别接 `task.update { title }`（空字符串不发）与 `criterion.upsert`。

- [ ] **Step 4: 运行测试并迁移**

Run: `npx vitest run tests/task-inspector.test.tsx tests/card-visible-editable.test.tsx tests/create-related-parent-pins.test.tsx`
Expected: 迁移前失败的用例断言回车提交、取消按钮或确认按钮；按新行为改写，直到全绿。

---

### Task 9: 清单行进度数字输入即存

**Files:**
- Modify: `src/web/components/ConciseRow.tsx`、`src/web/components/VirtualTaskList.tsx`、`src/web/components/ConciseList.tsx`、`src/web/views/WorkspaceView.tsx`、`src/web/App.tsx`
- Test: `tests/concise-progress.test.tsx`

**Interfaces:**
- Consumes: Task 5 的 `useFieldAutoSave`；`normalizeProgressPair`、`PROGRESS_VALUE_ERROR`。
- Produces: `ConciseRowProps` 增加可选的 `autoSave?: (item: AutoSaveItem) => void` 与 `autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>`（沿 `submitCommand` 的传递链路一路传下来）。

- [ ] **Step 1: 写失败测试**

`tests/concise-progress.test.tsx` 改写编辑器相关用例（`renderRow(data, submitCommand, onSelectTask, autoSave)`）：
- `saves each typed number without Enter`：打开编辑器，输入「3」→ `autoSave` 收到 `patch: { progressCurrent: 3, progressTotal: null }`；再在总数输入「5」→ 收到 `patch: { progressCurrent: 3, progressTotal: 5 }`；编辑器仍然开着。
- `shows zero once only the total is typed`：只填总数 → `patch: { progressCurrent: 0, progressTotal: 5 }`。
- `keeps a current above the total`：`patch: { progressCurrent: 7, progressTotal: 5 }`。
- `hints without saving when the text is not a whole number`：填 `1.5` → 显示「请输入非负整数」，`autoSave` 未被调用；失焦后编辑器收起，槽位显示上一次保存的值。
- `closes on Enter, Escape and blur without discarding`：三种收起方式都不再调用 `submitCommand`。
- 槽位显示类用例（状态词、进度条、已完成行）保持不变。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/concise-progress.test.tsx`
Expected: FAIL —— 输入不发命令。

- [ ] **Step 3: 实现**

`ConciseRow.tsx`：编辑器里两个输入的 `onChange` 更新文本并尝试入队——两个文本都为空或都是非负整数、且没有 `validity.badInput` 时，`change([{ type: 'task.update', taskId: task.id, patch: normalizeProgressPair(...) }], '更新进度')`；否则显示 `PROGRESS_VALUE_ERROR`、不入队。回车、Esc、失焦：收起（`commit()`；有无效输入时恢复上一次保存的文本）。删掉 `saveProgress` 的提交逻辑与 `PROGRESS_SAVE_FAILED`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/concise-progress.test.tsx tests/concise-list.test.tsx tests/virtual-task-list*.test.tsx`
Expected: PASS（没有 `virtual-task-list` 测试文件时只跑前两个）。

---

### Task 10: 去掉未保存确认；失败提示；Ctrl+S；记录表单草稿

**Files:**
- Modify: `src/web/components/inspector/TaskInspector.tsx`、`src/web/components/inspector/QuickActions.tsx`、`src/web/components/inspector/CardSections.tsx`、`src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/inspector/LifecycleActions.tsx`、`src/web/App.tsx`
- Delete: `src/web/components/inspector/composer-dirty.ts`
- Test: `tests/task-inspector.test.tsx`、`tests/app-offscreen-commands.test.tsx`、`tests/quick-action-drafts.test.tsx`

**Interfaces:**
- Consumes: Task 4 的 `flushAutoSave`、`autoSaveSlow`；Task 5 的 `FieldAutoSave.status`。
- Produces: `TaskInspectorProps` 不再有 `registerSelectionGuard`、`consumeConfirmedActionChange`、`markConfirmedActionChange`、`clearConfirmedActionChange`；`CardSections` 不再有 `resetKey`。

- [ ] **Step 1: 写失败测试**

`tests/task-inspector.test.tsx`：
- `closes without asking when a record form has text`：在「记录进展」里输入文字，点「关闭任务检查器」→ `window.confirm` 未被调用。
- `switches task without asking`：同一时刻 `rerender` 成另一个任务 → `confirm` 未被调用。
- `keeps a record draft across close and reopen`：输入汇报说明 → 关闭卡片 → 重新打开同一任务并进入「记录进展」→ 文本还在；点「取消操作」后重开 → 文本为空。
- `keeps an editor open while its change is unsaved`：`autoSaveStatus` 给出该字段键为 `failed` 时按 Esc，编辑器仍在，旁边有「未保存」。

`tests/app-offscreen-commands.test.tsx`：关卡片、Esc 关卡片的用例里去掉对 `confirm` 的 mock 与断言（迁移）。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/task-inspector.test.tsx`
Expected: FAIL —— `confirm` 仍被调用；草稿不保留。

- [ ] **Step 3: 实现**

- `TaskInspector.tsx`：删掉 `dirty` / `lifecycleDirty` / `heroDirty` / `sectionsDirty` / `dirtyRef` / `dirtyStateRef`、`confirmDiscard`、三处 `window.confirm('当前操作有未保存修改…')`、`discardNonce`、选择守卫的注册、`heldActionRef` 等为「有草稿」服务的状态；`close` 直接 `onClose(reason)`；删掉 Ctrl+S 的提交逻辑。
- 删除 `composer-dirty.ts`，去掉 `CardSections.tsx`、`InspectorRelations.tsx` 里的 `ComposerContext` / `useComposerDirty` / `CardComposer` 包装与 `onDirtyChange`。
- `LifecycleActions.tsx`：保留「确认废弃 / 取消废弃」（这是动作确认，不是保存确认），去掉 `lifecycleDirty` 上报。
- `QuickActions.tsx`：模块级 `Map<string, Record<string, unknown>>` 按 `${task.id}:${action}` 存三个记录表单的字段；表单初始化时读、变化时写、提交成功或点「取消操作」时删。
- 「未保存」标记：`FieldAutoSave.status === 'failed'` 的编辑器旁渲染 `<span className="field-unsaved" role="status">未保存</span>`；hero、完整编辑器、行内改名、行内进度在 `status === 'failed'` 时不收起。
- `App.tsx`：Ctrl+S（`save-section`）改为 `void workbench.flushAutoSave()`；`{workbench.submitting && <StatusMessage kind="saving" />}` 改为 `{(workbench.submitting || workbench.autoSaveSlow) && …}`；不再传选择守卫相关的 props。

- [ ] **Step 4: 运行测试并迁移**

Run: `npm test`
Expected: 迁移前失败的用例断言未保存确认、草稿丢弃或 `registerSelectionGuard`；按新行为改写，直到全绿。

---

### Task 11: e2e 旅程、README、门禁

**Files:**
- Create: `e2e/autosave-undo.spec.ts`
- Modify: `README.md`、现有断言保存键 / 取消 / 确认文案的 e2e 旅程
- Test: `e2e/autosave-undo.spec.ts`

**Interfaces:**
- Consumes: 前面所有任务的行为。
- Produces: 无新接口。

- [ ] **Step 1: 写 e2e 旅程**

`e2e/autosave-undo.spec.ts`，用 API 种一个带子任务的任务，然后：

1. 打开卡片，在标题里逐字输入（`pressSequentially`）→ 没有「保存标题」按钮；清单行标题同步更新；关闭卡片；`page.reload()` 后标题仍在。
2. 焦点移到输入框之外，按 Ctrl+Z → 标题回到输入前；Ctrl+Y → 又回来；`page.reload()` 后再按 Ctrl+Z → 仍然撤销成功（持久栈）。
3. 打开完整编辑器，改优先级、计划开始 → 没有「保存修改」按钮；关闭后刷新，值已保存。
4. 清单行进度：只填分子 → 无进度条；填上分母 → 进度条 0/N；改成大于分母的数 → 满格。
5. 等待与阻塞：填等待谁 → 立即保存；关闭卡片再打开，值还在；点「解除等待」→ 清空。
6. 断言全程 `pageerror` 为空。

- [ ] **Step 2: 运行新旅程确认失败**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/autosave-undo.spec.ts`
Expected: FAIL（此时前十个任务已完成，失败原因是旅程里的选择器或断言与实现不符；按实现修正旅程，而不是改实现迁就旅程）。

- [ ] **Step 3: 全量 e2e 并迁移**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 迁移前有失败；失败的都是点击「保存修改 / 保存标题 / 保存等待 / 确认推进 / 确认 / 取消」或断言「未保存修改」确认框的旧旅程。逐个改成新行为（输入即存、无确认框），再跑直到全绿。

- [ ] **Step 4: README**

`README.md` 加一节「自动保存与撤销」：编辑已有字段自动保存；输入框里 Ctrl+Z 是文本撤销，输入框外是撤销上一步保存；撤销栈存在 `data/workbench.db`，刷新与重启后仍可用；连续输入合并成一步；新增记录与动作仍是显式提交。

- [ ] **Step 5: 门禁**

Run: `npm run check`
Expected: 退出 0（类型检查、全部单元测试、构建）。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 全部通过；3210 / 3290 / 3299 端口空闲。
