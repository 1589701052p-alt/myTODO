import { describe, expect, it } from 'vitest'
import { getAvailability } from '../src/shared/availability'
import type { ProgressEntry, Task } from '../src/shared/model'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

const SYSTEM_SUMMARY = '子任务全部完成，自动推进至待验收'

type Harness = ReturnType<typeof createCommandHarness>

function taskById(harness: Harness, id: string): Task {
  return harness.store.read().tasks.find((task) => task.id === id)!
}

function systemEntries(harness: Harness): ProgressEntry[] {
  return harness.store.read().progressEntries.filter((entry) => entry.kind === 'system')
}

function systemChanges(harness: Harness, changeSetId: string): ProgressEntry[] {
  return harness.store.getChangeSet(changeSetId)!.changes
    .filter((change) => change.entityType === 'progress-entry')
    .map((change) => change.after as ProgressEntry | null)
    .filter((entry): entry is ProgressEntry => entry?.kind === 'system')
}

/** Parent at a mid-workflow stage, one done sibling, one last child awaiting owner completion. */
function twoChildFamily(parentOverrides: Partial<Task> = {}) {
  return [
    makeTask({ id: 'parent', title: '第一步：准备', templateId: 'development', stageId: 'implement', ...parentOverrides }),
    makeTask({ id: 'child-1', parentId: 'parent', title: '准备1', lifecycle: 'done', stageId: 'acceptance' }),
    makeTask({ id: 'child-2', parentId: 'parent', title: '准备2', stageId: 'acceptance' }),
  ]
}

describe('parent auto-advance on last child completion', () => {
  it('advances the parent to its acceptance stage with one exact system entry in the same changeset', () => {
    const harness = createCommandHarness(twoChildFamily())
    expect(taskById(harness, 'parent').stageId).toBe('implement')

    const result = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

    expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(systemEntries(harness)).toHaveLength(1)
    expect(systemEntries(harness)[0]).toMatchObject({
      taskId: 'parent',
      kind: 'system',
      summary: SYSTEM_SUMMARY,
      observedStageId: 'acceptance',
      externalRef: null,
      observedAt: COMMAND_NOW,
      createdAt: COMMAND_NOW,
      conflict: false,
      revision: 1,
    })
    expect(systemChanges(harness, result.changeSetId)).toHaveLength(1)
    expect(harness.store.getChangeSet(result.changeSetId)!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entityType: 'task', entityId: 'child-2' }),
        expect.objectContaining({
          entityType: 'task', entityId: 'parent',
          before: expect.objectContaining({ stageId: 'implement' }),
          after: expect.objectContaining({ stageId: 'acceptance' }),
        }),
      ]),
    )
    expect(result.changedTaskIds).toEqual(['child-2', 'parent'])
    expect(harness.store.commitCount).toBe(1)
    expect(harness.store.read().revision).toBe(1)
  })

  it('leaves the parent alone while a sibling remains unfinished', () => {
    const sibling = makeTask({ id: 'child-3', parentId: 'parent', title: '并行准备', stageId: 'acceptance' })
    const harness = createCommandHarness([...twoChildFamily(), sibling])

    harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

    expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'implement', lifecycle: 'active' })
    expect(systemEntries(harness)).toEqual([])
  })

  it.each(['done', 'archived', 'discarded'] as const)(
    'does not move a %s parent and writes no duplicate system entry',
    (lifecycle) => {
      const harness = createCommandHarness(twoChildFamily({ lifecycle }))

      const result = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

      expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'implement', lifecycle })
      expect(systemEntries(harness)).toEqual([])
      expect(systemChanges(harness, result.changeSetId)).toEqual([])
      expect(harness.store.getChangeSet(result.changeSetId)!.changes).toHaveLength(2)
    },
  )

  it('is idempotent for a parent already at the acceptance gate', () => {
    const harness = createCommandHarness(twoChildFamily({ stageId: 'acceptance' }))

    const result = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

    expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(systemEntries(harness)).toEqual([])
    expect(systemChanges(harness, result.changeSetId)).toEqual([])
    expect(harness.store.getChangeSet(result.changeSetId)!.changes).toHaveLength(2)
  })

  it('skips a parent blocked by unfinished predecessors without an exception record', () => {
    const blocker = makeTask({ id: 'blocker', title: '未完成的外部前置', stageId: 'work' })
    const harness = createCommandHarness([...twoChildFamily(), blocker])
    harness.execute([{
      type: 'dependency.add', predecessorId: 'blocker', successorId: 'parent', source: 'human-report',
    }])
    expect(getAvailability(harness.store.read(), 'parent').status).toBe('blocked')

    const result = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

    expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'implement', lifecycle: 'active' })
    expect(systemEntries(harness)).toEqual([])
    expect(harness.store.read().progressEntries.filter((entry) => entry.conflict)).toEqual([])
    expect(harness.store.getChangeSet(result.changeSetId)!.changes).toHaveLength(2)
  })

  it('continues up the ancestor chain past a skipped closed parent', () => {
    const grandparent = makeTask({
      id: 'grandparent', title: '目标', templateId: 'development', stageId: 'implement',
    })
    const parent = makeTask({
      id: 'parent', parentId: 'grandparent', title: '第一步：准备',
      lifecycle: 'done', stageId: 'acceptance',
    })
    const sibling = makeTask({
      id: 'sibling', parentId: 'grandparent', title: '第二步：执行',
      lifecycle: 'done', stageId: 'acceptance',
    })
    const leaf = makeTask({ id: 'leaf', parentId: 'parent', title: '准备1', stageId: 'acceptance' })
    const harness = createCommandHarness([grandparent, parent, sibling, leaf])
    expect(getAvailability(harness.store.read(), 'grandparent').status).toBe('ready')

    const result = harness.execute([{ type: 'task.complete', taskId: 'leaf' }])

    expect(taskById(harness, 'parent')).toMatchObject({ lifecycle: 'done', stageId: 'acceptance' })
    expect(taskById(harness, 'grandparent')).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(systemEntries(harness)).toHaveLength(1)
    expect(systemEntries(harness)[0]).toMatchObject({
      taskId: 'grandparent', kind: 'system', summary: SYSTEM_SUMMARY,
      observedStageId: 'acceptance', conflict: false,
    })
    expect(systemChanges(harness, result.changeSetId)).toHaveLength(1)
    expect(result.changedTaskIds).toEqual(['leaf', 'grandparent'])
  })

  it.each(['archived', 'discarded'] as const)(
    'does not count a %s child as done',
    (lifecycle) => {
      const sibling = makeTask({
        id: 'child-3', parentId: 'parent', title: '并行准备', lifecycle, stageId: 'acceptance',
      })
      const harness = createCommandHarness([...twoChildFamily(), sibling])

      const result = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])

      expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'implement', lifecycle: 'active' })
      expect(systemEntries(harness)).toEqual([])
      expect(systemChanges(harness, result.changeSetId)).toEqual([])
    },
  )

  it('reverts the parent stage with the completion changeset undo', () => {
    const harness = createCommandHarness(twoChildFamily())
    const completion = harness.execute([{ type: 'task.complete', taskId: 'child-2' }])
    expect(taskById(harness, 'parent').stageId).toBe('acceptance')

    const undo = harness.execute([{ type: 'changeset.undo', changeSetId: completion.changeSetId }])

    expect(taskById(harness, 'parent')).toMatchObject({ stageId: 'implement', lifecycle: 'active' })
    expect(taskById(harness, 'child-2')).toMatchObject({ lifecycle: 'active', stageId: 'acceptance' })
    expect(harness.store.read().progressEntries).toEqual([])
    expect(systemEntries(harness)).toEqual([])
    expect(undo.changedTaskIds).toEqual(expect.arrayContaining(['child-2', 'parent']))
  })
})
