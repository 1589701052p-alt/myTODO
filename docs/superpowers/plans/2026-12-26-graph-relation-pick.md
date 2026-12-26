# 图上点任务建关系 + 父框贴合子任务 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 卡片里打开「＋ 添加关系」后，直接点图里的任务就能建立关系（多级菜单照常可用）；父任务的大框贴合子任务的位置，子任务往里收时框跟着收。

**Architecture:** ① 一个轻量 context（`RelationPick`）连接卡片的关系表单和依赖图：表单打开时告诉图「正在为任务 X 选关系」，图把节点点击改成「选它」，表单收到后走和菜单完全相同的 `apply`。② `reframeGroups` 的四条边改成完全由子任务决定（原来只放大不缩小）。

**Tech Stack:** React 19 + TypeScript + Vite；Vitest（jsdom）+ Playwright（系统 Chrome，真实 SQLite）。

**Spec:** `docs/superpowers/specs/2026-12-26-graph-relation-pick-design.md`

## Global Constraints

- 不提交、不推送、不发布：等用户说「提交并发布」。
- `data/workbench.db` 是用户数据，任何测试和工具都不读、不写、不复制、不删；e2e 只用 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`），端口固定 `WORKBENCH_E2E_PORT=3299`；e2e 用系统 Chrome（`channel: 'chrome'`）。
- 两件事都要先有「在旧行为上会红」的测试，再改代码；常设 e2e 旅程要留下。
- 不加新的按钮或开关；界面里不放说明文字。
- 不做移动端适配；既有移动端样式不动。
- 证据截图拷进 `.superpowers/mockups/`。

## Review Focus

- 起点任务没有画在图里（被筛选、被隐藏、不在工作台视图）时：没有虚线，点图里别的任务照样建关系。
- 选取态下拖动手柄和「隐」不触发选取；点空白处、Esc、关卡片都退出选取态。
- 关系提交被服务器拒绝时：表单保持打开、选取态保持、提示照旧。
- 选取态下用键盘（Tab 到节点，Enter / 空格）也能建关系。
- 父框贴合：嵌套框、只有一个子任务、子任务拖出框外再拖回来，四条边都由子任务决定。

---

### Task 1: 父框贴合子任务

**Files:**
- Modify: `src/web/components/board/dependency-graph-storage.ts`
- Test: `tests/dependency-graph-geometry.test.ts`、`e2e/graph-box-wrap.spec.ts`（新建）

**Interfaces:**
- Consumes: `buildDependencyGraph(snapshot)`（`src/web/view-models/dependency-graph.ts`）、`applyGraphOffsets(model, offsets)`（同文件 `dependency-graph-storage.ts`）。
- Produces: `applyGraphOffsets` 的新包边规则——框的左 = 最左子任务 x − `insetX`，上 = 最上子任务 y − `bandHeight` − `depthGap`，右 = 最右子任务右边缘 + `insetX`，下 = 最下子任务下边缘 + `bottomInset`（`graphGroupInsets(kind)` 的值；根框 14 / 14 / 28，子框 10 / 8 / 28）。画布总宽高仍是 `Math.max(model.width|height, …)`，不缩小。Task 2 不依赖它。

- [ ] **Step 1: 写失败的单元测试**

`tests/dependency-graph-geometry.test.ts` 新增 `it('shrinks the parent box when its second-row child is dragged up beside the first row')`。夹具：`goal` → `child-a`（有自己的框，里面是 `grand-a`）、`child-b`（叶子），无依赖。自动布局下 `child-a` 的框在第一行（y=86，高 134），`child-b` 在第二行（y=244），`goal` 框高 302。

```ts
const auto = buildDependencyGraph(snapshot)
const childA = auto.groups.find((group) => group.taskId === 'child-a')!
const childB = auto.nodes.find((node) => node.taskId === 'child-b')!
const shifted = applyGraphOffsets(auto, { 'child-b': { x: 260, y: childA.y - childB.y } })
const goal = shifted.groups.find((group) => group.taskId === 'goal')!
const movedB = shifted.nodes.find((node) => node.taskId === 'child-b')!
// 框收成一行：下边缘贴着最下面那个子任务
expect(goal.y + goal.height).toBeCloseTo(childA.y + childA.height + 14, 5)
expect(goal.height).toBeLessThan(auto.groups.find((group) => group.taskId === 'goal')!.height)
// 仍然包住所有子任务，右边缘跟着 child-b 走
expect(goal.x).toBeCloseTo(childA.x - 14, 5)
expect(goal.x + goal.width).toBeCloseTo(movedB.x + movedB.width + 14, 5)
```

同一个 `describe` 里再加两条（Review Focus：拖出去再拖回来、只有一个子任务）：

- `it('restores the automatic box exactly when the child is dragged back')`：同一个夹具，`applyGraphOffsets(auto, { 'child-b': { x: 0, y: 0 } })` 的 `goal` 框与 `auto` 的 `goal` 框 `x/y/width/height` 完全相等。
- `it('moves every edge of a single-child box with its child')`：`goal` 只有一个叶子子任务 `only`；把 `only` 往右上拖 `(40, -60)` → 框的左 / 上 / 右 / 下四条边都跟着 `only` 移动同样的量（`toBeCloseTo`）。

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/dependency-graph-geometry.test.ts -t "parent box"`
Expected: FAIL，`goal.height` 仍是 302（框没有收）。

（实现前把 `-t` 放宽到整个文件跑一遍，记下哪些旧断言钉住了「框只放大」，Step 6 里迁移。）

- [ ] **Step 3: 写常设 e2e 旅程**

`e2e/graph-box-wrap.spec.ts`（真实 SQLite，`resetE2EDatabase` 守卫）。种子同 Step 1 的夹具（经 `/api/commands` 的 `task.create`）。旅程 `[graph-box] 第二行的子任务拖到第一行：父框跟着收，仍包住所有子任务`：

1. 打开工作台，读 `goal` 框（`[data-group-id="goal"] rect`）的屏幕矩形和画布缩放（`svg.dependency-graph-canvas` 的 `data-scale`）。
2. 用 `page.mouse` 按住 `[data-graph-grip="child-b"]`，移动 `(260 × scale, −158 × scale)` 像素后松开。
3. 断言：拖动后 `goal` 框高度 < 拖动前高度 − `50 × scale`；框的下边缘 − 最下面子任务的下边缘 ≈ `14 × scale`（±1.5px）；框的右边缘 − `child-b` 右边缘 ≈ `14 × scale`（±1.5px）；`child-a` 的框和 `grand-a` 仍在 `goal` 框内。

- [ ] **Step 4: 运行 e2e，确认红**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-box-wrap.spec.ts`
Expected: FAIL，失败在「框高度没有变小」。

- [ ] **Step 5: 实现**

`dependency-graph-storage.ts` 的 `reframeGroups`：把四条边的 `Math.min(current.x, …)` / `Math.min(current.y, …)` / `Math.max(current.x + current.width, …)` / `Math.max(current.y + current.height, …)` 去掉，直接用子任务矩形的最小 / 最大值加减内边距；先深后浅的顺序、边锚点重建、`width`/`height` 的 `Math.max(model.*, …)` 都不动。

- [ ] **Step 6: 运行单元测试并迁移被旧规则钉住的断言**

Run: `npx vitest run tests/dependency-graph-geometry.test.ts tests/graph-orientation-displacement-pins.test.tsx tests/graph-row-independence-pins.test.ts tests/graph-tidy-layout-pins.test.tsx tests/graph-fixwave-pins.test.tsx tests/graph-fix-wave-pins.test.tsx tests/dependency-graph-view.test.tsx tests/parent-title-band-pins.test.tsx`
Expected: 新测试转绿；其它文件全绿。任何因「框只放大」而变红的旧断言，按新规则算出期望值后迁移（注释里写明「MIGRATED 2026-12-26：框贴合子任务」），「仍然包住所有子任务」「拖出去的子任务框会长大」这类不变量必须保持为绿。

- [ ] **Step 7: 运行 e2e，确认绿**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/graph-box-wrap.spec.ts`
Expected: PASS。截图存 `.superpowers/mockups/graph-box-wrap-shrunk.png` 并目检。

---

### Task 2: 图上点任务建关系

**Files:**
- Create: `src/web/workspace/relation-pick.tsx`
- Modify: `src/web/App.tsx`、`src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/board/DependencyGraph.tsx`、`src/web/styles.css`
- Test: `tests/relation-pick.test.tsx`（新建）、`tests/inspector-relations.test.tsx`、`tests/dependency-graph-view.test.tsx`、`e2e/relation-graph-pick.spec.ts`（新建）

**Interfaces:**
- Consumes: `relatedTaskIds(snapshot, taskId)`、`RelationType`（`src/web/view-models/relation-candidates.ts`）；`RelationAddControl.apply(taskId, pickedType)`（`InspectorRelations.tsx` 内部，不改签名）；`targetRectById` / `layout` / `pan` / `scale`（`DependencyGraph.tsx` 内部）。
- Produces:
  - `RelationPickValue`：`{ pickingTaskId: string | null; ineligibleIds: ReadonlySet<string>; start(taskId: string): void; stop(taskId: string): void; picked: { taskId: string; otherId: string; nonce: number } | null; pick(taskId: string, otherId: string): void }`
  - `RelationPickProvider({ snapshot, children })`、`useRelationPick(): RelationPickValue`（没有 Provider 时返回全空实现：什么都不做）。
  - `ineligibleIds` = 起点自己 ∪ `relatedTaskIds(snapshot, pickingTaskId)`；`pickingTaskId` 为 null 时是空集。
  - DOM 类名：`.dependency-graph.is-picking`、`.dependency-graph-target.is-pick-source`、`.dependency-graph-target.is-pick-ineligible`、`svg .dependency-graph-pick-band`。e2e 依赖这些类名。

- [ ] **Step 1: 写失败的单元测试（表单 + 图）**

`tests/inspector-relations.test.tsx` 新增 `describe('graph picking for the add-relation form')`，把 `InspectorRelations` 包在 `RelationPickProvider` 里，旁边放一个探针 `<output data-testid="picking">` 显示 `pickingTaskId`：

- 表单打开 → 探针显示当前任务 id；Esc 关闭 → `null`。
- 表单打开时，在表单外按下一个带 `data-graph-target` 的元素（`fireEvent.pointerDown`）→ 表单不收起。
- 探针按钮「选 other」调用 `pick(task.id, 'other')` → `onAddRelation` 收到 `('other', 'depends-on')`（没选过类型时用第一个可用类型）；先在类型下拉选「关联（不阻塞）」再 `pick(task.id, 'other2')` → `('other2', 'related')`。
- 对已有关联的任务、对自身 `pick` → 没有提交，表单仍打开。
- 同一个 `nonce` 的 `pick` 只提交一次。

`tests/dependency-graph-view.test.tsx` 新增 `it('picks a task instead of selecting it while a relation pick is open')`：把 `WorkspaceView` 包在 `RelationPickProvider` 里，旁边放探针按钮「开始选取」调用 `start('b')`、探针 `<output data-testid="picked">` 显示 `picked?.otherId`、探针按钮「选取不在图里的任务」调用 `start('ghost')`。断言：

- 开始选取后：`.dependency-graph` 有 `is-picking`；`[data-graph-node="b"]` 有 `is-pick-source`。
- `fireEvent.click` 点 `[data-graph-node="related"]` → `onSelectTask` 没被调用，探针显示 `related`。
- 点起点自己、点 `[data-graph-grip="related"]` → 探针不变。
- 在画布上 `fireEvent.pointerMove` → 出现 `svg .dependency-graph-pick-band`，`x1`/`y1` 在起点矩形内。
- 键盘：焦点在 `[data-graph-node="related"]` 上按 Enter → 探针显示 `related`。
- 起点不在图里（`start('ghost')`）：没有 `.dependency-graph-pick-band`；点 `[data-graph-node="related"]` → 探针显示 `related`。

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/inspector-relations.test.tsx tests/dependency-graph-view.test.tsx -t "pick"`
Expected: FAIL（找不到 `RelationPickProvider` / `useRelationPick`，或断言不成立）。

- [ ] **Step 3: 写失败的应用级单元测试**

`tests/relation-pick.test.tsx`（`render(<App />)`，`MemoryStore` + 真 `CommandService`，api 模块 mock；`tests/graph-reveal-session.test.tsx` 是同款写法）。种子：`a`、`b`、`c`、`d` 四个根任务，`a` 与 `c` 已有 `related` 关系。

`it('links a task by clicking it in the graph, keeps the menu working, and ignores ineligible tasks')`：

1. 点清单行 `a` 的标题开卡片 → 展开「关系」→ 点「＋ 添加关系」。
2. 点图里的 `[data-graph-node="b"]` → `executeCommand` 收到 `dependency.add`（`predecessorId: 'b'`, `successorId: 'a'`, `kind: 'finish-to-start'`）；卡片里出现「依赖于：b」；表单收起（触发按钮回来）；`.dependency-graph` 不再有 `is-picking`。
3. 再点「＋ 添加关系」→ 用多级菜单选 `d` → `executeCommand` 再收到一条 `dependency.add`（`predecessorId: 'd'`, `successorId: 'a'`）；卡片里出现「依赖于：d」。
4. 再点「＋ 添加关系」→ 点 `c`（已有关联）→ 再点 `a`（自己）→ `executeCommand` 没有新调用；表单仍打开。
5. 按 Escape → 表单收起；`.dependency-graph` 没有 `is-picking`；点 `[data-graph-node="b"]` → 没有新的 `executeCommand`，卡片标题变成 `b`。

`it('keeps the form open and keeps picking when the server refuses the link')`：`executeCommand` 第一次调用抛错 → 点图里的 `b` 之后表单仍打开、出现 `role="alert"`、`.dependency-graph` 仍有 `is-picking`。

- [ ] **Step 4: 运行，确认红**

Run: `npx vitest run tests/relation-pick.test.tsx`
Expected: FAIL，第 2 步点图里的任务没有建立关系。

- [ ] **Step 5: 写常设 e2e 旅程**

`e2e/relation-graph-pick.spec.ts`（真实 SQLite，`resetE2EDatabase` 守卫）。种子同 Step 3。旅程 `[relation-pick] 打开添加关系后点图里的任务即建立；菜单照常可用；不可选的任务点了没反应`：

1. 开卡片 `a` → 展开「关系」→ 点「＋ 添加关系」→ `.dependency-graph` 有 `is-picking`，`[data-graph-node="a"]` 有 `is-pick-source`。
2. 鼠标移到画布上 → `svg .dependency-graph-pick-band` 可见。
3. 点 `[data-graph-node="b"]` → 等到 `/api/commands` 成功；`/api/snapshot` 里 `b → a` 的 `finish-to-start` 存在；卡片里有「依赖于：b」；表单收起；没有 `is-picking`。
4. 再点「＋ 添加关系」→ 在多级菜单里选 `d` → `d → a` 存在；卡片里有「依赖于：d」。
5. 再点「＋ 添加关系」→ 点 `c`、点 `a` → 1.5 秒内没有 `/api/commands` 请求；表单仍打开。
6. 按 Escape → 表单收起；点 `[data-graph-node="b"]` → 卡片标题变成 `b`；没有新的 `/api/commands`。
7. `pageerror` 列表为空。

- [ ] **Step 6: 运行 e2e，确认红**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/relation-graph-pick.spec.ts`
Expected: FAIL，第 3 步点图里的任务没有建立关系。

- [ ] **Step 7: 实现 context**

`src/web/workspace/relation-pick.tsx`：`createContext` 默认值（全空实现）；`RelationPickProvider` 持有 `pickingTaskId`、`picked`（`nonce` 用 `useRef` 自增），`start` / `stop`（`stop(taskId)` 只在当前起点就是它时清空）、`pick(taskId, otherId)`；`ineligibleIds` 用 `useMemo` 由 `snapshot` 算出。

`App.tsx`：在 `WorkspaceApp` 返回的 JSX 最外层包上 `<RelationPickProvider snapshot={workbench.snapshot}>`。

- [ ] **Step 8: 实现表单一侧**

`InspectorRelations.tsx` 的 `RelationAddControl`：`const { start, stop, picked } = useRelationPick()`；`useEffect(() => { if (!open) return; start(task.id); return () => stop(task.id) }, [open, task.id, start, stop])`；另一个 effect 在 `picked` 变化且 `picked.taskId === task.id` 且表单打开时调用 `apply(picked.otherId, typeTouched ? type : null)`（用 `useRef` 记住处理过的 `nonce`，同一个 `nonce` 只处理一次）。`useDismissOnOutsidePress` 的豁免加上 `target.closest('[data-graph-target]')`。菜单、类型下拉、`apply` 本身不改。

- [ ] **Step 9: 实现图一侧**

`DependencyGraph.tsx`：`const { pickingTaskId, ineligibleIds, pick } = useRelationPick()`；`picking = pickingTaskId !== null`；`pickNode(taskId)` 在 `pickingTaskId` 为 null、等于 `taskId`、或在 `ineligibleIds` 里时什么都不做，否则 `pick(pickingTaskId, taskId)`。节点和标题带的 `onClick`、节点的 Enter / 空格键在 `picking` 时走 `pickNode`，否则走原来的 `select` / `handleBandKeyDown` 的选择分支（方向键微调、重置不变）。画布 `onPointerMove` 在 `picking` 时把指针位置换算成世界坐标存进 state（`(clientX − rect.left − pan.x) / scale`）。在最上层（关联线层之后）渲染 `<line className="dependency-graph-pick-band">`，从起点矩形中心到指针；起点不在 `targetRectById` 里时不画。`<section>` 加 `is-picking`；起点目标加 `is-pick-source`；`ineligibleIds` 里的目标加 `is-pick-ineligible`。

`styles.css`：选取态下任务 `cursor: pointer`；起点描边 `#24599a` 2.5px；不可选任务 `opacity: 0.35`；可选任务悬停描边 `#24599a` 2px；虚线 `stroke: #24599a; stroke-width: 2; stroke-dasharray: 7 5; pointer-events: none`。这些规则只在 `.is-picking` 下生效，不盖住现有状态样式。

- [ ] **Step 10: 运行单元测试，确认绿**

Run: `npx vitest run tests/relation-pick.test.tsx tests/inspector-relations.test.tsx tests/dependency-graph-view.test.tsx tests/graph-hide-completed.test.tsx tests/inline-undo-pins.test.tsx tests/card-crosswire-pins.test.tsx`
Expected: PASS。

- [ ] **Step 11: 运行 e2e，确认绿并截图**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/relation-graph-pick.spec.ts`
Expected: PASS。截图 `.superpowers/mockups/relation-pick-live.png`（表单打开、虚线指向另一个任务）并目检。

---

### Task 3: 全量验证

**Files:** 无源码改动。

- [ ] **Step 1: 类型、单测、构建**

Run: `npm run check`
Expected: 退出 0。

- [ ] **Step 2: 全量浏览器测试**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 全部通过；跑完 3299 / 3290 端口已释放，没有残留浏览器和服务器进程。

- [ ] **Step 3: 恢复构建产物**

Run: `npm run build`
Expected: 退出 0；`git status` 里只有本计划的源码和测试改动。
