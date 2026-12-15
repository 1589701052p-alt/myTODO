# 并行子任务自动排序 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 并行的子任务完成时自动沉到该上级所有子任务的最下面；新建和重开的子任务排在最后一个未完成兄弟之后；手动拖动的顺序任何时候都不被改。

**Architecture:** 规则是 `src/shared/sibling-order.ts` 里的三个纯函数；`src/server/command-service.ts` 在 `task.create`、`task.complete`、`task.reopen` 三个操作里调用它们，用现有的 `recordTask` 把排序变化记进同一个变更集、同一个操作。界面不改：清单、依赖图、卡片步骤区本来就按 `task.order` 显示。

**Tech Stack:** TypeScript（`src/shared`、`src/server`）；Vitest（`tests/`，命令层用 `createCommandHarness`）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-15-parallel-sibling-auto-order-design.md`

**执行方式：** 用户 2026-12-15 已说「可以，开始实现」——本会话内联执行，不派子代理。

## Global Constraints

- 只改排序位置（`task.order`）；不改 lifecycle 语义、不改命令 schema、不改界面。
- 手动 `task.move`（拖动、微调、更改上级）任何时候都不动；顶层任务之间不排；「完成」只指 `lifecycle === 'done'`，归档、废弃、恢复不动。
- 自动排序产生的变更归属到触发它的那个操作；撤销、重做随之还原。
- RED-first：先写失败的 pin 再实现；既有 pin 按新行为诚实迁移，断言强度不降。
- **不提交、不推送、不发布，除非用户要求。**
- `data/workbench.db` 绝不触碰；真实应用自验只用一次性 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`）；Playwright channel 'chrome'；e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑；不得使用 3210，不得读写 `release/个人任务工作台/`。
- 门禁 `npm run check` + 全量 `WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿；证据截图先拷进 `.superpowers/mockups/`。

## Review Focus

1. 串行步骤（与兄弟有前后依赖）完成后位置不变。→ Task 1 pin `leaves a sequential step where it is`。
2. 手动拖动后位置保持；之后的完成、新建不重排其它任务。→ Task 1 pins `never moves what the user moved`、`does not disturb a done sibling the user dragged above open ones`。
3. 撤销完成后位置回到完成前；重做再次沉底；按操作撤销时完成与沉底一起撤销。→ Task 1 pins `undoes completion and the sink together, and redo sinks again`、`attributes the sink to the completing operation`。
4. 顺延只挪必要的兄弟，保持它们彼此的先后；order 相同也不冲突。→ Task 1 pins `shifts only the siblings that need it`、`separates tied orders`。
5. 完成一个子任务会不会顺手改到它的上级或别的上级。→ Task 1 pin `touches only the completing task and the siblings it must shift`。

---

### Task 1: 规则纯函数 + 服务端接入

**Files:**
- Create: `src/shared/sibling-order.ts`
- Modify: `src/server/command-service.ts`（`createTask`、`task.complete`、`task.reopen` 三个分支）
- Test: `tests/sibling-order.test.ts`（新建）、`tests/parallel-sibling-auto-order.test.ts`（新建）

**Interfaces:**
- Consumes: `Task`、`Dependency`（`src/shared/model.ts`）；`createCommandHarness`（`tests/harness.ts`）；`recordTask`、`requireTask`、`draft`（`command-service.ts` 现有）。
- Produces（`src/shared/sibling-order.ts`）：
  - `export interface OrderShift { taskId: string; order: number }`
  - `export function orderAfterOpenSiblings(tasks: readonly Task[], parentId: string, excludeTaskId?: string): { order: number; shifted: OrderShift[] }`——兄弟按（order, id）排好；`order` = 最后一个 `lifecycle !== 'done'` 的兄弟的 order + 1（没有未完成兄弟时为 0）；从它往后逐个看：兄弟的 order ≤ 游标就顺延到游标 + 1 并记入 `shifted`，否则游标跟着它走、不记。
  - `export function orderBelowSiblings(tasks: readonly Task[], parentId: string, excludeTaskId: string): number`——兄弟中最大的 order + 1（没有兄弟时 0）。
  - `export function isParallelSibling(tasks: readonly Task[], dependencies: readonly Dependency[], taskId: string): boolean`——任务有上级，且不存在 `kind === 'finish-to-start'`、`source === 'human-report'` 的依赖把它和某个兄弟连起来（任一方向、role 不限）。
- Produces（`command-service.ts`）：
  - `createTask`：有上级时 `order` 取 `orderAfterOpenSiblings(draft.tasks, parent.id)` 的 `order`，`shifted` 里的每个兄弟用 `recordTask` 改 order；顶层任务保持原逻辑。
  - `task.complete`：`recordTask` 置 done、记进展、`autoAdvanceAncestors` 之后，若 `task.parentId && isParallelSibling(draft.tasks, draft.dependencies, task.id)` 且 `orderBelowSiblings(...)` 与当前 order 不同，再 `recordTask` 改 order。
  - `task.reopen`：`recordTask` 置 active 之后，若有上级且 `isParallelSibling(draft.tasks, draft.dependencies, task.id)`，按 `orderAfterOpenSiblings(draft.tasks, task.parentId, task.id)` 改自己的 order 并顺延 `shifted`；串行步骤重开后留在原位。

- [x] **Step 1: 写失败的 pin**

`tests/sibling-order.test.ts`（纯函数，用 `makeTask`）：

1. `puts a new child after the last sibling that is not done`——`[a(0,未完成), b(1,done), c(2,未完成), d(3,done)]` → `order: 3`、`shifted: [{ d, 4 }]`。
2. `keeps the bottom placement when no done sibling follows`——`[a(0), b(1,done)]` → `order: 2`、`shifted: []`。
3. `puts the new child first when every sibling is done`——`[b(0,done), d(1,done)]` → `order: 0`、`shifted: [{ b, 1 }, { d, 2 }]`；没有兄弟时 `order: 0`、`shifted: []`。
4. `shifts only the siblings that need it`——`[a(0), b(5,done), c(6,done)]` → `order: 1`、`shifted: []`。
5. `separates tied orders without a collision`——`[a(0), b(1,done), c(1,done)]` → `order: 1`、`shifted: [{ b, 2 }, { c, 3 }]`。
6. `excludes the task being placed`——`excludeTaskId` 指向的兄弟不参与「最后一个未完成」的判断。
7. `orderBelowSiblings is one past the highest sibling`——最大 order + 1；没有兄弟时 0；排除自己。
8. `isParallelSibling`——无依赖的子任务为 `true`；与兄弟有 human-report 的 finish-to-start 依赖（任一方向、role 任意）为 `false`；只有 `related` 或 `ai-suggested` 边仍为 `true`；依赖连的是别的上级的任务仍为 `true`；顶层任务为 `false`。

`tests/parallel-sibling-auto-order.test.ts`（命令层，`createCommandHarness`；要完成的子任务用 `stageId: 'acceptance'`）：

1. `sinks a completed parallel child below its siblings`——`a(0)、b(1)、c(2)`，完成 `b` → order 变为 `a 0、c 1、b 2`。
2. `leaves a sequential step where it is`——`s1(0) → s2(1)` 有 sequence 边，完成 `s1` → order 不变。
3. `creates a new child above the completed ones`——`a(0,未完成)、b(1,done)、c(2,未完成)`，新建 → `a 0、c 1、新 2、b 3`。
4. `reopens a done child to the bottom of the open ones`——同上三兄弟，重开 `b` → `a 0、c 1、b 2`。
5. `leaves a reopened sequential step where it is`——`s1(0,done) → s2(1)` 有 sequence 边，重开 `s1` → 顺序仍是 `s1、s2`。
5. `never moves what the user moved`——手动把 `c` 移到 0，再完成 `b` → `c 0、a 1、b 2`。
6. `does not disturb a done sibling the user dragged above open ones`——`a(0)、b(1,done)、c(2)`，手动把 `b` 移到 0，新建 → `b 0、a 1、c 2、新 3`。
7. `undoes completion and the sink together, and redo sinks again`——完成 `b` → `changeset.undo` → `b` 回到未完成、原 order；再撤销这次撤销（重做）→ `b` 再次 done 且在最下面。
8. `attributes the sink to the completing operation`——一个批次里 `[完成 b, 完成 c]`：`b` 的变更 `operationIndexes` 为 `[0]`；带 `operationIndex: 0` 的撤销只还原 `b`。
9. `touches only the completing task and the siblings it must shift`——完成 `b` 后 `changedTaskIds` 不含上级、不含别的上级的任务。

- [x] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/sibling-order.test.ts tests/parallel-sibling-auto-order.test.ts`。预期：两个文件都失败（模块不存在 / 行为未变）。

- [x] **Step 3: 实现**

按 Interfaces 实现 `sibling-order.ts` 与三个分支。`npx vitest run tests/sibling-order.test.ts tests/parallel-sibling-auto-order.test.ts` 全绿。

- [x] **Step 4: 不回归**

`npx vitest run tests/command-service.test.ts tests/task-lifecycle-commands.test.ts tests/progress-commands.test.ts tests/per-operation-undo-pins.test.ts tests/undo.test.ts tests/final-wave-undo-pins.test.ts tests/parent-auto-acceptance-pins.test.ts tests/dependency-relations.test.ts tests/migration-scenario.test.ts tests/guided-create-operations.test.ts tests/concise-list-reorder.test.tsx` 全绿；`npm run typecheck` 通过。有既有 pin 因新行为失败时，按新行为诚实迁移并在报告里列出。

---

### Task 2: 真实应用旅程、门禁

**Files:**
- E2E: `e2e/parallel-sibling-auto-order.spec.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的服务端行为；现有 e2e 夹具（`e2e/fixtures.ts`、`resetE2EDatabase`、卡片步骤区 `openCardSection`）。

- [x] **Step 1: 写真实应用旅程**

`e2e/parallel-sibling-auto-order.spec.ts`（真实 SQLite 一次性库；种子：上级 `goal` + 三个并行子任务 `a`、`b`、`c`，都处于待验收阶段）：

1. `a completed parallel step sinks below its siblings in list and graph`——通过 `/api/commands` 提交 `task.complete b` → 刷新 → 清单行顺序为 `goal、a、c、b`；依赖图里 `b` 的节点在 `c` 的下面一行；刷新后仍是这个顺序。
2. `a new step lands above the completed one`——再通过 `/api/commands` 提交 `task.create`（parentId = goal）→ 刷新 → 清单顺序为 `goal、a、c、新、b`。
3. `a manual drag is kept`——在清单里把 `b` 拖到 `a` 上面 → 刷新 → `b` 仍在 `a` 上面。
4. `undo brings the completed step back to its place`——重新种子后完成 `b`，在页面上按 Ctrl+Z → `b` 回到未完成、回到原来的位置。
5. 每条旅程存清单区域与依赖图区域的截图。

- [x] **Step 2: 跑真实应用**

`WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/parallel-sibling-auto-order.spec.ts` 全绿（先确认 3299 空闲）。截图拷进 `.superpowers/mockups/parallel-sibling-*.png`。

- [x] **Step 3: 门禁**

`npm run check` 全绿；`WORKBENCH_E2E_PORT=3299 npm run e2e` 全绿。跑完确认 3299 无监听。

- [ ] **Step 4: 报告**

实现内容、RED / GREEN 证据、迁移的既有 pin、门禁输出、截图路径、与设计的出入。是否提交与发布由用户决定。
