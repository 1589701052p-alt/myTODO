# 任务悬浮卡片 redesign — design (approved 2026-12-03)

**Status:** approved by user via interactive mockup + "先这样吧，实现完我再看".
**Mockup (source of truth for look/feel):** `.superpowers/mockups/task-card.html` (served at `http://127.0.0.1:3210/task-card.html`).
**Scope:** pure presentation / view-model. NO domain, command, schema, or data changes. Graph stays READ-ONLY this round (no drag). Gantt/History untouched.

## Intent / why

The task inspector became a narrow right-hand dock: a wall of text, six jargon quick-action buttons (添加证据/设置等待/…), relations re-listed as text despite the graph, and selection that could never be toggled off. The user wants the task itself to be the hero, everything else folded, few plain-language actions, inline editing, a complete lifecycle, and clean state toggles — "世界上最好用的个人任务工作台".

## Approaches considered

- Widen the existing dock + collapse sections — rejected: still squeezes the workspace and keeps the "side panel" feel the user dislikes.
- Tabbed card (概览/进展/活动) — rejected: adds chrome + an extra click layer, opposite of 简洁.
- **Floating overlay card + accordion with inline editing — CHOSEN** (user): overlays the workspace so graph+list keep full width; rest is concise; engaging a section reveals AND edits in place.

## Decisions (binding)

1. **Floating card.** ~380–420px wide overlay card anchored over the workspace (right side), shadow + radius; graph + concise list keep full width underneath. Opens on row/node click. Closes on ✕, Esc, click-away, AND re-clicking the same graph node (selection toggle-off). Re-click node / Esc / click-away also clears graph highlight.
2. **Hero (task is hero).** Status pill (colored dot + plain label) → title → description (inline click-to-edit) → derived next-action + due. Description editable in place; title/due via full editor.
3. **Status = 4 real availability states only:** 可推进(ready) / 等待中(waiting) / 阻塞(blocked) / 已结束(inactive).
   - 阻塞 = an unfinished finish-to-start **task** predecessor (hard gate, visible graph edge). 等待 = `waitingFor` **person** (soft, follow-up date, no graph edge). Blocked takes precedence when both.
   - **未来** is a time hint on the date line (plannedStart in future), NOT a status. **Missing next-action** is an optional field hint, NOT a status. **Remove 需要澄清 entirely.**
4. **Next-action is derived, not forced.** Parent/goal task → next = first unfinished child step (auto, shown as "下一步：<step>（自动取自步骤）", links to step). Leaf task → optional manual one-liner; when empty show a quiet gray "可选补一句" hint, NO warning, NO nag, NO status change.
5. **Accordion sections, collapsed at rest with summary badges; expand = see + edit in place:**
   - 进展与验收: recent progress + completion criteria + inline 记进展 composer (note textarea + optional link + 提交进展).
   - 等待与阻塞: waiting fact + inline editor (person + next follow-up + 保存等待 / 解除等待).
   - 步骤（目标）: ordered child steps with ↑↓ reorder (task.move), only for goals.
   - 修改历史: read-only audit list.
6. **Actions: ONE contextual primary + ⋯.** Primary = the next obvious lifecycle step by state (推进阶段 / 完成 / 重开 / 恢复 / 开始). ⋯ = { 管理关系, 打开完整编辑器 } + a state-gated 生命周期 group { 完成任务, 归档, 废弃任务, 恢复任务, 永久删除 } showing ONLY actions legal for the current lifecycle, honoring command gating: done cannot archive/discard directly (reopen first); archived/discarded use 恢复 (not 重开); discarded cannot complete (restore first). 永久删除 = danger,二次确认.
7. **Relations not listed as text.** Card shows one hint line "关系见左侧图 · 上游 N · 下游 N". Create/remove dependency lives in ⋯ → 管理关系 panel (graph is read-only this round, so management needs a home).
8. **Jargon scrub (whole app):** 证据 → 进展 / 进展记录; 添加证据 → 记进展; 设置等待 → plain 标记等待/设置等待; delete 需要澄清; delete forced-next-action nag.
9. **Keep capabilities:** focus★ + compare on concise list rows; WIP limit; 120-task virtualization; keyboard (j/k/x/Enter/1-3//); axe (44px targets, contrast ≥4.5:1, warn text #b45309); audit/intervention facts; stage progression + blocked confirm; completion override; step reorder; gantt/history.

## Constraints

- Design tokens unchanged (--bg #f7f8fa, --surface #fff, --border #e6e9f0, --text #1f2937, --text-2 #6b7280, --text-3 #9ca3af, --accent #4f46e5, --ok #22c55e, --warn #f59e0b, --alert #ef4444, --muted #d1d5db, --radius 12px).
- Data isolation: tests only data/workbench.e2e.db (guarded) / workbench.acceptance.db; never workbench.db. System Chrome.
- Gates: npm run check (tsc+unit+build) AND npm run e2e green. Commit trailer Co-Authored-By: Claude Code <noreply@anthropic.com>.

## Left to builder

- Exact floating-card positioning/animation and mobile fallback (full-screen sheet at ≤800px, matching current inspector mobile behavior).
- Test migration: old inspector DOM/labels pinned across unit+e2e must migrate to the card (not delete coverage); keep capability assertions.
- Derived-next view-model helper (parent→first unfinished child; leaf→manual) in view-models, consumed by card + concise row.