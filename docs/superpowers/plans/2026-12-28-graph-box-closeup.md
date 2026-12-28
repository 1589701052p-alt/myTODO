# 依赖图：父框收紧后下面的框自动贴上来（方案 B）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 拖动之后，没被手动拖过的框自动与上方最近的框保持固定间隔（顶层 44、父框内 24），腾出的空位被回收。

**Architecture:** 在 `dependency-graph-storage.ts` 里新增纯函数 `stackGraphOffsets`，按作用域（每个父框的直接子单元；顶层簇）由内到外把「自动框」移到固定间隔。`displaceGraphOffsets` 在两轮挤开之间调用它，贴紧位移并入系统位移 `pushed`。系统位移（挤开 + 贴紧）另存一个 localStorage 键，组件每次交互先剥离再重算。

**Tech Stack:** React 19 + TypeScript + Vite；Vitest（`tests/`）；Playwright（`e2e/`，系统 Chrome）。

**Spec:** `docs/superpowers/specs/2026-12-28-graph-box-closeup-design.md`

## Global Constraints

- 锚（手动拖过或微调过的框、双击重置钉住的框、包含它们的父框）绝不移动。
- 不改自动排版（`buildDependencyGraph`）；不吸附成行；不移动横向位置。
- 现有挤开规则不变；最终零重叠。
- 系统位移与用户偏移分账保存：系统键 `local-workbench.graph.system`，用户键 `local-workbench.graph.pos` 不变。
- 结果是 (模型, 用户偏移) 的纯函数：重复执行不再移动任何框。
- 不新增依赖；不下载任何东西。
- 浏览器测试只用系统 Chrome、只在 `WORKBENCH_E2E_PORT=3299` 上、只用受保护的 `data/workbench.e2e.db`。
- 不做移动端适配。
- 证据截图存进 `.superpowers/mockups/`。
- 不提交、不发布：用户只在说「提交并发布」时提交。

## Review Focus

- 锚被拖过自动框（从它上方拖到下方）：自动框换到另一侧后保持固定间隔、不重叠。→ Task 1 `leaves an auto box on one side of an anchor dragged past it`
- 同一列上下都是锚、空间不够放下固定间隔：保持挤开后的位置，零重叠，重复执行不再移动。→ Task 1 `keeps the pushed arrangement when two anchors leave no room`
- 刷新后系统位移仍在账上：下一次交互从用户偏移重算，自动框继续跟随，而不是被当成手动框冻结。→ Task 2 `recomputes the close-up after a reload instead of freezing the auto boxes`
- 抓取一个被系统移动过的框：它变成锚，刷新后仍是锚，其余自动框照常跟随。→ Task 2 `keeps a grabbed box as the user's own after a reload`
- 偏移里留着已删除任务的 id：不报错，结果与没有这个 id 时相同。→ Task 1 `ignores offsets of tasks that no longer exist`

---

### Task 1: 贴紧规则

**Files:**
- Modify: `src/web/view-models/dependency-graph.ts`
- Modify: `src/web/components/board/dependency-graph-storage.ts`
- Test: `tests/dependency-graph-geometry.test.ts`
- Create: `e2e/graph-box-closeup.spec.ts`

**Interfaces:**
- Consumes: `graphGroupInsets`、`directChildrenByGroup`、`targetRects`、`applyGraphOffsets`（后三个是 `dependency-graph-storage.ts` 里的私有函数）。
- Produces:
  - `graphStackGap(kind: DependencyGraphGroup['kind']): number`（`src/web/view-models/dependency-graph.ts` 导出）：`'root'` → 44，`'nested'` → 24。
  - `stackGraphOffsets(model: DependencyGraphModel, offsets: GraphOffsets, anchorIds: ReadonlySet<string>): GraphDisplacement`（`dependency-graph-storage.ts` 导出）：`pushed` 是贴紧产生的系统位移。
  - `displaceGraphOffsets` 的签名和返回类型不变；`pushed` 现在同时包含挤开和贴紧。

- [ ] **Step 1: 写失败的单元测试**

`tests/dependency-graph-geometry.test.ts` 末尾新增两个夹具和一个 describe。`threeRowSnapshot()`：goal → child-a（带 grand-a）、child-b、child-c 三行，另有 below → below-step。`oneRowSnapshot()`：goal → left（带 left-step）、right，依赖 `left → right` 让两者同一行，另有 below → below-step。

```ts
describe('auto boxes keep the fixed gap to the box above (B)', () => {
  it('closes the freed row: later rows and the cluster below move up to the fixed gaps', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const childB = nodeOf(auto, 'child-b')
    const base = { 'child-b': { x: 260, y: childA.y - childB.y } }   // beside child-a
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const goal = groupOf(layout, 'goal')
    const rowBottom = Math.max(childA.y + childA.height, nodeOf(layout, 'child-b').y + nodeOf(layout, 'child-b').height)
    expect(nodeOf(layout, 'child-c').y).toBeCloseTo(rowBottom + graphStackGap('nested'), 6)
    expect(goal.y + goal.height).toBeCloseTo(nodeOf(layout, 'child-c').y + nodeOf(layout, 'child-c').height + graphGroupInsets(goal.kind).bottomInset, 6)
    expect(groupOf(layout, 'below').y).toBeCloseTo(goal.y + goal.height + graphStackGap('root'), 6)
    expect(settled.offsets['child-b']).toEqual(base['child-b'])
    expect(settled.pushed['child-c'].y).toBeLessThan(0)
    expect(settled.pushed.below.y).toBeLessThan(0)
  })

  it('moves the cluster below down to keep the gap when a box grows', () => {
    const auto = buildDependencyGraph(oneRowSnapshot())
    const settled = displaceGraphOffsets(auto, { right: { x: 0, y: 120 } }, ['right'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const goal = groupOf(layout, 'goal')
    expect(goal.height).toBeGreaterThan(groupOf(auto, 'goal').height)
    expect(groupOf(layout, 'below').y).toBeCloseTo(goal.y + goal.height + graphStackGap('root'), 6)
  })

  it('leaves an anchored box where the user put it', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y }, 'child-c': { x: 0, y: 40 } }
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    expect(nodeOf(layout, 'child-c').y).toBeCloseTo(nodeOf(auto, 'child-c').y + 40, 6)
    expect(groupOf(layout, 'below').y).toBeCloseTo(groupOf(layout, 'goal').y + groupOf(layout, 'goal').height + graphStackGap('root'), 6)
  })

  it('follows an anchor dragged down: the auto rows below it keep the gap', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const settled = displaceGraphOffsets(auto, { 'child-a': { x: 0, y: 60 } }, ['child-a'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const childA = groupOf(layout, 'child-a')
    const childB = nodeOf(layout, 'child-b')
    const childC = nodeOf(layout, 'child-c')
    expect(childB.y).toBeCloseTo(childA.y + childA.height + graphStackGap('nested'), 6)
    expect(childC.y).toBeCloseTo(childB.y + childB.height + graphStackGap('nested'), 6)
  })

  it('leaves an auto box on one side of an anchor dragged past it', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const childC = nodeOf(auto, 'child-c')
    const belowC = childC.y + childC.height + graphStackGap('nested')
    const base = { 'child-b': { x: 0, y: belowC - nodeOf(auto, 'child-b').y } }   // under child-c
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    expect(nodeOf(layout, 'child-b').y).toBeCloseTo(belowC, 6)
    expect(nodeOf(layout, 'child-c').y).toBeCloseTo(childA.y + childA.height + graphStackGap('nested'), 6)
    expect(foreignOverlaps(layout, ['child-b'])).toEqual([])
  })

  it('keeps the pushed arrangement when two anchors leave no room', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const base = { 'child-c': { x: 0, y: -42 } }   // child-c at y=270: 82px under child-a's bottom, too little for two gaps of 24
    const settled = displaceGraphOffsets(auto, base, ['child-c'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    expect(foreignOverlaps(layout, ['child-c'])).toEqual([])
    const again = displaceGraphOffsets(auto, settled.offsets, Object.keys(settled.offsets))
    expect(again.pushed).toEqual({})
    expect(again.offsets).toEqual(settled.offsets)
  })

  it('ignores offsets of tasks that no longer exist', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y } }
    const withStale = { ...base, 'deleted-task': { x: 10, y: 10 } }
    const settled = displaceGraphOffsets(auto, withStale, ['child-b', 'deleted-task'])
    const without = displaceGraphOffsets(auto, base, ['child-b'])
    expect(applyGraphOffsets(auto, settled.offsets)).toEqual(applyGraphOffsets(auto, without.offsets))
  })

  it('is idempotent and strips the stacking before the next interaction', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y } }
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const reloaded = displaceGraphOffsets(auto, settled.offsets, Object.keys(settled.offsets))
    expect(reloaded.pushed).toEqual({})
    expect(reloaded.offsets).toEqual(settled.offsets)
    expect(withoutGraphPushes(settled.offsets, settled.pushed)).toEqual(base)
    expect(displaceGraphOffsets(auto, withoutGraphPushes(settled.offsets, settled.pushed), ['child-b'])).toEqual(settled)
  })
})
```

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/dependency-graph-geometry.test.ts -t "auto boxes"`
Expected: FAIL，`graphStackGap` 不是导出函数。

- [ ] **Step 3: 写常设浏览器旅程并确认红**

新建 `e2e/graph-box-closeup.spec.ts`，照 `e2e/graph-box-wrap.spec.ts` 的结构（`resetE2EDatabase`、`apiCommand`、1440×900）。两条旅程：

1. `[graph-closeup] 第二行拖到第一行：腾出的空位被回收，下面的框贴到固定间隔`：种子同 `threeRowSnapshot()`；按真实坐标拖 child-b 的手柄到 child-a 右边（+260、−(childA.y − childB.y)，乘当前缩放）。断言（容差 1.5px）：child-c 的顶 = 第一行底（child-a 框底与 child-b 底取大）+ 24×缩放；goal 框底 = child-c 底 + 14×缩放；below 的顶 = goal 框底 + 44×缩放。
2. `[graph-closeup] 一行的子任务往下拖：下面的父任务保持间隔 44`：种子同 `oneRowSnapshot()`；拖 right 的手柄向下 120×缩放。断言：goal 框比拖之前高；below 的顶 = goal 框底 + 44×缩放。

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-box-closeup.spec.ts`
Expected: FAIL，下面的框没有移动。

- [ ] **Step 4: 实现**

1. `src/web/view-models/dependency-graph.ts`：导出 `graphStackGap(kind)`，返回 `kind === 'root' ? CLUSTER_GAP : ROW_GAP`。
2. `dependency-graph-storage.ts`：实现并导出 `stackGraphOffsets(model, offsets, anchorIds)`，规则如下。
   - 锚集合 = `anchorIds` 加上所有 `taskIds` 里含锚的父框。
   - 作用域：每个父框的直接子单元（`directChildrenByGroup`），按 `depth` 从深到浅；最后是顶层（`kind === 'root'` 的框 + 不属于任何框的节点）。间隔：父框内 `graphStackGap('nested')`，顶层 `graphStackGap('root')`。
   - 什么都没动过的作用域直接跳过（作用域里、它的祖先框里、它的后代里都没有非零偏移）。
   - 每个要处理的作用域开始时用 `applyGraphOffsets(model, next)` 重算矩形；单元按顶边 y 升序、同 y 按 id 排；竖向范围有重叠的单元算同一行（第一行的顶边 = 这一行里最小的顶边，底边 = 最大的底边）。
   - 从上到下逐行：含锚的行留在原位；其余的行整体下移或上移到「上一行的底边 + 间隔」（第一行不动）。位移写在行内每个单元自己的偏移上（子树随之刚性移动），并记进 `pushed`；后续的行用移动后的底边。
   - 返回 `{ offsets: next, pushed }`。
3. `displaceGraphOffsets`：把现有的挤开循环抽成内部函数；顺序是 贴紧 → 挤开 → 贴紧 → 挤开（先让行腾位，挤开后再把行贴回固定间隔，最后保证零重叠）。锚集合 = `base` 里偏移非零的任务 ∪ `pinnedIds`（组件传的 `activeIds` 就是 `base` 的全部键）。

- [ ] **Step 5: 运行新单元测试，确认绿**

Run: `npx vitest run tests/dependency-graph-geometry.test.ts -t "auto boxes"`
Expected: PASS。

- [ ] **Step 6: 运行全部单元测试，迁移被旧规则钉住的断言**

Run: `npx vitest run`
Expected: 新测试绿。断言「被挤开的框停在最小穿透位置」的旧 pin 现在会红——按新规则算出期望值后迁移，注释里写「MIGRATED 2026-12-28：自动框保持固定间隔」。因其它原因变红的 pin 是缺陷，修实现而不是改断言。

- [ ] **Step 7: 运行浏览器旅程，确认绿并截图**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-box-closeup.spec.ts e2e/graph-box-wrap.spec.ts`
Expected: PASS。截图存 `.superpowers/mockups/graph-closeup-after.png` 并目检。

### Task 2: 系统位移分账保存

**Files:**
- Modify: `src/web/components/board/dependency-graph-storage.ts`
- Modify: `src/web/components/board/DependencyGraph.tsx`
- Test: `tests/dependency-graph-geometry.test.ts`
- Test: `tests/graph-tidy-layout-pins.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `pushed`（含贴紧位移）、`withoutGraphPushes`。
- Produces: `GRAPH_SYSTEM_STORAGE_KEY = 'local-workbench.graph.system'`、`loadGraphSystemOffsets(storage?: Storage | null): GraphOffsets`、`saveGraphSystemOffsets(system: GraphOffsets, storage?: Storage | null): void`（都在 `dependency-graph-storage.ts` 导出）。

- [ ] **Step 1: 写失败的存储测试**

`tests/dependency-graph-geometry.test.ts` 新增 describe `'system offsets are kept apart from user offsets'`：往返（`saveGraphSystemOffsets` → `loadGraphSystemOffsets` 相等）；键不存在时返回 `{}`；内容损坏时返回 `{}`；空对象时删除键。

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/dependency-graph-geometry.test.ts -t "system offsets"`
Expected: FAIL，导出不存在。

- [ ] **Step 3: 实现存储函数**

照 `loadGraphPositions` / `saveGraphPositions` 的校验和容错写法，键为 `GRAPH_SYSTEM_STORAGE_KEY`。

- [ ] **Step 4: 写失败的组件测试**

`tests/graph-tidy-layout-pins.test.tsx` 新增两个测试，夹具：goal → child-a（带 grand-a）、child-b 两行，另有 below → below-step（与 Task 1 的 `threeRowSnapshot()` 同构，在本文件里定义）。

1. `recomputes the close-up after a reload instead of freezing the auto boxes`：渲染后对 child-b 的手柄按 3 次 `Shift+ArrowUp` 和 5 次 `Shift+ArrowRight`（离开 child-a 的列、升到第一行），记下 below 的 y；`unmount()` 后重新渲染，断言 below 的 y 不变（已持久化）；再按 3 次 `Shift+ArrowDown` 和 5 次 `Shift+ArrowLeft` 把 child-b 放回，断言 below 的 y 回到第一次渲染时的自动位置。
2. `keeps a grabbed box as the user's own after a reload`：同上把 child-b 挪走让 below 贴上来；用指针拖 below 的手柄（`pointerDown` / `pointerMove` / `pointerUp`）向下 20px，断言 below 的 y = 贴紧后的 y + 20（没有瞬移回自动位置）；`unmount()` 后重新渲染，再把 child-b 放回，断言 below 留在拖过的位置。

- [ ] **Step 5: 运行，确认红**

Run: `npx vitest run tests/graph-tidy-layout-pins.test.tsx -t "reload"`
Expected: 两个测试 FAIL：刷新后系统位移被当成了用户偏移。

- [ ] **Step 6: 实现组件接线**

`DependencyGraph.tsx`：
- `pushedRef` 的初始值改为 `loadGraphSystemOffsets()`。
- `commitOffsets` 里同时 `saveGraphSystemOffsets(pushed)`。
- `resetLayout` 里 `saveGraphSystemOffsets({})`。
- `beginDrag` 里把手柄所属任务从系统账里移除后，同样保存一次。

- [ ] **Step 7: 运行相关测试，确认绿**

Run: `npx vitest run tests/graph-tidy-layout-pins.test.tsx tests/dependency-graph-geometry.test.ts tests/graph-orientation-displacement-pins.test.tsx tests/dependency-graph-view.test.tsx`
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
