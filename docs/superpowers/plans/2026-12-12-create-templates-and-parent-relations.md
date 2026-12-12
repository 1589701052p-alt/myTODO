# 新建先选模板 + 关联任务默认同上级 + 已有任务可改上级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新建任务时先选流程模板（开发 / 简单）；从卡片新建前置 / 后续任务时上级默认与来源任务相同；已经建好的任务可以在卡片「关系」区改上级。

**Architecture:** 纯客户端改动，不碰服务端、命令、schema。模板选择是新组件，接在现有 `TaskCreateButton` 与 `GuidedCreateDialog` 之间；关联任务的默认上级改 `App.createRelatedTask` 的预设；改上级是 `InspectorRelations` 里的一个内联表单，提交既有的 `task.move`。

**Tech Stack:** React 19 + TypeScript + Vite（`src/web`）；Vitest（`tests/`）；Playwright（`e2e/`，channel 'chrome'）；`scripts/smoke-portable.mjs`。

**Spec:** `docs/superpowers/specs/2026-12-12-create-templates-and-parent-relations-design.md`

## Global Constraints

- 不改服务端、命令、schema、迁移；`task.move`（`{ taskId, parentId: string | null, order: number }`）是唯一用到的既有命令。
- 不新增流程模板；不改任何模板的阶段、验收关口、"完成只能由所有者确认"的规则。
- 现有新建弹窗（`GuidedCreateDialog`）逐字不变：标题、字段、按钮、脏数据确认、焦点恢复。
- 改上级只改归属：不改依赖 / 关联关系，不自动重排顺序链。
- RED-first；既有 pin 只诚实迁移，不弱化（expect 计数不得下降）；每个 bug 都有在旧行为上会 RED 的回归 pin 和常设 e2e 旅程。
- 不回归：撤销条挂载作用域、`task`-null 守卫、提示清理、焦点保持、chip 完成入口与 Esc 作用域、父任务自动推进、默认显示已完成、瘦身后的 ⋯、agenda / 图不变量、chunk 拆分、deflake 等待、openCardMenu mount-wait、卡片 620、tokens / 对比度 / 空字段不占位 / mobile 44px。
- `data/workbench.db` 绝不触碰；验收库只读；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，`WORKBENCH_E2E=1`）；Playwright channel 'chrome'。
- **不要运行 `npm run portable`，不要读写 `release/个人任务工作台/`**：那是用户正在使用的便携副本，里面有他的数据。
- main 直接提交；每个提交带 trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`；实现者不派子代理 / fork。
- 端口协议：3210 当前被用户的便携版占用；需要 e2e 时先向 main 申请，由 main 请用户暂时退出便携版并确认端口空闲后再 go-ahead，跑完报 "e2e done"。不得自行结束用户的便携进程，不得使用备用端口的临时测试环境。
- 门禁 `npm run check` + `npm run e2e` 全绿。证据截图先拷进 `.superpowers/mockups/` 再删工作区。

## Review Focus

1. 选完模板进入新建弹窗后点取消：回到工作区（不回到模板选择）；新建弹窗的脏数据确认仍生效。→ Task 1 单测 + e2e。
2. 预选记忆：浏览器本地存储不可用（隐私模式、被禁用、读写抛错）时仍能正常选择；不影响其它功能。→ Task 1 单测。
3. 改上级：任务自身及其全部后代不可作为候选；已结束（完成 / 废弃 / 归档）的候选禁用并注明原因；服务端拒绝时保留选择并显示错误；依赖关系不变。→ Task 3 单测 + e2e。
4. 前置 / 后续默认上级：来源任务没有上级时保持「不属于其他任务」；弹窗里可改。→ Task 2 单测 + e2e。
5. 键盘与焦点：Esc 取消、方向键切换、Enter 确认、关闭后焦点回到「新建任务」；移动端 390px 可用、点击目标 ≥44px。→ Task 1、Task 3 单测 / e2e。

---

### Task 1: 新建任务先选流程模板

**Files:**
- Create: `src/web/components/TemplatePickerDialog.tsx`
- Modify: `src/web/components/TaskCreateButton.tsx`、`src/web/styles.css`
- Test: `tests/template-picker-pins.test.tsx`（新建）；迁移 `tests/guided-create-dialog.test.tsx:326-327,469-472`
- E2E: 迁移 `e2e/workbench-flow.spec.ts:53-55`、`scripts/smoke-portable.mjs:560-562`

**Interfaces:**
- Consumes: `WORKFLOWS` / `WorkflowId`（`src/shared/workflows.ts`）；`TaskCreateButtonProps.onCreate(templateId)`（现有）。
- Produces: `TemplatePickerDialog` —— props `{ onPick: (templateId: WorkflowId) => void; onCancel: () => void }`；`TaskCreateButton` 只剩一个主按钮「新建任务」，点击打开该弹窗，选定后调用 `onCreate(templateId)`。弹窗内单选卡片的可访问名是模板名（如「开发流程」），提交按钮文本「下一步」，取消按钮文本「取消」，对话框 `aria-label`「选择流程模板」。

- [ ] **Step 1: 写失败的 pin**

新建 `tests/template-picker-pins.test.tsx`（用现有测试里的 App / 组件渲染方式；断言用精确文本）：

1. `opens a template picker from 新建任务 and no longer offers a 更多 menu`——点击「新建任务」后出现 `role="dialog"`、`aria-label="选择流程模板"`；页面上不存在名为「更多：选择新建任务类型」的按钮；两个单选项的 accessible name 分别是「开发流程」「简单流程」；「开发流程」卡片文本包含「9 个阶段」和「明确目标与拆分」「待验收」，「简单流程」卡片包含「2 个阶段」「执行」「待验收」。
2. `picks a template and opens the matching create dialog`——选「开发流程」点「下一步」→ 出现 `aria-label="新建开发任务"` 的对话框；取消后重新「新建任务」选「简单流程」→「下一步」→ 出现 `aria-label="新建任务"` 的对话框。
3. `cancels with 取消 or Escape without creating and returns focus`——按 Esc / 点「取消」后弹窗消失，没有新建对话框，`document.activeElement` 是「新建任务」按钮。
4. `preselects 开发流程 first and remembers the last pick`——首次打开时「开发流程」为选中项（`checked`）；选「简单流程」并完成一次选择后重新打开，「简单流程」为选中项；本地存储读写抛错时（mock `Storage.prototype.setItem` 抛错）仍能选择并打开弹窗。
5. `supports keyboard selection`——焦点在单选组上按 ArrowDown / ArrowUp 切换选中项，按 Enter 等同「下一步」。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/template-picker-pins.test.tsx tests/guided-create-dialog.test.tsx`。预期新 pin 全部失败、迁移后的 `guided-create-dialog` 用例失败（找不到「选择流程模板」）。存日志。

- [ ] **Step 3: 迁移既有测试与脚本，并确认 e2e RED**

- `tests/guided-create-dialog.test.tsx`：把「点 更多：选择新建任务类型 → 点 menuitem 新建开发任务」改成「点 新建任务 → 选 开发流程 → 点 下一步」。
- `e2e/workbench-flow.spec.ts:53-55`、`scripts/smoke-portable.mjs:560-562`：同样改成「点 新建任务 → 选 开发流程 → 点 下一步」。
- 向 main 申请 3210；go-ahead 后运行 `npm run e2e -- e2e/workbench-flow.spec.ts`，预期因找不到「选择流程模板」而失败。存日志，报 "e2e done"。

- [ ] **Step 4: 实现 `TemplatePickerDialog` 与入口**

- `TaskCreateButton`：只保留一个 `primary-button`「新建任务」；点击后渲染 `TemplatePickerDialog`；`onPick` → `onCreate(templateId)` 并关闭；`onCancel` → 关闭并把焦点还给「新建任务」。
- `TemplatePickerDialog`：`role="dialog"`、`aria-modal="true"`、`aria-label="选择流程模板"`；模板来自 `WORKFLOWS`；每张卡片是 `input type="radio"`（`name="workflow-template"`）加模板名、阶段链（` → ` 连接）和「N 个阶段」；`useState` 初始值 = 本地存储里上次选的模板（读写包在 `try/catch` 里，键名自定），没有记录时为 `'development'`；Esc 取消；方向键切换（原生 radio 行为即可）；Enter 提交（「下一步」是 `type="submit"`）；「取消」是 `type="button"`。
- 弹窗打开时锁定背景滚动（用现有 `acquireScrollLock`）；样式加进 `styles.css`，沿用现有对话框的 token；移动端 390px 可用，单选卡片与按钮 ≥44px。

- [ ] **Step 5: 单测与 check 转绿**

`npx vitest run tests/template-picker-pins.test.tsx tests/guided-create-dialog.test.tsx` 全绿；`npm run check` 全绿。

- [ ] **Step 6: e2e 转绿**

向 main 申请 3210；go-ahead 后运行 `npm run e2e -- e2e/workbench-flow.spec.ts` 通过，再运行完整 `npm run e2e` 全绿；报 "e2e done"。

- [ ] **Step 7: 提交**

先 `test: pin create template picker (RED-first)`（pin + 迁移），再 `feat: pick a workflow template before creating a task`。带 trailer。

- [ ] **Step 8: 报告**

`<workspace>/task-1-report.md`：实现内容、RED / GREEN 证据、迁移理由、门禁输出、疑虑。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。

---

### Task 2: 前置 / 后续任务默认与来源任务同上级

**Files:**
- Modify: `src/web/App.tsx:552-565`（`createRelatedTask`）
- Test: `tests/create-related-parent-pins.test.tsx`（新建）
- E2E: `e2e/generic-task-workflow.spec.ts`（加强）

**Interfaces:**
- Consumes: `createRelatedTask(kind, sourceTaskId)`（现有）；`GuidedCreateRelations`（现有）。
- Produces: `predecessor` / `successor` 的预设额外带 `parentId: source.parentId ?? null`；`child` 与 `related` 不变。

- [ ] **Step 1: 写失败的 pin**

新建 `tests/create-related-parent-pins.test.tsx`，用带层级的快照（上级 P、子任务 C、无上级的根任务 R）渲染真实 App（或现有 App 测试 harness），断言：

1. `新建前置任务 on a child preselects the same parent`——打开 C 的卡片 → 点「新建前置任务」→ 新建弹窗里 `getByLabel('属于某个上级任务')` 的值为 P 的 id；「另一任务依赖于该任务」已选 C。
2. `creates the predecessor under the same parent with the dependency`——填标题提交后，提交的 operations 含 `task.create`（`parentId` 为 P）与 `dependency.add`（`predecessorId` 为新任务、`successorId` 为 C、`kind: 'finish-to-start'`）。
3. `新建后续任务 preselects the same parent and depends on the source`——同上，依赖方向相反（`predecessorId` 为 C）。
4. `新建关联任务 and a root source keep no parent`——来源为 R 时前置 / 后续预设的上级为空；关联任务的预设上级为空。
5. `the parent stays editable in the dialog`——把「属于某个上级任务」改成「不属于其他任务」后提交，`task.create` 的 `parentId` 为 `null`。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/create-related-parent-pins.test.tsx`。预期 1–3 失败（预设上级为空）。存日志。

- [ ] **Step 3: 实现**

`App.tsx` 的 `createRelatedTask`：`predecessor` → `{ parentId: source.parentId ?? null, successorIds: [sourceTaskId] }`；`successor` → `{ parentId: source.parentId ?? null, dependsOnIds: [sourceTaskId] }`；`child` / `related` 不变。

- [ ] **Step 4: e2e 加强**

`e2e/generic-task-workflow.spec.ts`：在现有「新建前置任务」旅程里（来源是带上级任务的子任务时）断言新任务的上级与来源相同（用 `/api/snapshot` 读取），并保留原有依赖断言。

- [ ] **Step 5: 门禁**

`npm run check` 全绿；申请端口后 `npm run e2e` 全绿；报 "e2e done"。

- [ ] **Step 6: 提交**

先 `test: pin related-task parent default (RED-first)`，再 `fix: default related tasks to the source task's parent`。带 trailer。

- [ ] **Step 7: 报告**

`<workspace>/task-2-report.md`。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。

---

### Task 3: 已有任务可以改上级

**Files:**
- Modify: `src/web/components/inspector/InspectorRelations.tsx`、`src/web/components/inspector/CardSections.tsx`、`src/web/styles.css`
- Test: `tests/inspector-relations.test.tsx`（新增 pin）；`tests/task-inspector.test.tsx` 若受结构影响则诚实迁移
- E2E: `e2e/reparent-task.spec.ts`（新建常设旅程）

**Interfaces:**
- Consumes: `submitCommand`（`CardSections` 已有）、`isClosedLifecycle` / `formatTaskTitle`（现有）。
- Produces: `InspectorRelationsProps.onChangeParent?: (parentId: string | null, order: number) => void`；`CardSections` 传入的实现提交 `[{ type: 'task.move', taskId: task.id, parentId, order }]`，reason 为 `更改上级任务`。内联表单的控件：`button`「更改上级」、`select`（`aria-label="上级任务"`）、`button`「确认」、`button`「取消」、说明文本「只改归属，依赖关系不变」。

- [ ] **Step 1: 写失败的 pin**

在 `tests/inspector-relations.test.tsx` 增加（用带层级的快照：上级 P1、子任务 C、P1 下还有 C2、上级 P2、已完成的候选 D）：

1. `offers 更改上级 next to the current parent`——C 的「上级任务」一栏显示上级链接和「更改上级」按钮；点击后出现 `getByLabel('上级任务')` 的 select、说明文本、「确认」「取消」。
2. `excludes the task itself and its descendants and disables closed candidates`——C 有子任务 C3 时，选项里没有 C 和 C3；已完成的 D 的选项 `disabled` 且文本含「需先重开」；当前上级 P1 默认选中。
3. `submits task.move with the target's child count as order`——选 P2 点「确认」→ 提交 `[{ type: 'task.move', taskId: C, parentId: P2, order: <P2 现有子任务数> }]`，reason 为 `更改上级任务`；选「不属于其他任务」→ `parentId: null`、`order` 为顶层任务数。
4. `cancels without submitting`——点「取消」后表单收起，提交函数未被调用，焦点回到「更改上级」。
5. `meets the 44px mobile target`——沿用现有移动端断言方式（若该文件没有，在 e2e 里断言）。

- [ ] **Step 2: 跑 pin 确认 RED**

`npx vitest run tests/inspector-relations.test.tsx`。预期新增 5 条失败（找不到「更改上级」）。存日志。

- [ ] **Step 3: 实现**

- `InspectorRelations`「上级任务」一栏：保留上级链接；旁边加 `secondary-button`「更改上级」；点击后原地渲染 `<form>`：select（`aria-label="上级任务"`；选项「不属于其他任务」+ 候选上级，候选 = `snapshot.tasks` 去掉自身与全部后代；已结束的 `disabled` 并带「（需先重开）」/「（需先恢复）」；`value` 为当前 `task.parentId ?? ''`）、说明文本、「确认」「取消」。
- 确认：`onChangeParent(parentId, order)`，`order` = 目标上级现有子任务数（顶层则取 `parentId === null` 的任务数）；成功后收起表单（提交是同步触发的，表单在 `task.parentId` 变化后收起即可）。
- `CardSections`：把 `submitCommand([{ type: 'task.move', taskId: task.id, parentId, order }], '更改上级任务')` 作为 `onChangeParent` 传入。
- 样式：安静、与关系区一致；移动端 44px。

- [ ] **Step 4: e2e 常设旅程**

新建 `e2e/reparent-task.spec.ts`（guarded reset、真实 SQLite、1440x900、`pageerror` 为空）：种子 P1（含子任务 C）、P2；打开 C 的卡片 → 关系区 → 「更改上级」→ 选 P2 → 「确认」→ `/api/snapshot` 里 C 的 `parentId` 为 P2；卡片显示撤销条，按 Ctrl+Z 后 `parentId` 回到 P1；依赖关系在前后保持不变。截图 `.superpowers/mockups/reparent-*.png`。

- [ ] **Step 5: 门禁**

`npm run check` 全绿；申请端口后先跑新 e2e 文件，再跑完整 `npm run e2e` 全绿；报 "e2e done"。

- [ ] **Step 6: 提交**

先 `test: pin reparenting from the relations section (RED-first)`，再 `feat: change a task's parent from the relations section`。带 trailer。

- [ ] **Step 7: 报告**

`<workspace>/task-3-report.md`。返回：状态 + 提交 SHA + 一行测试摘要 + 疑虑。
