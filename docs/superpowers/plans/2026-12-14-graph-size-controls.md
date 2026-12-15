# 依赖图界面大小：放大 / 放大到全屏 / 还原 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 依赖图面板可以在「正常 / 放大 / 全屏」三种界面大小之间切换：放大把画布同时拉宽拉高，全屏铺满应用窗口，还原回到放大前的布局、滚动位置和缩放。

**Architecture:** 纯客户端改动，只动 `DependencyGraph.tsx` 与 `styles.css`。组件自己持有尺寸状态 `normal | enlarged | fullscreen`，用类名把 `.dependency-graph` 切成固定定位的覆盖层；不重建组件，缩放、平移、选中、手动位移原样保留。图内容规则只在尺寸切换时生效一次：适应态重新适应，手动态保持比例与视口中心。

**Tech Stack:** React 19 + TypeScript + Vite（`src/web`）；Vitest + Testing Library（`tests/`，jsdom）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-14-graph-size-controls-design.md`

**执行方式：** 用户 2026-12-14 已说「可以，开始实现」——本会话内联执行，不派子代理。

## Global Constraints

- 不改服务端、命令、schema；不动现有缩放控件、键盘（方向键、+/-、0）、拖动位移、小地图。
- 尺寸状态不持久化；刷新或离开工作台回到正常。
- **不做移动端专用工作**（用户 2026-12-12：「这个应用不用考虑手机」）：不写 390px 旅程、不加 44px 触控目标组；既有移动端样式不动，≤800px 只加一条「放大回退为铺满」的规则。
- RED-first：先写失败的 pin 再实现。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 门禁 `npm run check` + 全量 `WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## Review Focus

1. 在放大 / 全屏里按 Esc，焦点在分级菜单里 → 只关菜单，不还原。→ Task 1 pin `keeps the size when Escape closes an open task menu`。
2. 放大时 Tab 跑进被盖住的清单或筛选区 → 被覆盖区域加 `inert`，还原后必须撤掉。→ Task 1 pin `makes covered panels inert and restores them` + Task 2 e2e。
3. 手动缩放到一半再放大 → 比例和当前看的中心不能跳。→ Task 2 pin `recenteredPan` + e2e。
4. 放大后点「还原」→ 布局、滚动位置、缩放都回到放大前，不能停在放大时的缩放。→ Task 2 e2e。
5. 放大 / 全屏时打开任务详情卡片 → 卡片仍在图上面且可用，不能被 `inert`。→ Task 1 pin `leaves the task inspector interactive` + Task 2 e2e。

---

### Task 1: 尺寸状态、按钮、覆盖层、被覆盖区域 inert

**Files:**
- Modify: `src/web/components/board/DependencyGraph.tsx`（状态、按钮、类名、Esc、inert）
- Modify: `src/web/styles.css`（`.dependency-graph.is-enlarged` / `.is-fullscreen` / `.dependency-graph-size`）
- Test: `tests/graph-size-controls.test.tsx`（新建）

**Interfaces:**
- Consumes: 现有 `DependencyGraph`（`src/web/components/board/DependencyGraph.tsx:348`）、`WorkspaceView`（`src/web/views/WorkspaceView.tsx:220`）、`tests/dependency-graph-view.test.tsx` 的 `renderWorkspace` 夹具写法。
- Produces:
  - `export type DependencyGraphSize = 'normal' | 'enlarged' | 'fullscreen'`
  - 根节点 `<section ref={sectionRef} className={`dependency-graph${size === 'normal' ? '' : ` is-${size}`}`} aria-label="任务依赖总览">`
  - 工具条右端 `<div className="dependency-graph-size" role="group" aria-label="界面大小">`，内含三个 `secondary-button`：「放大界面」（`aria-pressed={size === 'enlarged'}`）、「放大到全屏」（`aria-pressed={size === 'fullscreen'}`）、「还原」（`disabled={size === 'normal'}`）。
  - CSS：放大 = `position: fixed; top: var(--app-header-height); left: 268px; right: 0; bottom: 0`（268 = 32 内边距 + 208 导航 + 28 间距；右、下沿贴窗口边缘，不露出被盖住的内容）；全屏 = `inset: 0`；两者 `z-index: 80`（低于任务详情卡片 90）、`display: flex; flex-direction: column; padding: 12px; background: var(--surface)`；`.dependency-graph-help` 与 `.dependency-graph-list` 隐藏；`.dependency-graph-viewport` 改为 `flex: 1 1 auto; height: auto; min-height: 0`；≤800px 时放大回退为 `inset: 0`。
  - Esc：`size !== 'normal'` 时在 `document` 上监听 `keydown`；`event.defaultPrevented`、焦点不在 `.dependency-graph` 内、或图内有 `.task-menu` 打开时都不处理；否则 `preventDefault()` 并回到正常。
  - inert：`size !== 'normal'` 时从 `.dependency-graph` 的父元素逐级向上（到 `.workspace-background` 为止，含其子元素），给每一级的其它兄弟元素加 `inert`；跳过已有 `inert` 的、`.task-inspector`、`[role="dialog"]`；放大时额外跳过 `.app-header` 与 `.app-nav`；只撤自己加的。

- [x] **Step 1: 写失败的 pin**

`tests/graph-size-controls.test.tsx`（jsdom，渲染 `WorkspaceView`，写法照 `tests/dependency-graph-view.test.tsx` 的 `renderWorkspace`）：

1. `offers the three size buttons and disables 还原 while normal`——`getByRole('button', { name: '放大界面' })`、`'放大到全屏'`、`'还原'` 都在；还原 `disabled`；三个的 `aria-pressed` 都是 `false`。
2. `switches the panel class between normal, enlarged and fullscreen`——点「放大界面」→ `.dependency-graph` 有 `is-enlarged`、无 `is-fullscreen`，`aria-pressed` 为 `true`；点「放大到全屏」→ 有 `is-fullscreen`、无 `is-enlarged`；点「还原」→ 两个类都没有，还原重新 `disabled`。
3. `restores with Escape while focus is inside the graph`——点「放大到全屏」后焦点留在该按钮上，`fireEvent.keyDown(document.activeElement!, { key: 'Escape' })` → 回到正常。
4. `ignores Escape when focus is outside the graph`——放大后 `document.body.focus()`（或焦点在图外元素上）按 Esc → 仍是放大。
5. `keeps the size when Escape closes an open task menu`——放大后打开「选择追溯任务」菜单，在菜单项上按 Esc → 菜单关闭、尺寸不变。
6. `makes covered panels inert and restores them`——放大后 `.workspace-list` 带 `inert`；全屏后同样；还原后 `.workspace-list` 不带 `inert`；卸载组件后也不带。
7. `leaves the task inspector interactive`——`renderWorkspace({ onEditTask })` 后在图上按 Enter 打开节点详情（该用例里用 `onEditTask` 记录调用并渲染一个 `.task-inspector` 占位）→ 放大 / 全屏后 `.task-inspector` 不带 `inert` 且 `closest('[inert]')` 为 `null`。

- [x] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/graph-size-controls.test.tsx`。预期：pin 1–7 全部失败（按钮不存在 / 类名不变）。

- [x] **Step 3: 实现状态、按钮、类名、Esc、inert**

按 Interfaces 在 `DependencyGraph.tsx` 与 `styles.css` 实现。`changeSize(next)` 先只切状态（Task 2 再加图内容规则）。`npx vitest run tests/graph-size-controls.test.tsx` 全绿。

- [x] **Step 4: 不回归**

`npx vitest run tests/graph-size-controls.test.tsx tests/dependency-graph-view.test.tsx tests/graph-tidy-layout-pins.test.tsx tests/graph-orientation-displacement-pins.test.tsx tests/graph-row-independence-pins.test.ts` 全绿；`npm run typecheck` 通过。

---

### Task 2: 图内容规则、说明文字、真实应用旅程、门禁

**Files:**
- Modify: `src/web/components/board/DependencyGraph.tsx`（`recenteredPan`、`lastFit`、`savedView`、`pendingView`、尺寸变化后的 layout effect、说明文字）
- Test: `tests/graph-size-controls.test.tsx`（新增 `recenteredPan` pin）
- E2E: `e2e/graph-size-controls.spec.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `size`、`changeSize`。
- Produces:
  - `export function recenteredPan(pan: Point, scale: number, from: ViewportSize, to: ViewportSize): Point`——保持视口中心对应的图坐标：`world = (from/2 − pan) / scale`，返回 `to/2 − world * scale`。`Point`、`ViewportSize` 一并导出。
  - `lastFit` ref：`fitTo` 每次调用记录 `{ scale, pan }`；「处于适应态」= 当前 `scale` / `pan` 与 `lastFit` 数值相等。
  - `savedView` ref：离开正常状态时记 `{ scale, pan, scrollY, atFit }`。
  - `pendingView` ref：`{ kind: 'fit' }` 或 `{ kind: 'center', scale, pan, from: viewportSize }`；在 `[size, viewportSize, fitTo]` 的 layout effect 里，量到 `viewportRef` 的新尺寸后消费一次：`fit` → `fitTo(新尺寸)` 并 `setViewportSize`；`center` → `setPan(recenteredPan(...))` 并 `setViewportSize`；量不到（宽高为 0）就留着不动。
  - `changeSize(next)`：`next === size` 直接返回；离开正常时写 `savedView`；进入放大 / 全屏时按适应态写 `pendingView`；`next === 'normal'` 时清掉 `pendingView`，恢复 `savedView` 的 `scale` / `pan`（`lastFit` 按 `atFit` 复原），滚动位置不同才 `window.scrollTo(0, saved.scrollY)`。

- [x] **Step 1: 写失败的 pin**

`tests/graph-size-controls.test.tsx` 追加：

1. `recenteredPan keeps the world point under the viewport centre`——`recenteredPan({ x: 40, y: -30 }, 1.5, { width: 800, height: 500 }, { width: 1200, height: 900 })` 之后，`(to.width/2 − pan.x) / scale` 与 `(from.width/2 − 40) / 1.5` 相等（y 同理），误差 < 1e-9。
2. `recenteredPan is a no-op when the viewport does not change`——`from` 与 `to` 相同时返回原 `pan`。

（jsdom 没有布局，组件里的重新适应 / 保持中心由 e2e 验证。）

- [x] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/graph-size-controls.test.tsx`。预期：两条新 pin 失败（`recenteredPan` 未导出）。

- [x] **Step 3: 实现图内容规则**

按 Interfaces 实现。`npx vitest run tests/graph-size-controls.test.tsx` 全绿；Task 1 的 pin 仍绿。

- [x] **Step 4: 说明文字**

`DependencyGraph.tsx` 的 `.dependency-graph-help` 末尾加一句：「「放大界面」「放大到全屏」放大图面板，「还原」（或 Esc）回到正常布局。」

- [x] **Step 5: 写真实应用旅程**

`e2e/graph-size-controls.spec.ts`（真实 SQLite 一次性库；种子用 `/api/commands`：一个目标 + 六个串行步骤，够宽，使正常状态下适应缩放 < 1）：

1. `enlarges and fullscreens the panel, then restores layout, scroll and view`——记录正常态画布 rect、`data-scale`、`data-pan-x/y`、页面 `scrollY`；点「放大界面」→ 画布宽、高都变大，`.dependency-graph` 上沿 = `.app-header` 下沿、左沿 = `.app-nav` 右沿 + 28，`.workspace-list` 带 `inert`、`.app-header` 不带，`data-scale` 变大且整张图在画布内；点「放大到全屏」→ `.dependency-graph` 的 rect 等于窗口，`.app-header` 带 `inert`；按 Esc → 类名消失，画布 rect、`data-scale`、`data-pan-x/y`、`scrollY` 与最初一致。
2. `keeps a manual zoom and its centre when the panel grows`——点两次内容「放大」→ 记录 `data-scale` 与视口中心对应的图坐标；点「放大界面」→ `data-scale` 不变、中心图坐标不变（误差 < 0.5）；点「还原」→ `data-scale` / `data-pan-x/y` 回到放大前。
3. `keeps Tab inside the graph and leaves the inspector usable while fullscreen`——全屏后从图内第一个可聚焦元素连续按 Tab（图内可聚焦元素个数 + 2 次），每一步焦点都在 `.dependency-graph` 内或 `document.body`；正常态下从图内最后一个可聚焦元素按一次 Tab，焦点离开 `.dependency-graph`（证明上一条不是恒真）；全屏后点节点按 Enter → `任务检查器` 可见且 `closest('[inert]')` 为 `null`。
4. 每条旅程存图：`.dependency-graph-viewport` 的正常 / 放大 / 全屏截图。

- [x] **Step 6: 跑真实应用**

`WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-size-controls.spec.ts` 全绿（先确认 3299 空闲）。把截图拷进 `.superpowers/mockups/graph-size-*.png`。

- [x] **Step 7: 门禁**

`npm run check` 全绿；`WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿。跑完确认 3299 无监听。

- [ ] **Step 8: 报告**

实现内容、RED / GREEN 证据、门禁输出、截图路径、任何与设计的出入。是否提交与发布由用户决定。
