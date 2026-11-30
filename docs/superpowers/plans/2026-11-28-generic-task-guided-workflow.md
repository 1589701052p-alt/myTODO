# Generic Guided Task Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户通过易懂的模态流程创建通用任务、自愿拆解和建立依赖，并在精简看板与可缩放依赖总览中立即理解和执行任务。

**Architecture:** 保留 Task/Dependency/SQLite/CommandService 和统一快照。用纯操作构造器把一次引导创建转换为一个原子命令批次；看板与依赖图都只消费同一快照。图布局、依赖追溯和关系校验使用可单测的纯函数，React 只负责交互和投影展示。

**Tech Stack:** TypeScript、React 19、现有 CommandService、Node SQLite、CSS、SVG、Vitest/jsdom、Playwright 系统 Chrome、axe。

**Spec:** `docs/superpowers/specs/2026-11-28-generic-task-guided-creation-design.md`

## Global Constraints

- 任务是通用模型，默认文案和验收不得假定 MR、开发或接口工作。
- 新建只强制任务名称；描述、期待结果、下一行动、等待和高级字段不得重复逼问。
- 所有任务和关系写入继续经过 CommandService；禁止第二套任务状态或浏览器直写数据库。
- 创建父任务、步骤和关系必须原子提交并可用一个 changeset 撤销。
- 依赖方向始终显示为“该任务依赖于 A”或“B 依赖于该任务”；关联任务不阻塞。
- 父任务由用户显式确认完成；父任务依赖语义由共享投影递归计算。
- 依赖控制默认可推进状态，不阻止真实进展、返工或带确认的异常完成。
- 创建弹窗不得挤压页面；看板卡片只显示存在或需要干预的信息。
- 看板必须包含阶段/依赖总览；图支持缩放、平移、适应画布、小地图、追溯和键盘等价路径。
- 保持 120 任务/200 依赖/600 进展、1440×900 首屏至少 12 个 42px 执行行、筛选 <100ms 和虚拟化。
- 真实验收只使用受保护的 `data/workbench.e2e.db`，不得访问 `data/workbench.db`；真实成功流程不得拦截 API。
- 保留当前工作树中尚未提交的 Execution 顶部一致性修复；不得 reset 或覆盖用户数据。
- 不自动执行 Git 提交。最终提交前必须获得用户对本次提交的明确确认；不 push。

## Review Focus

- **父任务依赖与完成**：父任务作为前置或后续时，子任务、后续任务和完成门必须保持一致；Task 1 的共享投影/命令测试覆盖。
- **循环、自关联与重复关系**：相关链接无序去重，依赖有向去重且防环；Task 1 的领域测试覆盖。
- **顺序重排与手工关系**：只重接 `role=sequence`，不得删手工依赖或关联；Task 2 的操作构造测试和 Task 4 的重排测试覆盖。
- **创建结果受筛选隐藏**：不得静默清除筛选或假称已定位；Task 3 的 App 集成测试覆盖。
- **大图与隐藏端点**：120/200 图不能溢出，筛选隐藏端点不得伪造直接边；Task 5/6 的模型与 Chrome 几何测试覆盖。
- **模态焦点与脏表单**：Escape、取消、保存后焦点及键盘拆解不能陷入页面；Task 3 的 jsdom/axe/Chrome 测试覆盖。

---

### Task 1: 统一依赖、关联与父任务语义

**Files:**
- Modify: `src/shared/model.ts`
- Modify: `src/shared/commands.ts`
- Modify: `src/shared/availability.ts`
- Modify: `src/shared/task-map.ts`
- Modify: `src/server/command-service.ts`
- Test: `tests/dependency-relations.test.ts`
- Test: `tests/command-service.test.ts`（或现有对应领域测试文件）

**Interfaces:**
- `Dependency.kind: 'finish-to-start' | 'related'`
- `Dependency.role?: 'sequence' | 'manual'`；旧数据缺省视为 `manual`。
- `dependency.add` 接受可选 `kind` 和 `role`，缺省 `kind='finish-to-start'`、`role='manual'`。
- `getAvailability(snapshot, taskId)` 继续返回现有 `AvailabilityInfo`，但包含从祖先继承的阻塞依赖。
- 父任务完成检查复用现有 `task.complete`，不新增第二套完成命令。

- [ ] **Step 1: 写失败的关系与父任务测试**
  - `related` 无序去重、允许双向读取、不影响 ready、不参与环检测。
  - finish-to-start 自引用、重复和循环仍拒绝。
  - 父任务作为后续会阻塞未完成后代；叶子完成后父任务进入待确认而非自动 done。
  - 父任务作为前置时，只有显式 done 才解锁后续。
  - 含未完成叶子的父任务完成被拒绝；真实进展和返工不因阻塞被领域层禁止。
  - 空 `outcome` 不再产生 `missing-outcome` 地图警告。

- [ ] **Step 2: 运行测试确认 RED**
  Run: `npm test -- tests/dependency-relations.test.ts tests/command-service.test.ts`
  Expected: 因 kind/role 不支持、祖先依赖未继承或父任务规则缺失而失败，不是 fixture 错误。

- [ ] **Step 3: 实现最小共享模型和校验**
  - 扩展 schema、命令校验和兼容缺省。
  - 相关关系按无序任务对去重；依赖环检测只使用 finish-to-start。
  - 在 `availability.ts` 统一收集任务及其祖先的 successor 依赖，按依赖 ID 确定性排序。
  - 父任务完成要求所有叶子后代 done；不改写已有阶段或历史。
  - 删除空 outcome 的默认警告，保留旧字段及导出。

- [ ] **Step 4: 运行领域和相关既有测试确认 GREEN**
  Run: `npm test -- tests/dependency-relations.test.ts tests/command-service.test.ts tests/availability.test.ts tests/agenda-view.test.tsx`

### Task 2: 引导创建的纯操作构造器

**Files:**
- Create: `src/web/components/create/create-operations.ts`
- Create: `src/web/components/create/GuidedCreateDialog.tsx`
- Test: `tests/guided-create-operations.test.ts`

**Interfaces:**
- `GuidedCreateStep = { id: string; title: string }`
- `GuidedCreateRelations = { parentId: string | null; dependsOnIds: string[]; successorIds: string[]; relatedIds: string[] }`
- `GuidedCreateInput = { title: string; notes: string; templateId: WorkflowId; steps: GuidedCreateStep[]; sequential: boolean; relations: GuidedCreateRelations }`
- `GuidedCreateResult = { rootTaskId: string; hasChildren: boolean }`
- `buildGuidedCreateOperations(input, createId: () => string): { operations: Operation[]; result: GuidedCreateResult }`
- `buildSequenceReorderOperations(snapshot, parentId, orderedChildIds): Operation[]`；只 diff 当前父任务下的 `role=sequence` 边。
- `GuidedCreateDialog` 通过 `onSubmit(input): Promise<boolean>` 提交，不直接访问 API。

- [ ] **Step 1: 写失败的操作构造测试**
  - 仅标题生成一个 simple 根任务，无 outcome/等待/高级字段输入。
  - 三个步骤生成正确 parentId、继承工作流和默认 nextAction。
  - 顺序模式只生成相邻 `role=sequence` 依赖；并行模式不生成顺序边。
  - dependsOn/successor/related 的方向、kind 和根任务归属准确。
  - 全部操作使用同一个提交所需的稳定 ID；空名称和空步骤标题有具体中文错误。
  - 顺序重排只重接 sequence 边，不删除 manual/related 边。

- [ ] **Step 2: 运行构造器测试确认 RED**
  Run: `npm test -- tests/guided-create-operations.test.ts`
  Expected: 模块不存在或操作与手算契约不符。

- [ ] **Step 3: 实现纯构造器和对话框草稿模型**
  - 无步骤时根任务 nextAction 默认可等于标题，UI 不重复展示。
  - 有步骤时创建根容器和子任务，子任务标题即初始 nextAction。
  - 一次返回完整 operations 和 result；提交由 Task 3 的 App 统一完成。
  - 对话框草稿只包含名称、可选说明、步骤、顺序开关和可选关系，不包含等待或高级字段。

- [ ] **Step 4: 运行测试确认 GREEN**
  Run: `npm test -- tests/guided-create-operations.test.ts`

### Task 3: 模态创建、开发入口与创建后定位

**Files:**
- Modify: `src/web/components/TaskCreateButton.tsx`
- Modify: `src/web/components/create/GuidedCreateDialog.tsx`
- Modify: `src/web/App.tsx`
- Modify: `src/web/workspace/types.ts`（仅在需要创建反馈类型时）
- Modify: `src/web/styles.css`
- Test: `tests/guided-create-dialog.test.tsx`
- Test: `tests/agenda-view.test.tsx`

**Interfaces:**
- App 持有 `createRequest: { templateId: WorkflowId; preset?: Partial<GuidedCreateRelations> } | null`。
- `TaskCreateButton` 提供通用创建和“新建开发任务”二级入口，不再内联 TaskEditor。
- 创建成功向 App 返回 `GuidedCreateResult`；App 在同一快照更新后定位。
- 创建反馈提供“在依赖总览中查看”“清除筛选并查看”（仅隐藏时）和“保留当前现场”。

- [ ] **Step 1: 写失败的模态和 App 集成测试**
  - 打开弹窗不改变 `.view-actions` 高度，不渲染旧的长表单字段。
  - 名称自动聚焦；Tab、Escape、取消、脏表单确认和保存后焦点恢复正确。
  - 步骤添加、删除、编辑和键盘移动可用。
  - 通用入口默认 simple；开发入口明确使用 development；子任务继承。
  - 创建成功切到看板并选中/高亮新根任务；含步骤时父汇总和第一个可执行子项可见。
  - 当前搜索/筛选隐藏新任务时保留现场并显示真实提示，只有明确点击才清除。
  - 创建失败保留完整草稿；重复提交只发送一次。

- [ ] **Step 2: 运行测试确认 RED**
  Run: `npm test -- tests/guided-create-dialog.test.tsx tests/agenda-view.test.tsx`
  Expected: 旧内联编辑器和缺少定位/筛选反馈导致失败。

- [ ] **Step 3: 实现 App 所有的模态流程**
  - 使用固定定位、焦点圈定和现有滚动锁；背景 inert，200% 缩放可滚动。
  - App 通过 `submitCommand` 原子提交构造器 operations；成功后等待快照包含 rootTaskId 再导航。
  - 使用完整快照与当前筛选判断是否可见；不静默 clearFilters。
  - 子任务创建可预设 parentId；依赖/关联预设由 Task 4 的入口复用。
  - 保持现有 Execution 顶部几何、历史保护和快照同步。

- [ ] **Step 4: 运行测试确认 GREEN**
  Run: `npm test -- tests/guided-create-dialog.test.tsx tests/agenda-view.test.tsx tests/comparison-keyboard.test.tsx`

### Task 4: 看板卡片降噪与按需关系/等待操作

**Files:**
- Modify: `src/web/components/BoardCard.tsx`
- Modify: `src/web/components/BoardColumn.tsx`
- Modify: `src/web/views/BoardView.tsx`
- Modify: `src/web/components/inspector/InspectorRelations.tsx`
- Modify: `src/web/components/inspector/SectionEditor.tsx`
- Modify: `src/web/components/inspector/InspectorProgress.tsx`（若当前等待字段位于此处）
- Modify: `src/web/styles.css`
- Test: `tests/board-card-simplification.test.tsx`
- Test: `tests/inspector-relations.test.tsx`

**Interfaces:**
- Board/Inspector 通过 App 的 `onCreateRelated(kind, sourceTaskId)` 复用 `GuidedCreateDialog`。
- 关系区输出“该任务依赖于 A”“B 依赖于该任务”“关联任务”。
- 卡片只显示真实存在或需要干预的信息；高级字段在详情可达。
- 顺序重排使用 Task 1/2 的 role 标记，原子更新 sequence 边。

- [ ] **Step 1: 写失败的卡片和关系测试**
  - 新根卡片不显示独立目标、重复阶段、暂无证据、未设置截止或空清单。
  - 标题等于 nextAction 时不重复显示；空 nextAction 显示“规划第一步”。
  - 有截止、等待、阻塞、证据冲突或关系时显示对应条目，并可跳转到真实任务。
  - 父任务只显示真实子项汇总，不作为叶子执行卡。
  - 从已有任务创建子任务、依赖后续和关联任务时 preset 方向正确。
  - 新建界面没有外部等待；执行中等待表单解释等待谁/什么、默认今天和跟进含义。
  - 顺序步骤重排只更新 sequence 边；手工关系不变，循环时整批失败。

- [ ] **Step 2: 运行测试确认 RED**
  Run: `npm test -- tests/board-card-simplification.test.tsx tests/inspector-relations.test.tsx`
  Expected: 旧卡片冗余字段、旧关系文案和内联等待字段导致失败。

- [ ] **Step 3: 实现条件展示、关系入口和等待引导**
  - 删除默认“完整信息”字段重复表，统一打开详情。
  - 保留拖放和键盘阶段变更替代路径。
  - 关系添加/删除继续走命令；关联关系使用 kind=related。
  - 等待原因必填、开始默认今天、日期和说明可选；系统内任务依赖改用真实 dependency。
  - 阻塞中的向前操作给出明确确认，但不禁止真实进展或返工。

- [ ] **Step 4: 运行测试确认 GREEN**
  Run: `npm test -- tests/board-card-simplification.test.tsx tests/inspector-relations.test.tsx tests/board-layout.test.tsx`

### Task 5: 依赖图投影与确定性布局

**Files:**
- Create: `src/web/view-models/dependency-graph.ts`
- Test: `tests/dependency-graph.test.ts`

**Interfaces:**
- `DependencyGraphNode = { taskId: string; title: string; x: number; y: number; width: number; height: number; stageLabel: string; availability: Availability }`
- `DependencyGraphEdge = { id: string; fromTaskId: string; toTaskId: string; kind: 'finish-to-start' | 'related' }`
- `DependencyGraphModel = { nodes; edges; groups; hiddenRelationTaskCount: number; width: number; height: number }`
- `buildDependencyGraph(snapshot, visibleTaskIds?: ReadonlySet<string>): DependencyGraphModel`
- `traceDependencyGraph(model, selectedTaskId): { upstream: Set<string>; downstream: Set<string>; related: Set<string> }`

- [ ] **Step 1: 写失败的图模型测试**
  - A→B 与“B 依赖于 A”方向一致；related 不改变上下游。
  - 父子分组不伪造依赖；父任务依赖沿用 Task 1 的共享语义。
  - 无依赖、多根、长链、菱形依赖、旧异常循环均有确定性有限布局。
  - 筛选只移除可见节点；隐藏端点计数准确，不生成伪造直接边。
  - 上游/下游/关联集合及 120/200 规模结果正确且稳定。

- [ ] **Step 2: 运行模型测试确认 RED**
  Run: `npm test -- tests/dependency-graph.test.ts`
  Expected: 模块不存在或布局/追溯契约不满足。

- [ ] **Step 3: 实现纯图模型**
  - finish-to-start 使用确定性拓扑分层；异常旧循环采用稳定顺序降级，不无限递归。
  - 节点尺寸固定，按层和父任务稳定排序；包含分组由同一模型计算。
  - 关联边无方向；缺失/隐藏端点不进入 edges。
  - 所有标题、状态和阻塞事实来自完整 snapshot 与共享投影。

- [ ] **Step 4: 运行模型与共享投影测试确认 GREEN**
  Run: `npm test -- tests/dependency-graph.test.ts tests/dependency-relations.test.ts`

### Task 6: 看板可缩放依赖总览

**Files:**
- Create: `src/web/components/board/DependencyGraph.tsx`
- Create: `src/web/components/board/dependency-graph-storage.ts`
- Modify: `src/web/views/BoardView.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/dependency-graph-view.test.tsx`
- Test: `e2e/board-dependency-graph.spec.ts`

**Interfaces:**
- Board 模式：`stages | dependencies`，使用同一 `selectedTaskId`、`visibleTaskIds` 和 `onEditTask`。
- `DependencyGraph` 消费 Task 5 的 model，提供 fit、zoom、pan、minimap、trace 和等价依赖列表。
- 图 UI 场景使用独立版本化 sessionStorage，只保存 mode/scale/pan，不保存任务事实。

- [ ] **Step 1: 写失败的图交互和真实 Chrome 测试**
  - 看板可切换阶段/依赖总览，选中、筛选和详情保持同一工作现场。
  - 放大、缩小、fit、重置、拖动空白平移和小地图定位有真实几何变化。
  - 节点 Enter 打开详情；方向箭头、直接/全部上下游高亮和关联虚线正确。
  - 键盘缩放/平移及可访问列表等价；axe 严重/致命为 0。
  - 刷新和 Back 恢复模式/缩放/平移；不产生历史补偿回归。
  - 120/200 下 root/body 不超过视口，图交互无未处理错误。
  - 创建成功反馈可直接进入图并高亮新关系。
  - 保存默认适配、多依赖和选中追溯的 PC 截图并实际读取检查。

- [ ] **Step 2: 运行测试确认 RED**
  Run: `npm run e2e -- e2e/board-dependency-graph.spec.ts`
  Expected: 看板缺少依赖模式、图和交互，测试因这些可观察行为缺失而失败。

- [ ] **Step 3: 实现 SVG 图和看板集成**
  - 用 SVG 箭头、节点、包含分组和虚线关联渲染 Task 5 模型。
  - 使用有界 scale、指针捕获和平移状态；fit 根据真实容器与图边界计算。
  - 小地图复用同一模型比例；图外提供语义化依赖列表。
  - 筛选隐藏端点显示真实计数和显式清除入口。
  - 图不直接提交命令；关系编辑仍复用 Task 4 入口。
  - 模式/变换恢复不进入 CommandService，不新增任务状态。

- [ ] **Step 4: 运行图测试和相关浏览器回归确认 GREEN**
  Run: `npm run e2e -- e2e/board-dependency-graph.spec.ts e2e/inspector-layout.spec.ts e2e/execution-scanning.spec.ts`

### Task 7: 通用任务真实闭环与最终验收

**Files:**
- Create: `e2e/generic-task-workflow.spec.ts`
- Modify: `package.json`（让 `e2e:real` 同时运行 workbench-flow 和 generic-task-workflow）
- Modify: `docs/superpowers/reports/2026-11-28-generic-task-ux-acceptance.md`
- Modify: `README.md`（只更新实际使用入口和图操作）

**Interfaces:**
- 复用 Tasks 1–6 的公开接口，不新增验收专用产品状态。
- 真实流程使用普通任务“准备周末露营”，同时保留开发工作流回归。

- [ ] **Step 1: 写真实 SQLite 通用任务 RED 验收**
  - 标题创建单步任务并定位看板。
  - 拆解“确认日期 / 准备装备 / 采购食物”，验证顺序依赖、父子汇总和逐步解锁。
  - 建立“该任务依赖于”及反向“依赖于该任务”，验证两个视角和图箭头一致。
  - 添加关联任务并验证不阻塞、双向跳转。
  - 标记外部等待、跟进、解除；异常推进有确认，真实进展可记录。
  - 看板卡片无冗余空字段；详情高级信息可达。
  - 图中 fit/zoom/pan/trace、创建后定位、刷新/Back、撤销整组创建均通过。

- [ ] **Step 2: 运行真实验收确认初始 RED**
  Run: `npm run e2e -- e2e/generic-task-workflow.spec.ts`
  Expected: 任一未满足的可观察用户行为均应失败并保留截图；不得用路由拦截伪造成功。

- [ ] **Step 3: 修复实现并完成所有质量门**
  Run: `npm run check`
  Run: `npm run e2e:real -- --repeat-each=2`
  Run: `npm run e2e`
  Run: `git diff --check`
  Expected: 全部通过；真实 SQLite 仍只访问受保护 E2E 数据库。

- [ ] **Step 4: 独立 PC 代码与 UX 复审**
  - 代码审重点：命令原子性、依赖方向、父任务投影、sequence/manual 安全、图筛选和场景恢复。
  - UX 审必须实际打开普通任务创建、拆解、看板精简、等待和图缩放/追溯截图。
  - Critical/Important 未清零不得宣布完成。

- [ ] **Step 5: 请求提交确认**
  - 汇报变更、测试和两项 verdict。
  - 只有用户明确同意本次提交后才执行 `git add`/`git commit`；不 push。
