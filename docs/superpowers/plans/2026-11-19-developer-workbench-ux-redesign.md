# Developer Workbench UX Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the functionally correct workbench into a dense, keyboard-friendly, responsive developer execution environment that preserves task context and passes real-browser, scale, accessibility, and independent UX quality gates.

**Architecture:** Preserve the approved domain, commands, SQLite store, security, undo, workflows, and synchronization service. Introduce a URL-backed workspace context for selection/filter/compare state and versioned local preferences for focus/saved filters, then rebuild the execution queue, inspector, board, map, and Gantt around the same snapshot and command path. Verify with unit/integration tests plus system-Chromium Playwright, axe, performance fixtures, and visual review.

**Tech Stack:** Node.js 24, TypeScript, React, Vite, Fastify, Vitest, Testing Library, Playwright (`@playwright/test`), `@axe-core/playwright`, `@tanstack/react-virtual`, `lucide-react`, system Chrome/Chromium without browser downloads.

**Spec:** `docs/superpowers/specs/2026-11-19-developer-workbench-ux-redesign-design.md`

## Global Constraints

- Preserve `CommandService`, operation contracts, SQLite, Host/Origin protection, permissions, workflows, undo/history, and `useWorkbench.submitCommand`; no second task state or write path.
- Focus set is versioned-localStorage view preference, not task data, audit, undo, AI state, or cross-device sync. URL does not embed the full focus ID set.
- Saved filters support built-in presets plus save-current, rename, update, delete, and browser-restart persistence. Applying/editing/deleting saved filters follows Spec §12 exactly.
- Default view is the high-density execution workspace, not task map. All five views remain reachable on mobile.
- Parent tasks show rollups only; every leaf task/MR belongs to its own `stageId`. No recursive full child cards or fake percentages.
- Common actions must work directly from queue/inspector: progress, evidence, checklist/criteria, waiting, dependency jump, focus, and owner completion.
- URL preserves view, search/filter, selected task, comparison set, and inspector state. View-specific scroll positions are preserved. Refresh/back must restore the work scene.
- Desktop uses right inspector; mobile uses full-screen details and restores list scroll/focus on return. Dirty edits require confirmation; opening-baseline dirty diffs remain intact.
- All status/reason/error copy is Chinese. Internal IDs never replace task titles. Technical calculation details move to help text.
- No natural-language AI, MCP, external verification jobs, team/cloud, automatic scheduling, permanent deletion, or nonfunctional “coming soon” controls.
- Quality targets: 120 tasks/200 dependencies/600 progress entries; ≥12 scannable rows at 1440×900; local search/filter result target <100ms; axe serious/critical 0; touch targets ≥44px; body contrast ≥4.5:1; 200% zoom usable.
- Browser verification uses installed system Chrome/Chromium. Do not download browsers or install global packages. Save desktop/mobile screenshots and fail on uncaught browser errors.
- No completion claim without all 10 spec acceptance checks, full tests/typecheck/build/E2E, and independent UX/code reviews free of Critical/Important findings.
- User explicitly authorized task/fix commits in this plan. Do not push, reset, rebase, change branches, or create worktrees.

## Review Focus

- **Parent and child have different stages and evidence freshness:** rollups must remain truthful without duplicate/misplaced cards; pinned by Tasks 4 and 7 tests.
- **Refresh/back occurs with edited saved filters, comparison, and focus present:** URL and local preferences must restore without cross-contamination; pinned by Tasks 2, 3, and 10 tests.
- **Polling/conflict happens while quick actions or sectional edits are open:** stale targets and concurrent fields must not overwrite newer work; pinned by Task 6 tests.
- **Large fixture and dense viewport:** 120/200/600 data must stay scannable and responsive without blank layout or runaway rendering; pinned by Task 11 tests.
- **Keyboard-only/mobile/offline use:** action completion, focus restoration, navigation reachability, and old-data errors must remain explicit; pinned by Task 12 tests.

---

### Task 1: Browser Quality Harness and Chinese Domain Copy

**Files:**
- Modify: `package.json`, `package-lock.json`, `.gitignore`, `src/shared/availability.ts`, `src/server/index.ts`
- Create: `playwright.config.ts`, `e2e/fixtures.ts`, `e2e/smoke.spec.ts`, `tests/availability.test.ts`

**Interfaces:**
- Produces: system-Chromium Playwright config, `e2e/fixtures.ts` server/database helpers, and Chinese availability reasons consumed by all views.

- [ ] **Step 1: Add failing Chinese-copy and browser-smoke tests**

Add availability cases asserting reasons contain `等待` and `前置任务` and never `Waiting for`, `Predecessor`, or `is not complete`. Add a Playwright smoke test that opens `/`, expects `个人任务工作台`, and records zero uncaught page errors.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/availability.test.ts` and `npx playwright test e2e/smoke.spec.ts`.

Expected: Chinese reasons fail; Playwright is not configured.

- [ ] **Step 3: Implement localization and the real-browser harness**

Localize every availability reason at the shared source, preserving structured behavior and tests. Install only local dev/runtime dependencies for Playwright, axe, virtualization, and icons. Configure one worker, an isolated gitignored database, `npm start` webServer on 3210, `channel: 'chrome'`, screenshots/videos on failure, and teardown that leaves port 3210 free.

- [ ] **Step 4: Verify GREEN**

Run focused unit tests and `npx playwright test e2e/smoke.spec.ts`; expect all pass with system Chrome and no uncaught errors.

- [ ] **Step 5: Commit**

`git add package.json package-lock.json .gitignore playwright.config.ts e2e src/shared/availability.ts src/server/index.ts tests/availability.test.ts && git commit -m "test: add browser quality harness and Chinese status copy"`

### Task 2: URL Workspace State and Local Preferences

**Files:**
- Create: `src/web/workspace/types.ts`, `src/web/workspace/url-state.ts`, `src/web/workspace/preferences.ts`, `src/web/workspace/filter-tasks.ts`, `src/web/workspace/built-in-filters.ts`
- Test: `tests/workspace-state.test.ts`, `tests/workspace-preferences.test.ts`, `tests/filter-tasks.test.ts`

**Interfaces:**
- Produces: `WorkspaceViewState`, `FilterState`, `SavedFilter`, `WorkspacePreferences`, `parseWorkspaceUrl`, `serializeWorkspaceUrl`, `loadPreferences`, `savePreferences`, `applyTaskFilter`, and built-in filters.

- [ ] **Step 1: Write failing round-trip and preference tests**

Cover view/search/filter/selectedTask/compareSet/inspector/activeAction URL round-trips, unknown-value recovery, 2–4 comparison limit, focus-set browser restart persistence, and saved-filter create/rename/update/delete semantics from Spec §12. `activeAction` is exactly `progress | evidence | waiting | details | null`, so Task 5 row actions can open the corresponding Task 6 inspector section directly. Filter tests cover title, MR/external ref, next action, waiting person, goal, deadline, evidence age, and missing next action.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/workspace-state.test.ts tests/workspace-preferences.test.ts tests/filter-tasks.test.ts`; expect missing modules.

- [ ] **Step 3: Implement pure state and persistence contracts**

Use versioned localStorage with malformed-data recovery and no task/audit fields in preferences. Keep focus IDs out of URLs. Applying a saved filter updates current URL only; current edits never auto-update the saved entry; deleting an applied entry preserves current conditions as `未保存筛选`.

- [ ] **Step 4: Verify GREEN**

Run the three focused files; expect all round-trip, CRUD, and search/filter cases pass.

- [ ] **Step 5: Commit**

`git add src/web/workspace tests/workspace-state.test.ts tests/workspace-preferences.test.ts tests/filter-tasks.test.ts && git commit -m "feat: add persistent workbench workspace state"`

### Task 3: Responsive Workspace Shell and State Feedback

**Files:**
- Create: `src/web/workspace/WorkspaceContext.tsx`, `src/web/components/AppHeader.tsx`, `src/web/components/WorkspaceNav.tsx`, `src/web/components/FilterBar.tsx`, `src/web/components/SavedFiltersMenu.tsx`, `src/web/components/StatusMessage.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/workspace-shell.test.tsx`

**Interfaces:**
- Consumes: Task 2 pure contracts and existing `useWorkbench`.
- Produces: `WorkspaceProvider`, `useWorkspace`, responsive shell, shared selection/filter/saved-filter actions for all views.

- [ ] **Step 1: Write failing shell integration tests**

Assert execution is the default view; URL edits update provider state; navigation retains selection/compare; saved-filter operations use Task 2 contracts; mobile exposes all five views and moves secondary actions into an overflow menu. Distinguish loading, empty workspace, filter-no-results, stale-data refresh failure, offline, and save failure.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/workspace-shell.test.tsx`; expect missing provider/components.

- [ ] **Step 3: Implement provider and responsive shell**

Keep task snapshot in `useWorkbench` and UI state in `WorkspaceProvider`. Synchronize URL without update loops, preserve per-view scroll positions, and use explicit Chinese status views rather than placeholders. Mobile prioritizes current work and primary actions; no hidden fifth navigation item.

- [ ] **Step 4: Verify GREEN**

Run shell plus existing App tests, typecheck, and build; expect all pass.

- [ ] **Step 5: Commit**

`git add src/web/App.tsx src/web/styles.css src/web/workspace/WorkspaceContext.tsx src/web/components tests/workspace-shell.test.tsx && git commit -m "feat: add responsive workspace shell and state feedback"`

### Task 4: Truthful Rollup and Display View Models

**Files:**
- Create: `src/shared/progress-summary.ts`, `src/web/view-models/task-display.ts`
- Test: `tests/progress-summary.test.ts`, `tests/task-display.test.ts`

**Interfaces:**
- Produces: `summarizeTaskProgress(snapshot, taskId)`, `formatEvidenceAge`, `formatTaskStage`, and consistent Chinese display helpers for inspector/board/map/agenda/Gantt.

- [ ] **Step 1: Write failing rollup tests**

Use three MRs in ready/waiting/blocked states and different stages. Assert stage counts, blockers, waiting, latest evidence/source/time, required criteria satisfied/required, next actionable descendant, and parent stage never inferred from children. Include empty criteria, stale evidence, missing descendants, and conflicting evidence.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/progress-summary.test.ts tests/task-display.test.ts`; expect missing modules.

- [ ] **Step 3: Implement pure deterministic summaries**

`ProgressSummary` contains `total`, `done`, `stageCounts`, `ready`, `waiting`, `blocked`, `latestEvidence`, `criteriaSatisfied`, `criteriaRequired`, and `nextActionTaskId`. Do not emit percentages. Display helpers use titles rather than internal IDs and shared Chinese terminology.

- [ ] **Step 4: Verify GREEN**

Run both view-model files and availability tests; expect all pass.

- [ ] **Step 5: Commit**

`git add src/shared/progress-summary.ts src/web/view-models tests/progress-summary.test.ts tests/task-display.test.ts && git commit -m "feat: add truthful task progress summaries"`

### Task 5: High-Density Default Execution Workspace

**Files:**
- Rewrite: `src/web/views/AgendaView.tsx`
- Create: `src/web/components/TaskRow.tsx`, `src/web/components/FocusToggle.tsx`, `src/web/components/CompareTray.tsx`, `src/web/components/QuickActionButton.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/agenda-execution.test.tsx`

**Interfaces:**
- Consumes: workspace state, Task 4 summaries, existing `buildAgenda`, and command path.
- Produces: dense execution rows, focus/WIP sections, quick-action entry points, and 2–4 task comparison selection.

- [ ] **Step 1: Write failing execution workflow tests**

Assert ≥12 rows can render in the 1440×900 content viewport, ready/waiting/blocked/intervention grouping is clear, focus survives preference reload, WIP warning does not hide work, quick actions open the correct task/action, and `x` builds a 2–4 item comparison set. Include blank-nextAction clarification and dependency-jump selection.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/agenda-execution.test.tsx`; expect old static agenda behavior to fail.

- [ ] **Step 3: Implement the execution workspace**

Use compact rows rather than cards, with title/goal/stage/action/blocker/evidence/due columns and direct focus/progress/evidence/checklist/waiting/completion entries. Preserve all buildAgenda eligibility semantics and use Chinese reasons only. No full task forms inside rows.

- [ ] **Step 4: Verify GREEN and density**

Run execution tests and a real browser density screenshot at 1440×900; expect all tests pass and ≥12 scannable rows without long blank regions.

- [ ] **Step 5: Commit**

`git add src/web/views/AgendaView.tsx src/web/components src/web/App.tsx src/web/styles.css tests/agenda-execution.test.tsx && git commit -m "feat: add dense actionable execution workspace"`

### Task 6: Task Inspector, Quick Actions, and Sectional Editing

**Files:**
- Create: `src/web/components/inspector/TaskInspector.tsx`, `InspectorOverview.tsx`, `InspectorProgress.tsx`, `InspectorRelations.tsx`, `InspectorActivity.tsx`, `QuickActions.tsx`, `SectionEditor.tsx`, `inspector-operations.ts`
- Modify: `src/web/App.tsx`, `src/web/components/TaskEditor.tsx`, `src/web/styles.css`
- Test: `tests/task-inspector.test.tsx`, `tests/inspector-operations.test.ts`

**Interfaces:**
- Consumes: selection, Task 4 summaries, existing progress/criteria/checklist/complete commands, and immutable opening baseline.
- Produces: desktop right/mobile full-screen inspector and direct action dialogs/forms.

- [ ] **Step 1: Write failing inspector and concurrency tests**

Cover overview/evidence/criteria/checklist/relations/activity display; progress and evidence submission; waiting and follow-up; checklist/criteria toggles; owner completion; dependency navigation; Ctrl/Cmd+S, Esc, dirty-cancel confirmation, no-change feedback, and duplicate-submit prevention. Polling while untouched stage target changes must use the new stage; deliberate choices stay. Concurrent fields outside the edit remain unemitted.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/task-inspector.test.tsx tests/inspector-operations.test.ts`; expect missing inspector.

- [ ] **Step 3: Implement inspector and pure operation builders**

Split reading, actions, relations, activity, and sectional editing. Reuse/extract the existing opening-baseline diff logic into `inspector-operations.ts`; never bypass command validation or AI restrictions. Desktop preserves list context; mobile full-screen return restores scroll/focus.

- [ ] **Step 4: Verify GREEN**

Run inspector, old editor, progress, and App tests, then typecheck/build; expect all pass.

- [ ] **Step 5: Commit**

`git add src/web/App.tsx src/web/components src/web/styles.css tests/task-inspector.test.tsx tests/inspector-operations.test.ts && git commit -m "feat: add actionable task inspector and sectional editing"`

### Task 7: Correct Stage Board and Compact Parent Rollups

**Files:**
- Rewrite: `src/web/views/BoardView.tsx`
- Create: `src/web/components/BoardCard.tsx`, `src/web/components/BoardColumn.tsx`, `src/web/components/ParentRollup.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/board-stage-layout.test.tsx`

**Interfaces:**
- Consumes: Task 4 summaries, workspace selection, existing drag/select command semantics.
- Produces: stage-correct leaf cards and compact parent summaries.

- [ ] **Step 1: Write failing stage-semantic tests**

Set parent to `implement` and child to `acceptance`; assert child appears only in acceptance and parent shows a rollup, not a full nested card. Test 100+ sibling density, empty-column hide/show, long titles, WIP counts, child drag/select, inactive controls, and evidence/blocker status.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/board-stage-layout.test.tsx`; expect current parent-column nesting to fail.

- [ ] **Step 3: Implement stage-correct board layout**

Place each leaf by its own stage, use compact parent rollups without duplication, and preserve validated `task.stage.change` paths. Empty columns collapse by preference; long titles and cards remain bounded and scannable.

- [ ] **Step 4: Verify GREEN and visual semantics**

Run board tests and capture parent/child-different-stage screenshots; expect no duplicate/misclassified card.

- [ ] **Step 5: Commit**

`git add src/web/views/BoardView.tsx src/web/components src/web/styles.css tests/board-stage-layout.test.tsx && git commit -m "fix: align board cards with true task stages"`

### Task 8: Collapsible Goal Map with Dependency Navigation

**Files:**
- Rewrite: `src/web/views/TaskMapView.tsx`
- Create: `src/web/components/GoalTreeNode.tsx`, `src/web/components/GoalSummary.tsx`
- Modify: `src/web/styles.css`
- Test: `tests/task-map-workspace.test.tsx`

**Interfaces:**
- Consumes: `getTaskMap`, Task 4 summaries, search/filter/selection from workspace.
- Produces: collapsible goal tree with summary and selected-path expansion.

- [ ] **Step 1: Write failing map interaction tests**

Assert default expansion is current goal + selected path only, collapsed nodes show Task 4 summaries, search locates MR/external refs, dependency click selects/opens that task, and changing views preserves expansion and selection.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/task-map-workspace.test.tsx`; expect old fully expanded map to fail.

- [ ] **Step 3: Implement map workspace behavior**

Keep hierarchy/dependency semantics from `getTaskMap`; add controlled expansion, goal summaries, dependency jump, and accessible expand/collapse buttons. Do not render duplicate nodes for dependencies.

- [ ] **Step 4: Verify GREEN**

Run map and workspace tests, then capture collapsed/expanded screenshots; expect usable hierarchy without full-tree scrolling.

- [ ] **Step 5: Commit**

`git add src/web/views/TaskMapView.tsx src/web/components src/web/styles.css tests/task-map-workspace.test.tsx && git commit -m "feat: add collapsible goal map and dependency navigation"`

### Task 9: Interactive Integrated Gantt Timeline

**Files:**
- Rewrite: `src/web/views/GanttView.tsx`
- Create: `src/web/components/GanttTimeline.tsx`, `src/web/components/GanttTaskList.tsx`, `src/web/view-models/gantt-layout.ts`
- Modify: `src/web/styles.css`
- Test: `tests/gantt-layout.test.ts`, `tests/gantt-workspace.test.tsx`

**Interfaces:**
- Consumes: existing `buildGantt`, workspace selection, and conflict/dependency navigation.
- Produces: `computeGanttLayout(rows, zoom)`, integrated list/timeline, day/week/month zoom, and interactive conflict/task selection.

- [ ] **Step 1: Write failing layout and interaction tests**

Assert no duplicate card list, tick labels never overlap at day/week/month, task column/header remain fixed, bars are keyboard focusable, Enter opens the same inspector, dependency/conflict links select the correct task, and missing dates remain unscheduled without invented bars.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/gantt-layout.test.ts tests/gantt-workspace.test.tsx`; expect current duplicate/overlapping static view to fail.

- [ ] **Step 3: Implement the integrated timeline**

Use pure layout calculations with zoom-dependent tick spacing, a fixed task column, synchronized scrolling, and bounded view height. Keep `buildGantt` date math unchanged. Provide textual dependency alternatives and keyboard access to every SVG-equivalent action.

- [ ] **Step 4: Verify GREEN and visual readability**

Run Gantt tests and capture day/week/month screenshots; expect no overlapping ticks or duplicated task list.

- [ ] **Step 5: Commit**

`git add src/web/views/GanttView.tsx src/web/components src/web/view-models/gantt-layout.ts src/web/styles.css tests/gantt-layout.test.ts tests/gantt-workspace.test.tsx && git commit -m "feat: add interactive integrated Gantt timeline"`

### Task 10: Comparison, Keyboard Flow, and Scene Restoration

**Files:**
- Create: `src/web/components/ComparisonView.tsx`, `src/web/workspace/keyboard.ts`, `src/web/workspace/scroll-memory.ts`
- Modify: `src/web/App.tsx`, `src/web/workspace/WorkspaceContext.tsx`, `src/web/styles.css`
- Test: `tests/comparison-keyboard.test.tsx`, `tests/scene-restoration.test.tsx`

**Interfaces:**
- Consumes: Task 2 URL state, workspace selection/compare, all rebuilt views.
- Produces: aligned 2–4 task comparison and complete keyboard/scene restoration behavior.

- [ ] **Step 1: Write failing comparison and scene tests**

Compare three MRs with aligned stage/action/blocker/evidence/criteria/due/remaining/external-ref columns and highlighted differences. Using only keyboard, test `/`, `j/k`, Enter, `x`, view shortcuts, Ctrl/Cmd+S, and Esc while ignoring single-key shortcuts inside inputs. Switch all views, reload URL, navigate back, and assert selection/filter/compare/inspector/scroll restoration.

- [ ] **Step 2: Verify RED**

Run `npm test -- tests/comparison-keyboard.test.tsx tests/scene-restoration.test.tsx`; expect missing comparison/scene behavior.

- [ ] **Step 3: Implement comparison and deterministic focus/scene handling**

Keep comparison read-only except safe focus operations; no cross-workflow bulk stage changes. Preserve per-view scroll and restore focus to the originating row on close. Avoid URL/render effects loops and input shortcut interference.

- [ ] **Step 4: Verify GREEN**

Run comparison, keyboard, workspace, and inspector tests; expect complete keyboard flow without pointer input.

- [ ] **Step 5: Commit**

`git add src/web/App.tsx src/web/components/ComparisonView.tsx src/web/workspace src/web/styles.css tests/comparison-keyboard.test.tsx tests/scene-restoration.test.tsx && git commit -m "feat: add task comparison and keyboard scene restoration"`

### Task 11: Scale, Virtualization, and Accessibility Hardening

**Files:**
- Create: `src/web/components/VirtualTaskList.tsx`, `e2e/scale.spec.ts`, `e2e/accessibility.spec.ts`, `e2e/seed-scale.ts`
- Modify: `src/web/views/AgendaView.tsx`, `src/web/components/GanttTaskList.tsx`, `src/web/styles.css`
- Test: `tests/performance-selectors.test.ts`, `tests/responsive-accessibility.test.tsx`

**Interfaces:**
- Consumes: all views and system-Chromium harness.
- Produces: virtualized task/Gantt rows and measured 120/200/600 behavior.

- [ ] **Step 1: Write failing scale/accessibility checks**

Seed exactly 120 tasks, 200 confirmed/suggested dependencies, and 600 progress entries. Assert ≥12 rows at 1440×900, local filter result <100ms, no full-list DOM for offscreen rows, 390×844/768×1024/1440×900 layouts, 200% zoom, ≥44px touch targets, reduced motion, and axe serious/critical 0.

- [ ] **Step 2: Verify RED against unvirtualized views**

Run `npx playwright test e2e/scale.spec.ts e2e/accessibility.spec.ts`; expect density/DOM-count or accessibility failures.

- [ ] **Step 3: Implement bounded rendering and accessibility fixes**

Use `@tanstack/react-virtual` for long lists while retaining keyboard navigation and selection. Fix semantic labels, contrast, touch targets, zoom behavior, and reduced-motion styles without changing domain data.

- [ ] **Step 4: Verify measured GREEN**

Run scale/accessibility suites and record actual filter timings, DOM counts, axe results, and viewport screenshots. Expect all targets pass.

- [ ] **Step 5: Commit**

`git add src/web e2e tests/performance-selectors.test.ts tests/responsive-accessibility.test.tsx && git commit -m "perf: support large workbenches accessibly"`

### Task 12: Full Browser Acceptance and Product Documentation

**Files:**
- Create: `e2e/workbench-flow.spec.ts`, `e2e/visual-regression.spec.ts`, `e2e/README.md`
- Modify: `README.md`, `package.json`
- Create: `docs/superpowers/reports/2026-11-19-ux-acceptance.md`

**Interfaces:**
- Consumes: every rebuilt workflow and quality harness.
- Produces: executable evidence for all 10 spec acceptance checks and documented browser commands.

- [ ] **Step 1: Add complete desktop/mobile browser scenarios**

Cover create → edit → progress evidence → waiting → dependency unblock → owner completion → undo, deep links, refresh/back scene restoration, network failure with stale data, keyboard-only operation, comparison, parent/child stage semantics, and uncaught console errors. Capture desktop/mobile map, board, agenda, Gantt, inspector, comparison, and state variants.

- [ ] **Step 2: Run the full acceptance suite and fix only demonstrated integration gaps**

Run `npm run check` and all Playwright suites. Record failures by spec acceptance check; fix the smallest root cause and rerun until every check has evidence.

- [ ] **Step 3: Verify production and documentation**

Require full unit/typecheck/build/E2E success, no uncaught browser errors, and independent screenshot review for density, tick overlap, long titles, mobile navigation, empty/loading/error states. Update README with browser commands and known platform requirements. Write the acceptance report with each of the 10 checks mapped to test files/screenshots/results.

- [ ] **Step 4: Commit**

`git add e2e README.md package.json docs/superpowers/reports/2026-11-19-ux-acceptance.md && git commit -m "test: prove complete workbench browser experience"`

## Final Review Gate

After Task 12, dispatch one independent UX reviewer with actual screenshots and one independent whole-diff code reviewer. Any Critical/Important issue triggers a scoped fix and re-review; do not declare the redesign complete on the basis of test counts or earlier domain approval. If a spec acceptance check is unmet, continue work rather than reclassifying it as optional polish.
