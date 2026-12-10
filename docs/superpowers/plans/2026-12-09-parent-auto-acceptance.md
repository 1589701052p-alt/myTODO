# Plan: 子任务全部完成 → 父任务自动推进到待验收（2026-12-09）

## Spec authority

User conversation 2026-12-09（本会话）：用户在验收中提出「子任务都完成了，父任务不应该自动完成吗」，并在三选一中拍板 **「自动推到待验收」**：
- 所有子任务**真正完成**（lifecycle `done`）时，父任务阶段自动推进到其 `requiresOwnerCompletion` 阶段（待验收）。
- 最后一步「完成」仍由所有者显式确认（不自动完成、不绕过验收条件）。
- 触发后父任务处于待验收 → 既有「待验收即交接解锁」语义会让父任务的下游立刻可推进。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 不新增命令类型：自动推进是 `task.complete` 的**服务端副作用**，与该次完成落在同一 changeset（撤销可一并回滚）。
- 留痕诚实：新增 `ProgressKind` 值 `'system'`（model + commands 枚举 + 历史/标签映射与任何穷举分支）；禁止把自动推进伪标为 `human-report`。任务以 JSON blob 存储，无需数据库迁移。
- 规则：仅 `task.complete` 触发；沿父链逐级向上检查祖先；祖先条件＝其**直接子任务全部 `lifecycle === 'done'`**（archived/discarded 不算完成）；祖先未关闭、当前阶段尚未到 `requiresOwnerCompletion`、且祖先自身**未被未完成前置阻塞**（blocked 则跳过，留手动，不记录异常推进）；已在验收阶段或更后 → no-op 且不重复留痕；工作流无验收阶段 → 跳过。
- 不改 `task.complete` 既有四道门（仅本地所有者／必须在验收阶段／叶子步骤全完成／必需条件满足或覆盖原因）；**绝不自动完成**任何任务；必需条件门槛只在「完成」动作上。
- `data/workbench.db` 绝不读取/播种/重置/复制/删除；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；验收 demo 库只读。
- Playwright 系统 Chrome（channel 'chrome'），不下载浏览器。
- RED-first：新行为先在 BASE pin 到失败；既有 pin 只诚实迁移（等强或更强），逐条记录。
- 保留全部常设不变量：待验收即交接解锁、counted⇒currently-blocked、祖先链继承（dependency-targets 单源）、卡片/清单/图（串行横排/并行纵排、标题带、框锚点、刚性包子＋推开）、关系区影响行、vite 分块、deflake 等待、openCardMenu mount-wait、broker 一次确认、axe/tokens/对比度/空字段不占位/mobile 44px。
- main 直接提交（用户常设授权）；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 端口协议：3210 由验收 demo 持有；需要 e2e 时 SendMessage main 申请 → 等 go-ahead → 完毕报 "e2e done"。
- 门禁：`npm run check` + `npm run e2e` 全绿。
- 实现者绝不派发子代理/fork。

## Task 1: 父任务自动推进到待验收

**Files:** `src/server/command-service.ts`（`task.complete` 分支后的祖先推进）、`src/shared/model.ts` + `src/shared/commands.ts`（`ProgressKind` / `progressKindSchema` 增 `'system'`）、历史/标签映射（如 `src/web/components/HistoryPanel.tsx` 等穷举处）、tests、e2e。

**Behavior:**
- B1. `task.complete` 成功后，沿完成任务的父链向上遍历祖先；对每个祖先评估：直接子任务是否全部 `done`、未关闭、当前阶段 rank < 验收阶段 rank、且 `getAvailability`（以 draft 快照语义）非 blocked。全部满足 → 调用既有 `changeStage(ancestor, acceptanceStageId, { kind: 'system', summary: '子任务全部完成，自动推进至待验收' })`；任一不满足 → 跳过该祖先（继续评估更上层祖先）。
- B2. 幂等：已在验收阶段或更后的祖先不产生阶段变更、不写重复留痕。
- B3. 归档/废弃的子任务不算完成（该祖先保持手动）；祖先被未完成前置阻塞时不推进、不记录异常。
- B4. `'system'` 留痕在历史/动态里显示为「系统自动」，与 `human-report`/`ai-note`/`external-evidence` 明确区分；任何穷举 `ProgressKind` 的映射/过滤同步更新。
- B5. 其余行为不动：完成四道门、验收交接解锁语义、清单/图/卡片渲染、撤销语义（自动推进与完成同 changeset）。

**Pins（RED on BASE）:**
- 单测（command-service）：完成最后一个子任务 → 父 `stageId` 变为其验收阶段且写入一条 `kind:'system'`、summary 逐字一致的留痕；仍有兄弟未完成 → 不动；父已关闭／已在验收阶段 → no-op 且无重复留痕；父被未完成前置阻塞 → 跳过且无异常推进记录；祖父链递归（父完成链上更上层满足时同样推进）；归档/废弃子任务不算完成；undo 子任务完成 → 父阶段一并回滚；自动推进与完成同 changeset。
- 单测（schema/标签）：`progressKindSchema` 接受 `'system'`；历史/标签映射含「系统自动」；既有三种 kind 行为逐字不变。
- e2e 旅程（真实 SQLite、一次性库）：目标含第一步（带两个子任务）与第二步（依赖第一步，且第二步含子任务以验证继承）；完成第一步两个子任务 → 第一步 chip 显示 待验收；第二步及其子任务变 **可推进**（验收交接）；所有者再点「完成」→ 第一步 done，下游保持可推进。
- 迁移：穷举 `ProgressKind` 的既有 pin 诚实迁移并记录。

**Self-verify REQUIRED:** 一次性 e2e 库上驱动真实应用（Playwright，channel chrome）：截图 (a) 子任务全部完成后父任务 chip=待验收 且留痕可见，(b) 下游由阻塞变可推进，(c) 父任务点完成后状态。脚本＋输出进报告。

**Report:** `<workspace>/task-1-report.md`。Return: status + commits + one-line test summary + concerns.

## Task 2: 完成入口提到明面（阶段 chip 即完成入口）

用户验收中反馈「没看到有完成的按钮」。实测：完成藏在卡片右上 ⋯ →「完成任务」→ 面板「确认完成任务」，且仅在阶段为「待验收」时出现（执行阶段菜单无此项）。Controller ruling（遵循用户「可见即可改」原则）：**在验收关口，阶段 chip 本身成为完成入口**——点击即打开既有「确认完成」面板；不加新按钮、不加新元素；非验收阶段保持现有推进行为。

**Files:** `src/web/components/inspector/TaskInspector.tsx`（stage chip 渲染与 onClick）、必要时 `CardMenu`/action 机制复用，tests＋e2e。

- B1. 条件：任务未关闭（`!isClosedLifecycle`）且当前阶段 `requiresOwnerCompletion`（验收关口）时，chip 渲染为 button，点击走**与 ⋯ →「完成任务」完全相同的 action 通道**（`changeAction('complete')`，含既有 dirty-draft broker 一次确认语义），不得另起一套状态。
- B2. 非验收阶段：chip 行为、aria-label、推进语义逐字不变；已关闭任务不提供完成入口（保持静态/既有行为）。
- B3. 可访问性：button 需有可读名称（如 `完成任务：当前阶段 待验收`），axe 干净；键盘可达；mobile 触控目标不小于现状。
- B4. 面板复用：打开的仍是既有「确认完成」面板（「确认完成任务」按钮；必需条件未满足时出现覆盖原因输入）——不改 `task.complete` 任何门槛。
- B5. 其余不变量：卡片 620 定宽、grow-height、sections 行为、broker 一次确认、待验收即交接解锁、自动推进（Task 1）、图/清单/关系区影响行、axe/tokens/对比度/空字段不占位/mobile 44px。

**Pins（RED on BASE）:**
- DOM/单测：验收关口 chip 是 button，点击后出现「确认完成」面板（含「确认完成任务」）；必需条件未满足时出现覆盖原因输入；非验收阶段 chip 仍是推进按钮且 aria-label 逐字不变；已关闭任务无完成入口；dirty 草稿时走同一次确认（不双确认）。
- e2e 旅程（真实 SQLite、一次性库）：chip 点击 → 确认完成面板 → 确认完成任务 → 任务 `done`，下游保持可推进；与 ⋯ 路径等价。
- 迁移：断言「最后阶段 chip 为静态 / `选择阶段：待验收（已是最后阶段）` / `data-static`」的既有 pin 诚实迁移（等强或更强），逐条记录。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) 待验收时点 chip 打开确认完成面板，(b) 完成后卡片显示已结束，(c) 非验收阶段 chip 未变。

**Report:** `<workspace>/task-2-report.md`。Return: status + commits + one-line test summary + concerns.

## Task 3: 默认显示已完成（清单与图）

用户在验收中反馈「完成之后任务就直接消失了」。根因（先于本增量存在）：`includeCompleted` 默认 false（`src/web/workspace/types.ts:55`、`filter-tasks.ts:132`、`url-state.ts:79`），清单行来自 agenda 三段（跳过 inactive），图可见集同样过滤；Task 2 只是让「完成」变得可达。用户 2026-12-10 拍板 **「默认显示已完成」**：完成的任务默认仍留在清单与图里（muted 样式、排在活跃项之后），勾选框改为「隐藏已完成、已废弃和归档」。

**Files:** `src/web/workspace/types.ts`（默认）、`src/web/workspace/url-state.ts`（`?completed=0` 表示隐藏；`?completed=1` 仍兼容）、`src/web/components/FilterBar.tsx`（勾选框语义与文案）、`src/web/workspace/filter-tasks.ts`、`src/web/view-models/execution-row.ts` / 清单与图渲染（已完成行的排序与 muted 样式）、tests＋e2e（**大面积既有 pin 迁移**）。

- B1. 默认包含所有已关闭生命周期（done / archived / discarded），与既有勾选框语义一致，只是默认打开；勾选框文案改为「隐藏已完成、已废弃和归档」，勾选后隐藏。
- B2. URL：`?completed=1` 继续有效（=包含）；新增 `?completed=0` 表示隐藏；缺省＝包含。
- B3. 清单：已关闭行保留在列表中，muted 样式，排在活跃项之后（同一父分组内保持手动顺序）；不因完成而从列表消失。状态徽标如实显示 已完成/已归档/已废弃。
- B4. 图：已关闭节点默认可见（沿用既有「已结束」可用性标签与 muted 呈现），不因完成而消失。
- B5. 不改任何命令/领域/完成门槛；不弱化「已完成」与「可推进」的语义区分；保留 Task 1 自动推进、验收交接、chip 完成入口（Task 2）、关系区影响行、chunk 拆分、deflake、openCardMenu mount-wait、axe/tokens/对比度/mobile 44px。

**Pins（RED on BASE）:**
- 默认筛选下：完成的任务其清单行仍在（状态 已完成，排在活跃项之后）；图节点仍在（已结束）。
- `?completed=0` 与勾选框隐藏后：行与节点消失（等价于旧默认）。
- `?completed=1` 仍包含；URL 往返保持。
- 归档/废弃同规则。
- 迁移：所有断言「已完成默认隐藏 / 列表行数 / 图节点集合」的既有 pin 诚实迁移（等强或更强），逐条记录；先跑全量找全，再改。
- e2e 旅程（真实 SQLite）：通过 chip 完成一个任务 → 该任务行与图节点**仍在**（已完成态），下游可推进；再勾选隐藏 → 消失。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用（Playwright channel chrome）：截图 (a) 完成前清单/图，(b) 完成同一任务后行与节点仍在（已完成 muted），(c) 勾选「隐藏…」后消失。

**Report:** `<workspace>/task-3-report.md`。Return: status + commits + one-line test summary + concerns.
