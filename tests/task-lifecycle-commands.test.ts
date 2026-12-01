import { describe, expect, it } from 'vitest'
import { ValidationError } from '../src/server/command-service'
import type { Operation } from '../src/shared/commands'
import { HUMAN_ACTOR, type Actor, type Task } from '../src/shared/model'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant' }

function expectNoWrite(
  harness: ReturnType<typeof createCommandHarness>,
  operations: Operation[],
  pattern: RegExp,
  actor: Actor = HUMAN_ACTOR,
): void {
  const before = harness.store.read()
  const historyLength = harness.store.listChangeSets().length
  const commitCount = harness.store.commitCount
  let thrown: unknown
  try {
    harness.execute(operations, actor)
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(ValidationError)
  expect((thrown as Error).message).toMatch(pattern)
  expect(harness.store.read()).toEqual(before)
  expect(harness.store.read().revision).toBe(before.revision)
  expect(harness.store.listChangeSets()).toHaveLength(historyLength)
  expect(harness.store.commitCount).toBe(commitCount)
}

describe('task lifecycle transitions', () => {
  it('discards an active task and restores it with every field preserved', () => {
    const task = makeTask({
      title: '整理露营装备',
      description: '清点并打包',
      outcome: '装备齐全',
      nextAction: '检查帐篷',
      stageId: 'acceptance',
      priority: 'high',
      criteria: [{
        id: 'criterion-1', text: '帐篷完好', required: true, satisfied: true,
        source: 'human-report', satisfiedAt: COMMAND_NOW,
      }],
      checklist: [{ id: 'checklist-item-1', text: '睡袋', done: true }],
      estimateMinutes: 90,
      remainingMinutes: 30,
    })
    const harness = createCommandHarness([task])

    const discard = harness.execute([{ type: 'task.discard', taskId: task.id, reason: '行程取消' }])
    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'discarded', stageId: 'acceptance', revision: 1, updatedAt: COMMAND_NOW,
    })
    expect(discard.changedTaskIds).toEqual([task.id])
    const discardSet = harness.store.getChangeSet(discard.changeSetId)!
    expect(discardSet.operations[0]).toEqual({ type: 'task.discard', taskId: task.id, reason: '行程取消' })
    expect(discardSet.actor).toEqual(HUMAN_ACTOR)
    expect(discardSet.changes).toHaveLength(1)
    expect(discardSet.changes[0]).toMatchObject({ entityType: 'task', entityId: task.id })
    expect((discardSet.changes[0].before as Task).lifecycle).toBe('active')
    expect((discardSet.changes[0].after as Task).lifecycle).toBe('discarded')

    const restore = harness.execute([{ type: 'task.restore', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toEqual({
      ...task, lifecycle: 'active', revision: 2, updatedAt: COMMAND_NOW,
    })
    expect(restore.changedTaskIds).toEqual([task.id])
    expect(harness.store.read().revision).toBe(2)
    expect(harness.store.commitCount).toBe(2)
    expect(harness.store.listChangeSets()).toHaveLength(2)
  })

  it('discards an archived task and restores it to active', () => {
    const task = makeTask({ lifecycle: 'archived', stageId: 'work', title: '收起的任务' })
    const harness = createCommandHarness([task])

    harness.execute([{ type: 'task.discard', taskId: task.id, reason: '彻底放弃' }])
    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'discarded', stageId: 'work', revision: 1, updatedAt: COMMAND_NOW,
    })
    expect(harness.store.getChangeSet(harness.store.listChangeSets()[0].id)!.operations[0])
      .toEqual({ type: 'task.discard', taskId: task.id, reason: '彻底放弃' })

    harness.execute([{ type: 'task.restore', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toEqual({
      ...task, lifecycle: 'active', revision: 2, updatedAt: COMMAND_NOW,
    })
  })

  it('restores an archived task directly to active preserving fields', () => {
    const task = makeTask({ lifecycle: 'archived', stageId: 'acceptance', priority: 'urgent' })
    const harness = createCommandHarness([task])

    harness.execute([{ type: 'task.restore', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toEqual({
      ...task, lifecycle: 'active', revision: 1, updatedAt: COMMAND_NOW,
    })
  })

  it('reopens a done task to active keeping the acceptance stage and fields', () => {
    const task = makeTask({
      lifecycle: 'done',
      stageId: 'acceptance',
      outcome: '已验收',
      criteria: [{
        id: 'criterion-1', text: '验收通过', required: true, satisfied: true,
        source: 'human-report', satisfiedAt: COMMAND_NOW,
      }],
    })
    const harness = createCommandHarness([task])

    harness.execute([{ type: 'task.reopen', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toEqual({
      ...task, lifecycle: 'active', revision: 1, updatedAt: COMMAND_NOW,
    })
  })

  it('discards an inbox task and keeps the reason optional', () => {
    const task = makeTask({ lifecycle: 'inbox' })
    const harness = createCommandHarness([task])

    harness.execute([{ type: 'task.discard', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'discarded', revision: 1, updatedAt: COMMAND_NOW,
    })
    expect(harness.store.getChangeSet(harness.store.listChangeSets()[0].id)!.operations[0])
      .toEqual({ type: 'task.discard', taskId: task.id })
  })

  it.each(['inbox', 'active'] as const)('archives a %s task through the explicit archive command', (lifecycle) => {
    const task = makeTask({ lifecycle })
    const harness = createCommandHarness([task])

    const result = harness.execute([{ type: 'task.archive', taskId: task.id }])
    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'archived', revision: 1, updatedAt: COMMAND_NOW,
    })
    expect(result.changedTaskIds).toEqual([task.id])
  })

  it('lets AI discard and restore with auditable changesets', () => {
    const task = makeTask({ stageId: 'work' })
    const harness = createCommandHarness([task])

    const discard = harness.execute([{ type: 'task.discard', taskId: task.id, reason: 'AI 判定不再需要' }], AI_ACTOR)
    expect(harness.store.read().tasks[0].lifecycle).toBe('discarded')
    const discardSet = harness.store.getChangeSet(discard.changeSetId)!
    expect(discardSet.actor).toEqual(AI_ACTOR)
    expect(discardSet.operations[0]).toEqual({ type: 'task.discard', taskId: task.id, reason: 'AI 判定不再需要' })

    const restore = harness.execute([{ type: 'task.restore', taskId: task.id }], AI_ACTOR)
    expect(harness.store.read().tasks[0].lifecycle).toBe('active')
    expect(harness.store.getChangeSet(restore.changeSetId)!.actor).toEqual(AI_ACTOR)
    expect(harness.store.commitCount).toBe(2)
    expect(harness.store.listChangeSets()).toHaveLength(2)
  })

  it('lets AI reopen a done task auditably', () => {
    const task = makeTask({ lifecycle: 'done', stageId: 'acceptance' })
    const harness = createCommandHarness([task])

    const result = harness.execute([{ type: 'task.reopen', taskId: task.id }], AI_ACTOR)
    expect(harness.store.read().tasks[0]).toMatchObject({ lifecycle: 'active', stageId: 'acceptance' })
    expect(harness.store.getChangeSet(result.changeSetId)!.actor).toEqual(AI_ACTOR)
  })

  it('supports undoing a discard through the existing changeset undo', () => {
    const task = makeTask({ stageId: 'acceptance' })
    const harness = createCommandHarness([task])

    const discard = harness.execute([{ type: 'task.discard', taskId: task.id, reason: '误操作' }])
    expect(harness.store.read().tasks[0].lifecycle).toBe('discarded')

    harness.execute([{ type: 'changeset.undo', changeSetId: discard.changeSetId }])
    expect(harness.store.read().tasks[0]).toMatchObject({
      lifecycle: 'active', stageId: 'acceptance', revision: 2,
    })
    expect(harness.store.commitCount).toBe(2)
  })
})

describe('lifecycle transition rejections leave no write', () => {
  it.each([
    ['task.discard', 'done', /已完成.*不能直接废弃.*重开/],
    ['task.discard', 'discarded', /无需重复废弃/],
    ['task.archive', 'done', /已完成.*不能直接归档.*重开/],
    ['task.archive', 'archived', /无需重复归档/],
    ['task.archive', 'discarded', /已废弃.*不能归档.*恢复/],
    ['task.restore', 'active', /无需恢复/],
    ['task.restore', 'inbox', /无需恢复/],
    ['task.restore', 'done', /已完成.*不能恢复.*重开/],
    ['task.reopen', 'active', /尚未完成.*无需重开/],
    ['task.reopen', 'inbox', /尚未完成.*无需重开/],
    ['task.reopen', 'archived', /已归档.*不能重开.*恢复/],
    ['task.reopen', 'discarded', /已废弃.*不能重开.*恢复/],
  ] as const)('rejects %s on a %s task with actionable Chinese feedback', (opType, lifecycle, pattern) => {
    const task = makeTask({ lifecycle, stageId: 'acceptance' })
    const harness = createCommandHarness([task])
    expectNoWrite(harness, [{ type: opType, taskId: task.id } as Operation], pattern)
  })

  it('rejects directly completing a discarded task even at acceptance with satisfied criteria', () => {
    const task = makeTask({
      lifecycle: 'discarded',
      stageId: 'acceptance',
      criteria: [{
        id: 'criterion-1', text: '验收', required: true, satisfied: true,
        source: 'human-report', satisfiedAt: COMMAND_NOW,
      }],
    })
    const harness = createCommandHarness([task])
    expectNoWrite(harness, [{ type: 'task.complete', taskId: task.id }], /已废弃.*不能直接完成.*恢复/)
  })
})
