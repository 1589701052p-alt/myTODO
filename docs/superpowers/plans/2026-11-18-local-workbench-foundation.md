# Local AI-Native Workbench Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a usable local, single-user programmer workbench with hierarchical tasks, truthful development stages, dependencies, four synchronized views, open exports, and a unified human/AI command service with audit and conflict-safe undo.

**Architecture:** A React/Vite browser UI and Fastify local server share TypeScript domain contracts. Every UI write becomes an atomic command envelope handled by `CommandService`; the same service accepts human and AI actors, while the browser transport always authenticates as the local owner. SQLite stores normalized JSON entities and append-only changesets, and all views are pure projections of one snapshot.

**Tech Stack:** Node.js 24.14.1, TypeScript, React, Vite, Fastify, Zod, `node:sqlite` (`DatabaseSync`), Vitest, React Testing Library, `@dnd-kit/core`.

**Spec:** `docs/superpowers/specs/2026-11-18-ai-native-personal-task-board-design.md`

## Global Constraints

- Personal, local-first Web app; no team accounts, cloud sync, mobile app, or desktop packaging in this plan.
- One human owner; multiple AI actors are represented in the domain service even though natural-language AI and MCP are later plans.
- Human UI and future AI adapters must call the same `CommandService.execute(actor, envelope)`; no UI-only business rules or AI database writes.
- The browser API always supplies `HUMAN_ACTOR`; clients cannot choose an actor or escalate themselves to owner.
- AI external stage advance requires both an AI/hybrid progress mode and `allowAiStageAdvance=true`; AI can never execute final completion.
- `acceptance` is the owner-review gate; AI may enter it only when all required criteria are satisfied. Only the authenticated local owner (`actor.id='local-owner'`) can move `acceptance -> done`, with an override reason when required criteria are unsatisfied.
- “开发完成” and “编译通过” are intermediate stages, never task completion.
- Board, task map, execution list, and Gantt read the same snapshot; no view-owned task state.
- Gantt uses explicit `YYYY-MM-DD` planned dates. It never calculates dates from estimates or fabricates missing schedule data.
- Every mutation is one atomic changeset with actor, reason, before/after entity data, and workspace revision.
- Undo never silently overwrites a later change to the same entity; unrelated entity changes do not block undo.
- Progress mode defaults to `human-report`; external verification is never started by this foundation.
- Default AI stage-advance permission is `false`; only the local owner may change `progressMode` or `allowAiStageAdvance`, and AI suggestions cannot become confirmed dependencies or verified facts silently.
- JSON/Markdown exports contain stable task IDs and schema version `1`; credentials and local database paths are never exported.
- Use Chinese UI labels and actionable error messages; keep stable command/type names in English.
- Node.js version floor is 24. Use built-in SQLite rather than a native third-party database module.
- The current directory is not a Git repository. Do not initialize Git or run any Git mutation without explicit user request; task completion is evidenced by the listed test and build results.

## Plan Boundary

This plan implements the approved design's foundation and construction-order step 1, while establishing the actor and permission contracts needed by step 2. It includes manual progress reports and externally supplied evidence records, but not background verification jobs.

Later plans will separately implement:

1. Built-in natural-language AI, MCP exposure, AI diagnosis, AI-oriented split/merge/duplicate/checklist-promotion commands, and permission configuration UI.
2. User-enabled asynchronous MR/CI verification connectors after the first hosting platform is chosen.
3. Permanent deletion, saved view configuration, desktop packaging, and additional refinement not needed for the first usable foundation.

## Review Focus

- **AI or human says “开发完成”:** the task may reach `build` or `self-review`, but must remain incomplete; pinned by Task 4's `development report is not completion` test.
- **A dependency is suggested by AI, archived, self-referential, or cyclic:** only confirmed, unfinished predecessors block, and invalid graphs are rejected; pinned by Task 5's dependency tests.
- **Undo follows unrelated and conflicting edits:** unrelated edits survive, while same-entity edits produce `UndoConflict` without data loss; pinned by Task 6 tests.
- **Dates are missing, impossible, or inconsistent with dependencies:** tasks appear as unscheduled/conflicting and no dates are invented; pinned by Task 13 tests.
- **Two agents submit the same workspace revision or one batch fails midway:** one writer wins and failed batches persist nothing; pinned by Tasks 2, 3, and 7 tests.

---

### Task 1: Project Contracts and Workflow Templates

**Files:**
- Create: `package.json`, `package-lock.json`, `tsconfig.json`, `index.html`, `vite.config.ts`, `vitest.config.ts`, `.gitignore`
- Create: `src/shared/model.ts`, `src/shared/workflows.ts`, `src/shared/commands.ts`
- Test: `tests/workflows.test.ts`, `tests/factories.ts`, `tests/setup.ts`

**Interfaces:**
- Produces: `Task`, `Dependency`, `ProgressEntry`, `WorkspaceSnapshot`, `ChangeSet`, `EntityChange`, `Actor`, `HUMAN_ACTOR`, `Operation`, `CommandEnvelope`, `CommandResult`.
- Produces: `WORKFLOWS`, `getWorkflow(id)`, `getStageRank(workflowId, stageId)`, and `makeTask(overrides)` for tests.

- [ ] **Step 1: Scaffold the single-package TypeScript app**

Initialize npm with ES modules. Install `react react-dom fastify @fastify/static zod @dnd-kit/core` and development dependencies `typescript tsx vite @vitejs/plugin-react vitest jsdom @testing-library/react @testing-library/user-event @testing-library/jest-dom @types/node @types/react @types/react-dom concurrently`.

Scripts: `dev` runs Fastify on `127.0.0.1:3210` and Vite on `5173` concurrently; `test` is `vitest run`; `typecheck` is `tsc --noEmit`; `build` is `vite build`; `start` is `tsx src/server/index.ts`; `check` runs typecheck, tests, and build. Vite outputs `dist/web` and proxies `/api` to port `3210`. Vitest defaults to the Node environment; `.tsx` tests opt into `jsdom` with a file-level environment directive and `tests/setup.ts` installs Testing Library matchers.

- [ ] **Step 2: Write failing workflow contract tests**

Assert development stages are exactly `clarify, implement, build, self-review, review, rework, merge, verify, acceptance`; simple stages are `work, acceptance`. Assert review allows rework and only acceptance has `requiresOwnerCompletion=true`.

Run: `npm test -- tests/workflows.test.ts`

Expected: FAIL because `src/shared/workflows.ts` does not exist.

- [ ] **Step 3: Implement shared contracts and templates**

Use these exact shared contracts; implementation bodies remain the builder's responsibility:

```ts
type WorkflowId = 'development' | 'simple'
type Lifecycle = 'inbox' | 'active' | 'done' | 'archived'
type ProgressMode = 'human-report' | 'ai-verify' | 'hybrid'
type Priority = 'low' | 'normal' | 'high' | 'urgent'
type ProgressKind = 'human-report' | 'ai-note' | 'external-evidence'
type Actor = { type: 'human' | 'ai'; id: string; sessionId?: string }
const HUMAN_ACTOR: Actor = { type: 'human', id: 'local-owner' }

interface CompletionCriterion {
  id: string; text: string; required: boolean
  satisfied: boolean; source?: ProgressKind; satisfiedAt?: string
}
interface ChecklistItem { id: string; text: string; done: boolean }
interface WaitingRecord {
  person: string; since: string; nextFollowUp: string | null; note: string
}
interface ExternalRef {
  kind: 'repository' | 'merge-request' | 'ci' | 'other'
  label: string; url?: string; externalId?: string
}
interface Task {
  id: string; parentId: string | null; originTaskId: string | null; order: number
  title: string; description: string; outcome: string; nextAction: string
  templateId: WorkflowId; stageId: string; lifecycle: Lifecycle
  criteria: CompletionCriterion[]; checklist: ChecklistItem[]; priority: Priority
  plannedStart: string | null; plannedEnd: string | null
  hardDue: string | null; softDue: string | null
  estimateMinutes: number | null; remainingMinutes: number | null
  progressMode: ProgressMode; allowAiStageAdvance: boolean
  waitingFor: WaitingRecord | null; blockedPeople: string[]; externalRefs: ExternalRef[]
  revision: number; createdAt: string; updatedAt: string
}
interface Dependency {
  id: string; predecessorId: string; successorId: string
  kind: 'finish-to-start'; source: 'human-report' | 'ai-suggested'; revision: number
}
interface ProgressEntry {
  id: string; taskId: string; kind: ProgressKind; summary: string
  observedStageId: string | null; externalRef: ExternalRef | null
  observedAt: string; createdAt: string; conflict: boolean; revision: number
}
interface WorkspaceSnapshot {
  revision: number; tasks: Task[]; dependencies: Dependency[]
  progressEntries: ProgressEntry[]
}

type EditableTaskKey =
  | 'title' | 'description' | 'outcome' | 'nextAction' | 'priority'
  | 'plannedStart' | 'plannedEnd' | 'hardDue' | 'softDue'
  | 'estimateMinutes' | 'remainingMinutes' | 'progressMode'
  | 'allowAiStageAdvance' | 'waitingFor' | 'blockedPeople' | 'externalRefs'
type TaskPatch = Partial<Pick<Task, EditableTaskKey>>
type TaskCreateInput = TaskPatch & {
  id?: string; title: string; templateId?: WorkflowId
  parentId?: string | null; originTaskId?: string | null
}
type Operation =
  | { type: 'task.create'; input: TaskCreateInput }
  | { type: 'task.update'; taskId: string; patch: TaskPatch }
  | { type: 'task.move'; taskId: string; parentId: string | null; order: number }
  | { type: 'task.archive'; taskId: string }
  | { type: 'task.stage.change'; taskId: string; stageId: string
      source: ProgressKind; summary: string }
  | { type: 'task.complete'; taskId: string; overrideReason?: string }
  | { type: 'criterion.upsert'; taskId: string
      criterion: { id?: string; text: string; required: boolean } }
  | { type: 'criterion.remove'; taskId: string; criterionId: string }
  | { type: 'criterion.mark'; taskId: string; criterionId: string
      satisfied: boolean; source: ProgressKind }
  | { type: 'checklist.upsert'; taskId: string
      item: { id?: string; text: string; done: boolean } }
  | { type: 'checklist.remove'; taskId: string; itemId: string }
  | { type: 'dependency.add'; predecessorId: string; successorId: string
      source: 'human-report' | 'ai-suggested' }
  | { type: 'dependency.remove'; dependencyId: string }
  | { type: 'progress.add'; taskId: string; moveToStage?: boolean
      entry: { kind: ProgressKind; summary: string; observedStageId?: string
        externalRef?: ExternalRef; observedAt?: string } }
  | { type: 'changeset.undo'; changeSetId: string }

interface CommandEnvelope {
  expectedRevision: number; reason?: string; operations: Operation[]
}
interface CommandResult {
  revision: number; changeSetId: string; changedTaskIds: string[]
}
interface EntityChange {
  entityType: 'task' | 'dependency' | 'progress-entry'; entityId: string
  before: Task | Dependency | ProgressEntry | null
  after: Task | Dependency | ProgressEntry | null
}
interface ChangeSet {
  id: string; workspaceRevision: number; actor: Actor; reason?: string
  operations: Operation[]; changes: EntityChange[]; createdAt: string; undoOf?: string
}
```

Default new tasks to `active`, `simple/work`, `normal`, `human-report`, and `allowAiStageAdvance=false`; other strings default empty, nullable fields default `null`, arrays default empty, and order defaults to the next sibling index. `task.stage.change` is a shorthand that also records a progress entry.

- [ ] **Step 4: Verify contracts**

Run: `npm test -- tests/workflows.test.ts && npm run typecheck`

Expected: PASS; development `acceptance` is a stage, while `done` exists only in lifecycle.

### Task 2: Transactional SQLite Store

**Files:**
- Create: `src/server/store.ts`, `src/server/sqlite-store.ts`
- Test: `tests/sqlite-store.test.ts`

**Interfaces:**
- Consumes: snapshot, changeset, and entity types from Task 1.
- Produces: `Store.read()`, `Store.listChangeSets()`, `Store.getChangeSet(id)`, `Store.commit(expectedRevision, changeSet)`, `SQLiteStore`, and `RevisionConflict`.

- [ ] **Step 1: Write failing persistence and concurrency tests**

Using `new SQLiteStore(':memory:')`, prove entity commits can be read back, changesets remain append-only, and two commits with the same expected revision cause the second to throw `RevisionConflict`. Assert the rejected commit changes neither tasks nor revision.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/sqlite-store.test.ts`

Expected: FAIL because the store is not implemented.

- [ ] **Step 3: Implement `Store` and `SQLiteStore`**

Implement this exact store surface:

```ts
interface Store {
  read(): WorkspaceSnapshot
  listChangeSets(): ChangeSet[]
  getChangeSet(id: string): ChangeSet | undefined
  commit(expectedRevision: number, changeSet: ChangeSet): void
}
```

Use tables `meta`, `tasks`, `dependencies`, `progress_entries`, and `changesets`; entity rows contain `id` plus JSON, and meta stores schema version `1` and workspace revision. `commit` uses `BEGIN IMMEDIATE`, rechecks the revision, upserts/removes only `EntityChange` rows, appends the changeset, sets revision to `changeSet.workspaceRevision`, and commits or rolls back as one transaction.

Default file storage is `data/workbench.db`; tests use in-memory storage. Never put the database path in snapshots or exports.

- [ ] **Step 4: Verify store behavior**

Run: `npm test -- tests/sqlite-store.test.ts`

Expected: PASS, including no partial state after `RevisionConflict`.

### Task 3: Atomic Task Editing Commands

**Files:**
- Modify: `src/shared/commands.ts`
- Create: `src/server/command-service.ts`
- Test: `tests/command-service.test.ts`, `tests/harness.ts`

**Interfaces:**
- Consumes: `Store` from Task 2 and all contracts from Task 1.
- Produces: `CommandService.execute(actor: Actor, envelope: CommandEnvelope): CommandResult` and `ValidationError`.

- [ ] **Step 1: Write failing task and hierarchy tests**

Cover create with defaults; update outcome/dates/estimates/next action; checklist and criterion editing; parent ordering; origin links; archive; invalid actual dates; `plannedStart > plannedEnd`; self-parenting; and parent cycles. Include a two-operation batch where the second operation is invalid and assert the first task was not persisted.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/command-service.test.ts`

Expected: FAIL because `CommandService` is not implemented.

- [ ] **Step 3: Implement validated atomic commands**

Use Zod schemas for envelopes and operation payloads. `task.update` cannot directly alter stage, lifecycle, parent, revision, criteria satisfaction, or timestamps. Inject ID and clock functions for deterministic tests. Clone the current snapshot, apply all operations, collect entity-level before/after changes, and call one `Store.commit` with `expectedRevision`.

Task moving rejects cycles; date fields require real ISO calendar dates; all changed entities receive the new workspace revision so stale undo checks cannot be bypassed.

- [ ] **Step 4: Verify commands and atomicity**

Run: `npm test -- tests/command-service.test.ts && npm test -- tests/sqlite-store.test.ts`

Expected: PASS, including rollback of the invalid batch.

### Task 4: Truthful Progress and Owner Completion

**Files:**
- Modify: `src/server/command-service.ts`, `src/shared/commands.ts`, `src/shared/workflows.ts`
- Test: `tests/progress-commands.test.ts`

**Interfaces:**
- Consumes: `CommandService` from Task 3.
- Produces: progress/evidence recording, stage transition policy, `PermissionDenied`, and owner-only completion behavior.

- [ ] **Step 1: Write failing progress and permission tests**

Add tests named and asserted as follows:

- `development report is not completion`: reporting “开发及编译完成” with target `self-review` leaves lifecycle `active` and later review/merge/verify stages intact.
- `AI external advance requires separate permission`: an AI actor with verified evidence is rejected under defaults, then succeeds only with `progressMode='ai-verify'` or `hybrid` and `allowAiStageAdvance=true`; an AI attempt to set either permission field through create or update throws `PermissionDenied` and persists nothing.
- `AI transcription of owner report is not autonomous verification`: an AI actor may record an explicit owner report without enabling external advance.
- `regressing or conflicting evidence needs owner`: backward/conflicting external evidence creates a conflict entry and does not change stage.
- `AI cannot complete`: completion throws `PermissionDenied` for every AI actor, even with all criteria satisfied; AI stage advance to `acceptance` is also rejected while any required criterion is unsatisfied.
- `owner accepts or overrides`: human completion requires `acceptance` and all required criteria, unless a non-empty `overrideReason` is recorded.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/progress-commands.test.ts`

Expected: FAIL on missing progress policy and owner completion.

- [ ] **Step 3: Implement progress provenance and transition rules**

`progress.add` records `human-report`, `ai-note`, or `external-evidence`, optional observed stage, source reference, observed/created timestamps, and conflict state. Human-directed AI transcription is distinguished from autonomous external evidence. AI external forward moves require both permission settings; only owner create/update commands may set `progressMode` or `allowAiStageAdvance`. AI may enter `acceptance` only when all required criteria are satisfied. Backward or conflicting observations never auto-move a task. An AI `ai-note` is informational and cannot autonomously move a stage or satisfy a criterion; AI `criterion.mark` is limited to explicit `human-report` transcription in this foundation.

`task.complete` requires `actor.type === 'human' && actor.id === HUMAN_ACTOR.id`, creates an owner provenance entry, and sets lifecycle `done`. The owner may enter `acceptance` before all criteria are satisfied, but final completion then requires `overrideReason`. Stage dragging by the human uses the same stage command and cannot bypass owner acceptance.

- [ ] **Step 4: Verify truthful progress**

Run: `npm test -- tests/progress-commands.test.ts && npm test -- tests/command-service.test.ts`

Expected: PASS; no path lets an AI actor set lifecycle `done`.

### Task 5: Dependencies, Availability, and Task Map Projection

**Files:**
- Modify: `src/server/command-service.ts`
- Create: `src/shared/availability.ts`, `src/shared/task-map.ts`
- Test: `tests/dependencies.test.ts`, `tests/task-map.test.ts`

**Interfaces:**
- Consumes: command service and snapshot contracts.
- Produces: `getAvailability(snapshot, taskId): AvailabilityInfo`, `getTaskMap(snapshot): TaskMapNode[]`, and confirmed/suggested dependency behavior.

- [ ] **Step 1: Write failing dependency and map tests**

Assert self-dependencies, duplicates, and cycles are rejected atomically. A confirmed unfinished predecessor blocks its successor; an AI-suggested predecessor is displayed as a suggestion but does not block. An archived-but-not-completed predecessor remains an explicit conflict rather than silently unblocking. Waiting records produce `waiting`; done/archived tasks produce `inactive`.

Task map tests assert nested parent/child nodes, confirmed dependency IDs, waiting and blocked-person summaries, and badges for missing outcome, next action, required criteria, and detached origin tasks.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/dependencies.test.ts tests/task-map.test.ts`

Expected: FAIL because graph rules and projections are missing.

- [ ] **Step 3: Implement graph invariants and pure selectors**

Only `finish-to-start` dependencies are available initially. `dependency.add` validates the full graph before commit and stores source `human-report` or `ai-suggested`. An AI actor may transcribe an explicitly owner-confirmed dependency as `human-report`; an AI inference must remain `ai-suggested` and cannot block work until the owner confirms it.

```ts
type Availability = 'ready' | 'waiting' | 'blocked' | 'inactive'
interface AvailabilityInfo {
  status: Availability; reasons: string[]; blockingDependencyIds: string[]
}
type TaskMapBadge =
  | 'missing-outcome' | 'missing-next-action'
  | 'missing-required-criteria' | 'detached-origin'
interface TaskMapNode {
  task: Task; children: TaskMapNode[]
  confirmedDependencyIds: string[]; suggestedDependencyIds: string[]
  badges: TaskMapBadge[]
}
function getAvailability(snapshot: WorkspaceSnapshot, taskId: string): AvailabilityInfo
function getTaskMap(snapshot: WorkspaceSnapshot): TaskMapNode[]
```

Availability derives from lifecycle, waiting records, and confirmed predecessors. Task map returns an immutable tree ordered by each sibling's `order`, with no duplicated nodes when cross-dependencies exist.

- [ ] **Step 4: Verify graph behavior**

Run: `npm test -- tests/dependencies.test.ts tests/task-map.test.ts`

Expected: PASS, including cycle rejection and suggested dependency non-blocking.

### Task 6: Entity-Aware Undo and Immutable History

**Files:**
- Create: `src/server/undo.ts`
- Modify: `src/server/command-service.ts`, `src/shared/model.ts`
- Test: `tests/undo.test.ts`

**Interfaces:**
- Consumes: changesets and `CommandService`.
- Produces: `changeset.undo` operation, `UndoConflict`, and conflict-safe inverse changesets.

- [ ] **Step 1: Write failing undo tests**

Prove an AI-created task can be undone by the human; a later edit to another task does not block undo; a later edit to the same task throws `UndoConflict` and preserves both current values and history. Undoing a batch reverses all its entities, and the undo itself appends a changeset with `undoOf` rather than modifying or deleting the original.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/undo.test.ts`

Expected: FAIL because undo is not implemented.

- [ ] **Step 3: Implement preflight and compensating changes**

For every original entity change, require the current entity revision to equal the original `after` revision. Preflight all entities before writing anything; also reject restoration when new external references would be orphaned. Apply inverse changes in reverse order with fresh entity revisions and owner provenance.

`changeset.undo` must be the sole operation in its envelope. The human owner may undo any AI changeset; default AI actors cannot undo human changes.

- [ ] **Step 4: Verify undo safety**

Run: `npm test -- tests/undo.test.ts && npm test -- tests/sqlite-store.test.ts`

Expected: PASS; conflicted undo has no partial effects.

### Task 7: Owner-Safe Local API

**Files:**
- Create: `src/server/app.ts`, `src/server/index.ts`
- Test: `tests/api.test.ts`

**Interfaces:**
- Consumes: `Store` and `CommandService`.
- Produces: `createApp({ store, service })`, local HTTP routes, and the server entry point used by web tasks.

- [ ] **Step 1: Write failing API tests**

With Fastify `inject`, test `GET /api/health`, `GET /api/snapshot`, `GET /api/changesets`, and `POST /api/commands`. Assert POST rejects any supplied `actor` field with 400 and otherwise always records `human:local-owner`. Map validation to 400, permission to 403, and revision/undo conflicts to 409; verify a failed multi-operation request persists nothing.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/api.test.ts`

Expected: FAIL because routes do not exist.

- [ ] **Step 3: Implement Fastify adapter and local startup**

Browser command bodies contain only `expectedRevision`, optional `reason`, and `operations`; the route injects `HUMAN_ACTOR`. Return `CommandResult` and the fresh snapshot after successful commands. Bind only to `127.0.0.1:3210`; support `WORKBENCH_DB_PATH` for the local database location.

Serve `dist/web` when it exists, while keeping `/api` routes authoritative. Future AI adapters must call `CommandService` with authenticated AI actors rather than impersonating this browser route.

- [ ] **Step 4: Verify transport behavior**

Run: `npm test -- tests/api.test.ts`

Expected: PASS, including actor spoofing rejection and atomic 409 responses.

### Task 8: Versioned JSON and Markdown Export

**Files:**
- Create: `src/server/export.ts`
- Modify: `src/server/app.ts`
- Test: `tests/export.test.ts`

**Interfaces:**
- Consumes: snapshots and dependencies from earlier tasks.
- Produces: `exportJson(snapshot): string`, `exportMarkdown(snapshot): string`, `GET /api/export/json`, and `GET /api/export/markdown`.

- [ ] **Step 1: Write failing export tests**

Assert JSON contains `schemaVersion:1`, revision, stable IDs, criteria, stages, progress provenance, and dependencies. Assert Markdown is deterministically ordered by task hierarchy, includes checklists/dependencies/planned dates, escapes user-entered Markdown headings, and contains neither `workbench.db` nor any credential-shaped configuration value.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/export.test.ts`

Expected: FAIL because export functions are missing.

- [ ] **Step 3: Implement read-only serializers and downloads**

JSON is pretty-printed with two spaces. Markdown groups tasks under their parents and uses task IDs in dependency lines so similarly titled tasks remain unambiguous. Do not mutate snapshots or export audit internals by default.

- [ ] **Step 4: Verify exports**

Run: `npm test -- tests/export.test.ts`

Expected: PASS and byte-identical output for an unchanged snapshot.

### Task 9: Web Shell and Snapshot Synchronization

**Files:**
- Create: `src/web/main.tsx`, `src/web/App.tsx`, `src/web/api.ts`, `src/web/useWorkbench.ts`, `src/web/styles.css`
- Test: `tests/app-shell.test.tsx`

**Interfaces:**
- Consumes: Task 7 HTTP API.
- Produces: `useWorkbench()`, typed API client, application navigation, and shared snapshot/command state for all views.

- [ ] **Step 1: Write failing shell tests**

Mock the API and assert navigation exposes `任务地图`, `看板`, `执行清单`, `甘特图`, and `修改历史`. Assert a successful command refreshes the snapshot and a revision conflict displays `数据已被其他窗口更新，请重试` without dropping unsaved editor state.

- [ ] **Step 2: Run the test to verify failure**

Run: `npm test -- tests/app-shell.test.tsx`

Expected: FAIL because the web app is missing.

- [ ] **Step 3: Implement the shell and synchronization hook**

`useWorkbench` owns the latest snapshot, loading/error state, command submission, and revision conflict messaging. Refetch after writes, on window focus, and every three seconds so later AI-window edits become visible. Keep view selection and editor drafts outside the snapshot.

- [ ] **Step 4: Verify the shell**

Run: `npm test -- tests/app-shell.test.tsx && npm run typecheck`

Expected: PASS; all views consume the same hook rather than independent task copies.

### Task 10: Task Editor and Human Workflow Controls

**Files:**
- Create: `src/web/components/TaskEditor.tsx`, `src/web/components/TaskCreateButton.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/task-editor.test.tsx`

**Interfaces:**
- Consumes: `useWorkbench` command submission and shared contracts.
- Produces: reusable create/edit UI for all task fields and owner workflow actions.

- [ ] **Step 1: Write failing editor interaction tests**

Assert a user can create development/simple tasks; edit outcome, next action, planned dates, estimates, external waiting/blocked people, and progress mode; add/mark criteria and checklist items; and submit a human stage report. Assert the AI-advance checkbox is visible but disabled with `外部 AI 查验将在后续版本接入` in this foundation. Assert the final complete button is absent until `acceptance` and requires an override reason when required criteria are unsatisfied.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/task-editor.test.tsx`

Expected: FAIL because editor controls do not exist.

- [ ] **Step 3: Implement editor as command construction**

Keep drafts local until save, then send one atomic operations batch. Do not mutate the snapshot locally. Use native date/number inputs with explicit empty values; display server validation without erasing the draft. Completion always uses the browser's owner-only `task.complete` operation.

- [ ] **Step 4: Verify editor behavior**

Run: `npm test -- tests/task-editor.test.tsx tests/app-shell.test.tsx`

Expected: PASS, including preserved drafts after server conflicts.

### Task 11: Task Map and Draggable Board

**Files:**
- Create: `src/web/views/TaskMapView.tsx`, `src/web/views/BoardView.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/structure-board-views.test.tsx`

**Interfaces:**
- Consumes: `getTaskMap`, `getAvailability`, workflow definitions, and the shared command hook.
- Produces: goal tree/dependency overview and stage-based board with owner drag commands.

- [ ] **Step 1: Write failing view tests**

Render a root with MR children and assert the map shows hierarchy, missing-field badges, confirmed versus suggested dependencies, waiting people, and blocked people. Board tests assert development and simple stages have distinct labeled columns, parent cards show child rollups, and both drag handler and accessible stage menu issue `task.stage.change` rather than locally moving cards.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/structure-board-views.test.tsx`

Expected: FAIL because views are missing.

- [ ] **Step 3: Implement progressive-disclosure views**

Task map uses an accessible indented tree plus relationship summaries; cross-dependencies never duplicate cards. Board uses `@dnd-kit/core` and an equivalent stage menu, filters by root/template, folds checklist detail by default, and displays blockers/waiting time/evidence freshness without fake percentages.

- [ ] **Step 4: Verify both projections**

Run: `npm test -- tests/structure-board-views.test.tsx`

Expected: PASS; card movement waits for the refreshed server snapshot.

### Task 12: Explainable Execution List

**Files:**
- Create: `src/shared/agenda.ts`, `src/web/views/AgendaView.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/agenda.test.ts`, `tests/agenda-view.test.tsx`

**Interfaces:**
- Consumes: availability from Task 5.
- Produces: `buildAgenda(snapshot): Agenda`, with `ready`, `waiting`, and `blocked` lists and reason strings.

- [ ] **Step 1: Write failing ordering and eligibility tests**

Assert only actionable leaf tasks enter `ready`; parents with children, inactive tasks, and unresolved dependencies do not. Sort by explicit priority, hard deadline, number of transitively unblocked confirmed successors, then sibling order. Waiting and blocked entries show their own reasons and never appear as ready work. AI-suggested dependencies do not change eligibility.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/agenda.test.ts tests/agenda-view.test.tsx`

Expected: FAIL because agenda projection/view is missing.

- [ ] **Step 3: Implement selector and three-section UI**

```ts
interface AgendaItem { task: Task; reasons: string[] }
interface Agenda {
  ready: AgendaItem[]; waiting: AgendaItem[]; blocked: AgendaItem[]
}
function buildAgenda(snapshot: WorkspaceSnapshot): Agenda
```

Return stable, explainable ordering with reasons such as `硬截止：2026-11-20` and `完成后可解锁 3 项工作`. Provide a user-adjustable WIP limit stored as UI preference and warn when the current ready count exceeds it; do not silently reprioritize or block work.

- [ ] **Step 4: Verify execution guidance**

Run: `npm test -- tests/agenda.test.ts tests/agenda-view.test.tsx`

Expected: PASS, including deterministic tie ordering.

### Task 13: Honest Gantt Projection

**Files:**
- Create: `src/shared/gantt.ts`, `src/web/views/GanttView.tsx`
- Modify: `src/web/App.tsx`, `src/web/styles.css`
- Test: `tests/gantt.test.ts`, `tests/gantt-view.test.tsx`

**Interfaces:**
- Consumes: tasks and confirmed dependencies.
- Produces: `buildGantt(snapshot): GanttProjection` with scheduled rows, unscheduled reasons, dependency/deadline conflicts, and critical-path task IDs.

- [ ] **Step 1: Write failing schedule tests**

Cover both dates present, either date missing, impossible real dates, `plannedStart > plannedEnd`, hard-deadline overrun, and a successor starting on/before its confirmed predecessor's inclusive end date. Assert missing dates are listed under `未排期` and estimates never generate dates. Critical path uses inclusive planned-day durations on the confirmed DAG and includes all tied longest paths.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npm test -- tests/gantt.test.ts tests/gantt-view.test.tsx`

Expected: FAIL because Gantt projection is missing.

- [ ] **Step 3: Implement pure date math and read-only SVG view**

```ts
interface GanttRow { task: Task; durationDays: number; critical: boolean }
interface GanttConflict {
  kind: 'invalid-date' | 'date-order' | 'dependency-order' | 'deadline-overrun'
  taskIds: string[]; message: string
}
interface GanttProjection {
  rows: GanttRow[]
  unscheduled: { task: Task; reasons: string[] }[]
  conflicts: GanttConflict[]
  criticalPathTaskIds: string[]
}
function buildGantt(snapshot: WorkspaceSnapshot): GanttProjection
```

Use UTC calendar-day arithmetic to avoid local timezone shifts. Scheduled rows render inclusive date bars; conflict rows remain visible with explanations rather than disappearing. Critical-path calculation excludes unscheduled tasks. Suggested dependencies use a distinct non-blocking style. No drag-to-schedule or automatic capacity engine is included; editing dates happens through TaskEditor.

- [ ] **Step 4: Verify honest scheduling**

Run: `npm test -- tests/gantt.test.ts tests/gantt-view.test.tsx`

Expected: PASS, including no date fabrication and stable leap-day/timezone behavior.

### Task 14: Change History, Undo, and Export UI

**Files:**
- Create: `src/web/components/HistoryPanel.tsx`, `src/web/components/ExportButtons.tsx`
- Modify: `src/web/App.tsx`, `src/web/api.ts`, `src/web/styles.css`
- Test: `tests/history-view.test.tsx`

**Interfaces:**
- Consumes: changeset/undo commands and Task 8 export routes.
- Produces: human-visible actor/reason/diff history and changeset-level undo controls.

- [ ] **Step 1: Write failing history tests**

Render human and AI changesets with actor, timestamp, reason, and before/after summaries. Assert undo sends the selected `changeset.undo` operation, refreshes history/snapshot, and shows `该变更之后同一任务又被修改，请先检查冲突` on 409 without removing the history entry. Assert JSON and Markdown buttons use the versioned export endpoints.

- [ ] **Step 2: Run the test to verify failure**

Run: `npm test -- tests/history-view.test.tsx`

Expected: FAIL because history UI is missing.

- [ ] **Step 3: Implement transparent history and recovery**

Group each atomic AI batch as one changeset, label undone entries through later `undoOf` references, and never offer deletion of audit history. Display field-level before/after values from entity changes; no raw database details.

- [ ] **Step 4: Verify recovery controls**

Run: `npm test -- tests/history-view.test.tsx`

Expected: PASS; failed undo leaves both data and history intact.

### Task 15: Migration Scenario Acceptance and Run Documentation

**Files:**
- Create: `tests/migration-scenario.test.ts`, `README.md`
- Modify: `package.json` only if a missing verification script is needed

**Interfaces:**
- Consumes: all domain, store, selector, API, and export interfaces.
- Produces: an executable DMF-to-KMS/SDF acceptance scenario and documented local startup.

- [ ] **Step 1: Write the failing end-to-end domain scenario**

Build one migration goal with process-start and VM-debug siblings, three MR children, and 100+ interface checklist items. Record “开发及编译完成”, self-review, review/rework cycles, dependencies, waiting reviewers, and planned dates. Assert the root remains active, ready items contain only actionable leaves, suggested dependencies do not block, Gantt leaves missing dates unscheduled, JSON/Markdown exports preserve IDs, and an AI batch can be undone by the owner without erasing unrelated later work.

- [ ] **Step 2: Run the acceptance test and fix only integration gaps**

Run: `npm test -- tests/migration-scenario.test.ts`

Expected: initially FAIL if any earlier interface does not compose; after minimal integration fixes, PASS without changing the scenario's truthful-completion assertions.

- [ ] **Step 3: Document and perform the production smoke check**

README documents Node 24 requirement, `npm install`, `npm run dev`, `http://127.0.0.1:5173`, `npm run check`, database location/override, exports, current AI/connector boundaries, and backup by copying the SQLite file while the app is stopped.

Run: `npm run check`, then `npm start`; request `http://127.0.0.1:3210/api/health` and `/`.

Expected: all typechecks/tests/build pass; health returns success and `/` serves the built workbench.

- [ ] **Step 4: Review the complete diff and plan boundary**

Confirm no AI natural-language adapter, MCP server, external verification job, team feature, automatic scheduler, or Git mutation was introduced. Confirm every product write passes through `CommandService` and every approved foundation behavior above has a named test.
