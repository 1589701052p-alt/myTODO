# 悬浮任务卡片可拖拽移动 — 设计（已认可）

日期：2026-12-03 · 状态：用户认可（"认可，做进真卡片吧"），手感来源 .superpowers/mockups/task-card.html（可拖 mockup）+ 截图 dist/web/shots/drag-mockup.png

## 意图
卡片默认停在顶栏下方右侧，但用户要能把它放到顺手的任何位置（看图时挪开、对照列表时挪近），且不打断现有任何交互。

## 决定（用户认可）
1. **拖动把手＝卡片顶部 hero 区**（⋮⋮  grip 一带）。按住 hero 空白处即拖；按钮、输入框、textarea、select、链接、contenteditable 描述编辑区不触发拖。
2. **边界夹在视口内**，四边留 8px；拖不出去。展开长高 / 窗口 resize 后若越界自动收回视口。
3. **位置记住**：localStorage（try/catch，隐私模式降级为不记住）；下次打开还在原地。
4. **复位**：双击 hero 空白处，或 ⋯ 菜单「重置位置」→ 回默认（顶栏下方右侧 inset）。
5. **键盘可达**：grip 是可聚焦按钮；聚焦后方向键移动 16px、Shift+方向键 48px。
6. **手机（≤800px 整屏 sheet）不拖**：grip 隐藏，忽略保存的位置。
7. 拖动**不触发**「点空白关闭/取消高亮」；Esc/✕/dirty 确认/Ctrl+S/焦点陷阱等既有行为一律不变。

## 非目标
不做缩放 resize；不做多卡片；不做拖拽吸附/网格；图仍只读。

## 约束
纯呈现＋UI 状态；不改 domain/command/data；不新增命令。设计 tokens、对比度 ≥4.5:1（warn 文本 #b45309）、axe clean（generic div/span 不加 aria-label；移动端 44px 触控）、空字段不占位。data/workbench.db 绝不触碰；e2e 用 workbench.e2e.db、系统 Chrome。

## 实现要点（留给实现者）
- 默认几何仍走现有 CSS（--app-header-height + inset + 520/620 宽 + grow-on-expand）。一旦拖动改为 left/top 像素定位（right:auto）。
- pointerdown/move/up + setPointerCapture；is-dragging class 提升阴影、cursor grabbing、禁文本选择。
- 夹边函数用视口尺寸与卡片 rect；在 is-expanded 变化与 window resize 时重夹。
- localStorage key 建议 `local-workbench.card.pos`，值 {x,y}；读取校验有限数且桌面才应用。
- grip 按钮放 hero-top 状态 pill 前；CardMenu 增「重置位置」。
- 单测＋e2e＋axe 全绿再交付。