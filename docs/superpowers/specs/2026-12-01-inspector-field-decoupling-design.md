# 检查器字段解耦：期望结果退出主编辑

- 日期：2026-12-01
- 状态：用户已批准方案 A（"按你推荐的"）
- 关联设计：`2026-11-28-generic-task-guided-creation-design.md`（§5.2 第 121 行、§9）

## 1. 意图与原因

已批准的"一个概念只问一次"原则在**创建弹窗**已落实（只问"要做什么＋补充说明"），但**编辑详情**（`SectionEditor`）与**概览**（`InspectorOverview`）仍把"任务描述 / 期望结果 / 下一行动"三个语义重叠字段作为同等权重的主字段并列。用户验收时再次指出耦合（"我不是说了任务描述、期待结果、下一行动耦合度很高吗？怎么还保留着"）。

本次把已批准设计落实到编辑/概览视图，不引入新概念。设计原文早已裁定三者归宿：下一行动归"现在怎么办"，描述即"补充说明"归"计划与背景"，期望结果与"标题＋完成条件"重复，应降级为只读遗留。

## 2. 目标

- 编辑表单"基本信息"收敛为两个有意义字段：**下一行动**（主行动）＋**补充说明**（原"任务描述"，背景/约束）。
- **期望结果（outcome）退出检查器主编辑**：不再提供可编辑框，保存绝不写入 outcome。
- 旧 outcome 数据保留、导出、历史兼容；仅当任务已有值时以**只读**"期望结果（旧）"展示。
- 清理死代码 `missing-outcome`（类型＋标签）；该警告本就不再产生。

## 3. 非目标

- 不改创建流程（已简化）。
- 不删除/迁移旧 outcome 数据。
- 不改命令层 outcome 兼容：`task.create` / `task.update` 仍接受 outcome，供 AI 与旧调用。
- 不改 nextAction / description 的领域语义与投影。
- 不重排编辑表单其余字段（最小改动）。

## 4. 反目标

- 保存不得静默清空或覆盖旧 outcome。
- 不得回归"缺少期望结果"警告。
- 不得破坏 `QuickActions` 等待编辑链路（复用 `makeEditorDraft` / `buildTaskEditOperations`，只取 `waitingFor`）。

## 5. 约束

- 所有写入经 `CommandService.execute(actor, envelope)`；检查器只是不再 emit outcome 字段。
- 旧数据可读 / 导出 / 历史 / 撤销不回归。
- 中文界面标签；命令与类型名保持英文。
- 测试不得读写 `data/workbench.db`；仅用隔离库。
- 每个提交信息末尾添加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。

## 6. 方案选择

- **方案 A（采用，用户批准）**：outcome 只读遗留，彻底退出编辑。最贴合设计原文"可在高级详情中阅读"，贯彻"一个概念只问一次"。代价：不能再改旧 outcome。
- **方案 B（排除）**：outcome 收进"高级"折叠区仍可编辑。保留改旧数据能力，但重叠概念仍可编辑，未彻底解耦。

## 7. 已决定的细节

- `SectionEditor.tsx`：移除"期望结果"textarea；"任务描述"标签改为"补充说明（可选）"；保留"下一行动"。
- `inspector-operations.ts`：`EditorDraft`、`editableTaskKeys`、`makeEditorDraft`、`buildEditorFields` 移除 outcome；`buildTaskEditOperations` 不再 emit outcome patch。
- `InspectorOverview.tsx`：outcome 仅在非空时以只读"期望结果（旧）"展示，降级为遗留信息，不与下一行动/补充说明并列为主信息。
- `task-map.ts` / `GoalTreeNode.tsx`：移除未使用的 `missing-outcome` 类型与标签。
- 命令层 `commands.ts` / `command-service.ts` / `export.ts` / `HistoryPanel.tsx` 的 outcome 保持不变。

## 8. 留给构建者

- 只读遗留展示的具体位置与样式（概览内一行或高级区）。
- 受影响测试更新：`inspector-operations.test.ts`（draft 形状）、`task-inspector.test.tsx`（"期望结果"可编辑框断言＋并发覆盖用例改用仍可编辑字段，或断言 outcome 不被触碰）。
- 新增断言：保存不写 outcome；旧 outcome 只读可见。