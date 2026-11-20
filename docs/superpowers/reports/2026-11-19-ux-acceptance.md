# Developer workbench UX acceptance — Task 12

Date: 2026-11-20  
Base: `a72bd3e`  
Fix Round 1 base: `dcc5a81`
Scope: executable acceptance for Spec §§9–10, with real built-app/API/CommandService/SQLite evidence.

**Status:** all Task 12 executable checks and Fix Round 1 regressions passed. The redesign is **not declared complete**: independent final UX review and whole-branch code review remain mandatory.

## Commands and definitive results

| Command | Result | Evidence |
|---|---:|---|
| `npm test -- tests/e2e-database-reset.test.ts` | 5/5 tests, 1 file, 0.435s | `task-12-green-reset.log` |
| `npm run e2e:real -- --repeat-each=2 --output .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-real-repeat-final-results` | 10/10 tests, 23.7s | `task-12-real-repeat-final.log` |
| `npm run --silent e2e -- --output .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-full-e2e-final-results --reporter=json` | **82/82 passed, 0 skipped/failed/flaky, 79.659s** | `task-12-full-e2e-final-stdout.log`, `.last-run.json` |
| `npm run e2e -- e2e/visual-regression.spec.ts` | 6/6 tests, 7.8s | `task-12-visual-attempt2.log` |
| `npm run e2e -- e2e/scale.spec.ts --reporter=json` | 15/15 tests, 17.488s | `task-12-scale-final-stdout.log` |
| `npm run check` | typecheck passed; **40 files / 422 tests passed**, 18.72s; production build passed | `task-12-check-final-3.log` |
| `npm run e2e:check` | fresh support registry + smoke **5/5** + expected failed video probe; final PASS | `controller-task-12-e2e-check.log` |

All browser runs used installed system Chrome (`channel: 'chrome'`) and the built app. Implementation runs performed no downloads. The controller's later `npm run e2e:check` intentionally downloaded only FFmpeg/Winldd support packages into a temporary project-local directory, installed no browser, verified the support registry/smoke/failure video, and removed the temporary directory. This support-only check does not replace the complete `npm run e2e` run above.

### Fix Round 1 definitive results

| Command | Result | Evidence |
|---|---:|---|
| `npm test -- tests/e2e-database-reset.test.ts` | **9/9 passed**, 0.719s | `task-12-fix-r1-green-reset.log` |
| `npm run e2e:real` | **5/5 passed**, 22.1s | `task-12-fix-r1-focused.log` |
| `npm run e2e:real -- --repeat-each=2` | **10/10 passed**, 42.2s | `task-12-fix-r1-real-repeat.log` |
| `$env:PLAYWRIGHT_JSON_OUTPUT_NAME=…; npm run --silent e2e -- --reporter=json` | **82/82 passed, 0 skipped/failed/flaky, 88.124s** | `task-12-fix-r1-full-e2e-report.json`, final-results `.last-run.json` |
| `npm run check` | typecheck + **40 files/426 tests** + build; tests 18.69s | `task-12-fix-r1-check.log` |

The first redirected JSON probe was invalid because Windows PowerShell changed its encoding; it is not counted as evidence. The repeated full run used Playwright's direct `PLAYWRIGHT_JSON_OUTPUT_NAME` report and passed all 82 tests. RED logs and final artifact paths are recorded in `task-12-report.md`.

Artifact roots used below:

- `R = .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-full-e2e-final-results`
- `S = .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-scale-final-results`
- `F = .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-fix-r1-full-e2e-final-results`
- Logs and decoded measurements are in `.superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/`.

## Spec §9 executable evidence matrix

| # | Executable tests and actual result | Screenshots / measurements |
|---|---|---|
| **1 — Scale** | `e2e/scale.spec.ts`: 15/15 passed. Exact **120 tasks / 200 dependencies / 600 progress entries**; 120 logical Execution rows, **12 fully visible 42px rows**, 48 mounted rows, root/body width 1440; Gantt 17+17 mounted rows, 0px alignment delta. Five committed input → expected mutation → double RAF → post-frame-task measurements: **36, 38, 21, 40, 21ms; worst 40ms < 100ms**. A separate 0→0 case correctly reported no timing. | `S/scale-bounds-Execution-DOM-*/scale-execution-1440x900.png`; `S/scale-uses-one-aligned-bou-*/scale-gantt-1440x900.png`; decoded `task-12-execution-desktop-scale.json`, `task-12-gantt-desktop-scale.json`, `task-12-real-chrome-filter-timings.json`; bounded disclosures under `R/scale-keeps-the-large-Gant-*/`. |
| **2 — Truthful progress** | `e2e/workbench-flow.spec.ts` main real-SQLite journey: MR !901 ready, !902 waiting with 2026-11-21 follow-up, !903 blocked only by the confirmed !902 dependency ID/title and not the AI-suggested !901 dependency. Parent reads `0/3 done; 1 ready, 1 waiting, 1 blocked`. Completing !902 first leaves !901 active while fresh API/domain availability and visible UI prove !903 ready with zero blocking IDs/titles; only then is !901 completed and later undone. Strict UTC evidence `2026-11-19T09:30:00.000Z` agrees in Execution, parent Inspector, task Inspector after reload, visible History, and the persisted changeset. Blank-time evidence is rejected without a new progress row. | `F/workbench-flow-real-SQLite-a0365--the-built-app-and-real-API/01-real-execution-ready-waiting-blocked-1440x900.png`, `06b-real-confirmed-unblock-ai-active-1440x900.png`, `02-real-parent-rollup-inspector-1440x900.png`, `06-real-inspector-strict-evidence-1440x900.png`, `14-real-history-restored-inspector-1440x900.png`; decoded `task-12-fix-r1-real-sqlite-final-evidence.json`. |
| **3 — Keyboard loop** | Real keyboard test: `/`, `j/k`, Enter, section edit, double Ctrl+S with exactly one real write, human progress, three-item comparison, number-key views, Escape and exact origin focus, deep-link reload/back. Exactly two browser commands (one edit + one progress) occur across the journey. Existing `comparison-keyboard.spec.ts` adds full modal/focus/scroll coverage. All passed without pointer input on the asserted journey. | `F/workbench-flow-real-SQLite-5ed15-d-back-restoration-truthful/15-real-keyboard-comparison-1440x900.png`; `R/comparison-keyboard-comple-*/keyboard-execution-focus-1440x900.png`. |
| **4 — Context** | Real three-MR, keyboard-only Execution/Board/Map/Gantt journey preserves `selected=keyboard-mr-1`, search `MR !91`, all three compare IDs and view. A truthful 900×420 viewport plus real long schedules creates overflow; keyboard-stabilized nonzero values restore exactly: Execution window **541**, Board window **1089** + development-stage left **235** (and build-column top **21**), Map window **961**, Gantt window **811** + planning left **40**. Refresh restores Gantt **811/40**; Back restores Execution **541**, selected/search/compare/view included. No offset is assigned by test code. Separately, routed `comparison-keyboard.spec.ts` proves its own fixture scroll/zoom/focus/history behavior and is not counted as real-DB evidence. | `F/workbench-flow-real-SQLite-5ed15-d-back-restoration-truthful/15b-real-{execution,board,map,gantt}-context-restored-900x420.png`, `15c-real-gantt-context-refreshed-900x420.png`, `15d-real-execution-context-back-900x420.png`; decoded `task-12-fix-r1-real-four-view-context-evidence.json`; routed screenshots under `R/comparison-keyboard-*`. |
| **5 — Stage truth** | Real parent remains `implement` while MR !903 is the sole leaf in `acceptance`; no parent leaf card, no duplicate/misassigned child, and one parent rollup. `board-layout.spec.ts` independently checks 18 unique leaves and acceptance-only child placement on desktop/mobile. | `R/workbench-flow-real-SQLite-a0365--the-built-app-and-real-API/03-real-board-parent-implement-child-acceptance-1440x900.png`; retained board fixtures under `R/board-layout-keeps-truthfu-*/`. |
| **6 — Responsive** | `accessibility.spec.ts`, `visual-regression.spec.ts`, and real workflow cover **390×844, 768×1024, 1440×900** across all views. Root/body do not exceed the viewport; mobile Inspector is modal; mobile return focus/scroll is covered by Inspector and scale suites. | Real `08`–`13` screenshots in the main real-flow directory; `R/visual-regression-read-onl-d58e1-*/visual-*-mobile-390x844.png`, `R/visual-regression-read-onl-05b73-*/visual-*-tablet-768x1024.png`, desktop visual directory. |
| **7 — Reliable states** | Distinct Chinese loading, empty, no-results, initial-load-error, stale-data, offline, save-failure, no-change, duplicate-save and dirty-cancel feedback passed. The failing save is attempted once despite two clicks; interception is removed before one real recovery write. Stale/offline reads also recover unrouted. | Real `16-real-stale-data`, `17-real-offline`, `18-real-save-failure-draft`, `19-real-save-recovery`, `20-real-no-change`, `21-real-dirty-cancel-kept`; visual `state-loading-desktop`, `state-empty-mobile`, `state-no-results-mobile`, `state-load-error-desktop`. |
| **8 — Chinese consistency** | Real workflow asserts no `Waiting for`, `Predecessor`, or raw task IDs in place of titles. Responsive checks repeat the English-copy rejection across all views. Titles, dependencies, AI suggestions, evidence rules and technical explanations remain available. | Real Execution/Inspector/Comparison screenshots above; all `R/visual-regression-read-onl-*` populated screenshots. |
| **9 — Accessibility** | Every axe assertion in the full suite passed with **0 serious/critical** findings. Coverage includes contrast checks, visible focus, ≥44px mobile targets, actual CDP 200% page scale and operation, reduced motion, keyboard and screen-reader-equivalent timeline/modal paths. | `R/accessibility-uses-actual-*/execution-page-scale-200.png`, `R/accessibility-suppresses-*/reduced-motion-board-1440x900.png`, `R/accessibility-contains-*/mobile-inspector-modal-390x844.png`; axe JSON attachments in final JSON report. |
| **10 — Real browser** | Built app + real HTTP API + CommandService + guarded `data/workbench.e2e.db`: UI creation, real-command hierarchy/dependencies/external refs, opening-baseline edit, development/build/self-review/review/rework/merge/verify/acceptance, strict evidence, waiting, confirmed !902 completion/unblock while AI-suggested !901 stays active, required criteria/checklist, owner completion, actual !901 changeset undo. Keyboard stage menu is the drag alternative. Deep links, four-view selection/scroll, refresh/back, failure/recovery and zero unexpected console/page errors passed. Fix Round 1 repeatability: **10/10 across two runs**. | `F` main real-flow `00`–`14` plus `06b`, keyboard `15` and `15b`–`15d`, state `16`–`21`; decoded final evidence attachments. |

## Isolation proof

- `e2e/start-server.ts` completes guarded reset **before** dynamically importing `src/server/index.ts` and accepting requests.
- Both server and worker use explicit `WORKBENCH_E2E=1` and the absolute project-local `data/workbench.e2e.db` path. One worker is enforced.
- Resolve/realpath and actual-metadata guards refuse the default DB, arbitrary/genuinely external paths, symlink/junction aliases, every `nlink > 1` hardlink candidate before SQLite opens, missing/ambiguous opt-in, partial/extra user tables, and incompatible exact column shapes. SQLite `PRAGMA table_info` enforces the five-table real store schema while `sqlite_%` internal tables are ignored. All refusal canaries retain identical bytes, tables, rows, history and revision.
- Transactional cleanup deletes only `changesets`, `progress_entries`, `dependencies`, and `tasks`, then resets `workspace_revision` to 0. The same dedicated file accepts fresh real commands afterward. Uninitialized files are left for the real server migration.
- `data/workbench.db` was never accessed by the test harness. No production reset endpoint, generic reset script, user-DB snapshot, or download was added.
- Main success APIs are unrouted. Only named failure scenarios intercept requests, and recovery occurs after `unroute`.

## Failure resolution record

1. **RED:** reset module missing → added test-only guard/transaction helper → 5/5 safety/reset tests GREEN.
2. **RED:** browser reset refused missing server opt-in → guarded E2E startup/worker environment wired before import → real workflows run.
3. Fixture/assertion REDs exposed future-date grouping, collapsed-map summaries, accessible selector choice, reviewed quick-action success notices, async checkbox timing, keyboard startup/focus assumptions, and unscheduled visual data. Tests were corrected without changing reviewed domain semantics.
4. **Production integration RED:** Chrome requested missing `/favicon.ico`, producing one unexpected console 404. Added the smallest inline favicon declaration in `index.html`; the full real journey then had zero unexpected console/page errors.
5. Screenshot review reframed the waiting disclosure, strict-evidence/no-change notices, and viewport-only mobile/desktop modals; all revised screenshots were reread.
6. Supplemental JSON capture initially bypassed npm's `.bin` PATH and later hit PowerShell encoding. Those probes were not counted as product evidence. The corrected npm launcher produced valid final reports: 15/15 scale and 82/82 full suite.
7. **Fix Round 1 CRITICAL RED:** the unmodified realpath guard accepted a valid hardlinked user-schema canary and emptied tasks/dependencies/progress/changesets while changing revision 7→0 and file bytes. Added the pre-open `nlink > 1` refusal; the same canary remains byte-for-byte and row-for-row unchanged. Partial input was already refused; the old guard also cleaned extra-table and incompatible-column canaries, both now unchanged after exact SQLite-metadata validation.
8. **Dependency evidence RED:** the old !901-before-!902 ordering made the new independence assertion fail with expected `active`, received `done`. Completing confirmed !902 first now proves !901 `active`, !902 `done`, !903 `ready` with no blockers before !901 completion/undo.
9. **Four-view evidence RED:** the stronger unscrolled Execution assertion failed at `window.scrollY = 0`. Real keyboard overflow scrolling, per-view stabilization and exact restored measurements now cover all four views, Map, Board/Gantt internal scrollers, refresh and Back; all previously accepted workflow assertions remain.
10. Fix Round 1's first JSON redirection was discarded as an encoding-invalid supplemental probe. Playwright wrote the repeated full-suite JSON directly; **82/82** passed with zero unexpected results.

## Visual review and remaining concerns

All 43 initial Task 12 screenshots and 8 reframed screenshots were inspected for density, tick overlap, long titles, mobile navigation, modal framing, and state clarity. Fix Round 1 additionally inspected the final confirmed-unblock capture and all six four-view context captures under `F` (Execution, Board, Map, Gantt, refreshed Gantt, Back Execution); their scrolled content is real and matches the attached measurements. Final screenshots use the paths above. Node's SQLite experimental warning and jsdom's known `scrollTo` warning remain in logs; neither is an uncaught Chrome error. Expected HTTP resource errors occur only in explicitly asserted failure scenarios. Final independent UX and whole-branch code reviews are still pending.
