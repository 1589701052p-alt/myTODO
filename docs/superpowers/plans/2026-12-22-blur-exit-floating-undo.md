# 文本框失焦退出 + 撤销提示悬浮 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 鼠标按在文本框以外的地方，当前文本框就失焦退出；所有撤销提示改成悬浮，出现和消失都不移动任何其它内容。

**Architecture:** ① 一个全局规则模块（document 捕获阶段的 `pointerdown`）在所有拖动处理之前让当前文本框失焦，`App` 里装一次；各编辑器自己的失焦收起逻辑不变。② 卡片里的撤销条和撤销结果提示移进一条零高度、吸顶的轨道（脱离文档流），工作区和修改历史的撤销提示改成固定在窗口底部居中的浮层；浮层只有自己的按钮能点。

**Tech Stack:** React 19 + TypeScript + Vite；Vitest（jsdom）+ Playwright（系统 Chrome，真实 SQLite）。

**Spec:** `docs/superpowers/specs/2026-12-22-blur-exit-floating-undo-design.md`

## Global Constraints

- 不提交、不推送、不发布：等用户说「提交并发布」。
- `data/workbench.db` 是用户数据，任何测试和工具都不读、不写、不复制、不删；e2e 只用 `data/workbench.e2e.db`（`WORKBENCH_E2E=1`），端口固定 `WORKBENCH_E2E_PORT=3299`；e2e 用系统 Chrome（`channel: 'chrome'`）。
- 每个报来的问题都要先有"在旧行为上会红"的测试，再改代码；常设 e2e 旅程要留下。
- 证据截图拷进 `.superpowers/mockups/`。
- 不做移动端适配；既有移动端样式不动。
- 界面里不加说明文字；不改各编辑器"保存失败（未保存）时保持打开"和"切到别的窗口时保持打开"的行为。

## Review Focus

- 卡片内容滚动后撤销条仍留在卡片顶部可见（吸顶轨道），且不遮住状态词和 ✕。
- 悬浮的撤销条上「撤销」按钮仍能点、能键盘聚焦；其余位置点击穿透。
- 保存失败（未保存）的文本框按下外部后仍然保持打开。
- 输入法组合输入中按下外部：先落字再失焦，不丢最后一段。
- 拖动卡片时按下头部：编辑器在松开后收起，不在按下瞬间移动指针下的内容。
- 窗口很窄时浮层不遮住状态词和 ✕（宽度上限 + 省略号）。

---

### Task 1: 文本框失焦退出

**Files:**
- Create: `src/web/workspace/blur-text-box-on-outside-press.ts`
- Modify: `src/web/App.tsx`
- Test: `tests/blur-text-box-on-outside-press.test.ts`（新建）、`tests/task-inspector.test.tsx`（新增 describe）、`e2e/editor-blur-exit.spec.ts`（新建）

**Interfaces:**
- Produces: `blurTextBoxOnOutsidePress(): () => void` —— 装上规则，返回卸载函数。`App` 的 `WorkspaceApp` 里 `useEffect(() => blurTextBoxOnOutsidePress(), [])`。
- Consumes: 各编辑器既有的 `onBlur`（`TaskInspector.handleHeroBlur`、`InlineProgress.handleEditorBlur`、`CardSections.InlineTextEditor`、`SectionEditor.handleFormBlur`）——不改。

- [ ] **Step 1: 写模块的失败测试**

`tests/blur-text-box-on-outside-press.test.ts`（`// @vitest-environment jsdom`），先建模块的空实现（只装监听、不做事）让测试因断言失败而不是因找不到模块失败。测试点：

```ts
mount('<input id="a" /><div id="blank"></div><button id="btn">按钮</button><h2 id="title">标题</h2>')
input.focus()
fireEvent.pointerDown(document.getElementById('blank')!)   // → expect(input).not.toHaveFocus()
```

其余用例：按在 `button` / `h2` / `document.body` 上同样失焦；按在当前文本框内（含其子元素）保持焦点；按在另一个文本框上保持焦点（焦点交给浏览器自己移）；按在 `.concise-progress-editor` 外壳里的 `<span aria-hidden="true">/</span>` 上保持焦点；`textarea` / `select` / `[contenteditable="true"]` 同样生效；当前焦点是按钮（非文本框）时不处理；调用卸载函数后不再生效。

- [ ] **Step 2: 运行，确认红**

Run: `npx vitest run tests/blur-text-box-on-outside-press.test.ts`
Expected: FAIL，失败原因是"文本框仍然有焦点"。

- [ ] **Step 3: 写组件级回归钉（卡片头部按下）**

`tests/task-inspector.test.tsx` 末尾新增 `describe('editors exit on a press outside a text box')`，`beforeEach` 里 `stop = blurTextBoxOnOutsidePress()`，`afterEach` 里 `stop()`：

- 标题编辑器打开 → `fireEvent.pointerDown(.task-card-hero-top)` → 仍在（等松开）→ `fireEvent.pointerUp(.task-card-hero-top)` → `waitFor` 标题输入框消失。
- 卡片进度编辑器打开并输入 → `fireEvent.pointerDown(.task-card-status-pill)` → 立即消失，且 `autoSave` 收到过进度变更。
- 进度编辑器打开 → 按在「进度总数」上、按在 `.concise-progress-editor` 里的 `/` 上 → 仍然打开。
- 进度编辑器处于"未保存"（`autoSaveStatus: { [`${task.id}:progress:failed`]: 'failed' }`）→ 按在头部 → 仍然打开（守护既有例外）。

- [ ] **Step 4: 运行组件测试，确认红**

Run: `npx vitest run tests/task-inspector.test.tsx -t "editors exit"`
Expected: FAIL，前两条用例失败（编辑器没有退出）；后两条通过。

- [ ] **Step 5: 写常设 e2e 旅程**

`e2e/editor-blur-exit.spec.ts`，真实 SQLite，`resetE2EDatabase` 守卫；种子：目标 `goal`（带描述）、子任务 `a`、`b`。旅程：

1. `[blur-exit] 卡片里的输入框：按在头部后退出` —— 卡片 `a`：进度（填 3/5 → 按头部空白 → 编辑器消失、进度条 3/5 出现、API 里是 3/5）；标题（改名 → 按状态词 → 回到标题文字）；描述（添加描述 → 按头部空白 → 回到描述文字）；截止（填日期 → 按卡片 ⋮⋮ → 回到截止按钮）；再开 `goal` 的卡片：步骤名称（改名 → 按头部空白 → 回到步骤文字）。
2. `[blur-exit] 列表行的进度框：按在小地图上后退出；按在编辑器里不退出` —— 行 `b`：打开进度编辑器 → 点「进度总数」、点 `/` → 仍开着；点依赖图小地图 → 关闭；API 里是填的值。
3. `[blur-exit] 完整编辑器：按在卡片头部后输入框失焦` —— 打开完整编辑器 → 聚焦「任务标题」→ 按头部空白 → `document.activeElement` 不再是这个输入框。

- [ ] **Step 6: 运行 e2e，确认红**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/editor-blur-exit.spec.ts`
Expected: FAIL，失败在"编辑器没有退出"（此时源码还没改，行为与旧版一致）。

- [ ] **Step 7: 实现规则并装进 App**

`src/web/workspace/blur-text-box-on-outside-press.ts`：

```ts
const TEXT_BOX = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .concise-progress-editor'

export function blurTextBoxOnOutsidePress(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches(TEXT_BOX)) return
    const target = event.target
    if (target instanceof Element && target.closest(TEXT_BOX)) return
    active.blur()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  return () => document.removeEventListener('pointerdown', onPointerDown, true)
}
```

`App.tsx` 的 `WorkspaceApp` 里加 `useEffect(() => blurTextBoxOnOutsidePress(), [])`。

- [ ] **Step 8: 运行单元测试，确认绿**

Run: `npx vitest run tests/blur-text-box-on-outside-press.test.ts tests/task-inspector.test.tsx tests/card-description-field.test.tsx tests/concise-progress.test.tsx tests/field-auto-save.test.tsx`
Expected: PASS，全绿。

- [ ] **Step 9: 运行 e2e，确认绿**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/editor-blur-exit.spec.ts`
Expected: PASS，3 条旅程全绿；跑完确认 3299 端口已释放、没有残留进程。

---

### Task 2: 撤销提示悬浮

**Files:**
- Modify: `src/web/components/inspector/TaskInspector.tsx`、`src/web/App.tsx`、`src/web/components/HistoryPanel.tsx`、`src/web/styles.css`
- Test: `tests/inline-undo-pins.test.tsx`（迁移一条钉 + 新增）、`tests/history-view.test.tsx`（新增一条）、`e2e/floating-undo-notices.spec.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `blurTextBoxOnOutsidePress`（无直接依赖）。
- Produces: DOM 类名 `.task-card-undo-rail`（零高度吸顶轨道，卡片的第一个子元素）、`.task-card-undo-float`（轨道里的浮层容器，装着 `.task-card-undo-strip` 和 `.task-card-undo-notice`）、`.undo-toast`（工作区 `.undo-feedback` 和历史 `.history-undo-error` 共用的窗口级浮层类）。e2e 依赖这些类名。

- [ ] **Step 1: 写常设 e2e 旅程**

`e2e/floating-undo-notices.spec.ts`，真实 SQLite。种子同 Task 1。旅程：

1. `[undo-float] 卡片撤销条：出现前后进度行位置不变，不遮任何控件` —— 开卡片 `a`，量 `.task-card-progress` 的 `y`；添加进度 3/5；等 `.task-card-undo-strip` 可见；再量 `y`，两者相差 ≤ 0.5px；条的 `getComputedStyle().position` 是 `absolute`；条的包围盒与标题、状态词、关闭按钮、进度行都不相交；条的文字标签中心点上 `document.elementFromPoint` 不在条内（点击穿透）；点「撤销 (Ctrl+Z)」成功、进度回到"添加进度"；`.task-card-undo-notice` 可见且进度行 `y` 仍不变。再把视口缩到卡片内容溢出、滚动卡片，条仍在卡片可见范围内；视口缩到卡片最窄（桌面最小宽度）时，条仍不与状态词、✕ 相交。
2. `[undo-float] 卡片关闭后的撤销提示：浮在窗口底部，列表不动` —— 关卡片；在行 `a` 填进度后 Ctrl+Z；`.undo-feedback` 可见；第一条 `.concise-row` 的 `y` 前后相差 ≤ 0.5px；`position` 是 `fixed`；包围盒在视口内；点「关闭」后消失。
3. `[undo-float] 修改历史的撤销失败提示：浮在窗口底部，列表不动` —— API 造冲突：建任务、推进阶段、再改同一任务；打开修改历史，量第一条记录的 `y`；对阶段那条点「撤销此变更」→ 409；`.history-undo-error` 可见；第一条记录 `y` 不变；`position` 是 `fixed`。

- [ ] **Step 2: 运行 e2e，确认红**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/floating-undo-notices.spec.ts`
Expected: FAIL，三条都失败在"位置变了"或"不是 absolute/fixed"。

- [ ] **Step 3: 迁移并新增单元钉**

`tests/inline-undo-pins.test.tsx`：

- 迁移 `expect(card.querySelector('.task-card-hero')!.nextElementSibling).toBe(strip)`（原意"撤销条属于卡片、在 sections 之上"）为：`expect(strip.closest('.task-card-undo-float')).not.toBeNull()` 且 `expect(card.firstElementChild).toHaveClass('task-card-undo-rail')` 且 `expect(card.querySelector('.task-card-hero')!.nextElementSibling).not.toBe(strip)`（不再夹在头部和内容之间）。
- 新增：撤销成功后 `.task-card-undo-notice` 也在 `.task-card-undo-float` 里；工作区提示 `.undo-feedback` 带 `undo-toast` 类。
`tests/history-view.test.tsx`：撤销被拒时 `.history-undo-error` 带 `undo-toast` 类。

- [ ] **Step 4: 运行单元测试，确认红**

Run: `npx vitest run tests/inline-undo-pins.test.tsx tests/history-view.test.tsx`
Expected: FAIL，新钉失败在找不到 `.task-card-undo-float` / `undo-toast`。

- [ ] **Step 5: 实现**

`TaskInspector.tsx`：把撤销条和撤销结果提示的 JSX 包进

```tsx
<div className="task-card-undo-rail">
  <div className="task-card-undo-float">
    {/* 原 .task-card-undo-strip 与 .task-card-undo-notice 两个条件块 */}
  </div>
</div>
```

放在 `<aside>` 的第一个子元素（`<header>` 之前）。浮层只在有内容时需要渲染（两个条件块都为空时不输出轨道也可以，输出也无害；为了 DOM 稳定，轨道始终渲染）。

`App.tsx`：`className={`undo-feedback undo-toast${...}`}`。`HistoryPanel.tsx`：`className="error-banner history-undo-error undo-toast"`。

`styles.css`：

```css
.task-card-undo-rail { position: sticky; top: 0; z-index: 3; flex: none; height: 0; pointer-events: none; }
.task-card-undo-float { position: absolute; top: 24px; right: 76px; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; max-width: calc(100% - 76px - 150px); pointer-events: none; }
.task-card-undo-strip { /* 胶囊：surface 底、1px 边框、圆角 999px、阴影；去掉 border-bottom 和横向 16px 内边距 */ }
.task-card-undo-notice { /* 同样浮起；is-error 保持警示色 */ }
.task-card-undo-button { pointer-events: auto; }
.undo-toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 120; max-width: min(560px, calc(100vw - 32px)); margin: 0; box-shadow: ...; pointer-events: none; }
.undo-toast button { pointer-events: auto; }
```

- [ ] **Step 6: 运行单元测试，确认绿**

Run: `npx vitest run tests/inline-undo-pins.test.tsx tests/history-view.test.tsx`
Expected: PASS。

- [ ] **Step 7: 运行 e2e，确认绿，并截图留证**

Run: `WORKBENCH_E2E_PORT=3299 npm run e2e -- e2e/floating-undo-notices.spec.ts`
Expected: PASS，3 条全绿。截图（卡片悬浮条、卡片撤销结果提示、窗口底部提示、历史失败提示）存到 `.superpowers/mockups/`：`undo-float-card-strip.png`、`undo-float-card-notice.png`、`undo-float-workspace-toast.png`、`undo-float-history-toast.png`；逐张目检。

- [ ] **Step 8: 全量验证**

Run: `npm run check`
Expected: 退出 0（typecheck + 全部单测 + build）。
Run: `WORKBENCH_E2E_PORT=3299 npm run e2e`
Expected: 全部通过；跑完 3299/3290 端口已释放、无残留浏览器和服务器进程；最后 `npm run build` 恢复 `dist/web`。
