# Plan: 遗留清理 — agenda 祖先链对齐 / 防御性阶段查找 / 构建分块 / 偶发竞态（2026-12-08）

## Spec authority

User conversation 2026-12-08：在收到本轮最终清单（含"遗留（均为先于本轮存在、非本轮引入）"列表）后，用户拍板 **“遗留的也修了吧”**。绑定范围＝该列表：
1. agenda 解锁模拟走直接边、不镜像 getAvailability 祖先链 → 容器链少算解锁数（功能缺口，修）。
2. impactLabel 视图模型字段无生产渲染器（(c) 用测试注入徽章）→ 处理方式待用户选择（ surfaced / removed ），见 Task 3。
3. 级联"中间层也会完成"假设 → 属有意语义，补文档注释（不改行为）。
4. comparison-keyboard.spec.ts:805 偶发 history/Inspector confirm 竞态 → 根因＋确定性修复。
5. vite >500kB chunk 警告 → 诚实分块（不靠抬阈值压制）。
6. formatTaskStage 缺运行时 ?.（未知 templateId 会抛）→ 防御性查找，与 availability currentStage 对齐。

No formal spec file; conversation ruling is binding authority (provisional-note per skill).

## Global Constraints

- 不改 domain model / commands / schema；不新增命令。产码面：shared 选择器（agenda.ts、availability.ts 如需、task-display.ts）、web 视图模型/组件（仅 Task 3 若选择 surfaced）、vite.config.ts（构建分块）、tests/e2e。
- `data/workbench.db` 绝不读取/播种/重置/复制/删除；真实应用自验只用一次性 `data/workbench.e2e.db`（guarded reset，WORKBENCH_E2E=1）；验收 demo 库只读。
- Playwright 系统 Chrome（channel 'chrome'），不下载浏览器。
- RED-first：新行为先在 BASE pin 到失败；既有 pin 只诚实迁移（等强或更强），绝不弱化；逐条记录。
- 保留全部常设不变量：待验收即解锁语义、counted⇒currently-blocked 不变量、availability map 复用、卡片/清单/图（串行横排/并行纵排、标题带、框锚点、刚性包子＋推开）、broker 一次确认、axe/tokens/对比度/空字段不占位/mobile 44px。
- 单一事实源：agenda 继承语义必须与 getAvailability 祖先链一致（共享 helper 或等价构造，禁止两份漂移逻辑）。
- main 直接提交（用户常设授权）；trailer `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 端口协议：3210 由验收 demo 持有；需要 e2e 时 SendMessage main 申请 → 等 go-ahead → 完毕报 "e2e done"。
- 门禁：`npm run check` + `npm run e2e` 全绿；Task 2 另要求全量 e2e 连跑两遍绿（稳定性）。
- 实现者绝不派发子代理/fork。

## Task 1: 选择器正确性 + 构建卫生

**Files:** `src/shared/agenda.ts`, `src/web/view-models/task-display.ts`, `vite.config.ts`, tests（新 pin＋受影响迁移）, e2e（如需）。

- 1a **agenda 祖先链对齐**：getAvailability（availability.ts:48-65）把任务的祖先链并入 dependencyTargets——依赖挂在父/祖先上同样阻塞后代。agenda 的 successorIdsByPredecessor / predecessorIdsBySuccessor 目前只走直接边（agenda.ts:70-80），解锁模拟因此少算容器链。修：两张映射镜像同一继承语义（某前置的"下游集合"＝直接后继＋其后代；某任务的"前置集合"＝自身＋祖先链上的前置），与 getAvailability 保持单一事实源（共享 helper 或等价构造）。保留：counted⇒currently-blocked 不变量、可选 availability map 复用、排序键、closed-successor visited 处理、有限迭代/环安全。RED pins：X→G（G 为父，C 为子）：G、C 均 blocked；X done 或 acceptance → G、C 均 ready；unlockCount(X) 在两者当前均 blocked 时计 2；继承链级联；不重复计数；环有限。既有 agenda/性能 pin 诚实迁移。
- 1b **formatTaskStage 防御性**：task-display.ts:26 `getWorkflow(task.templateId)` 对未知 templateId 会抛。改为运行时安全查找（与 availability.ts currentStage 的 ?. 一致），未知 workflow/stage 回退 `未知阶段`。RED pin：非法 templateId（类型断言注入）不抛、返回 未知阶段；合法路径逐字不变。
- 1c **级联假设文档**：agenda.ts 解锁模拟处补注释——unlockCount 是"传递影响投影"，假设被计数中间层随后完成；counted⇒currently-blocked 不变量是其边界。不改行为。
- 1d **vite 分块**：消除 >500kB 警告，必须诚实分块（优先 vendor/ react 分离或受支持的分块配置；若 rolldown 不支持 manualChunks，则对重视图 Gantt/History/Comparison 做 dynamic import + Suspense 懒加载）。禁止仅抬 chunkSizeWarningLimit 压制。构建产物各 chunk <500kB 或警告因真实分块消失；行为/e2e 不变。记录所选方案与理由。

**Self-verify REQUIRED:** 一次性 e2e 库驱动真实应用：容器链解锁（X 完成/验收后 G、C 均可推进）截图；构建产物 chunk 列表；未知 templateId 防御由单测覆盖。脚本＋输出进报告。

## Task 2: comparison-keyboard:805 偶发竞态根因修复

**Files:** `e2e/comparison-keyboard.spec.ts`（及 helpers），如根因在产码则相应组件＋pin。

- 用 systematic-debugging：先稳定复现（--repeat-each / 隔离循环），读失败现场（history.length / confirmCalls / URL / editor 挂载态），定位竞态层（测试等待 vs 应用 history/confirm broker）。
- 修在源头：测试侧→确定性等待/条件轮替（不弱化断言，:805 history.length 断言保留）；产码侧→真实竞态修复＋RED pin。
- 门禁：check + 全量 e2e **连跑两遍**绿；报告记录复现次数/根因/证据。

## Task 3: impactLabel 卡片关系区渲染（用户已选 A）

用户 2026-12-08 选择「卡片关系区显示」：N>0 时在卡片「关系」区加一行克制文案「完成/验收后可解锁 N 项下游」。清单不加杂讯；点开卡片才看到。

**Files:** `src/web/components/inspector/CardSections.tsx`（关系区 body）, 必要时 `src/web/view-models/execution-row.ts` 或共享 selector 暴露 unlockCount（单一事实源，禁止再算一份漂移逻辑）, tests＋e2e pin。

- 数据源：复用 buildAgenda 的 unlockCount（经 getSnapshotPerformanceSelectors 缓存的 agenda，或既有共享 selector），不得在组件里重算继承/解锁逻辑。N=0 或任务 closed 时不显示该行（空字段不占位）。
- 文案逐字：`完成/验收后可解锁 N 项下游`（N 为当前 counted⇒blocked 不变量下的 unlockCount）。位置：关系区 summary（上游/下游/关联）附近，克制单行，muted 字号，遵循 tokens/对比度/axe；不加按钮、不加图标杂讯。
- 与 Task 1 继承对齐后的计数一致（容器链也计入）。
- RED pin：单测/DOM——N>0 渲染该行、N=0 不渲染、closed 不渲染、文案与 agenda 计数一致；e2e 旅程——真实 SQLite 下完成/验收前置后该行数字变化（或消失）。既有 pin 不弱化。
- mockup/截图自验：卡片关系区显示该行的一次性库真实截图。

**Report:** `<workspace>/task-3-report.md`。Return: status + commits + one-line test summary + concerns.