# Browser acceptance

The Playwright suite tests the **built application** served by the real Fastify server on `127.0.0.1:3210`. It uses installed **system Chrome** (`channel: 'chrome'`) and one worker. Node.js 24+ is required.

Normal browser runs do not download browsers or support binaries. If Playwright's FFmpeg/support files are not already provisioned, run `npm run e2e:setup` once; that command provisions only FFmpeg/support files and never installs a browser. System Chrome must be installed separately. `npm run e2e:check` performs the same support-only provisioning in a fresh temporary directory and verifies startup plus retained failure video.

## Commands

```sh
npm run e2e                                                    # every browser spec
npm run e2e:real                                               # real SQLite workflows only
npm run e2e:real -- --repeat-each=2                            # repeatability/isolation proof
npm run e2e:visual                                             # curated read-only visuals and states
npm run e2e -- e2e/scale.spec.ts e2e/accessibility.spec.ts     # scale/responsive/a11y acceptance
npm run check                                                  # typecheck + all unit tests + build
npm run e2e:check                                              # support registry, smoke and video probe
```

Use `--output <directory>` to choose a different artifact root. Do not add `--workers=2`: the stateful acceptance suite intentionally uses one worker and one isolated server/database.

`WORKBENCH_E2E_PORT` moves the Playwright base URL and the harness's web-server port together; it defaults to `3210` (plain `npm run e2e` is unchanged). Set it when 3210 is legitimately occupied — e.g. by the user's own portable instance — so the suite runs on another port without attaching to that server:

```sh
WORKBENCH_E2E_PORT=3299 npm run e2e
```

## Real SQLite boundary

`playwright.config.ts` starts `e2e/start-server.ts` with:

- `WORKBENCH_E2E=1` (explicit test-server opt-in);
- `WORKBENCH_DB_PATH=<absolute project path>/data/workbench.e2e.db`;
- the normal production build and `src/server/index.ts`, real HTTP API, `CommandService`, and SQLiteStore.

**`data/workbench.e2e.db` is disposable test state. `data/workbench.db` is user state and is never read, seeded, reset, copied, or deleted by this harness.** There is no production reset/seed endpoint and no generic reset script.

The test-only `e2e/reset-database.ts` guard requires the explicit opt-in and exact dedicated filename. Before opening SQLite it resolves the project and candidate, checks realpaths when present, rejects aliases, the default database, arbitrary paths, missing configuration, paths outside the project, and every candidate whose actual `nlink` is greater than one; this blocks hardlink aliases that realpath cannot distinguish. SQLite metadata must then contain exactly the five known user tables (`meta`, `tasks`, `dependencies`, `progress_entries`, `changesets`) with the real store's column names, types, nullability, and primary keys validated through `PRAGMA table_info`. Additional/partial user tables and incompatible shapes are refused; internal `sqlite_%` tables are not treated as user schema. An absent/uninitialized file is left for the real server to migrate.

Reset happens before the server dynamically imports the production entry and accepts requests, and before every scenario in `workbench-flow.spec.ts`, `generic-task-workflow.spec.ts`, and `task-lifecycle.spec.ts`. A transaction deletes only `changesets`, `progress_entries`, `dependencies`, and `tasks`, then sets `meta.workspace_revision` to `0`; schema version and other metadata remain. The connection is closed. Workflow mutations never use this SQL helper. `tests/e2e-database-reset.test.ts` proves refusals with unchanged canary files and verifies actual reset/reseed behavior on the dedicated database. The canaries include a genuinely external sibling directory, a valid real-schema hardlinked user file with tasks/dependency/progress/history/revision 7, and valid-SQLite partial, extra-table, and incompatible-column schemas. Both complete rows/schema and exact file bytes must remain unchanged on refusal; every canary connection is closed.

## Fixture versus workflow evidence

- `scale.spec.ts`, layout/accessibility/comparison suites, `board-dependency-graph.spec.ts`, `guided-create-accessibility.spec.ts`, and `visual-regression.spec.ts` use explicitly read-only snapshot/history fixtures for scale, geometry, graph interaction, modal accessibility, responsive layout, comparison presentation, loading, empty, no-results, and initial-load-error states. They do not claim SQLite persistence.
- `workbench-flow.spec.ts`, `generic-task-workflow.spec.ts`, and `task-lifecycle.spec.ts` create and change real data through the built UI and/or real HTTP command API. Their successful journeys do **not** route `/api/snapshot`, `/api/commands`, or `/api/changesets`.
- The lifecycle journey creates a goal, two children and an outside related task through the built UI, exercises discard with a reason/default hiding/filter restoration, archive/restore, completion/reopen, and both zero-write exits from the two-step delete dialog. The exact confirmation deletes the root tree but keeps the outside task; history retains its delete reason and before-record snapshots, JSON/Markdown exports exclude the deleted titles, and `撤销此变更` restores the tree, sequence/related dependencies and progress through the real API. It asserts an empty `pageerror` list and saves key screenshots with `testInfo.outputPath`.
- The generic journey creates and undoes an atomic guided batch, runs a camping task through decomposition, sequence/manual dependencies, non-blocking related links, external waiting, real progress, step completion, explicit parent acceptance, workspace graph tracing, and filter-safe creation, and separately verifies sequential/parallel continuation as direct persisted sibling steps. A further real overflow fixture creates tasks through the command API, wheel-scrolls the workspace window, then uses public-UI creation to prove the created concise row is focused and remains fully visible after the deferred restoration frames. It then changes the window offset again and proves ordinary Gantt→Back restores that newer offset without replaying creation reveal, even while the notice remains visible.
- The main journey identifies separate confirmed !902→!903 and AI-suggested !901→!903 dependency IDs. It proves !903 initially has only the confirmed blocking ID/title, completes !902 while !901 remains active, then proves fresh domain availability is ready with no blocking IDs and the UI names neither predecessor as a blocker before completing and later undoing !901.
- The keyboard-only three-MR context journey uses a truthful 900×420 viewport and real long schedules to create overflow. It preserves `selected=keyboard-mr-1`, search `MR !91`, three compare IDs, each converged view, real nonzero window offsets, and Gantt internal offsets through Workspace/Gantt/History, refresh, and Back. Offsets come only from keyboard scrolling and measured DOM state, never assigned fake positions; exact measurements are attached as `real-three-view-context-evidence`.
- Only the named stale-read, offline, duplicate/save-failure, and initial-load-error scenarios inject failures. Real recovery happens only after `unroute`; the save recovery writes once to the real database. Expected HTTP resource errors are checked separately from uncaught `pageerror` and unexpected console errors.

## Artifacts and review

Routine screenshots and JSON measurements use `testInfo.outputPath`, normally under `test-results/<test-name>/`. Playwright's HTML report is under `playwright-report/` when enabled. Targeted evidence in the implementation workspace is under `.superpowers/sdd/2026-11-19-developer-workbench-ux-redesign/`.

The real suite captures populated desktop/mobile Workspace, Gantt, History, Inspector, Comparison, history restoration, stale/offline/save-failure/no-change/dirty-cancel states. Read-only visuals add tablet views and loading/empty/no-results/initial-load-error variants. Existing scale evidence covers exact 120/200/600, bounded virtualized Gantt disclosure, long titles, real CDP 200% scale, reduced motion, touch targets, and axe scans. Screenshot existence alone is not acceptance: geometry, actions, API persistence, and console cleanliness are asserted, and every new screenshot must be visually reviewed.

The executable ten-check matrix and final command results are recorded in [`../docs/superpowers/reports/2026-11-19-ux-acceptance.md`](../docs/superpowers/reports/2026-11-19-ux-acceptance.md).
