# 进度判定、进度条外框、执行状态、甘特图与筛选 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 放宽进度判定并去掉成对拦截，给进度条加一圈看得见的外框，把「执行状态」和阶段「执行」统一显示为「进行中」，让甘特图不再显示已结束的任务，删掉「未合入 MR」「缺下一行动」两个筛选。

**Architecture:** 五条互相独立的小改动，各自一个任务。进度规则收进 `src/shared/progress-pair.ts` 的一个归一化函数，服务端写入时调用它，显示端只问「分母在不在」。其余四条是选择器、文案和过滤条件的删改。

**Tech Stack:** TypeScript、React 19、Fastify、node:sqlite、Vitest、Playwright（系统 Chrome）。

**Spec:** `docs/superpowers/specs/2026-12-18-autosave-undo-progress-design.md`（B、C、D、E、F 五节；A 节自动保存与撤销在另一份计划 `docs/superpowers/plans/2026-12-18-autosave-persistent-undo.md`）

## Global Constraints

- 不新增依赖；不下载任何东西。
- `data/workbench.db` 是用户数据，任何测试、脚本、构建都不得读写它；单元测试用 `tests/harness.ts` 的 `MemoryStore`，e2e 只用受保护的 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）。
- e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得占用或探测 3210。
- 不做移动端适配；既有移动端样式不动。
- 界面里不放说明性长文字；文案改动以本计划给出的字面为准。
- 本计划没有提交步骤：不提交、不推送、不发布，除非用户要求。

## Review Focus

- 分子大于分母（如 7/5）：两个数照实保存，进度条封顶满格，不报错。→ Task 1
- 分母填 0：当作没有进度，不报错。→ Task 1
- 旧任务（库里没有进度字段）只填分子：不报错，分子保留。→ Task 1
- 甘特图里父任务已完成、子任务未完成：子任务留在原层级，父任务不出现。→ Task 4
- 已保存的筛选里带着被删的两个标记：读取时不报错，标记被忽略。→ Task 5

---

### Task 1: 进度判定

**Files:**
- Modify: `src/shared/progress-pair.ts`
- Modify: `src/server/command-service.ts`
- Modify: `src/web/components/ConciseRow.tsx`
- Modify: `src/web/view-models/dependency-graph.ts`
- Modify: `src/web/components/board/DependencyGraph.tsx`
- Modify: `src/web/components/inspector/inspector-operations.ts`
- Modify: `src/web/components/inspector/SectionEditor.tsx`
- Test: `tests/progress-pair.test.ts`、`tests/command-service.test.ts`、`tests/concise-progress.test.tsx`、`tests/inspector-operations.test.ts`、`tests/task-inspector.test.tsx`、`tests/dependency-graph-view.test.tsx`、`e2e/progress-inline.spec.ts`

**Interfaces:**
- Consumes: 无。
- Produces: `src/shared/progress-pair.ts` 导出 `PROGRESS_VALUE_ERROR = '请输入非负整数'`、`normalizeProgressPair(current, total)`、`hasProgress(total)`、`progressFraction(current, total)`（签名见 Task 1 Step 3）。后续的自动保存计划会复用这四个导出。

- [ ] **Step 1: 写失败测试**

`tests/progress-pair.test.ts` 整文件替换为 `normalizeProgressPair` / `hasProgress` / `progressFraction` 的断言：

```ts
import { describe, expect, it } from 'vitest'
import { PROGRESS_VALUE_ERROR, hasProgress, normalizeProgressPair, progressFraction } from '../src/shared/progress-pair'

describe('normalizeProgressPair', () => {
  it('keeps the current value and drops the total when the total is empty or zero', () => {
    expect(normalizeProgressPair(3, null)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(3, undefined)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(3, 0)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(null, null)).toEqual({ progressCurrent: null, progressTotal: null })
  })

  it('counts an empty current as zero once a total exists', () => {
    expect(normalizeProgressPair(null, 5)).toEqual({ progressCurrent: 0, progressTotal: 5 })
    expect(normalizeProgressPair(undefined, 5)).toEqual({ progressCurrent: 0, progressTotal: 5 })
  })

  it('keeps a current above the total', () => {
    expect(normalizeProgressPair(7, 5)).toEqual({ progressCurrent: 7, progressTotal: 5 })
  })
})

describe('hasProgress', () => {
  it('is true only for a total of at least one', () => {
    expect(hasProgress(1)).toBe(true)
    expect(hasProgress(5)).toBe(true)
    expect(hasProgress(0)).toBe(false)
    expect(hasProgress(null)).toBe(false)
    expect(hasProgress(undefined)).toBe(false)
  })
})

describe('progressFraction', () => {
  it('runs from zero to one and stops at one', () => {
    expect(progressFraction(0, 5)).toBe(0)
    expect(progressFraction(3, 5)).toBeCloseTo(0.6, 10)
    expect(progressFraction(5, 5)).toBe(1)
    expect(progressFraction(7, 5)).toBe(1)
    expect(progressFraction(null, 5)).toBe(0)
  })
})

describe('PROGRESS_VALUE_ERROR', () => {
  it('names the only remaining input error', () => {
    expect(PROGRESS_VALUE_ERROR).toBe('请输入非负整数')
  })
})
```

`tests/command-service.test.ts` 的 `describe('CommandService task progress')` 里，把三个旧 pin 换成：

```ts
  it('keeps a current without a total and counts an empty current as zero', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 3, progressTotal: null })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: null })
    harness.execute([progress('task-1', { progressTotal: 5 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 0, progressTotal: 5 })
  })

  it('keeps a current above the total', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 7, progressTotal: 5 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 7, progressTotal: 5 })
  })

  it('treats a zero total as no progress', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 2, progressTotal: 0 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 2, progressTotal: null })
  })
```

保留 `rejects a negative or fractional progress value at the envelope` 和 `treats a task stored without progress fields as having no progress`；删掉 `rejects a half-filled, out-of-range or zero-total progress pair`、`rejects a patch that leaves one side empty`，以及文件顶部 `PROGRESS_PAIR_ERROR` 的 import。

`tests/concise-progress.test.tsx`：删掉断言「成对拦截」的用例，改为

```ts
  it('keeps a current typed without a total and shows no bar', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand)
    const { current, total } = openEditor()
    fill(current, total, '3', '')
    fireEvent.keyDown(total, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByLabelText('进度当前值')).toBeNull())
    expect(submitCommand).toHaveBeenCalledWith(
      [{ type: 'task.update', taskId: 'p', patch: { progressCurrent: 3, progressTotal: null } }], '更新进度')
    expect(screen.getByRole('button', { name: '进行中，填写进度：排查任务' })).toBeInTheDocument()
  })

  it('shows zero on a bar once only the total is typed', async () => {
    const submitCommand = vi.fn<SubmitCommand>().mockResolvedValue(true)
    renderRow(rowOf(snapshotOf([makeTask({ id: 'p', title: '排查任务' })]), 'p'), submitCommand)
    const { current, total } = openEditor()
    fill(current, total, '', '5')
    fireEvent.keyDown(total, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByLabelText('进度当前值')).toBeNull())
    expect(submitCommand).toHaveBeenCalledWith(
      [{ type: 'task.update', taskId: 'p', patch: { progressCurrent: 0, progressTotal: 5 } }], '更新进度')
  })
```

并把 `refuses unparseable input instead of treating it as empty` 与 `rejects invalid pairs without submitting` 里期望的文案改成 `PROGRESS_VALUE_ERROR`（后者改名为 `rejects values that are not whole numbers`）。

`tests/dependency-graph-view.test.tsx` 加：

```ts
  it('draws no bar for a current value stored without a total', () => {
    const snapshot = progressSnapshot()
    snapshot.tasks = snapshot.tasks.map((task) => (
      task.id === 'plain' ? { ...task, progressCurrent: 3, progressTotal: null } : task
    ))
    renderWorkspace({ snapshot })
    const node = document.querySelector('[data-graph-node="plain"]')!
    expect(node.querySelector('.dependency-progress-track')).toBeNull()
    expect(node.getAttribute('aria-label')).not.toContain('进度')
  })
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/progress-pair.test.ts tests/command-service.test.ts tests/concise-progress.test.tsx tests/dependency-graph-view.test.tsx`
Expected: FAIL —— `normalizeProgressPair` 等导出不存在；`command-service` 的新用例期望 `{ progressCurrent: 3, progressTotal: null }` 而实际抛出 `PROGRESS_PAIR_ERROR`。

- [ ] **Step 3: 实现共享规则**

`src/shared/progress-pair.ts` 整文件替换为：

```ts
/** The only input error left: a value that is not a non-negative whole number. */
export const PROGRESS_VALUE_ERROR = '请输入非负整数'

export interface ProgressPair {
  progressCurrent: number | null
  progressTotal: number | null
}

/**
 * No total (or a total below 1) means no progress; the current value is kept as
 * typed so it reappears when a total is filled in. With a total, an empty
 * current counts as 0.
 */
export function normalizeProgressPair(
  current: number | null | undefined,
  total: number | null | undefined,
): ProgressPair {
  if (total === null || total === undefined || total < 1) {
    return { progressCurrent: current ?? null, progressTotal: null }
  }
  return { progressCurrent: current ?? 0, progressTotal: total }
}

/** The one display rule: a bar exists only while a total of at least 1 exists. */
export function hasProgress(total: number | null | undefined): total is number {
  return total !== null && total !== undefined && total >= 1
}

/** Bar width as a fraction, never above one. */
export function progressFraction(current: number | null | undefined, total: number): number {
  return Math.min(1, Math.max(0, (current ?? 0) / total))
}
```

- [ ] **Step 4: 服务端按新规则写入**

`src/server/command-service.ts`：删掉 `assertValidProgress` 和 `progressPairError` 的 import，换成 `normalizeProgressPair`；在 `task.create` 与 `task.update` 原来调用 `assertValidProgress` 的位置改为

```ts
      // A task stored before progress existed keeps its shape until progress is set.
      if (draftTask.progressCurrent !== undefined || draftTask.progressTotal !== undefined) {
        Object.assign(draftTask, normalizeProgressPair(draftTask.progressCurrent, draftTask.progressTotal))
      }
```

并在 `tests/command-service.test.ts` 加一个用例（Review Focus：旧任务只填分子）：

```ts
  it('keeps a current typed on a task stored without progress fields', () => {
    const legacy = makeTask({ id: 'legacy', title: '旧任务' })
    delete (legacy as Partial<Task>).progressCurrent
    delete (legacy as Partial<Task>).progressTotal
    const harness = createCommandHarness([legacy])
    harness.execute([progress('legacy', { progressCurrent: 3 })])
    expect(stored(harness, 'legacy')).toMatchObject({ progressCurrent: 3, progressTotal: null })
  })
```

- [ ] **Step 5: 显示端只问「分母在不在」**

- `src/web/components/ConciseRow.tsx`：`const progress = hasProgress(data.progressTotal) ? { current: data.progressCurrent ?? 0, total: data.progressTotal } : null`；填充宽度用 `progressFraction(progress.current, progress.total) * 100`；`saveProgress` 里删掉 `progressPairError` 分支，改为

```ts
    const currentNumber = current === '' ? null : Number(current)
    const totalNumber = total === '' ? null : Number(total)
    const whole = (current === '' || WHOLE_NUMBER.test(current)) && (total === '' || WHOLE_NUMBER.test(total))
    if (!whole || currentInputRef.current?.validity.badInput || totalInputRef.current?.validity.badInput) {
      setProgressError(PROGRESS_VALUE_ERROR)
      return
    }
    const patch = normalizeProgressPair(currentNumber, totalNumber)
```

- `src/web/view-models/dependency-graph.ts`：`progress: hasProgress(task.progressTotal) ? { current: task.progressCurrent ?? 0, total: task.progressTotal } : null`。
- `src/web/components/board/DependencyGraph.tsx`：节点和父带两处填充宽度改为 `PROGRESS_WIDTH * progressFraction(current, total)`（常量名按现有 `NODE_PILL_WIDTH` / `BAND_PILL_WIDTH`）。
- `src/web/components/inspector/inspector-operations.ts`：删掉 `editorProgressError`；`buildEditorFields` 里进度两个字段改为 `normalizeProgressPair(nullableMinutes(draft.progressCurrent), nullableMinutes(draft.progressTotal))`；新增

```ts
/** A progress field holds text that is not a non-negative whole number. */
export function editorProgressValueError(draft: EditorDraft): string | null
```

  规则：两个字段都为空或都匹配 `/^\d+$/` 时返回 null，否则返回 `PROGRESS_VALUE_ERROR`。
- `src/web/components/inspector/SectionEditor.tsx`：`save` 里的 `editorProgressError` 换成 `editorProgressValueError`。

- [ ] **Step 6: 运行测试确认通过**

Run: `npx vitest run tests/progress-pair.test.ts tests/command-service.test.ts tests/concise-progress.test.tsx tests/inspector-operations.test.ts tests/task-inspector.test.tsx tests/dependency-graph-view.test.tsx tests/dependency-graph.test.ts`
Expected: PASS。`tests/inspector-operations.test.ts` 与 `tests/task-inspector.test.tsx` 里断言 `PROGRESS_PAIR_ERROR` 的用例在这一步一并改成 `PROGRESS_VALUE_ERROR` 或删除（前者改 `editorProgressValueError`，后者删掉 `refuses an invalid progress pair in the task card`）。

- [ ] **Step 7: 全量单元测试**

Run: `npm test`
Expected: 全部通过；若有其他文件断言成对拦截或旧文案，按同一规则迁移。

- [ ] **Step 8: e2e 旅程**

`e2e/progress-inline.spec.ts` 第一个旅程里，把「An invalid pair is refused in place」一段改成：

```ts
    // A total on its own shows a bar at zero; a current on its own shows no bar.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('')
    await page.getByLabel('进度总数').fill('6')
    const zeroed = commandResponse(page)
    await page.keyboard.press('Enter')
    await zeroed
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('0/6')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 0, progressTotal: 6 })
```

并删掉「Clearing both fields removes the progress」之后依赖旧错误文案的断言。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/progress-inline.spec.ts`
Expected: 2 passed。

---

### Task 2: 进度条外框

**Files:**
- Modify: `src/web/styles.css`
- Modify: `src/web/components/board/DependencyGraph.tsx`
- Test: `tests/dependency-graph-view.test.tsx`、`e2e/progress-inline.spec.ts`

**Interfaces:**
- Consumes: Task 1 的 `progressFraction`。
- Produces: 依赖图里进度胶囊最上层多一个 `<rect className="dependency-progress-outline">`（`fill="none"`，不接收指针事件）。

- [ ] **Step 1: 写失败测试**

`tests/dependency-graph-view.test.tsx` 的 `draws no bar for tasks without progress` 里加上 `expect(target.querySelector('.dependency-progress-outline')).toBeNull()`；`e2e/progress-inline.spec.ts` 第一个旅程在进度条断言后加：

```ts
    const outline = await node(page, 'a').locator('.dependency-progress-outline').evaluate((el) => getComputedStyle(el).stroke)
    expect(outline).toBe('rgb(138, 147, 160)')
    await expect(row(page, 'goal').locator('.concise-progress-bar')).toHaveCSS('outline-color', 'rgb(138, 147, 160)')
    await expect(row(page, 'goal').locator('.concise-progress-bar')).toHaveCSS('outline-style', 'solid')
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/dependency-graph-view.test.tsx`
Expected: FAIL —— `.dependency-progress-outline` 不存在。e2e 的两条断言在实现前同样不成立（可先只跑单测）。

- [ ] **Step 3: 实现**

- `src/web/styles.css`：`.concise-progress-bar` 加 `outline: 1px solid #8a93a0; outline-offset: -1px;`；新增

```css
.dependency-progress-outline,
.dependency-graph-target.dependency-graph-node > rect.dependency-progress-outline {
  fill: none;
  stroke: #8a93a0;
  stroke-width: 1;
  pointer-events: none;
}
```

- `src/web/components/board/DependencyGraph.tsx`：节点和父带的进度胶囊在填充矩形之后各加一个同位置同尺寸的 `<rect className="dependency-progress-outline" x y width height rx fill="none" />`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/dependency-graph-view.test.tsx && WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/progress-inline.spec.ts`
Expected: 单测通过；e2e 2 passed。

---

### Task 3: 执行状态与阶段文案

**Files:**
- Modify: `src/shared/workflows.ts`
- Modify: `src/web/components/GanttTaskList.tsx`
- Test: `tests/task-display.test.ts`、`tests/dependency-graph.test.ts`、`tests/dependency-graph-view.test.tsx`、`tests/task-inspector.test.tsx`、`tests/card-visible-editable.test.tsx`、`tests/acceptance-unblock-pins.test.ts`、`tests/gate-stage-regress-pins.test.tsx` 等 27 个断言「执行」阶段名的测试文件；`e2e/gantt-layout.spec.ts`

**Interfaces:**
- Consumes: 无。
- Produces: 无新接口；`getWorkflow('simple').stages` 里 `work` 的 `label` 变为 `'进行中'`。

- [ ] **Step 1: 写失败测试**

`tests/task-display.test.ts` 里断言阶段名的用例改为 `expect(formatTaskStage(makeTask({ templateId: 'simple', stageId: 'work' }))).toBe('进行中')`（该文件现有 4 处断言旧名，全部照改）。`e2e/gantt-layout.spec.ts` 加一条断言：甘特任务行 `.gantt-task-status` 含「进行中」且不含「可推进」「等待中」「阻塞」「已结束」。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/task-display.test.ts`
Expected: FAIL —— 实际为 `'执行'`。

- [ ] **Step 3: 实现**

- `src/shared/workflows.ts`：`{ id: 'work', label: '执行' }` 改为 `{ id: 'work', label: '进行中' }`。
- `src/web/components/GanttTaskList.tsx`：`statusText` 里 `formatAvailabilityStatus(availability.status)` 这一段改为字面量 `'进行中'`；删掉该文件对 `formatAvailabilityStatus` 的 import。

- [ ] **Step 4: 全量单元测试并迁移**

Run: `npm test`
Expected: 迁移前有失败，失败全部是断言阶段名「执行」或甘特状态旧文案的用例。逐个改成新文案（`grep -rn "执行" tests e2e --include=*.ts --include=*.tsx` 列出 55 处，其中 `'执行'`、`：执行`、`执行 ·`、`至执行`、`>执行<`、`阶段 执行`、`执行阶段` 这些是阶段名；「执行集成行动」这类动词不改）。改完再跑 `npm test` 直到全绿。

- [ ] **Step 5: e2e**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/gantt-layout.spec.ts e2e/progress-inline.spec.ts e2e/stage-chip-completion.spec.ts e2e/gate-stage-regress.spec.ts e2e/acceptance-unblock-stage-reason.spec.ts e2e/board-dependency-graph.spec.ts e2e/inline-undo.spec.ts e2e/card-crosswire-pins.spec.ts e2e/nested-hierarchy-sweep.spec.ts e2e/parent-auto-acceptance.spec.ts e2e/parent-title-band.spec.ts e2e/template-picker.spec.ts e2e/graph-tidy-layout.spec.ts e2e/full-chain-standing-journey.spec.ts`
Expected: 迁移后全部通过；失败的用例按同一文案规则改断言。

---

### Task 4: 甘特图不显示已结束的任务

**Files:**
- Modify: `src/web/view-models/gantt-level.ts`
- Test: `tests/gantt-level.test.ts`、`tests/gantt-workspace.test.tsx`、`e2e/gantt-levels.spec.ts`

**Interfaces:**
- Consumes: `isClosedLifecycle`（`src/shared/model.ts`）。
- Produces: 无新接口；`ganttLevels` 与 `scopeSnapshotToLevel` 的行为变化。

- [ ] **Step 1: 写失败测试**

`tests/gantt-level.test.ts` 加：

```ts
  it('leaves closed tasks out of the levels', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A' }),
      makeTask({ id: 'b', parentId: 'a', title: 'B', lifecycle: 'done' }),
      makeTask({ id: 'c', parentId: 'a', title: 'C', lifecycle: 'archived' }),
      makeTask({ id: 'd', parentId: 'a', title: 'D', lifecycle: 'discarded' }),
    ])
    expect(ganttLevels(input)).toEqual([1])
  })
```

以及

```ts
  it('keeps an open child of a closed parent on its own level', () => {
    const input = snapshot([
      makeTask({ id: 'a', title: 'A', lifecycle: 'done' }),
      makeTask({ id: 'b', parentId: 'a', title: 'B' }),
    ])
    expect(ganttLevels(input)).toEqual([2])
    expect(scopeSnapshotToLevel(input, 2).tasks.map((task) => task.id)).toEqual(['b'])
    expect(scopeSnapshotToLevel(input, 1).tasks).toEqual([])
  })
```

`tests/gantt-workspace.test.tsx` 的 `describe('Gantt levels')` 里加一个用例：快照含一个已完成的一级任务和一个未完成的一级任务，渲染后任务列表里只有未完成的那个。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/gantt-level.test.ts tests/gantt-workspace.test.tsx`
Expected: FAIL —— 实际层级包含已结束任务所在的层级。

- [ ] **Step 3: 实现**

`src/web/view-models/gantt-level.ts`：两处遍历任务的地方加 `if (isClosedLifecycle(task.lifecycle)) continue`（`ganttLevels` 的循环与 `scopeSnapshotToLevel` 的 `filter`）；`taskLevel` 仍用完整快照计算，不改。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/gantt-level.test.ts tests/gantt-workspace.test.tsx`
Expected: PASS。

- [ ] **Step 5: e2e 旅程**

`e2e/gantt-levels.spec.ts` 加一段：用 API 把一个一级任务标记完成（`task.complete`），切到甘特图，断言该任务行不在列表里、层级按钮不变。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/gantt-levels.spec.ts e2e/gantt-layout.spec.ts e2e/scale.spec.ts e2e/workbench-flow.spec.ts`
Expected: 全部通过；若某个旅程断言了已结束任务出现在甘特图，按新行为改断言。

---

### Task 5: 删除两个筛选

**Files:**
- Modify: `src/web/workspace/built-in-filters.ts`
- Modify: `src/web/components/FilterBar.tsx`
- Modify: `src/web/workspace/types.ts`
- Modify: `src/web/workspace/filter-tasks.ts`
- Modify: `src/web/workspace/url-state.ts`
- Test: `tests/filter-tasks.test.ts`、`tests/workspace-state.test.ts`、`tests/workspace-preferences.test.ts`、`tests/concise-list.test.tsx`、`tests/workspace-shell.test.tsx`、`tests/task-deletion-workspace.test.tsx`、`tests/task-lifecycle-ui.test.tsx`

**Interfaces:**
- Consumes: 无。
- Produces: `FilterState` 不再有 `missingNextAction` 与 `hasMergeRequest`；`BUILT_IN_FILTERS` 只剩 `due-this-week`、`waiting-overdue`、`stale-evidence-3-days`。

- [ ] **Step 1: 写失败测试**

`tests/filter-tasks.test.ts` 加：

```ts
  it('ignores the removed missing-next-action and merge-request flags', () => {
    const task = makeTask({ id: 't', title: '任务', nextAction: '' })
    const state = { ...DEFAULT_FILTER_STATE, missingNextAction: true, hasMergeRequest: true } as unknown as FilterState
    expect(filterTasks([task], state)).toEqual([task])
  })
```

（函数名与返回形状按该文件现有用例。）`tests/workspace-state.test.ts` 加：带 `missingNext=1&mr=1` 的 URL 解析出的 `filter` 不含这两个键；序列化后的 URL 不含 `missingNext` 与 `mr`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/filter-tasks.test.ts tests/workspace-state.test.ts`
Expected: FAIL —— 任务被筛掉、URL 仍带两个参数。

- [ ] **Step 3: 实现**

- `src/web/workspace/built-in-filters.ts`：删掉 `unmerged-mrs` 与 `missing-next-action` 两项。
- `src/web/components/FilterBar.tsx`：删掉「缺下一行动」「包含 MR」两个 `<label>`。
- `src/web/workspace/types.ts`：`FilterState`、`DEFAULT_FILTER_STATE`、`normalizeFilterState` 去掉两个字段。
- `src/web/workspace/filter-tasks.ts`：删掉第 139–140 行两个条件。
- `src/web/workspace/url-state.ts`：解析与序列化各删掉两行。

- [ ] **Step 4: 运行测试并迁移**

Run: `npm test`
Expected: 迁移前失败的用例都是构造了 `FilterState` 字面量或断言旧筛选的；删掉其中的两个字段与相关断言。改完再跑直到全绿。

- [ ] **Step 5: e2e 回归**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/workbench-flow.spec.ts e2e/scale.spec.ts`
Expected: 通过；若有旅程用到这两个筛选，按新行为改。
