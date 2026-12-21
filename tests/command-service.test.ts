import { describe, expect, it } from 'vitest'
import { CommandService, PermissionDenied, ValidationError } from '../src/server/command-service'
import { UndoStackChanged } from '../src/server/undo'
import type { Operation, TaskCreateInput, TaskPatch } from '../src/shared/commands'
import { HUMAN_ACTOR, type Actor, type Task } from '../src/shared/model'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

describe('CommandService task commands', () => {
  it('creates a task with defaults and injected identity and timestamps', () => {
    const harness = createCommandHarness()

    const result = harness.execute([{ type: 'task.create', input: { title: 'Ship commands' } }])

    expect(result).toEqual({
      revision: 1,
      changeSetId: 'change-set-1',
      changedTaskIds: ['task-1'],
      undoState: expect.any(Object),
    })
    expect(harness.store.read().tasks).toEqual([
      {
        id: 'task-1',
        parentId: null,
        originTaskId: null,
        order: 0,
        title: 'Ship commands',
        description: '',
        outcome: '',
        nextAction: '',
        templateId: 'simple',
        stageId: 'work',
        lifecycle: 'active',
        criteria: [],
        checklist: [],
        priority: 'normal',
        plannedStart: null,
        plannedEnd: null,
        hardDue: null,
        softDue: null,
        estimateMinutes: null,
        remainingMinutes: null,
        progressCurrent: null,
        progressTotal: null,
        progressMode: 'human-report',
        allowAiStageAdvance: false,
        waitingFor: null,
        blockedPeople: [],
        externalRefs: [],
        revision: 1,
        createdAt: COMMAND_NOW,
        updatedAt: COMMAND_NOW,
      },
    ])
    expect(harness.store.getChangeSet('change-set-1')).toMatchObject({
      workspaceRevision: 1,
      actor: harness.owner,
      operations: [{ type: 'task.create', input: { title: 'Ship commands' } }],
      changes: [{ entityType: 'task', entityId: 'task-1', before: null }],
      createdAt: COMMAND_NOW,
    })
  })

  it('assigns root tasks consecutive next-sibling orders in the current draft', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'existing-root', order: 4 }),
      makeTask({ id: 'unrelated-child', parentId: 'existing-root', order: 20 }),
    ])

    harness.execute([
      { type: 'task.create', input: { title: 'Next root' } },
      { type: 'task.create', input: { title: 'Following root' } },
    ])

    expect(harness.store.read().tasks.filter((task) => task.parentId === null).map((task) => ({
      id: task.id, order: task.order,
    }))).toEqual([
      { id: 'existing-root', order: 4 },
      { id: 'task-1', order: 5 },
      { id: 'task-2', order: 6 },
    ])
  })

  it('assigns nested tasks consecutive next-sibling orders in the current draft', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'parent' }),
      makeTask({ id: 'child-low', parentId: 'parent', order: 2 }),
      makeTask({ id: 'child-high', parentId: 'parent', order: 9 }),
      makeTask({ id: 'other-root', order: 30 }),
    ])

    harness.execute([
      { type: 'task.create', input: { title: 'Next child', parentId: 'parent' } },
      { type: 'task.create', input: { title: 'Following child', parentId: 'parent' } },
    ])

    expect(harness.store.read().tasks.filter((task) => task.parentId === 'parent').map((task) => ({
      id: task.id, order: task.order,
    }))).toEqual([
      { id: 'child-low', order: 2 },
      { id: 'child-high', order: 9 },
      { id: 'task-1', order: 10 },
      { id: 'task-2', order: 11 },
    ])
  })

  it('starts a development task at the clarify stage', () => {
    const harness = createCommandHarness()

    harness.execute([
      { type: 'task.create', input: { title: 'Ship development workflow', templateId: 'development' } },
    ])

    expect(harness.store.read().tasks[0]).toMatchObject({
      templateId: 'development',
      stageId: 'clarify',
    })
  })

  it('updates editable outcome, dates, estimates, and next action', () => {
    const task = makeTask()
    const harness = createCommandHarness([task])

    harness.execute([
      {
        type: 'task.update',
        taskId: task.id,
        patch: {
          outcome: 'A reviewed command service',
          nextAction: 'Run the focused tests',
          plannedStart: '2026-03-01',
          plannedEnd: '2026-03-31',
          hardDue: '2026-04-02',
          softDue: '2026-04-01',
          estimateMinutes: 240,
          remainingMinutes: 120,
        },
      },
    ])

    expect(harness.store.read().tasks[0]).toMatchObject({
      outcome: 'A reviewed command service',
      nextAction: 'Run the focused tests',
      plannedStart: '2026-03-01',
      plannedEnd: '2026-03-31',
      hardDue: '2026-04-02',
      softDue: '2026-04-01',
      estimateMinutes: 240,
      remainingMinutes: 120,
      stageId: 'work',
      lifecycle: 'active',
      parentId: null,
      revision: 1,
      createdAt: task.createdAt,
      updatedAt: COMMAND_NOW,
    })
  })

  it.each([
    'stageId',
    'lifecycle',
    'parentId',
    'revision',
    'criteria',
    'createdAt',
    'updatedAt',
  ])('rejects a task.update patch containing protected field %s', (field) => {
    const task = makeTask()
    const harness = createCommandHarness([task])
    const values: Record<string, unknown> = {
      stageId: 'done',
      lifecycle: 'archived',
      parentId: 'other',
      revision: 99,
      criteria: [{ id: 'criterion', text: 'Done', required: true, satisfied: true }],
      createdAt: COMMAND_NOW,
      updatedAt: COMMAND_NOW,
    }
    const operation = {
      type: 'task.update',
      taskId: task.id,
      patch: { [field]: values[field] },
    } as unknown as Operation

    expect(() => harness.execute([operation])).toThrow(ValidationError)
    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.commitCount).toBe(0)
  })

  it('lets only the local owner set progress policy on create and update', () => {
    const harness = createCommandHarness()

    harness.execute([
      {
        type: 'task.create',
        input: {
          title: 'Owner policy',
          progressMode: 'hybrid',
          allowAiStageAdvance: true,
        },
      },
    ])
    harness.execute([
      {
        type: 'task.update',
        taskId: 'task-1',
        patch: { progressMode: 'ai-verify', allowAiStageAdvance: false },
      },
    ])

    expect(harness.store.read().tasks[0]).toMatchObject({
      progressMode: 'ai-verify',
      allowAiStageAdvance: false,
    })
  })

  it.each(['progressMode', 'allowAiStageAdvance'] as const)(
    'rejects AI attempts to set %s on create and update without persisting either',
    (field) => {
      const task = makeTask()
      const harness = createCommandHarness([task])
      const ai: Actor = { type: 'ai', id: 'assistant' }
      const value = field === 'progressMode' ? 'ai-verify' : true

      expect(() =>
        harness.execute(
          [{ type: 'task.create', input: { title: 'AI policy', [field]: value } as TaskCreateInput }],
          ai,
        ),
      ).toThrow(PermissionDenied)
      expect(() =>
        harness.execute(
          [{ type: 'task.update', taskId: task.id, patch: { [field]: value } as TaskPatch }],
          ai,
        ),
      ).toThrow(PermissionDenied)
      expect(harness.store.read()).toEqual({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
      expect(harness.store.commitCount).toBe(0)
    },
  )

  it('rejects progress policy edits by a human who is not the local owner', () => {
    const task = makeTask()
    const harness = createCommandHarness([task])
    const otherHuman: Actor = { type: 'human', id: 'someone-else' }

    expect(() =>
      harness.execute(
        [{ type: 'task.update', taskId: task.id, patch: { allowAiStageAdvance: true } }],
        otherHuman,
      ),
    ).toThrow(PermissionDenied)
    expect(harness.store.read().tasks).toEqual([task])
  })

  it.each(['plannedStart', 'plannedEnd', 'hardDue', 'softDue'] as const)(
    'rejects an impossible ISO calendar date in %s',
    (field) => {
      const task = makeTask()
      const harness = createCommandHarness([task])

      expect(() =>
        harness.execute([
          { type: 'task.update', taskId: task.id, patch: { [field]: '2026-02-29' } },
        ]),
      ).toThrow(ValidationError)
      expect(harness.store.read().tasks).toEqual([task])
    },
  )

  it('rejects a planned range whose start is after its end', () => {
    const task = makeTask()
    const harness = createCommandHarness([task])

    expect(() =>
      harness.execute([
        {
          type: 'task.update',
          taskId: task.id,
          patch: { plannedStart: '2026-04-02', plannedEnd: '2026-04-01' },
        },
      ]),
    ).toThrow(ValidationError)
    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.commitCount).toBe(0)
  })

  it('upserts criteria without changing satisfaction and removes them explicitly', () => {
    const task = makeTask({
      criteria: [{
        id: 'criterion-existing',
        text: 'Original',
        required: true,
        satisfied: true,
        source: 'human-report',
        satisfiedAt: '2026-01-15T00:00:00.000Z',
      }],
    })
    const harness = createCommandHarness([task])

    harness.execute([
      {
        type: 'criterion.upsert',
        taskId: task.id,
        criterion: { id: 'criterion-existing', text: 'Edited', required: false },
      },
      {
        type: 'criterion.upsert',
        taskId: task.id,
        criterion: { text: 'New criterion', required: true },
      },
    ])

    expect(harness.store.read().tasks[0].criteria).toEqual([
      {
        id: 'criterion-existing',
        text: 'Edited',
        required: false,
        satisfied: true,
        source: 'human-report',
        satisfiedAt: '2026-01-15T00:00:00.000Z',
      },
      { id: 'criterion-1', text: 'New criterion', required: true, satisfied: false },
    ])
    expect(harness.store.read().tasks[0].revision).toBe(1)

    harness.execute([
      { type: 'criterion.remove', taskId: task.id, criterionId: 'criterion-existing' },
    ])
    expect(harness.store.read().tasks[0].criteria).toEqual([
      { id: 'criterion-1', text: 'New criterion', required: true, satisfied: false },
    ])
    expect(harness.store.read().tasks[0].revision).toBe(2)
  })

  it('upserts and removes checklist items', () => {
    const task = makeTask({ checklist: [{ id: 'item-existing', text: 'Original', done: false }] })
    const harness = createCommandHarness([task])

    harness.execute([
      {
        type: 'checklist.upsert',
        taskId: task.id,
        item: { id: 'item-existing', text: 'Edited', done: true },
      },
      {
        type: 'checklist.upsert',
        taskId: task.id,
        item: { text: 'New item', done: false },
      },
    ])

    expect(harness.store.read().tasks[0].checklist).toEqual([
      { id: 'item-existing', text: 'Edited', done: true },
      { id: 'checklist-item-1', text: 'New item', done: false },
    ])

    harness.execute([
      { type: 'checklist.remove', taskId: task.id, itemId: 'item-existing' },
    ])
    expect(harness.store.read().tasks[0].checklist).toEqual([
      { id: 'checklist-item-1', text: 'New item', done: false },
    ])
  })

  it('creates origin links and moves tasks to an ordered parent', () => {
    const parent = makeTask({ id: 'parent' })
    const origin = makeTask({ id: 'origin' })
    const harness = createCommandHarness([parent, origin])

    harness.execute([
      {
        type: 'task.create',
        input: { title: 'Linked child', parentId: parent.id, originTaskId: origin.id },
      },
      { type: 'task.move', taskId: 'origin', parentId: 'parent', order: 7 },
    ])

    expect(harness.store.read().tasks.find((task) => task.id === 'task-1')).toMatchObject({
      parentId: 'parent',
      originTaskId: 'origin',
      revision: 1,
    })
    expect(harness.store.read().tasks.find((task) => task.id === 'origin')).toMatchObject({
      parentId: 'parent',
      order: 7,
      revision: 1,
    })
  })

  it('archives a task through the explicit archive command', () => {
    const task = makeTask()
    const harness = createCommandHarness([task])

    harness.execute([{ type: 'task.archive', taskId: task.id }])

    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'archived',
      revision: 1,
      updatedAt: COMMAND_NOW,
    })
  })

  it('rejects self-parenting without a write', () => {
    const task = makeTask()
    const harness = createCommandHarness([task])

    expect(() =>
      harness.execute([{ type: 'task.move', taskId: task.id, parentId: task.id, order: 0 }]),
    ).toThrow(ValidationError)
    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.commitCount).toBe(0)
  })

  it('rejects a parent cycle without a write', () => {
    const parent = makeTask({ id: 'parent' })
    const child = makeTask({ id: 'child', parentId: 'parent' })
    const harness = createCommandHarness([parent, child])

    expect(() =>
      harness.execute([{ type: 'task.move', taskId: 'parent', parentId: 'child', order: 0 }]),
    ).toThrow(ValidationError)
    expect(harness.store.read().tasks).toEqual([parent, child])
    expect(harness.store.commitCount).toBe(0)
  })

  it('atomically rejects a batch when its second operation is invalid', () => {
    const first = makeTask({ id: 'first', outcome: 'Before' })
    const second = makeTask({ id: 'second' })
    const harness = createCommandHarness([first, second])

    expect(() =>
      harness.execute([
        { type: 'task.update', taskId: 'first', patch: { outcome: 'After' } },
        {
          type: 'task.update',
          taskId: 'missing',
          patch: { outcome: 'Should not persist' },
        },
      ]),
    ).toThrow(ValidationError)

    expect(harness.store.read().tasks).toEqual([first, second])
    expect(harness.store.read().revision).toBe(0)
    expect(harness.store.listChangeSets()).toEqual([])
    expect(harness.store.commitCount).toBe(0)
  })

  it('commits a multi-task batch once and stamps every changed task with the new revision', () => {
    const first = makeTask({ id: 'first' })
    const second = makeTask({ id: 'second' })
    const harness = createCommandHarness([first, second])

    const result = harness.execute([
      { type: 'task.update', taskId: 'first', patch: { title: 'First edited' } },
      { type: 'task.archive', taskId: 'second' },
    ])

    expect(result.changedTaskIds).toEqual(['first', 'second'])
    expect(harness.store.read().tasks.map((task) => task.revision)).toEqual([1, 1])
    expect(harness.store.commitCount).toBe(1)
    expect(harness.store.getChangeSet(result.changeSetId)?.changes).toHaveLength(2)
  })
})

describe('command envelope additions', () => {
  it('accepts a coalesce key and a stack marker', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    const result = harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0, reason: '编辑任务', coalesceKey: 'task-1:title:1',
      operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '新标题' } }],
    })
    expect(result.changeSetId).toBeTruthy()
    expect(result.undoState).toHaveProperty('undo')
    expect(result.undoState).toHaveProperty('redo')
  })

  it('rejects an overlong coalesce key and an unknown stack marker', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    expect(() => harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0, coalesceKey: 'x'.repeat(121),
      operations: [{ type: 'task.update', taskId: 'task-1', patch: { title: '新标题' } }],
    })).toThrow()
    expect(() => harness.service.execute(HUMAN_ACTOR, {
      expectedRevision: 0,
      operations: [{ type: 'changeset.undo', changeSetId: 'change-set-1', fromStack: 'sideways' as 'undo' }],
    })).toThrow()
  })
})

describe('CommandService persistent undo stack', () => {
  const update = (title: string): Operation => ({ type: 'task.update', taskId: 'task-1', patch: { title } })
  const undoOf = (changeSetId: string, fromStack: 'undo' | 'redo'): Operation => (
    { type: 'changeset.undo', changeSetId, fromStack }
  )
  const send = (
    harness: ReturnType<typeof createCommandHarness>,
    coalesceKey: string | undefined,
    operations: Operation[],
  ) => harness.service.execute(HUMAN_ACTOR, {
    expectedRevision: harness.store.read().revision,
    reason: '编辑任务',
    ...(coalesceKey === undefined ? {} : { coalesceKey }),
    operations,
  })
  const titleOf = (harness: ReturnType<typeof createCommandHarness>): string => (
    harness.store.read().tasks.find((task) => task.id === 'task-1')!.title
  )
  const harnessWith = (title = '原标题') => createCommandHarness([makeTask({ id: 'task-1', title })])

  it('undoes the newest change from a service that starts later', () => {
    const harness = harnessWith()
    const first = harness.execute([update('新标题')])
    const restarted = new CommandService(harness.store)
    expect(restarted.undoState().undo).toMatchObject({ changeSetId: first.changeSetId, reason: '' })
    restarted.execute(HUMAN_ACTOR, { expectedRevision: 1, operations: [undoOf(first.changeSetId, 'undo')] })
    expect(titleOf(harness)).toBe('原标题')
    expect(restarted.undoState()).toMatchObject({ undo: null, redo: { changeSetId: expect.any(String) } })
  })

  it('redoes through the redo stack', () => {
    const harness = harnessWith()
    const first = harness.execute([update('新标题')])
    const undone = harness.execute([undoOf(first.changeSetId, 'undo')])
    expect(titleOf(harness)).toBe('原标题')
    expect(harness.service.undoState()).toMatchObject({ undo: null, redo: { changeSetId: undone.changeSetId } })

    harness.execute([undoOf(undone.changeSetId, 'redo')])
    expect(titleOf(harness)).toBe('新标题')
    expect(harness.service.undoState()).toMatchObject({ undo: { changeSetId: first.changeSetId }, redo: null })
  })

  it('refuses a stack undo that is no longer on top', () => {
    const harness = harnessWith()
    const first = harness.execute([update('一')])
    const second = harness.execute([update('二')])
    const commits = harness.store.commitCount

    expect(() => harness.execute([undoOf(first.changeSetId, 'undo')])).toThrow(UndoStackChanged)
    expect(harness.store.commitCount).toBe(commits)
    expect(harness.service.undoState()).toMatchObject({ undo: { changeSetId: second.changeSetId }, redo: null })
    expect(titleOf(harness)).toBe('二')
  })

  it('drops the redo stack after a new change', () => {
    const harness = harnessWith()
    const first = harness.execute([update('一')])
    harness.execute([undoOf(first.changeSetId, 'undo')])
    expect(harness.service.undoState().redo).not.toBeNull()

    harness.execute([update('二')])
    expect(harness.service.undoState()).toMatchObject({ undo: { changeSetId: expect.any(String) }, redo: null })
  })

  it('merges consecutive edits with the same coalesce key into one step', () => {
    const harness = harnessWith()
    send(harness, 'task-1:title:1', [update('a')])
    const second = send(harness, 'task-1:title:1', [update('ab')])
    expect(harness.store.listChangeSets()).toHaveLength(1)
    expect(second.changeSetId).toBe(harness.store.listChangeSets()[0].id)

    harness.execute([undoOf(second.changeSetId, 'undo')])
    expect(titleOf(harness)).toBe('原标题')
  })

  it('starts a new step for a different coalesce key', () => {
    const harness = harnessWith()
    send(harness, 'task-1:title:1', [update('a')])
    send(harness, 'task-1:title:2', [update('ab')])
    expect(harness.store.listChangeSets()).toHaveLength(2)
  })

  it('does not merge into a step whose task changed since', () => {
    const harness = harnessWith()
    send(harness, 'task-1:title:1', [update('a')])
    const second = send(harness, 'task-1:title:2', [update('b')])
    // A history-page undo of the top step, without a stack marker.
    harness.execute([{ type: 'changeset.undo', changeSetId: second.changeSetId }])
    expect(titleOf(harness)).toBe('a')

    const third = send(harness, 'task-1:title:1', [update('ab')])
    expect(harness.store.listChangeSets()).toHaveLength(4)
    expect(harness.service.undoState().undo).toMatchObject({ changeSetId: third.changeSetId })
  })

  it('removes a history undo from the stack and clears redo', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'task-1', title: '原标题' }),
      makeTask({ id: 'task-2', title: '任务二' }),
    ])
    const first = harness.execute([{ type: 'task.update', taskId: 'task-1', patch: { title: '一' } }])
    const second = harness.execute([{ type: 'task.update', taskId: 'task-2', patch: { title: '二' } }])
    harness.execute([undoOf(second.changeSetId, 'undo')])
    expect(harness.service.undoState()).toMatchObject({ undo: { changeSetId: first.changeSetId }, redo: { changeSetId: expect.any(String) } })

    harness.execute([{ type: 'changeset.undo', changeSetId: first.changeSetId }])
    expect(harness.service.undoState()).toEqual({ undo: null, redo: null })
  })
})

describe('CommandService task progress', () => {
  const progress = (taskId: string, patch: TaskPatch): Operation => ({
    type: 'task.update', taskId, patch,
  })
  const stored = (harness: ReturnType<typeof createCommandHarness>, taskId: string): Task =>
    harness.store.read().tasks.find((task) => task.id === taskId)!

  it('stores a progress pair through task.update', () => {
    const task = makeTask({ id: 'task-1', title: '排查' })
    const harness = createCommandHarness([task])

    harness.execute([progress('task-1', { progressCurrent: 3, progressTotal: 5 })])

    expect(stored(harness, 'task-1')).toEqual({
      ...task,
      progressCurrent: 3,
      progressTotal: 5,
      revision: 1,
      updatedAt: COMMAND_NOW,
    })
  })

  it('clears progress when both values are set to null', () => {
    const harness = createCommandHarness([
      makeTask({ id: 'task-1', progressCurrent: 3, progressTotal: 5 }),
    ])

    harness.execute([progress('task-1', { progressCurrent: null, progressTotal: null })])

    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: null, progressTotal: null })
  })

  it('keeps a current without a total and counts an empty current as zero', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 3, progressTotal: null })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: null })
    // Filling in the total later brings the kept current back.
    harness.execute([progress('task-1', { progressTotal: 5 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })

    const fresh = createCommandHarness([makeTask({ id: 'task-2' })])
    fresh.execute([progress('task-2', { progressTotal: 5 })])
    expect(stored(fresh, 'task-2')).toMatchObject({ progressCurrent: 0, progressTotal: 5 })
  })

  it('keeps a current above the total', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 7, progressTotal: 5 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 7, progressTotal: 5 })
  })

  it('treats a zero total as no progress', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])
    harness.execute([progress('task-1', { progressCurrent: 2, progressTotal: 0 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 2, progressTotal: null })
  })

  it('rejects a negative or fractional progress value at the envelope', () => {
    const task = makeTask({ id: 'task-1' })
    const patches: TaskPatch[] = [
      { progressCurrent: -1, progressTotal: 5 },
      { progressCurrent: 1.5, progressTotal: 5 },
    ]
    for (const patch of patches) {
      const harness = createCommandHarness([task])

      // The envelope must name the progress field itself, not reject an unknown key.
      let thrown: unknown
      try {
        harness.execute([progress('task-1', patch)])
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(ValidationError)
      const issues = (thrown as ValidationError).issues as Array<{ path?: unknown[] }>
      expect(issues.some((issue) => Array.isArray(issue.path) && issue.path.at(-1) === 'progressCurrent'))
        .toBe(true)
      expect(harness.store.read().tasks).toEqual([task])
      expect(harness.store.commitCount).toBe(0)
    }
  })

  it('keeps a current typed on a task stored without progress fields', () => {
    const legacy = makeTask({ id: 'legacy', title: '旧任务' })
    delete (legacy as Partial<Task>).progressCurrent
    delete (legacy as Partial<Task>).progressTotal
    const harness = createCommandHarness([legacy])
    harness.execute([progress('legacy', { progressCurrent: 3 })])
    expect(stored(harness, 'legacy')).toMatchObject({ progressCurrent: 3, progressTotal: null })
  })

  it('treats a task stored without progress fields as having no progress', () => {
    const legacy = makeTask({ id: 'legacy', title: '旧任务' })
    delete (legacy as Partial<Task>).progressCurrent
    delete (legacy as Partial<Task>).progressTotal
    const harness = createCommandHarness([legacy])

    harness.execute([progress('legacy', { title: '改名' })])
    expect(stored(harness, 'legacy').title).toBe('改名')
    expect(stored(harness, 'legacy')).not.toHaveProperty('progressCurrent')

    harness.execute([progress('legacy', { progressCurrent: 3, progressTotal: 5 })])
    expect(stored(harness, 'legacy')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })
  })

  it('undoes and redoes a progress change', () => {
    const harness = createCommandHarness([makeTask({ id: 'task-1' })])

    const set = harness.execute([progress('task-1', { progressCurrent: 3, progressTotal: 5 })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })

    const undone = harness.execute([{ type: 'changeset.undo', changeSetId: set.changeSetId }])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: null, progressTotal: null })

    harness.execute([{ type: 'changeset.undo', changeSetId: undone.changeSetId }])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })

    const cleared = harness.execute([progress('task-1', { progressCurrent: null, progressTotal: null })])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: null, progressTotal: null })

    harness.execute([{ type: 'changeset.undo', changeSetId: cleared.changeSetId }])
    expect(stored(harness, 'task-1')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })
  })
})
