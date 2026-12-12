# 卡片任务描述：显示原貌 + 就地编辑 — 设计

日期：2026-12-12　状态：已确认（用户在设计稿上回复「确认，先做这个」）

## 意图

用户原话：「任务卡片的任务描述里，我回车输入了几行，原格式并没有给我显示出来，只显示了一行。最好是能显示原貌，太长的话就可以拖动。因为我工作的时候，总是会把任务相关细节和笔记都记在这里的，这个文本编辑和显示一定要做得最好。」

根因：卡片描述的显示样式被写成「一行摘要」（`src/web/styles.css` 的 `.task-card-desc` / `.task-card-desc-trigger`：`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`）。编辑框本身是 `<textarea>`，`saveHero` 只去掉首尾空白，内部换行是存下来的——丢的是显示。

## 决定

**显示态**

- 描述显示为一个只读多行文本区：`div.task-card-desc.task-card-desc-trigger`，`role="textbox"`、`aria-readonly="true"`、`aria-multiline="true"`、`tabindex="0"`、`aria-label="任务描述（只读，按 Enter 或点击编辑）"`；内容是 `task.description.trim()` 的单个文本节点。
- 样式：`white-space: pre-wrap`（保留换行、空行、缩进）、`overflow-wrap: anywhere`、最大高度 `min(40vh, 320px)`，超出后区域内滚动（`overflow-y: auto`、`overscroll-behavior: contain`，滚动条在溢出时可见可拖）；文字可选中复制；悬浮 / 聚焦时显示现有虚线边框。
- 描述区不是卡片的拖动区（加入 `CARD_INTERACTIVE_SELECTOR`），也不是双击复位区。

**进入编辑**

- 单击文字（没有产生拖选）进入编辑，光标落在点击位置（`document.caretRangeFromPoint`；取不到时落在末尾）。
- 先选中一段再单击：选中范围保留并映射到编辑框，可直接替换。
- 拖选（按下后拖出选区）不进入编辑，方便复制。
- 键盘：聚焦后 Enter 或 F2 进入编辑，光标在末尾；在滚动条上的按下不拦截。

**编辑态**

- 沿用现有 `<textarea aria-label="任务描述">` 与「保存描述」「取消描述」；草稿初值是显示的那段文本（已 trim）。
- 编辑框随内容自动长高，到同一最大高度后内部滚动；`resize: none`；排版度量（内边距、边框、字体、行高、滚动条预留）与显示态一致，保证换行位置相同。
- 打开后：恢复显示态的滚动位置，应用选区，必要时把光标滚入视野。
- Enter 换行；Ctrl+Enter 保存；Esc 取消。未保存时关闭卡片的确认保持不变。

**不变**

- 保存仍是 `task.update` 的 `{ description: trimmed }`，原因「编辑任务描述」；空态仍是「＋ 添加描述」按钮。

**不做**

- Markdown 渲染；按住文字拖动滚动（桌面用滚动条、滚轮、键盘）；移动端适配（用户：这个应用不用考虑手机）。

## 验收

1. 多行描述在卡片里原样显示；很长的描述在区域内滚动，拖滚动条、滚轮、聚焦后方向键 / PageUp / PageDown 都能滚。
2. 文字可以拖选复制，拖选不会弹出编辑框。
3. 单击文字进入编辑且光标在点击处；选中一段再单击，选中范围保留。
4. 编辑框随内容长高；Ctrl+Enter 保存后换行仍在；Esc 取消不提交。
5. 从描述区按下不会拖动卡片。

## 既有 pin 的诚实迁移

- `tests/card-visible-editable.test.tsx` 的 CSS pin `white-space: nowrap` → `pre-wrap`。
- `e2e/inspector-layout.spec.ts` 的 `keeps the hero description black and one-line…` → 改为断言 `pre-wrap`、无省略号，并改用例名。
- `tests/task-inspector.test.tsx`、`e2e/inspector-layout.spec.ts` 里按 `编辑描述：…` 按钮名点击的定位 → 改为点击 `.task-card-desc`（类名保留）。
