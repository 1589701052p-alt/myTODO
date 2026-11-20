# Developer workbench UX acceptance — Task 12

Date: 2026-11-20  
Base: `a72bd3e`  
Scope: executable acceptance for Spec §§9–10, with real built-app/API/CommandService/SQLite evidence.

**Status:** all Task 12 executable checks passed. The redesign is **not declared complete**: independent final UX review and whole-branch code review remain mandatory.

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

Artifact roots used below:

- `R = .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-full-e2e-final-results`
- `S = .superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/task-12-scale-final-results`
- Logs and decoded measurements are in `.superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/`.

## Spec §9 executable evidence matrix

| # | Executable tests and actual result | Screenshots / measurements |
|---|---|---|
| **1 — Scale** | `e2e/scale.spec.ts`: 15/15 passed. Exact **120 tasks / 200 dependencies / 600 progress entries**; 120 logical Execution rows, **12 fully visible 42px rows**, 48 mounted rows, root/body width 1440; Gantt 17+17 mounted rows, 0px alignment delta. Five committed input → expected mutation → double RAF → post-frame-task measurements: **36, 38, 21, 40, 21ms; worst 40ms < 100ms**. A separate 0→0 case correctly reported no timing. | `S/scale-bounds-Execution-DOM-*/scale-execution-1440x900.png`; `S/scale-uses-one-aligned-bou-*/scale-gantt-1440x900.png`; decoded `task-12-execution-desktop-scale.json`, `task-12-gantt-desktop-scale.json`, `task-12-real-chrome-filter-timings.json`; bounded disclosures under `R/scale-keeps-the-large-Gant-*/`. |
| **2 — Truthful progress** | `e2e/workbench-flow.spec.ts` main real-SQLite journey: MR !901 ready, !902 waiting with 2026-11-21 follow-up, !903 blocked by confirmed predecessor. Parent reads `0/3 done; 1 ready, 1 waiting, 1 blocked`. Strict UTC evidence `2026-11-19T09:30:00.000Z` agrees in Execution, parent Inspector, task Inspector after reload, visible History, and the persisted changeset. Blank-time evidence is rejected without a new progress row. | `R/workbench-flow-real-SQLite-a0365--the-built-app-and-real-API/01-real-execution-ready-waiting-blocked-1440x900.png`, `02-real-parent-rollup-inspector-1440x900.png`, `06-real-inspector-strict-evidence-1440x900.png`, `14-real-history-restored-inspector-1440x900.png`. |
| **3 — Keyboard loop** | Real keyboard test: `/`, `j/k`, Enter, section edit, double Ctrl+S with exactly one real write, human progress, three-item comparison, number-key views, Escape and exact origin focus, deep-link reload/back. Existing `comparison-keyboard.spec.ts` adds full modal/focus/scroll coverage. All passed without pointer input on the asserted journey. | `R/workbench-flow-real-SQLite-5ed15-d-back-restoration-truthful/15-real-keyboard-comparison-1440x900.png`; `R/comparison-keyboard-comple-*/keyboard-execution-focus-1440x900.png`. |
| **4 — Context** | Real three-MR comparison plus Execution/Board/Map/Gantt preserves search, selection, compare IDs and view in URL; refresh and back restore the scene. `comparison-keyboard.spec.ts` also proves per-view scroll, Gantt zoom, Inspector origin, comparison exit focus, back/forward and nested mobile scroll locks. | Real comparison above; `R/comparison-keyboard-comple-*/comparison-desktop-1440x900.png`, `scene-restoration-gantt-1440x900.png`; `R/comparison-keyboard-preser-*/cross-view-history-board-1440x900.png`. |
| **5 — Stage truth** | Real parent remains `implement` while MR !903 is the sole leaf in `acceptance`; no parent leaf card, no duplicate/misassigned child, and one parent rollup. `board-layout.spec.ts` independently checks 18 unique leaves and acceptance-only child placement on desktop/mobile. | `R/workbench-flow-real-SQLite-a0365--the-built-app-and-real-API/03-real-board-parent-implement-child-acceptance-1440x900.png`; retained board fixtures under `R/board-layout-keeps-truthfu-*/`. |
| **6 — Responsive** | `accessibility.spec.ts`, `visual-regression.spec.ts`, and real workflow cover **390×844, 768×1024, 1440×900** across all views. Root/body do not exceed the viewport; mobile Inspector is modal; mobile return focus/scroll is covered by Inspector and scale suites. | Real `08`–`13` screenshots in the main real-flow directory; `R/visual-regression-read-onl-d58e1-*/visual-*-mobile-390x844.png`, `R/visual-regression-read-onl-05b73-*/visual-*-tablet-768x1024.png`, desktop visual directory. |
| **7 — Reliable states** | Distinct Chinese loading, empty, no-results, initial-load-error, stale-data, offline, save-failure, no-change, duplicate-save and dirty-cancel feedback passed. The failing save is attempted once despite two clicks; interception is removed before one real recovery write. Stale/offline reads also recover unrouted. | Real `16-real-stale-data`, `17-real-offline`, `18-real-save-failure-draft`, `19-real-save-recovery`, `20-real-no-change`, `21-real-dirty-cancel-kept`; visual `state-loading-desktop`, `state-empty-mobile`, `state-no-results-mobile`, `state-load-error-desktop`. |
| **8 — Chinese consistency** | Real workflow asserts no `Waiting for`, `Predecessor`, or raw task IDs in place of titles. Responsive checks repeat the English-copy rejection across all views. Titles, dependencies, AI suggestions, evidence rules and technical explanations remain available. | Real Execution/Inspector/Comparison screenshots above; all `R/visual-regression-read-onl-*` populated screenshots. |
| **9 — Accessibility** | Every axe assertion in the full suite passed with **0 serious/critical** findings. Coverage includes contrast checks, visible focus, ≥44px mobile targets, actual CDP 200% page scale and operation, reduced motion, keyboard and screen-reader-equivalent timeline/modal paths. | `R/accessibility-uses-actual-*/execution-page-scale-200.png`, `R/accessibility-suppresses-*/reduced-motion-board-1440x900.png`, `R/accessibility-contains-*/mobile-inspector-modal-390x844.png`; axe JSON attachments in final JSON report. |
| **10 — Real browser** | Built app + real HTTP API + CommandService + guarded `data/workbench.e2e.db`: UI creation, real-command hierarchy/dependencies/external refs, opening-baseline edit, development/build/self-review/review/rework/merge/verify/acceptance, strict evidence, waiting, confirmed-predecessor completion/unblock, required criteria/checklist, owner completion, actual changeset undo. Keyboard stage menu is the drag alternative. Deep links, refresh/back, failure/recovery and zero unexpected console/page errors passed. Repeatability: **10/10 across two runs**. | Main real-flow `00`–`14`, keyboard `15`, state `16`–`21`; final evidence attachment `real-sqlite-final-evidence` in the JSON report. |

## Isolation proof

- `e2e/start-server.ts` completes guarded reset **before** dynamically importing `src/server/index.ts` and accepting requests.
- Both server and worker use explicit `WORKBENCH_E2E=1` and the absolute project-local `data/workbench.e2e.db` path. One worker is enforced.
- Resolve/realpath guards refuse the default DB, arbitrary/outside paths, aliases, missing/ambiguous opt-in, and incomplete/unknown schemas. Safety tests leave refusal canaries unchanged.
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

## Visual review and remaining concerns

All 43 initial Task 12 screenshots and 8 reframed screenshots were inspected for density, tick overlap, long titles, mobile navigation, modal framing, and state clarity. Final screenshots use the paths above. Node's SQLite experimental warning and jsdom's known `scrollTo` warning remain in logs; neither is an uncaught Chrome error. Expected HTTP resource errors occur only in explicitly asserted failure scenarios. Final independent UX and whole-branch code reviews are still pending.
