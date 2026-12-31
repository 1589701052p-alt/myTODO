# 依赖图：验收条件标签 + 追溯任务选择框固定宽度 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 有验收条件的任务在依赖图里显示「验收 x/y」小标签；追溯任务选择框的宽度固定为 120px，选任务时工具栏不再换行。

**Architecture:** 视图模型给每个节点和标题带补一个 `criteria`（已满足数 / 总数，没有验收条件时为 `null`）。图组件在叶子节点第二行右侧、父任务标题带进度条左边各画一个圆角小标签，文字进 v1.7.2 的文字层副本。选择框的宽度用一条 CSS 固定，触发器加 `title` 显示全名。

**Tech Stack:** React 19 + TypeScript + Vite；Vitest（`tests/`）；Playwright（`e2e/`，系统 Chrome）。

**Spec:** `docs/superpowers/specs/2026-12-30-graph-criteria-design.md`

## Global Constraints

- 标签文字是「验收 x/y」，x = 已满足数，y = 总数，与卡片一致；没有验收条件的任务不显示。
- 标签的矩形带 class（`dependency-graph-criteria-pill`），不被选取态描边规则 `> rect:not([class])` 误伤。
- 每个新文字都要有一份 `<use>` 副本：文字数量与副本数量相等。
- 标题带的标题可用宽度要扣掉标签；标签文字进 `aria-label`。
- 追溯任务选择框：桌面固定 120px；800px 以下的窄屏布局不变。
- 不新增依赖；不下载任何东西。
- 浏览器测试只用系统 Chrome、只在 `WORKBENCH_E2E_PORT=3299` 上、只用受保护的 `data/workbench.e2e.db`。
- 证据截图存进 `.superpowers/mockups/`。
- 不提交、不发布：用户只在说「提交并发布」时提交。

## Review Focus

- 数字位数大（验收 10/12）且状态文字最长（已完成）时，标签不与状态文字重叠。→ Task 1 `keeps the label clear of the longest stage label and of a long band title`
- 勾选、新增、删除验收条件后，图里的数字跟着变。→ Task 1 浏览器旅程：标记一条已满足后刷新，标签从「验收 1/3」变成「验收 2/3」
- 关联虚线经过标签时，文字仍在线之上。→ Task 1 单元测试：文字数量与副本数量相等
- 追溯选择框：未选择、短名字、长名字三种状态下宽度都是 120，工具栏高度和图的位置都不变。→ Task 2 浏览器旅程（1320 宽）
- 追溯选择框：窗口变窄到 800px 以下时布局仍按原来的整行显示，不因固定宽度而溢出。→ Task 2 浏览器旅程（760 宽）

---

### Task 1: 验收标签

**Files:**
- Modify: `src/web/view-models/dependency-graph.ts`
- Modify: `src/web/components/board/DependencyGraph.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/dependency-graph.test.ts`
- Test: `tests/dependency-graph-view.test.tsx`
- Create: `e2e/graph-criteria-label.spec.ts`

**Interfaces:**
- Consumes: `Task.criteria: CompletionCriterion[]`（`src/shared/model.ts`）；`measureBandText(text, fontSize, fontWeight)`、`addTextCopy(taskId, name, x, y)`（`DependencyGraph.tsx` 内的模块级函数 / 局部函数）。
- Produces:
  - `export interface DependencyGraphCriteria { satisfied: number; total: number }`（`src/web/view-models/dependency-graph.ts`）；`DependencyGraphNode.criteria`、`DependencyGraphGroup.criteria`、`TaskFacts.criteria` 都是 `DependencyGraphCriteria | null`。
  - `criteriaText(criteria: DependencyGraphCriteria): string` → `` `验收 ${criteria.satisfied}/${criteria.total}` ``（`DependencyGraph.tsx`）。
  - 文字 id：`` `${markerId}-node-criteria-${taskId}` ``、`` `${markerId}-band-criteria-${taskId}` ``；class：`dependency-graph-criteria-pill`、`dependency-graph-criteria-text`、`dependency-graph-criteria-text is-band`。

- [ ] **Step 1: 写失败的单元测试**

`tests/dependency-graph.test.ts` 末尾新增：

```ts
describe('acceptance criteria in the graph model', () => {
  const criterion = (id: string, satisfied: boolean) => ({ id, text: id, required: true, satisfied })

  it('carries satisfied/total for tasks with criteria and null for tasks without', () => {
    const model = buildDependencyGraph(snapshot([
      makeTask({ id: 'goal', title: '目标', order: 0, criteria: [criterion('g1', true), criterion('g2', false), criterion('g3', true)] }),
      makeTask({ id: 'child', parentId: 'goal', title: '子任务', order: 1, criteria: [criterion('c1', true)] }),
      makeTask({ id: 'plain', title: '没有验收条件', order: 2 }),
    ]))
    expect(nodeOf(model, 'goal').criteria).toEqual({ satisfied: 2, total: 3 })
    expect(nodeOf(model, 'child').criteria).toEqual({ satisfied: 1, total: 1 })
    expect(nodeOf(model, 'plain').criteria).toBeNull()
  })
})
```

`tests/dependency-graph-view.test.tsx` 新增 describe `'acceptance label in the graph'`，两个测试：

```tsx
  const criteria = (total: number, satisfied: number) =>
    Array.from({ length: total }, (_, index) => ({ id: `c${index}`, text: `条件 ${index}`, required: true, satisfied: index < satisfied }))

  it('labels a leaf on the right of its second line and a parent left of its progress pill', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '发布个人任务工作台', order: 0, progressCurrent: 3, progressTotal: 5, criteria: criteria(5, 2) }),
        makeTask({ id: 'child', parentId: 'goal', title: '写发布说明', order: 1, criteria: criteria(3, 1) }),
        makeTask({ id: 'plain', title: '订蛋糕', order: 2 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    const nodeText = document.querySelector('[data-graph-node="child"] .dependency-graph-criteria-text')!
    expect(nodeText.textContent).toBe('验收 1/3')
    const nodePill = document.querySelector('[data-graph-node="child"] .dependency-graph-criteria-pill')!
    // Right edge 12px inside the node; on the second line, above the progress pill row.
    expect(Number(nodePill.getAttribute('x')) + Number(nodePill.getAttribute('width'))).toBe(220 - 12)
    expect(Number(nodePill.getAttribute('y'))).toBeGreaterThanOrEqual(30)
    expect(Number(nodePill.getAttribute('y')) + Number(nodePill.getAttribute('height'))).toBeLessThanOrEqual(54)

    expect(document.querySelector('[data-graph-band="goal"] .dependency-graph-criteria-text')!.textContent).toBe('验收 2/5')
    expect(document.querySelector('[data-graph-band="goal"]')).toHaveAttribute('aria-label', expect.stringContaining('验收 2/5'))
    expect(document.querySelector('[data-graph-node="plain"] .dependency-graph-criteria-text')).toBeNull()

    // Every text is still painted again above the related lines.
    expect([...document.querySelectorAll('.dependency-graph-text-layer use')])
      .toHaveLength([...document.querySelectorAll('svg.dependency-graph-canvas text')].length)
  })

  it('keeps the label clear of the longest stage label and of a long band title', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '一个特别特别长的父任务标题用来把标题带挤满', order: 0, progressCurrent: 1, progressTotal: 2, criteria: criteria(12, 10) }),
        makeTask({ id: 'done', parentId: 'goal', title: '已完成的任务', order: 1, lifecycle: 'done', criteria: criteria(12, 10) }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    // 「已完成」is the longest stage label; the pill starts well right of it.
    const pill = document.querySelector('[data-graph-node="done"] .dependency-graph-criteria-pill')!
    expect(document.querySelector('[data-graph-node="done"] .dependency-node-meta')!.textContent).toBe('已完成')
    expect(Number(pill.getAttribute('x'))).toBeGreaterThan(12 + 3 * 11)
    expect(Number(pill.getAttribute('x')) + Number(pill.getAttribute('width'))).toBe(220 - 12)

    // The band title is fitted to what is left of the criteria pill.
    const band = document.querySelector('[data-graph-band="goal"]')!
    const bandPill = band.querySelector('.dependency-graph-criteria-pill')!
    const title = band.querySelector('.dependency-graph-band-title')!
    expect(Number(title.getAttribute('data-graph-band-title-max-width')))
      .toBeLessThanOrEqual(Number(bandPill.getAttribute('x')) - 8 - Number(title.getAttribute('data-graph-band-title-x')))
  })
```

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/dependency-graph.test.ts tests/dependency-graph-view.test.tsx -t "criteria\|acceptance"`
Expected: FAIL，`criteria` 不存在 / 找不到标签。

- [ ] **Step 3: 写常设浏览器旅程并确认红**

新建 `e2e/graph-criteria-label.spec.ts`（照 `e2e/graph-box-wrap.spec.ts` 的结构）。种子：父任务「发布个人任务工作台」（5 条验收条件，2 条已满足）、子任务「写发布说明」（3 条，1 条已满足）、根任务「订蛋糕」（没有验收条件）。验收条件用 `criterion.upsert`（带 `id`）和 `criterion.mark` 建。断言：

1. `[data-graph-node="child"] .dependency-graph-criteria-text` 可见且文字是「验收 1/3」；`[data-graph-band="goal"] .dependency-graph-criteria-text` 是「验收 2/5」；`[data-graph-node="plain"] .dependency-graph-criteria-text` 不存在。
2. 把子任务的第二条验收条件标记为已满足（`criterion.mark`），刷新后标签是「验收 2/3」。
3. 截图 `.superpowers/mockups/graph-criteria-label.png`。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-criteria-label.spec.ts`
Expected: FAIL，图里没有验收标签。

- [ ] **Step 4: 实现**

1. `src/web/view-models/dependency-graph.ts`：导出 `DependencyGraphCriteria`；`TaskFacts`、`DependencyGraphNode`、`DependencyGraphGroup` 各加 `criteria: DependencyGraphCriteria | null`；`taskFacts` 里 `criteria: task.criteria.length > 0 ? { satisfied: task.criteria.filter((criterion) => criterion.satisfied).length, total: task.criteria.length } : null`；节点和标题带的构造处各加 `criteria: facts.criteria`。
2. `src/web/components/board/DependencyGraph.tsx`：
   - `criteriaText(criteria)`。
   - 叶子节点：`node.criteria` 时在节点组里画 `<rect className="dependency-graph-criteria-pill">` 和 `<text className="dependency-graph-criteria-text">`。尺寸：高 16、字号 11、宽 = `measureBandText(text, 11, 600) + 14`、x = `node.width − 12 − 宽`、y = 37；文字水平居中于标签、垂直居中。
   - 标题带：`group.criteria` 时画同样的标签（class 多一个 `is-band`），高 14、字号 10、宽 = `measureBandText(text, 10, 600) + 12`，右边缘在 `pillX − 8`（有进度条）或 `metaX − 8`（没有），y 垂直居中于标题带；`titleMaxWidth` 改为从标签左边缘算起（没有标签时不变）。
   - 两处都调用 `addTextCopy(taskId, 'node-criteria', node.x, node.y)` / `addTextCopy(taskId, 'band-criteria', 0, 0)`；`semanticName` 和节点的 `aria-label` 末尾加 ` 验收 x/y`。
3. `src/web/styles.css`：
   ```css
   .dependency-graph-criteria-pill {
     fill: #ffffff;
     stroke: #8a93a0;
     stroke-width: 1;
     pointer-events: none;
   }

   .dependency-graph-criteria-text {
     fill: #33425e;
     font-size: 11px;
     font-weight: 600;
     pointer-events: none;
     user-select: none;
   }

   .dependency-graph-criteria-text.is-band {
     font-size: 10px;
   }
   ```

- [ ] **Step 5: 运行单元测试，确认绿**

Run: `npx vitest run tests/dependency-graph.test.ts tests/dependency-graph-view.test.tsx tests/dependency-graph-geometry.test.ts`
Expected: PASS。

- [ ] **Step 6: 运行全部单元测试**

Run: `npx vitest run`
Expected: 全部通过。任何因新增文字而变红的 pin 按新规则迁移并写「MIGRATED 2026-12-30」。

- [ ] **Step 7: 运行浏览器旅程，确认绿并截图**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-criteria-label.spec.ts`
Expected: PASS。截图已存 `.superpowers/mockups/graph-criteria-label.png`，目检。

### Task 2: 追溯任务选择框固定宽度

**Files:**
- Modify: `src/web/styles.css`
- Modify: `src/web/components/TaskMenu.tsx`
- Test: `tests/task-menu.test.tsx`
- Create: `e2e/graph-trace-select-width.spec.ts`

**Interfaces:**
- Consumes: `.dependency-graph-toolbar .task-menu-trigger`（`src/web/styles.css`）；`TaskMenu` 的触发器按钮。
- Produces: 触发器按钮带 `title` 属性，值是触发器上显示的文字。

- [ ] **Step 1: 写失败的测试**

`tests/task-menu.test.tsx` 新增：

```tsx
  it('shows the trigger text as the button title', () => {
    setup({ placeholder: '选择任务…' })
    expect(taskTrigger('选择任务')).toHaveAttribute('title', '选择任务…')
  })
```

新建 `e2e/graph-trace-select-width.spec.ts`：种子一个名字很长的任务（40 个汉字）和两个短任务。视口 1320×900：

1. 记录工具栏高度、画布顶边 y、触发器宽度；点开追溯任务菜单选长名字的任务。
2. 断言：工具栏高度和画布顶边 y 与选之前相同；触发器宽度在两种状态下都是 120；触发器 `title` 是完整任务名。
3. 视口改成 760×900：触发器宽度不超过工具栏宽度，选任务前后工具栏高度相同。

Run: `npx vitest run tests/task-menu.test.tsx -t "title"` 和 `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-trace-select-width.spec.ts`
Expected: 两者都 FAIL（没有 `title`；宽度是 70 / 190，工具栏 90 → 135）。

- [ ] **Step 2: 实现**

1. `src/web/styles.css`：`.dependency-graph-toolbar .task-menu-trigger` 加 `width: 120px;`（`max-width: 190px` 保留）。
2. `src/web/components/TaskMenu.tsx`：触发器按钮加 `title={triggerText}`。

- [ ] **Step 3: 运行测试，确认绿**

Run: `npx vitest run tests/task-menu.test.tsx tests/task-menu-hierarchy.test.tsx` 和 `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-trace-select-width.spec.ts`
Expected: PASS。

### Task 3: 全量验证

- [ ] **Step 1: 类型、单测、构建**

Run: `npm run check`
Expected: 退出 0。

- [ ] **Step 2: 全量浏览器测试**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 全部通过；跑完 3299 / 3290 / 3210 端口已释放，没有残留浏览器和服务器进程。

- [ ] **Step 3: 恢复构建产物**

Run: `npm run build`
Expected: 退出 0；`git status` 里只有本计划的源码和测试改动。

- [ ] **Step 4: 整条分支的独立评审**

只读评审（不跑构建、测试、便携版，不碰 `data/`，不探测 3210）。按评审结果修复后重跑受影响的部分。
