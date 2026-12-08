# Plan: 待验收即解锁下游 + 阻塞原因带前置阶段（2026-12-08）

## Spec authority

User conversation 2026-12-08（本会话）：用户在看到「准备1 调成待验收后 准备2 仍阻塞」的解释后，对两个可选改动拍板 **“都做”**：
1. 阻塞文案带前置当前阶段（原提议文案：`前置任务 准备1 尚未完成（当前：待验收）`）。
2. 语义变更：**前置进入待验收（requiresOwnerCompletion 阶段）即解锁下游**（验收并行）。
另拍板：**保持自动串行**（卡片连续加步骤自动建 sequence 依赖的行为不变）。

No separate spec file exists; this conversation ruling is the binding authority. Ledger note: rulings without a formal spec are provisional but user-explicit.

## Global Constraints

- 不改 domain model / commands / schema；不新增命令。改动限于 shared 选择器（availability.ts、agenda.ts）、web 文案消费端（execution-row.ts 的 impactLabel 前缀）、tests/e2e。
- `data/workbench.db` 是用户数据，绝不读取/播种/重置/复制/删除；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；验收 demo 库只读。
- Playwright 用系统 Chrome（channel 'chrome'），不下载浏览器。
- RED-first：每个新行为先在 BASE 上 pin 到失败再实现；既有 pin 只允许诚实迁移（等强或更强），绝不弱化；迁移逐条记录理由。
- 保留全部常设不变量：卡片（broker 一次确认、620 定宽、拖拽/夹取/持久化、空态就地添加、Ctrl/S、动态折叠）、清单（规范序＋手动拖拽/键盘）、图（串行横排/并行纵排、标题带父级、框锚点、刚性包子＋推开非后代、小地图深度序）、axe/tokens/对比度/空字段不占位/mobile 44px。
- 单一事实源：一个导出的共享 helper 判定「前置不再阻塞」；availability 与 agenda 解锁模拟都必须用它，禁止复制逻辑块。
- 在 main 直接提交（用户已授权）；commit trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 端口协议：3210 由验收 demo 持有；实现者需要 e2e 时 SendMessage main 申请 → 等 go-ahead → 完成后报 "e2e done"。
- 门禁：`npm run check` + `npm run e2e` 全绿。
- 实现者绝不派发子代理/fork。

## Task 1: acceptance-unblock + stage-aware blocked reason

**Files:** `src/shared/availability.ts`, `src/shared/agenda.ts`, `src/web/view-models/execution-row.ts`（仅 impactLabel 前缀）, tests（availability/agenda/dependencies/task-display＋新 pin 文件）, e2e（新旅程＋受影响 fixture）。

**Behavior:**
- B1. availability.ts 导出共享判定（名字可斟酌，如 `predecessorUnblocks`）：前置存在且（`lifecycle === 'done'` 或（非 closed lifecycle 且 `getWorkflow(templateId).stages.find(s => s.id === stageId)?.requiresOwnerCompletion === true`））→ 不再阻塞。缺失前置 → 仍冲突；archived/discarded → 仍冲突（文案不变）。
- B2. `getAvailability` 的 blocking 过滤改用 B1（替换 `predecessor?.lifecycle !== 'done'`）。
- B3. 非 done、非 closed 的阻塞前置文案：`前置任务 ${predecessor.id} 尚未完成（当前：${stageLabel}）`，stageLabel 取 workflow 阶段 label（如 执行/实现/明确目标与拆分）。阶段查不到时回退原文案 `前置任务 ${id} 尚未完成`（不带括号）。missing/archived/discarded 冲突文案逐字保留。必须保持 task-display.replaceTaskIds 的 ` ${id} ` 空格分隔替换契约可用。
- B4. agenda.ts 解锁模拟 `willBeUnblocked` 的「前置已完成」子句改用 B1（visited 链子句保留）；影响文案改为 `验收或完成后可解锁 ${unlockCount} 项工作`；execution-row.ts impactLabel 前缀匹配同步更新。所有消费端/pin 诚实迁移。
- B5. 其余行为不动：task.complete 门槛（acceptance 阶段＋必需条件满足或覆盖原因）、阶段 chip 确认、被阻塞异常推进确认、waiting 优先级、AI 建议/related 不阻塞、图/清单/甘特/对比视图全部经 getAvailability 自动一致。

**Pins（RED on BASE）:**
- 单测：前置在 acceptance（simple 与 development 两种模板）→ 下游 ready、blockingDependencyIds 空；前置在 work → blocked 且文案含 `（当前：执行）`；前置 done → ready；archived/discarded/missing → 冲突文案逐字不变；**acceptance 且必需条件未满足 → 下游仍解锁**（条件门槛只属于完成动作）。
- 单测：agenda 解锁计数含 acceptance 交接链；影响文案为新文本；execution-row.impactLabel 能取到。
- 单测：task-display.formatAvailabilityReasons 在新括号文案下 id→title 替换正确（标题含空格/含 ID 样文本仍安全）。
- e2e 旅程（真实 SQLite、一次性库）：建目标＋2 个串行步骤（自动 sequence）；卡片 chip 把步骤1 执行→待验收（接受确认）；断言步骤2 清单行/图节点变 **可推进**（不再阻塞）；断言步骤1 完成仍需所有者确认；完成后步骤2 保持可推进。另造 work 阶段前置场景：卡片「等待与阻塞」及 inspector/Gantt/Comparison 等 reason 消费端文案含 `（当前：执行）`；图「阻塞原因」面板按既有设计只列前置标题（无阶段文案）——pin 断言它仍列出该 work 阶段前置标题；acceptance 前置场景下断言图节点为 **可推进** 且「阻塞原因」面板不再出现（语义变更的图端行为断言，不需要图端产码改动）。
- 常设 sweep：把 acceptance-unblock 断言并入常设操作旅程（nested-hierarchy-sweep 或 workbench-flow，择一常设）。
- 迁移：凡断言「acceptance 前置仍阻塞」或旧文案/旧影响标签的既有 pin（workbench-flow 计数、comparison-keyboard availability 差异、agenda/availability/dependencies/task-display 文案等）逐条诚实迁移并记录理由；不得弱化。

**Self-verify REQUIRED:** 一次性 e2e 库上驱动真实应用（Playwright，channel chrome）：截图 (a) 步骤1 待验收时步骤2 已可推进，(b) work 阶段前置的带阶段阻塞文案，(c) agenda 新影响标签。脚本＋输出写进报告。

**Report:** `<workspace>/task-1-report.md`。Return: status + commits + one-line test summary + concerns.