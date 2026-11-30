import { describe, expect, it } from 'vitest'
import { PermissionDenied, ValidationError } from '../src/server/command-service'
import type { Operation, TaskCreateInput, TaskPatch } from '../src/shared/commands'
import type { Actor, ProgressEntry } from '../src/shared/model'
import { WORKFLOWS } from '../src/shared/workflows'
import { makeTask } from './factories'
import { COMMAND_NOW, createCommandHarness } from './harness'

const AI_ACTOR: Actor = { type: 'ai', id: 'assistant' }

function recordedEntries(
  harness: ReturnType<typeof createCommandHarness>,
  changeSetId: string,
): ProgressEntry[] {
  const changes = harness.store.getChangeSet(changeSetId)?.changes ?? []
  return changes
    .filter((change) => change.entityType === 'progress-entry')
    .map((change) => change.after as ProgressEntry)
}

describe('CommandService truthful progress and owner completion', () => {
  it('development report is not completion', () => {
    const task = makeTask({ templateId: 'development', stageId: 'build' })
    const harness = createCommandHarness([task])

    const result = harness.execute([{
      type: 'task.stage.change',
      taskId: task.id,
      stageId: 'self-review',
      source: 'human-report',
      summary: '开发及编译完成',
    }])

    expect(harness.store.read().tasks[0]).toMatchObject({
      stageId: 'self-review',
      lifecycle: 'active',
    })
    expect(WORKFLOWS.development.stages.map((stage) => stage.id)).toEqual([
      'clarify', 'implement', 'build', 'self-review', 'review', 'rework',
      'merge', 'verify', 'acceptance',
    ])
    expect(recordedEntries(harness, result.changeSetId)).toEqual([{
      id: 'progress-entry-1',
      taskId: task.id,
      kind: 'human-report',
      summary: '开发及编译完成',
      observedStageId: 'self-review',
      externalRef: null,
      observedAt: COMMAND_NOW,
      createdAt: COMMAND_NOW,
      conflict: false,
      revision: 1,
    }])
  })

  it('AI external advance requires separate permission', () => {
    for (const progressMode of ['ai-verify', 'hybrid'] as const) {
      const task = makeTask()
      const harness = createCommandHarness([task])
      const advance: Operation = {
        type: 'task.stage.change',
        taskId: task.id,
        stageId: 'acceptance',
        source: 'external-evidence',
        summary: 'CI verified the accepted result',
      }

      expect(() => harness.execute([advance], AI_ACTOR)).toThrow(PermissionDenied)
      expect(harness.store.read().tasks).toEqual([task])
      expect(harness.store.commitCount).toBe(0)

      harness.execute([{
        type: 'task.update', taskId: task.id, patch: { progressMode },
      }])
      expect(() => harness.execute([advance], AI_ACTOR)).toThrow(PermissionDenied)

      harness.execute([{
        type: 'task.update',
        taskId: task.id,
        patch: { progressMode: 'human-report', allowAiStageAdvance: true },
      }])
      expect(() => harness.execute([advance], AI_ACTOR)).toThrow(PermissionDenied)

      harness.execute([{
        type: 'task.update',
        taskId: task.id,
        patch: { progressMode, allowAiStageAdvance: true },
      }])
      const result = harness.execute([advance], AI_ACTOR)
      expect(harness.store.read().tasks[0]).toMatchObject({
        stageId: 'acceptance', lifecycle: 'active', progressMode, allowAiStageAdvance: true,
      })
      expect(recordedEntries(harness, result.changeSetId)[0]).toMatchObject({
        kind: 'external-evidence', observedStageId: 'acceptance', conflict: false,
      })
    }

    const task = makeTask()
    const permissionHarness = createCommandHarness([task])
    for (const field of ['progressMode', 'allowAiStageAdvance'] as const) {
      const value = field === 'progressMode' ? 'ai-verify' : true
      expect(() => permissionHarness.execute([{
        type: 'task.create',
        input: { title: 'AI self-authorization', [field]: value } as TaskCreateInput,
      }], AI_ACTOR)).toThrow(PermissionDenied)
      expect(() => permissionHarness.execute([{
        type: 'task.update', taskId: task.id, patch: { [field]: value } as TaskPatch,
      }], AI_ACTOR)).toThrow(PermissionDenied)
    }
    expect(permissionHarness.store.read()).toEqual({
      revision: 0, tasks: [task], dependencies: [], progressEntries: [],
    })
    expect(permissionHarness.store.commitCount).toBe(0)
  })

  it('AI transcription of owner report is not autonomous verification', () => {
    const task = makeTask({
      templateId: 'development',
      stageId: 'build',
      criteria: [{ id: 'criterion-1', text: 'Owner reviewed it', required: true, satisfied: false }],
    })
    const harness = createCommandHarness([task])

    const result = harness.execute([
      {
        type: 'criterion.mark',
        taskId: task.id,
        criterionId: 'criterion-1',
        satisfied: true,
        source: 'human-report',
      },
      {
        type: 'task.stage.change',
        taskId: task.id,
        stageId: 'self-review',
        source: 'human-report',
        summary: 'Owner explicitly reported self-review',
      },
    ], AI_ACTOR)

    expect(harness.store.read().tasks[0]).toMatchObject({
      stageId: 'self-review',
      lifecycle: 'active',
      progressMode: 'human-report',
      allowAiStageAdvance: false,
      criteria: [{
        id: 'criterion-1', text: 'Owner reviewed it', required: true,
        satisfied: true, source: 'human-report', satisfiedAt: COMMAND_NOW,
      }],
    })
    expect(recordedEntries(harness, result.changeSetId)).toHaveLength(2)
    expect(recordedEntries(harness, result.changeSetId).every(
      (entry) => entry.kind === 'human-report',
    )).toBe(true)

    const noteHarness = createCommandHarness([makeTask()])
    const noteResult = noteHarness.execute([{
      type: 'progress.add',
      taskId: 'task-1',
      entry: { kind: 'ai-note', summary: 'Informational note only', observedAt: COMMAND_NOW },
    }], AI_ACTOR)
    expect(noteHarness.store.read().tasks[0].stageId).toBe('work')
    expect(recordedEntries(noteHarness, noteResult.changeSetId)[0]).toMatchObject({
      kind: 'ai-note', summary: 'Informational note only', conflict: false,
    })
  })

  it('regressing or conflicting evidence needs owner', () => {
    const task = makeTask({
      templateId: 'development',
      stageId: 'self-review',
      progressMode: 'ai-verify',
      allowAiStageAdvance: true,
    })
    const harness = createCommandHarness([task])
    const externalRef = { kind: 'ci' as const, label: 'CI run 42', externalId: '42' }

    const result = harness.execute([{
      type: 'progress.add',
      taskId: task.id,
      moveToStage: true,
      entry: {
        kind: 'external-evidence',
        summary: 'Evidence only covers the build stage',
        observedStageId: 'build',
        externalRef,
        observedAt: '2026-02-01T09:00:00.000Z',
      },
    }], AI_ACTOR)

    expect(harness.store.read().tasks[0]).toMatchObject({
      stageId: 'self-review', lifecycle: 'active', revision: 0,
    })
    expect(recordedEntries(harness, result.changeSetId)).toEqual([{
      id: 'progress-entry-1',
      taskId: task.id,
      kind: 'external-evidence',
      summary: 'Evidence only covers the build stage',
      observedStageId: 'build',
      externalRef,
      observedAt: '2026-02-01T09:00:00.000Z',
      createdAt: COMMAND_NOW,
      conflict: true,
      revision: 1,
    }])
    expect(harness.store.getChangeSet(result.changeSetId)?.changes).toHaveLength(1)
  })

  it.each([
    { label: 'omitted', moveToStage: undefined },
    { label: 'false', moveToStage: false },
  ])('classifies backward external evidence as conflicting when moveToStage is $label', ({ moveToStage }) => {
    const task = makeTask({
      templateId: 'development',
      stageId: 'self-review',
      progressMode: 'ai-verify',
      allowAiStageAdvance: true,
    })
    const harness = createCommandHarness([task])
    const externalRef = { kind: 'ci' as const, label: 'CI run 42', externalId: '42' }

    const result = harness.execute([{
      type: 'progress.add',
      taskId: task.id,
      ...(moveToStage === undefined ? {} : { moveToStage }),
      entry: {
        kind: 'external-evidence',
        summary: 'Evidence only covers the build stage',
        observedStageId: 'build',
        externalRef,
        observedAt: '2026-02-01T09:00:00.000Z',
      },
    }], AI_ACTOR)

    expect(harness.store.read().tasks).toEqual([task])
    expect(recordedEntries(harness, result.changeSetId)[0]?.conflict).toBe(true)
    expect(harness.store.read().progressEntries).toEqual([{
      id: 'progress-entry-1',
      taskId: task.id,
      kind: 'external-evidence',
      summary: 'Evidence only covers the build stage',
      observedStageId: 'build',
      externalRef,
      observedAt: '2026-02-01T09:00:00.000Z',
      createdAt: COMMAND_NOW,
      conflict: true,
      revision: 1,
    }])
    expect(result.changedTaskIds).toEqual([])
    expect(harness.store.getChangeSet(result.changeSetId)?.changes).toHaveLength(1)
  })

  it('AI cannot complete', () => {
    for (const id of ['assistant', 'another-ai']) {
      const task = makeTask({
        stageId: 'acceptance',
        progressMode: 'hybrid',
        allowAiStageAdvance: true,
        criteria: [{
          id: 'criterion-1', text: 'Verified', required: true, satisfied: true,
          source: 'human-report', satisfiedAt: COMMAND_NOW,
        }],
      })
      const harness = createCommandHarness([task])

      expect(() => harness.execute(
        [{ type: 'task.complete', taskId: task.id }],
        { type: 'ai', id },
      )).toThrow(PermissionDenied)
      expect(harness.store.read().tasks).toEqual([task])
      expect(harness.store.listChangeSets()).toEqual([])
    }

    const task = makeTask({
      templateId: 'development',
      stageId: 'build',
      progressMode: 'ai-verify',
      allowAiStageAdvance: true,
      criteria: [{ id: 'criterion-1', text: 'Review required', required: true, satisfied: false }],
    })
    const harness = createCommandHarness([task])
    const forbidden: Operation[] = [
      {
        type: 'task.stage.change', taskId: task.id, stageId: 'acceptance',
        source: 'external-evidence', summary: 'Attempted unverified acceptance',
      },
      {
        type: 'criterion.mark', taskId: task.id, criterionId: 'criterion-1',
        satisfied: true, source: 'external-evidence',
      },
      {
        type: 'criterion.mark', taskId: task.id, criterionId: 'criterion-1',
        satisfied: true, source: 'ai-note',
      },
      {
        type: 'task.stage.change', taskId: task.id, stageId: 'self-review',
        source: 'ai-note', summary: 'A note is not a stage transition',
      },
      {
        type: 'progress.add', taskId: task.id, moveToStage: true,
        entry: {
          kind: 'ai-note', summary: 'A note is not a stage transition',
          observedStageId: 'self-review',
        },
      },
    ]

    for (const operation of forbidden) {
      expect(() => harness.execute([operation], AI_ACTOR)).toThrow(PermissionDenied)
    }
    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.commitCount).toBe(0)
    expect(harness.store.listChangeSets()).toEqual([])
  })

  it.each(['done', 'archived', 'discarded'] as const)('records backward conflict evidence for %s tasks without moving', (lifecycle) => {
    const task = makeTask({ templateId: 'development', stageId: 'verify', lifecycle })
    const harness = createCommandHarness([task])

    const result = harness.execute([{
      type: 'progress.add',
      taskId: task.id,
      moveToStage: true,
      entry: {
        kind: 'external-evidence',
        summary: 'Evidence only covers implementation',
        observedStageId: 'implement',
      },
    }], AI_ACTOR)

    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.read().tasks[0]).toMatchObject({ lifecycle, stageId: 'verify', revision: 0 })
    expect(harness.store.read().progressEntries).toHaveLength(1)
    expect(harness.store.read().progressEntries[0]).toMatchObject({
      taskId: task.id,
      kind: 'external-evidence',
      observedStageId: 'implement',
      conflict: true,
    })
    expect(result.changedTaskIds).toEqual([])
    expect(harness.store.getChangeSet(result.changeSetId)?.changes).toHaveLength(1)
  })

  it.each(['done', 'archived', 'discarded'] as const)('rejects stage changes for %s tasks without writing', (lifecycle) => {
    const task = makeTask({ lifecycle, stageId: 'acceptance' })
    const harness = createCommandHarness([task])
    const operations: Operation[] = [
      {
        type: 'task.stage.change', taskId: task.id, stageId: 'work',
        source: 'human-report', summary: 'Attempt to reopen through a stage change',
      },
      {
        type: 'progress.add', taskId: task.id, moveToStage: true,
        entry: { kind: 'human-report', summary: 'Attempt to reopen through a report', observedStageId: 'work' },
      },
    ]

    for (const operation of operations) {
      expect(() => harness.execute([operation])).toThrow(ValidationError)
    }
    expect(harness.store.read().tasks).toEqual([task])
    expect(harness.store.listChangeSets()).toEqual([])
    expect(harness.store.commitCount).toBe(0)
  })

  it('owner accepts or overrides', () => {
    const outsideAcceptance = makeTask({
      criteria: [{ id: 'criterion-1', text: 'Done', required: true, satisfied: true }],
    })
    const outsideHarness = createCommandHarness([outsideAcceptance])
    expect(() => outsideHarness.execute([{
      type: 'task.complete', taskId: outsideAcceptance.id, overrideReason: 'Still not accepted',
    }])).toThrow(ValidationError)
    expect(outsideHarness.store.read().tasks).toEqual([outsideAcceptance])
    expect(outsideHarness.store.commitCount).toBe(0)

    const early = makeTask({
      templateId: 'development',
      stageId: 'verify',
      criteria: [{ id: 'criterion-1', text: 'Final check', required: true, satisfied: false }],
    })
    const earlyHarness = createCommandHarness([early])
    earlyHarness.execute([{
      type: 'task.stage.change', taskId: early.id, stageId: 'acceptance',
      source: 'human-report', summary: 'Owner requests early acceptance',
    }])
    for (const overrideReason of ['', '   ']) {
      expect(() => earlyHarness.execute([{
        type: 'task.complete', taskId: early.id, overrideReason,
      }])).toThrow(ValidationError)
    }
    expect(earlyHarness.store.read().tasks[0].lifecycle).toBe('active')
    expect(earlyHarness.store.commitCount).toBe(1)

    const overrideResult = earlyHarness.execute([{
      type: 'task.complete', taskId: early.id, overrideReason: 'Owner accepts the residual risk',
    }])
    expect(earlyHarness.store.read().tasks[0]).toMatchObject({
      stageId: 'acceptance', lifecycle: 'done',
    })
    expect(recordedEntries(earlyHarness, overrideResult.changeSetId)).toHaveLength(1)
    expect(recordedEntries(earlyHarness, overrideResult.changeSetId)[0]).toMatchObject({
      kind: 'human-report',
      summary: 'Owner completion override: Owner accepts the residual risk',
      conflict: false,
    })
    expect(earlyHarness.store.getChangeSet(overrideResult.changeSetId)?.changes).toHaveLength(2)

    const accepted = makeTask({
      stageId: 'acceptance',
      criteria: [{ id: 'criterion-1', text: 'Done', required: true, satisfied: true }],
    })
    const acceptedHarness = createCommandHarness([accepted])
    acceptedHarness.execute([{ type: 'task.complete', taskId: accepted.id }])
    expect(acceptedHarness.store.read().tasks[0].lifecycle).toBe('done')

    const otherHumanHarness = createCommandHarness([accepted])
    expect(() => otherHumanHarness.execute(
      [{ type: 'task.complete', taskId: accepted.id }],
      { type: 'human', id: 'someone-else' },
    )).toThrow(PermissionDenied)
    expect(otherHumanHarness.store.read().tasks).toEqual([accepted])
  })
})
