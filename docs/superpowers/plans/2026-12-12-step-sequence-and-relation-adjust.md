# 步骤默认串行 + 关系可灵活调整 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在任务步骤区（或继续拆解）新增的步骤默认接在现有步骤之后（串行）；卡片「关系」区可以把已有任务连进来，并原地调整已有关系的方向与类型。

**Architecture:** 纯客户端改动，不碰服务端、命令、schema。步骤串行改 `create-operations.ts` 的追加语义；关系调整由一个纯函数模块 `relation-candidates` 给出"哪些关系类型可选"，界面是 `InspectorRelations` 里的两个内联表单（添加、调整），提交既有的 `dependency.add` / `dependency.remove`。

**Tech Stack:** React 19 + TypeScript + Vite（`src/web`）；Vitest（`tests/`）；Playwright（`e2e/`，channel 'chrome'）。

**Spec:** `docs/superpowers/specs/2026-12-12-step-sequence-and-relation-adjust-design.md`

**执行顺序：** Task 1 → Task 2 → Task 5 → Task 3 → Task 4（用户 2026-12-12 要求先做任务描述字段）。Task 5 的设计：`docs/superpowers/specs/2026-12-12-card-description-field-design.md`。

## Global Constraints

- 不改服务端、命令、schema、迁移；只用现有的 `dependency.add`、`dependency.remove`、`task.create`。
- 不改流程模板、阶段、验收关口、父任务完成规则、继承阻塞规则。
- 关系调整只动那一条边：不重排步骤顺序链，不改上级，不改别的边。
- 可见即可改：控件原地展开，不新增独立编辑页或大主按钮；空字段不占位；样式安静、沿用关系区 token。
- **不做移动端专用工作**（用户 2026-12-12：「这个应用不用考虑手机，这不是给手机做的」）：新功能不写 390px 旅程、不加 44px 触控目标组；既有移动端样式不动。
- RED-first。既有 pin 只诚实迁移，expect 计数不得下降。**两处是按用户要求改变行为**：并行组追加步骤的 pin（`tests/guided-create-operations.test.ts`）与 e2e（`e2e/generic-task-workflow.spec.ts`）——必须改成新行为并保持断言强度。
- 不回归：撤销条挂载作用域、`task`-null 守卫、提示清理、焦点保持、chip 完成入口与 Esc 作用域、父任务自动推进、默认显示已完成、瘦身后的 ⋯、agenda / 图不变量、chunk 拆分、deflake 等待、openCardMenu mount-wait、卡片 620、tokens / 对比度 / 空字段不占位 / mobile 44px、模板选择器、关联任务默认上级、已有任务改上级。
- `data/workbench.db` 绝不触碰；验收库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，`WORKBENCH_E2E=1`）；Playwright channel 'chrome'。
- **不要运行 `npm run portable`，不要读写 `release/个人任务工作台/`**：那是用户正在使用的便携副本，里面有他的数据。
- main 直接提交；每个提交带 trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；实现者不派子代理 / fork。
- 端口协议：e2e 只在 `WORKBENCH_E2E_PORT=3299` 上跑，跑之前先向 main 申请 go-ahead，跑完报 "e2e done"。不得使用 3210，不得结束或连接用户的便携进程。
- 门禁 `npm run check` + `npm run e2e` 全绿。证据截图先拷进 `.superpowers/mockups/` 再删工作区。

## Review Focus

1. 并行组里加了一个串行步骤之后再拖动排序 → 只改显示顺序，不得把并行的同级悄悄变成串行链。→ Task 1 pin `reordering a parallel group with an appended sequential step changes display order only`。
2. 并行组里已有归档 / 废弃的步骤 → 新步骤不得被它永久阻塞。→ Task 1 pin `skips archived and discarded tails`。
3. 把一条依赖对调方向 → 被替换的那条边必须先从图里拿掉再判环，否则永远显示「会形成循环」。→ Task 2 pin `ignores the dependency being replaced`。
4. 表单打开期间，所选任务被删除或被撤销掉 → 提交前归一化选择，不提交已不存在的任务。→ Task 2 pin `normalises a vanished task selection`。
5. 新建弹窗里先选上级、再选一个与该上级冲突的依赖任务 → 只禁用选项挡不住这个顺序，提交必须被拦下并说明原因。→ Task 4 pin `blocks submission with a direct message when the chosen parent conflicts`。

---

### Task 1: 步骤区「添加步骤」默认串行

**Files:**
- Modify: `src/web/components/create/create-operations.ts:103-153`（`buildAppendGuidedStepsOperations`；删除 `isSequentialTaskGroup`）、`:159-206`（`buildSequenceReorderOperations` 的重连前提）
- Modify: `src/web/components/create/GuidedCreateDialog.tsx:257`（继续拆解的说明文字）
- Modify: `README.md:45`（继续拆解那条）
- Test: `tests/guided-create-operations.test.ts`（迁移 1 条 + 新增）
- E2E: `e2e/generic-task-workflow.spec.ts:460-507`（迁移并行半段 + 新增旅程）

**Interfaces:**
- Consumes: `GuidedCreateInput.sequential`（现有；步骤区 `StepsBody.add` 与继续拆解都传 `true`）。
- Produces: `buildAppendGuidedStepsOperations` 的新语义（Step 3）；`buildSequenceReorderOperations` 只有在现有 sequence 边恰好构成「当前显示顺序的完整链」时才重连，否则只产出 `task.move`。

- [ ] **Step 1: 写失败的 pin**

在 `tests/guided-create-operations.test.ts` 的 `continued decomposition operations` 里，把 `adds direct parallel steps without introducing sequence edges` 改成 `connects new steps after every tail of a parallel group`（行为按用户要求改变，断言强度不降），并新增：

1. `connects new steps after every tail of a parallel group`——并行组（`old-a`、`old-b`，无 dependency）追加一个步骤：operations 里的 `dependency.add` 恰好是 `{ predecessorId: 'old-a', successorId: 'generated-1', kind: 'finish-to-start', role: 'sequence', source: 'human-report' }` 与 `{ predecessorId: 'old-b', successorId: 'generated-1', … }`；追加两个步骤时，两个尾端都连到第一个新步骤，第一个新步骤再连到第二个。
2. `skips archived and discarded tails`——`old-a` 归档、`old-b` 废弃：没有任何 `dependency.add`。
3. `keeps a done tail`——`old-a` 已完成：仍然连（已完成的前置不阻塞）。
4. `honours sequential: false`——传 `sequential: false`：没有任何 `dependency.add`。
5. `reordering a parallel group with an appended sequential step changes display order only`——A ‖ B → C（两条 sequence 边），顺序 `[a, b, c]`，重排为 `[b, a, c]`：只有 `task.move`，没有任何 `dependency.add` / `dependency.remove`。
6. 既有的顺序组用例（`appends one direct step after the existing sequence tail`、`appends multiple flat steps…`）保持原样。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/guided-create-operations.test.ts`。预期：pin 1、2、5 失败（并行组没有任何边 / 重排把并行同级连成链），3、4 与顺序组用例通过。存日志 `task-1-red.log`。

- [ ] **Step 3: 实现追加语义**

`buildAppendGuidedStepsOperations`：`if (!input.sequential) return { operations, result }`（只有 creates）。为真时：尾端 = 现有子任务（`parentId === parentId`）中不存在「`kind === 'finish-to-start'` 且 `source === 'human-report'`、`predecessorId` 为它、`successorId` 是同级且该同级不是 `archived` / `discarded`」的出边的那些，排除 `archived` / `discarded`（已完成的同级仍算）；按 `order` 再按 id 排序。每个尾端连到第一个新步骤（`role: 'sequence'`、`source: 'human-report'`），新步骤之间依次成链。删除 `isSequentialTaskGroup`（先确认无其它调用方）。运行 `npx vitest run tests/guided-create-operations.test.ts`：pin 1–4 转绿，pin 5 仍红。

- [ ] **Step 4: 实现重排前提**

`buildSequenceReorderOperations`：把 `sequenceEdges.length === 0` 的早退换成「现有 sequence 边是否恰好构成当前显示顺序的完整链」（`sequenceEdges.length === n - 1` 且每个相邻对都存在）；不是完整链就只返回 `task.move`。完整链时逻辑不变。运行同一命令：pin 5 转绿，既有重排用例仍绿。

- [ ] **Step 5: 文案与文档**

`GuidedCreateDialog.tsx:257` 继续拆解的说明改为「新步骤会接在现有步骤之后依次执行。」；`README.md:45` 同步。

- [ ] **Step 6: 单测与 check 转绿**

`npx vitest run tests/guided-create-operations.test.ts tests/guided-create-dialog.test.tsx tests/card-visible-editable.test.tsx tests/task-inspector.test.tsx` 全绿；`npm run check` 全绿。

- [ ] **Step 7: e2e 迁移与新旅程**

- `e2e/generic-task-workflow.spec.ts` 的 `continues sequential and parallel decompositions…`：并行半段改为断言「并行丙」有两条 sequence 入边（来自「并行甲」「并行乙」）；用例名同步。
- 新增旅程 `appends a step from the card to a parallel group and blocks it on every existing step`：API 种子 P + 两个无边的子任务；打开 P 的卡片 → 步骤区 `添加步骤` 填标题回车 → `/api/snapshot` 断言两条 `role: 'sequence'` 入边、`getAvailability` 为 `blocked`、`pageerror` 为空。
- 向 main 申请 3299；go-ahead 后先跑本文件，再跑完整 `WORKBENCH_E2E_PORT=3299 npm run e2e`（若其它 e2e 的夹具向并行组加过步骤，按新行为诚实迁移）。报 "e2e done"。

- [ ] **Step 8: 提交**

`test: pin sequential step append (RED-first)`，再 `fix: append new steps after every existing tail`。带 trailer。

- [ ] **Step 9: 报告**

`<workspace>/task-1-report.md`：实现内容、RED / GREEN 证据、迁移理由、门禁输出、疑虑。

---

### Task 2: 关系候选规则 + 「添加关系」

**Files:**
- Create: `src/web/view-models/relation-candidates.ts`
- Modify: `src/web/components/inspector/inspector-operations.ts`（加 `buildRelationOperation`）、`src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/inspector/CardSections.tsx`、`src/web/styles.css`
- Test: `tests/relation-candidates.test.ts`（新建）、`tests/inspector-relations.test.tsx`（新增 pin）
- E2E: `e2e/relation-adjust.spec.ts`（新建；本任务只含「添加关系」旅程）

**Interfaces:**
- Produces（`relation-candidates.ts`）：
  - `export type RelationType = 'depends-on' | 'blocks' | 'related'`——`depends-on` = 该任务依赖于它（边 other → task）；`blocks` = 它依赖于该任务（边 task → other）；`related` = 关联（不阻塞）。
  - `export interface RelationOption { type: RelationType; disabled: boolean; reason: string }`
  - `relationOptions(snapshot: WorkspaceSnapshot, taskId: string, otherId: string, ignoredDependencyId?: string): RelationOption[]`——恰好三项，顺序 `depends-on`、`blocks`、`related`；`reason` 为 `''` 表示可用。`ignoredDependencyId` 在计算前把那条边从图里拿掉。`related` 只受第 1 条约束；依赖类型按顺序取第一个命中的原因：
    1. `已有同样的关系`——剩余的边里双方已有同类型同方向的边（`related` 任意方向都算）；
    2. `上级与下级之间不能建依赖`——对方是 `taskId` 的祖先或后代（`parentId` 链）；
    3. `会形成循环`——有效图里从新边的后置能走到新边的前置；
    4. `需先恢复`——新边的前置已归档或已废弃。
    有效依赖图：全部 finish-to-start 边（不分 `source`）`u → v` 都展开为 `u → v` 与 `u → v 的全部后代`。
  - `relatedTaskIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string>`——与该任务已有任何关系（任意 kind、任意方向）的任务。
  - `dependencyLinkedTaskIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string>`——与 `taskId` 或其任何后代有 finish-to-start 边的另一端（Task 4 用）。
  - `conflictingParentIds(snapshot: WorkspaceSnapshot, linkedIds: Iterable<string>): Set<string>`——每个 linked 任务及其全部后代（Task 4 用）。
  - `buildRelationOperation(taskId: string, otherId: string, type: RelationType): Operation`（`inspector-operations.ts`）——`depends-on` → `{ type: 'dependency.add', predecessorId: otherId, successorId: taskId, kind: 'finish-to-start', role: 'manual', source: 'human-report' }`；`blocks` → 前置 task、后置 other；`related` → `{ predecessorId: taskId, successorId: otherId, kind: 'related', role: 'manual', source: 'human-report' }`。
- Produces（组件）：`InspectorRelationsProps.onAddRelation?: (otherId: string, type: RelationType) => Promise<boolean>`；`CardSections` 传入 `submitCommand([buildRelationOperation(task.id, otherId, type)], '添加任务关系')`。
- 脏数据 id 统一用 `relation:` 前缀：`relation:change-parent`（由现有 `change-parent` 改名）、`relation:add`；`CardSections` 在任何 `dirtyForms` 键以 `relation:` 开头时保持关系区 body 挂载（现有只判断 `change-parent`）。

- [ ] **Step 1: 写失败的 pin**

`tests/relation-candidates.test.ts`（纯函数，用 `makeTask` 夹具）：

1. `offers every type for an unrelated open task`——三项都 `disabled: false`。
2. `excludes lineage in both directions`——对方是上级或下级：两个依赖类型 `disabled`，`reason` 为 `上级与下级之间不能建依赖`；`related` 可用。
3. `excludes an effective cycle through inheritance`——`X → P`，C 是 P 的子任务：对 (C, X)，`depends-on` 可用、`blocks` 为 `会形成循环`；对 (P, C) 两个依赖类型都是 lineage。
4. `excludes an explicit cycle`——`A → B → C`：对 (A, C)，`blocks` 可用、`depends-on` 为 `会形成循环`。
5. `excludes an archived or discarded predecessor but allows a done one`——对方归档：`depends-on` 为 `需先恢复`，`blocks` 与 `related` 可用；对方已完成：三项都可用。
6. `ignores the dependency being replaced`——存在 `A → B`：对 (B, A) 不传 `ignoredDependencyId` 时 `blocks` 为 `会形成循环`；传入该边 id 后 `blocks` 可用。
7. `keeps related available when both dependency types are blocked and no related edge exists`。
8. `disables a type that already exists between the pair after ignoring one edge`——一对任务同时有 `A → B`（finish-to-start）和一条 `related` 边：对 (B, A) 忽略依赖边时 `related` 为 `已有同样的关系`；忽略关联边时 `depends-on` 为 `已有同样的关系`、`blocks` 为 `会形成循环`。

`tests/inspector-relations.test.tsx`（组件，真实 `userEvent`）：

9. `does not offer 添加关系 without onAddRelation`（characterization）。
10. `adds a relation to an existing task`——点「＋ 添加关系」→ 选任务、选类型、确认 → 提交恰好 `[buildRelationOperation(...)]`，reason `添加任务关系`；成功后表单收起、焦点回到「＋ 添加关系」。
11. `hides the task itself and already related tasks from the picker`。
12. `disables a type that would deadlock or cycle and shows the reason`——选一个上级 / 下级 / 成环候选：对应类型 option `disabled` 且文本含原因；默认选中第一个可用类型。
13. `keeps the selection and stays open when the server rejects`（mock resolve `false`）。
14. `joins the dirty union while a task is chosen and clears on 取消`；取消后焦点回到「＋ 添加关系」。
15. `normalises a vanished task selection`——已选任务后 rerender 一个不含该任务的 snapshot：select 回到占位、确认不可用、不提交任何命令。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/relation-candidates.test.ts tests/inspector-relations.test.tsx`。存日志 `task-2-red.log`。

- [ ] **Step 3: 实现 `relation-candidates` 与 `buildRelationOperation`**

`relation-candidates.ts`：`relationOptions`、`relatedTaskIds`、`dependencyLinkedTaskIds`、`conflictingParentIds`；内部：后代 / 祖先集合、有效后继表、DFS 可达性。成环判定 = 在有效图里从「新边的后置」能否走到「新边的前置」。`inspector-operations.ts`：`buildRelationOperation`。运行 `npx vitest run tests/relation-candidates.test.ts`：pin 1–8 转绿。

- [ ] **Step 4: 实现「＋ 添加关系」表单与接线**

- `InspectorRelations`：「依赖与关联」标题行右侧加 `secondary-button`「＋ 添加关系」（仅在有 `onAddRelation` 时）；展开为内联 `<form>`：`select`（`aria-label="选择任务"`；选项 = 全部任务去掉自身与 `relatedTaskIds`）、`select`（`aria-label="关系类型"`；三项来自 `relationOptions`，禁用的带 `（原因）`；默认选中第一个可用类型，换任务后若当前类型不可用则回到第一个可用类型）、`确认`（未选任务时禁用）、`取消`。只有 `onAddRelation` 返回 `true` 才收起；失败保留选择。打开聚焦任务下拉；取消 / 成功后焦点回到「＋ 添加关系」；`key={task.id}` 切换任务时重置；`useComposerDirty('relation:add', open && Boolean(selection))`。
- `CardSections`：传 `onAddRelation`；把保持挂载的条件改成 `relation:` 前缀；`change-parent` → `relation:change-parent`（同步改现有 pin）。
- `src/web/styles.css`：安静、与关系区一致；三个新控件加入 390px 的 44px 组。
- 运行 `npx vitest run tests/inspector-relations.test.tsx`：pin 9–15 转绿。

- [ ] **Step 5: 单测与 check 转绿**

`npx vitest run tests/relation-candidates.test.ts tests/inspector-relations.test.tsx tests/card-visible-editable.test.tsx tests/card-unlock-influence-pins.test.tsx tests/task-2-leftovers-pins.test.ts` 全绿（源码文本 pin：`InspectorRelations.tsx` 仍不得出现 `readOnly`，仍含 `onRemoveRelation && (` 与 `onCreateRelated && (`）；`npm run check` 全绿。

- [ ] **Step 6: e2e 常设旅程**

新建 `e2e/relation-adjust.spec.ts`（guarded reset、真实 SQLite、1440x900、`pageerror` 为空；截图进 `<workspace>/shots/` 并拷到 `.superpowers/mockups/`）：种子 A、一个无关系的 B、A 的上级 P（用于验证 lineage 禁用）、一个已完成任务 D；打开 A 的卡片 → 关系区 → 「＋ 添加关系」→ 选 B、类型「该任务依赖于它」→ 确认 → `/api/snapshot` 断言 `B → A`、`role: 'manual'`；出现撤销条「添加任务关系」，Ctrl+Z 后边消失；再打开表单验证 P 的两个依赖类型是禁用的、D 的三个类型都可用。向 main 申请 3299；go-ahead 后先跑本文件，再跑完整 e2e。报 "e2e done"。

- [ ] **Step 7: 提交**

`test: pin relation candidates and adding a relation (RED-first)`，再 `feat: add a relation to an existing task from the relations section`。带 trailer。

- [ ] **Step 8: 报告**

`<workspace>/task-2-report.md`。

---

### Task 3: 行内「调整」已有关系

**Files:**
- Modify: `src/web/components/inspector/inspector-operations.ts`（加 `buildRelationAdjustOperations`）、`src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/inspector/CardSections.tsx`、`src/web/styles.css`
- Test: `tests/inspector-relations.test.tsx`（新增 pin）
- E2E: `e2e/relation-adjust.spec.ts`（新增旅程）

**Interfaces:**
- Consumes: `relationOptions`（带 `ignoredDependencyId`）、`buildRelationOperation`（Task 2）。
- Produces: `buildRelationAdjustOperations(snapshot, taskId, dependencyId, type): Operation[]` = `[{ type: 'dependency.remove', dependencyId }, buildRelationOperation(taskId, otherId, type)]`（`otherId` 取该边里不是 `taskId` 的一端）；`InspectorRelationsProps.onAdjustRelation?: (dependencyId: string, type: RelationType) => Promise<boolean>`；`CardSections` 提交 `buildRelationAdjustOperations(...)`，reason `调整任务关系`。

- [ ] **Step 1: 写失败的 pin**

`tests/inspector-relations.test.tsx`：

1. `adjusts a dependency direction in place`——「该任务依赖于：X」行点「调整」→ 出现 `getByLabel('调整关系类型')` 的 select（预选当前类型）与「确认」「取消」→ 选「它依赖于该任务」确认 → 提交恰好 `[dependency.remove(原 id), dependency.add(前置为本任务、后置为 X、finish-to-start、manual、human-report)]`，reason `调整任务关系`；成功后行变为「X 依赖于该任务」，焦点回到该行「调整」。
2. `converts a dependency to a related link`——改为「关联（不阻塞）」→ 新边 `kind: 'related'`。
3. `does not submit when the type is unchanged`；「取消」不提交且焦点回到该行「调整」。
4. `disables the types that would deadlock or cycle after the replacement`——对调会成环 / 对方是上级或下级 / 对方归档为前置时，对应选项 `disabled` 且带原因；当前类型始终可选。
5. `keeps the selection and stays open when the server rejects`。
6. `replaces a sequence edge with a manual edge`——步骤顺序链（`role: 'sequence'`）的行改成关联后：新边 `role: 'manual'`、`kind: 'related'`，旧边 id 被移除。
7. `joins the dirty union while the type differs and clears on 取消`（id `relation:adjust:<dependencyId>`）；折叠关系区再展开，选择仍在。
8. `does not offer 调整 without onAdjustRelation`（characterization；「移除」不受影响）。

- [ ] **Step 2: 跑 pin 确认 RED**（存 `task-3-red.log`）
- [ ] **Step 3: 实现**

每条关系行拆成 `RelationRow`（`key={dependency.id}`）：链接 + 「调整」+「移除」。点「调整」后原地把链接换成 `<form>`：`select`（`aria-label="调整关系类型"`，选项来自 `relationOptions(snapshot, task.id, otherId, dependency.id)`，当前类型预选）、`确认`、`取消`。没改类型点确认不提交；改了才调 `onAdjustRelation`。只有返回 `true` 才收起。`useComposerDirty(\`relation:adjust:${dependency.id}\`, editing && type !== currentType)`。

- [ ] **Step 4: 单测与 check 转绿**（含 `tests/task-2-leftovers-pins.test.ts`）
- [ ] **Step 5: e2e 常设旅程**

`e2e/relation-adjust.spec.ts` 追加：对调方向、改成关联、禁用选项可见、Ctrl+Z 一步还原成原来的边（`/api/snapshot` 断言）、其余关系不变。向 main 申请 3299；先跑本文件，再跑完整 e2e。报 "e2e done"。

- [ ] **Step 6: 提交**——`test: pin adjusting an existing relation (RED-first)`，再 `feat: adjust an existing relation from the relations section`。
- [ ] **Step 7: 报告**——`<workspace>/task-3-report.md`。

---

### Task 4: 上级候选的冲突保护（新建弹窗 + 更改上级）

**最终规则（fix wave）：** 两处不再用 `dependencyLinkedTaskIds` / `conflictingParentIds` 的「linked 任务及其后代」集合，而是与另外两个入口共用 `relation-candidates` 的优先图规则 `createsWaitCycle`（`P(after) \ P(before)` 的 post-only 边成环才拦）；详见设计文档「候选规则」。

**Files:**
- Modify: `src/web/components/create/GuidedCreateDialog.tsx:290-309`（上级 select）、`:168-190`（submit）；`src/web/components/inspector/InspectorRelations.tsx`（`ParentChangeControl` 的候选与确认）
- Test: `tests/guided-create-dialog.test.tsx`、`tests/create-related-parent-pins.test.tsx`、`tests/inspector-relations.test.tsx`
- E2E: `e2e/generic-task-workflow.spec.ts`（追加断言）、`e2e/reparent-task.spec.ts`（追加断言）

**Interfaces:**
- Consumes: `dependencyLinkedTaskIds`、`conflictingParentIds`（Task 2）。
- Produces: 无新导出。冲突文案统一为「（与依赖关系冲突）」；提交拦截文案统一为「上级不能是它依赖或依赖它的任务（含其下级），请换一个上级或移除这条依赖。」

- [ ] **Step 1: 写失败的 pin**

新建弹窗（`tests/guided-create-dialog.test.tsx`）：

1. `disables a parent that the new task depends on or that depends on it, and their descendants`——带 `successorIds: [S]` 预设打开：上级 select 里 S 与 S 的子任务 `disabled` 且文本含「（与依赖关系冲突）」；S 的上级仍可用。
2. `blocks submission with a direct message when the chosen parent conflicts`——先选上级 P，再在「该任务依赖于」里选 P 的后代 → 提交 → `role="alert"` 含「上级不能是它依赖或依赖它的任务」，没有创建任何任务，草稿保留。
3. `keeps the same-parent preset creatable`（`tests/create-related-parent-pins.test.tsx`）——Task 2 既有 pin 全绿：新建前置 / 后续任务默认上级仍是来源任务的上级，且可创建。

更改上级（`tests/inspector-relations.test.tsx`）：

4. `disables a parent that the task or one of its descendants depends on`——A 依赖 B（`B → A`）：A 的「更改上级」里 B 与 B 的后代 `disabled` 且带「（与依赖关系冲突）」；无关任务仍可选并可提交。
5. `disables a parent that depends on the task or one of its descendants`——C 是 A 的子任务，P 依赖 C（`C → P`）：A 的「更改上级」里 P 与 P 的后代 `disabled`；P 的上级不受影响。
6. `refuses a parent that became conflicting while the form was open`——表单打开并选了 P → rerender 一个 P 与 A（或 A 的后代）有依赖边的 snapshot → 确认时不提交，表单内出现 `role="alert"` 含「上级不能是它依赖或依赖它的任务」，选择保留。

- [ ] **Step 2: 跑 pin 确认 RED**（存 `task-4-red.log`）
- [ ] **Step 3: 实现**

- 弹窗：`const conflicting = conflictingParentIds(snapshot, [...relations.dependsOnIds, ...relations.successorIds])`；上级 select 候选 `disabled={closed || conflicting.has(id)}`，冲突的加「（与依赖关系冲突）」；`submit` 在 `relations.parentId` 命中 `conflicting` 时 `setError('上级不能是它依赖或依赖它的任务（含其下级），请换一个上级或移除这条依赖。')` 并 return。弹窗其余逐字不变。
- `ParentChangeControl`：`const conflicting = conflictingParentIds(snapshot, dependencyLinkedTaskIds(snapshot, task.id))`；候选同样禁用 + 文案；`confirm` 在目标命中 `conflicting` 时不提交，在表单内渲染 `<p className="field-error" role="alert">`（同文案）并保留选择。

- [ ] **Step 4: 单测与 check 转绿**（含 `tests/task-2-leftovers-pins.test.ts`）
- [ ] **Step 5: e2e**——`e2e/generic-task-workflow.spec.ts` 的新建后续任务旅程里断言：上级 select 中来源任务那一项 `disabled`；`e2e/reparent-task.spec.ts` 追加：种子一条「被移动任务依赖的上级候选」依赖边，断言「更改上级」里该候选 `disabled`。向 main 申请 3299；先跑这两个文件，再跑完整 e2e。报 "e2e done"。
- [ ] **Step 6: 提交**——`test: pin the parent conflict guard (RED-first)`，再 `fix: refuse a parent that conflicts with the task's dependencies`。
- [ ] **Step 7: 报告**——`<workspace>/task-4-report.md`。

---

### Task 5: 卡片任务描述显示原貌 + 就地编辑（先于 Task 3 执行）

**Files:**
- Modify: `src/web/components/inspector/TaskInspector.tsx`（描述显示元素、`beginHeroEdit`、hero 描述表单、`CARD_INTERACTIVE_SELECTOR`）、`src/web/styles.css`（`.task-card-desc`、`.task-card-desc-trigger`、`.task-card-desc-form textarea`）
- Test: `tests/card-description-field.test.tsx`（新建）；迁移 `tests/card-visible-editable.test.tsx`、`tests/task-inspector.test.tsx`
- E2E: `e2e/description-field.spec.ts`（新建）；迁移 `e2e/inspector-layout.spec.ts`

**Interfaces:**
- Consumes: hero draft 状态、`beginHeroEdit(field)`、`saveHero` / `cancelHeroEdit`（现有）。
- Produces: `HeroDraft` 增加可选 `selection?: { start: number; end: number }` 与 `scrollTop?: number`；`beginHeroEdit(field, options?: { selection?: { start: number; end: number }; scrollTop?: number })`；显示元素是 `div.task-card-desc.task-card-desc-trigger`（`role="textbox"`、`aria-readonly="true"`、`aria-multiline="true"`、`tabindex="0"`、`aria-label="任务描述（只读，按 Enter 或点击编辑）"`）；编辑框仍是 `textarea[aria-label="任务描述"]`。

- [ ] **Step 1: 写失败的 pin**

`tests/card-description-field.test.tsx`（真实 `userEvent`；渲染方式沿用 `tests/card-visible-editable.test.tsx` 的 `renderCard`）：

1. `shows the description with its line breaks in a read-only textbox`——`.task-card-desc` 的 `textContent` 与多行描述逐字相等（含 `\n`）；元素是 `role="textbox"`、`aria-readonly="true"`、`aria-multiline="true"`、`tabindex="0"`、`aria-label="任务描述（只读，按 Enter 或点击编辑）"`；不是 `<button>`；`getByLabelText('任务描述')` 在未编辑时查不到元素。
2. `opens the editor at the clicked position`——mock `document.caretRangeFromPoint` 返回文本节点偏移 5；单击 → 出现 `getByLabelText('任务描述')` 的 textarea，`value` 是显示的那段文本，`selectionStart === 5 && selectionEnd === 5`。
3. `keeps an existing selection when the user clicks again`——在文本节点上建立真实选区 2–6（jsdom `Selection`），`fireEvent.mouseDown`（`defaultPrevented === true`），再单击 → textarea 的选区是 (2, 6)。
4. `does not open the editor after a drag selection`——`mouseDown` 时选区为空，随后建立选区 2–6（模拟拖选），`mouseUp` + `click` → 没有 textarea。
5. `opens with the caret at the end on Enter and on F2`。
6. `saves with Ctrl+Enter and keeps inner line breaks`——提交恰好 `[{ type: 'task.update', taskId, patch: { description: '第一行\n第二行' } }]`、原因 `编辑任务描述`（首尾空白去掉，内部换行保留）。
7. `cancels with Escape without submitting`。
8. `does not start a card drag from the description`——在描述上 `fireEvent.pointerDown` 后卡片没有 `is-dragging` 类。
9. `grows the editor with its content`——把 textarea 的 `scrollHeight` 设为 300 后打开：`style.height` 为 `302px`；输入更多内容后高度重新计算。
10. `pins the display CSS`——`styles.css` 里 `.task-card-desc` 含 `white-space: pre-wrap`、`overflow-y: auto`、最大高度声明，且不含 `text-overflow: ellipsis`。

- [ ] **Step 2: 跑 pin 确认 RED**（存 `task-5-red.log`）

- [ ] **Step 3: 实现显示态**

- 显示元素：`div.task-card-desc.task-card-desc-trigger`，内容是 `task.description.trim()` 的单个文本节点；样式 `white-space: pre-wrap; overflow-wrap: anywhere; max-height: min(40vh, 320px); overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable`，溢出时滚动条可见可拖；悬浮 / 聚焦显示现有虚线边框；文字可选中。
- `CARD_INTERACTIVE_SELECTOR` 加入 `.task-card-desc`（描述区不拖卡片、双击不复位）。
- 交互：`mousedown`——若已有非空选区且两端都在描述的文本节点里、且按下位置不在滚动条上（`clientX - rect.left >= clientWidth`），`preventDefault()` 并记下选区；`click`——有记下的选区则带选区进入编辑；否则若当前选区非空（拖选产生）则不进入编辑；否则用 `document.caretRangeFromPoint` 取偏移（取不到则末尾）进入编辑；`keydown` Enter / F2 以末尾进入编辑。

- [ ] **Step 4: 实现编辑态**

- `beginHeroEdit('description', { selection, scrollTop })`：草稿值是显示的文本；打开后（layout effect）先恢复 `scrollTop`，再 `setSelectionRange(start, end)`；选区为空且光标不在可见范围内时把光标滚入视野（Enter / F2 时滚到底）。
- textarea 随内容长高：`height: auto` → `height: scrollHeight + 2 px`，CSS `max-height` 与 `overflow-y: auto` 封顶；`resize: none`；内边距、边框、字体、行高、滚动条预留与显示态一致。
- `Ctrl+Enter`（或 `Cmd+Enter`）提交；`Esc` 取消；「保存描述」「取消描述」与未保存确认不变。

- [ ] **Step 5: 迁移既有 pin 并让 check 转绿**

- `tests/card-visible-editable.test.tsx`：CSS pin `white-space: nowrap` → `pre-wrap`。
- `tests/task-inspector.test.tsx`、`e2e/inspector-layout.spec.ts`：按 `编辑描述：…` 按钮名点击的定位改为点击 `.task-card-desc`（类名保留）；`keeps the hero description black and one-line…` 改为断言 `pre-wrap`、无省略号并改用例名。
- `npx vitest run tests/card-description-field.test.tsx tests/card-visible-editable.test.tsx tests/task-inspector.test.tsx` 全绿；`npm run check` 全绿。

- [ ] **Step 6: e2e 常设旅程**

新建 `e2e/description-field.spec.ts`（guarded reset、真实 SQLite、1440x900、`pageerror` 为空；截图进 `<workspace>/shots/` 并拷到 `.superpowers/mockups/`）：API 种子一个短多行描述任务和一个约 40 行的长描述任务。打开长描述任务的卡片：`getComputedStyle(.task-card-desc).whiteSpace === 'pre-wrap'`；`scrollHeight > clientHeight`；在描述上滚轮后 `scrollTop > 0`；用真实鼠标拖动滚动条滑块后 `scrollTop` 增大；拖选一段文字后不出现编辑框且选区非空；单击文字中段 → 出现 `getByLabel('任务描述')` 且 `selectionStart > 0`；输入后 Ctrl+Enter → `/api/snapshot` 的描述含新内容且换行仍在；拖选一段后再单击 → 编辑框里 `selectionStart < selectionEnd`；Esc → 编辑框关闭且没有新命令；打开短描述任务的卡片：文字逐字含换行。向 main 申请 3299；go-ahead 后先跑本文件与 `e2e/inspector-layout.spec.ts`，再跑完整 e2e。报 "e2e done"。

- [ ] **Step 7: 提交**——`test: pin the card description field (RED-first)`，再 `feat: show the card description as written and edit it in place`。
- [ ] **Step 8: 报告**——`<workspace>/task-5-report.md`。
