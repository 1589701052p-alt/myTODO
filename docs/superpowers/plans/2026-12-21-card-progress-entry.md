# 任务卡片里的进度入口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 点开任务浮出来的卡片上有一行「进度」，能就地添加和修改进度（当前 / 总数）。

**Architecture:** 把清单行里的进度槽（槽位 + 两个输入框 + 自动保存）原样抽成共用组件 `InlineProgress`，清单行和卡片都用它。卡片在普通内容区顶部渲染一行「进度」；打开完整编辑器等动作表单时不渲染。保存走既有的自动保存队列，合并键与清单行相同。

**Tech Stack:** React 19 + TypeScript、Vite、Vitest（jsdom）、Playwright（系统 Chrome）、Fastify + node:sqlite。

**Spec:** docs/superpowers/specs/2026-12-21-card-progress-entry-design.md

## Global Constraints

- 不提交、不推送、不发布，除非用户要求（本计划没有提交步骤）。
- 不读、不改 `data/workbench.db`；e2e 只用一次性库（`WORKBENCH_E2E=1`，端口 `WORKBENCH_E2E_PORT=3299`）。
- 浏览器测试用系统 Chrome（`channel: 'chrome'`），不下载浏览器。
- 不新增 npm 依赖；不做移动端适配（用户 2026-12-18 裁定）。
- 界面里不放说明性长文案；入口要一眼看得出可点（可见即可改）。
- 清单行与依赖图的现有行为不变。

## Review Focus

- 卡片切换到另一个任务时，编辑器不能带着上一个任务输入的字 → Task 1 单测 `starts a fresh editor when the card switches to another task`。
- 编辑器打开期间保存的值被外部改动（撤销、另一个窗口）时，正在输入的字不能被抹掉 → Task 1 单测 `keeps the text being typed when the saved value changes underneath`。
- 粘贴浏览器无法解析的文本（如 3/5）不能被当成空值保存 → Task 1 单测 `hints without saving when a pasted value cannot be parsed`。
- 保存失败时编辑器不能收起 → Task 1 单测 `keeps the editor open with 未保存 while its save failed`。
- 在卡片里改完就关卡片，值要真的落库 → Task 1 e2e 旅程里关卡片后读 `/api/snapshot`。

---

### Task 1: 卡片进度行

**Files:**
- Create: `src/web/components/InlineProgress.tsx`
- Modify: `src/web/components/ConciseRow.tsx`、`src/web/components/inspector/TaskInspector.tsx`、`src/web/styles.css`、`README.md`
- Test: `tests/task-inspector.test.tsx`（新增用例）、`tests/concise-progress.test.tsx`（不改，作为清单行回归）、`e2e/progress-inline.spec.ts`（新增旅程）

**Interfaces:**
- Consumes: `src/shared/progress-pair.ts` 的 `PROGRESS_VALUE_ERROR`、`hasProgress`、`normalizeProgressPair`、`progressFraction`；`src/web/components/inspector/use-field-auto-save.ts` 的 `useFieldAutoSave(coalesceKey, autoSave, autoSaveStatus)`；`src/web/auto-save-queue.ts` 的 `AutoSaveItem`、`AutoSaveStatus`。
- Produces:
  ```ts
  export interface InlineProgressProps {
    taskId: string
    progressCurrent: number | null
    progressTotal: number | null
    /** What the slot shows while there is no progress. */
    emptyContent: ReactNode
    /** The slot's accessible name. */
    label: string
    /** Classes of the slot. */
    className: string
    /** Tooltip of the empty slot; none when omitted. */
    emptyTitle?: string
    /** Without it the slot is a plain span (a read-only list row). */
    editable: boolean
    autoSave?: (item: AutoSaveItem) => void
    autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  }
  export function InlineProgress(props: InlineProgressProps): JSX.Element
  ```
  合并键固定为 `${taskId}:progress`，保存原因 `'更新进度'`。

- [ ] **Step 1: 写失败的卡片单测（`tests/task-inspector.test.tsx`，新增 `describe('task card progress row')`）**

```tsx
describe('task card progress row', () => {
  /** richFixture's task with progress / lifecycle overrides, in a snapshot that carries it. */
  function taskWith(overrides: Partial<Task> = {}) {
    const fixture = richFixture()
    const task = { ...fixture.task, ...overrides }
    return {
      task,
      snapshot: { ...fixture.snapshot, tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === task.id ? task : candidate) },
    }
  }

  function inspectorFor(task: Task, snapshot: WorkspaceSnapshot, autoSave = vi.fn<(item: AutoSaveItem) => void>()) {
    return (
      <TaskInspector
        task={task} snapshot={snapshot} activeAction={null}
        submitCommand={vi.fn()} onActionChange={vi.fn()} onClose={vi.fn()} onSelectTask={vi.fn()} onShowHistory={vi.fn()}
        autoSave={autoSave} autoSaveStatus={{}}
      />
    )
  }

  it('offers ＋ 添加进度 and saves the pair as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')
    await user.type(screen.getByLabelText('进度总数'), '5')

    expect(autoSave.mock.calls[0][0].coalesceKey).toBe(`${task.id}:progress:0`)
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      reason: '更新进度',
      operations: [{ type: 'task.update', taskId: task.id, patch: { progressCurrent: 3, progressTotal: 5 } }],
    })
    expect(screen.queryByRole('button', { name: '保存进度' })).toBeNull()
  })

  it('shows the bar with the fraction and reopens the editor with the saved values', async () => {
    const user = userEvent.setup()
    renderInspector(taskWith({ progressCurrent: 3, progressTotal: 5 }))

    const slot = screen.getByRole('button', { name: '进度 3/5' })
    expect(slot.querySelector('.concise-progress-text')).toHaveTextContent('3/5')
    expect(slot.querySelector('.concise-progress-fill')).toHaveStyle({ width: '60%' })

    await user.click(slot)
    expect(screen.getByLabelText('进度当前值')).toHaveValue(3)
    expect(screen.getByLabelText('进度总数')).toHaveValue(5)
  })

  it('removes the progress when both numbers are cleared', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ ...taskWith({ progressCurrent: 3, progressTotal: 5 }), autoSave })

    await user.click(screen.getByRole('button', { name: '进度 3/5' }))
    await user.clear(screen.getByLabelText('进度当前值'))
    await user.clear(screen.getByLabelText('进度总数'))

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: task.id, patch: { progressCurrent: null, progressTotal: null } },
    ])
  })

  it('hints without saving when a pasted value cannot be parsed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ autoSave })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    const current = screen.getByLabelText('进度当前值')
    // A number input reports an empty value for text it cannot parse (a pasted "3/5").
    Object.defineProperty(current, 'validity', { configurable: true, value: { badInput: true } })
    await user.type(current, '3')

    expect(screen.getByRole('alert')).toHaveTextContent('请输入非负整数')
    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('keeps the editor open with 未保存 while its save failed', async () => {
    const user = userEvent.setup()
    renderInspector({ autoSaveStatus: { 'task-inspected:progress:0': 'failed' } })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
    await user.keyboard('{Escape}')
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('shows no row while the full editor is open, or on a closed task without progress', () => {
    const withBar = renderInspector(taskWith({ lifecycle: 'done', progressCurrent: 5, progressTotal: 5 }))
    expect(screen.getByRole('button', { name: '进度 5/5' })).toBeInTheDocument()
    withBar.unmount()

    const closed = renderInspector(taskWith({ lifecycle: 'done' }))
    expect(screen.queryByRole('button', { name: '添加进度' })).toBeNull()
    closed.unmount()

    renderInspector({ action: 'details' })
    expect(screen.queryByRole('button', { name: '添加进度' })).toBeNull()
  })

  it('starts a fresh editor when the card switches to another task', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const view = renderInspector({ autoSave })
    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')

    const other = makeTask({ id: 'other-task', title: '另一个任务' })
    view.rerender(inspectorFor(other, { revision: 1, tasks: [other], dependencies: [], progressEntries: [] }, autoSave))

    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: '添加进度' })).toBeInTheDocument()
  })

  it('keeps the text being typed when the saved value changes underneath', async () => {
    const user = userEvent.setup()
    const fixture = richFixture()
    const view = renderInspector({ task: fixture.task, snapshot: fixture.snapshot })
    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')

    const changed = { ...fixture.task, progressCurrent: 1, progressTotal: 2 }
    view.rerender(inspectorFor(changed, { ...fixture.snapshot, tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === changed.id ? changed : candidate) }))

    expect(screen.getByLabelText('进度当前值')).toHaveValue(3)
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: '进度 1/2' })).toBeInTheDocument()
  })
})
```

- [ ] **Step 2: 写失败的 e2e 旅程（`e2e/progress-inline.spec.ts`，同一 `describe` 内新增）**

```ts
  test('[card-progress] 卡片里添加进度 → 进度条 → 关卡片后仍在 → 修改 → Ctrl+Z', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const card = page.locator('.task-card')
    const openCard = async () => {
      await row(page, 'a').locator('.concise-title').click()
      await expect(card).toBeVisible()
    }

    await openCard()
    await card.getByRole('button', { name: '添加进度' }).click()
    await card.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await card.getByLabel('进度总数').fill('5')
    await saved
    await card.getByLabel('进度总数').press('Enter')
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    await page.screenshot({ path: resolve(mockupDir, 'progress-3-card-bar.png') })
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'a')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('3|5')

    await openCard()
    await card.getByRole('button', { name: '进度 3/5' }).click()
    const changed = commandResponse(page)
    await card.getByLabel('进度当前值').fill('4')
    await changed
    await card.getByLabel('进度当前值').press('Enter')
    await expect(card.getByRole('button', { name: '进度 4/5' })).toBeVisible()

    // Focus is on the slot (a button), so Ctrl+Z is the workbench's undo.
    await card.getByRole('button', { name: '进度 4/5' }).focus()
    const undone = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undone
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    expect(errors).toEqual([])
  })
```

- [ ] **Step 3: 运行，确认先红**

Run: `npx vitest run tests/task-inspector.test.tsx`
Expected: FAIL —— 新增用例报找不到 `添加进度` / `进度 3/5` 按钮（`shows no row…` 除外，它现在就是绿的）。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/progress-inline.spec.ts`
Expected: 新旅程 FAIL（`getByRole('button', { name: '添加进度' })` 找不到），原有两条旅程通过。

- [ ] **Step 4: 抽出 `InlineProgress` 并让清单行改用它**

`src/web/components/InlineProgress.tsx`：把 `ConciseRow.tsx` 里进度槽的状态与逻辑原样搬过来，行为不变——`editing` / `currentText` / `totalText` / `progressError` / `textsRef` / `slotRef` / 两个输入框 ref / `restoreFocus`；`useFieldAutoSave(`${taskId}:progress`, autoSave ?? noop, autoSaveStatus ?? {})`；`openEditor` 两个输入框各自用已保存的值做初值；`updateEditor` 先校验「空或非负整数」且两个输入框的 `validity.badInput` 都不为真，否则只显示 `PROGRESS_VALUE_ERROR` 不入队，合法时入队 `task.update`（`patch: normalizeProgressPair(...)`，`reason: '更新进度'`）；`closeEditor` 在 `status === 'failed'` 时不收起，回车 / Esc 收起后焦点回到槽位，失焦收起不抢焦点，焦点在两个输入框之间移动时不收起。

标记：编辑器是 `<span className="concise-progress-editor" onClick={stopPropagation} onBlur=…>`，里面两个 `<input type="number">`（`aria-label` 为 `进度当前值` / `进度总数`，当前值 `min="0"`、总数 `min="1"`、`step="1"`、`inputMode="numeric"`，当前值 `autoFocus`）、`<span className="concise-progress-error" role="alert">`、`<span className="field-unsaved" role="status">未保存</span>`。槽位是 `<button type="button" className={`${className}${progress ? '' : ' is-empty'}`} aria-label={label} title={progress ? undefined : emptyTitle}>`，内容是有进度时的 `.concise-progress-bar`（`.concise-progress-fill` 宽度 `progressFraction(current ?? 0, total) * 100%`，`.concise-progress-text` 写 `${current ?? 0}/${total}`）或 `emptyContent`；`editable === false` 时渲染 `<span className={className}>`。

`ConciseRow.tsx`：删掉搬走的状态、处理函数和标记，在原位置渲染 `<InlineProgress … />`，外层条件 `(progress !== null || !closedLabel) &&` 与 `progressLabel` 留在行里；`editable={Boolean(submitCommand)}`、`className="concise-progress"`、`emptyTitle="点击填写进度"`、`emptyContent={<span className="concise-progress-status">{data.statusWord}</span>}`。

- [ ] **Step 5: 在卡片里渲染进度行并加样式**

`TaskInspector.tsx`：在 `<div className="inspector-content">` 里、`{currentAction && currentAction !== 'details' && (` 之前渲染（`currentAction` 为空、且任务有进度或未结束时才渲染）：

```tsx
{!currentAction && (hasProgress(task.progressTotal) || !closedLifecycle) && (
  <div className="task-card-progress">
    <span className="task-card-progress-label">进度</span>
    <InlineProgress
      key={task.id}
      taskId={task.id}
      progressCurrent={task.progressCurrent}
      progressTotal={task.progressTotal}
      emptyContent="＋ 添加进度"
      label={hasProgress(task.progressTotal) ? `进度 ${task.progressCurrent ?? 0}/${task.progressTotal}` : '添加进度'}
      className="concise-progress task-card-progress-slot"
      editable
      autoSave={autoSave}
      autoSaveStatus={autoSaveStatus}
    />
  </div>
)}
```

`styles.css`：在 `.task-card-meta` 规则附近加

```css
/* 卡片进度行：标题区下面单独一行；没填过时是虚线的添加入口。 */
.task-card-progress { display: flex; align-items: center; gap: 10px; padding: 10px 20px; background: var(--bg); border-bottom: 1px solid var(--border); color: var(--text-2); font-size: 13px; }
.task-card-progress-label { font-weight: 600; color: var(--text); }
.task-card-progress .concise-progress-bar { flex: 1 1 auto; width: auto; }
```

并把 `.task-card-progress-slot.is-empty` 加进 `.task-card-desc-add, .task-card-due-add` 这条规则和它对应的 `:hover` / `:focus-visible` 规则（虚线入口的样式与「＋ 截止」一致）。

- [ ] **Step 6: 运行单测，确认转绿**

Run: `npx vitest run tests/task-inspector.test.tsx tests/concise-progress.test.tsx tests/concise-list.test.tsx tests/concise-list-collapse.test.tsx tests/concise-list-reorder.test.tsx`
Expected: 全部通过；`tests/concise-progress.test.tsx` 一行未改。

- [ ] **Step 7: 运行 e2e 旅程，确认转绿**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/progress-inline.spec.ts`
Expected: 3 passed。

- [ ] **Step 8: 更新 README**

`README.md` 的 `**Progress is entered by the user.**` 一段，在 `The same two fields are in the task card's full editor.` 后面加一句：`The task card itself has a 进度 row under its header: ＋ 添加进度 until a total exists, then a bar with the fraction; clicking it opens the same two inputs in place.`

- [ ] **Step 9: 全量验证**

Run: `npm run check`
Expected: 退出 0。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 全部通过；跑完 3299 / 3290 端口空闲。
