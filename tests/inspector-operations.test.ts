import { describe, expect, it } from 'vitest'
import {
  buildChecklistToggleOperation,
  buildCompletionOperation,
  buildCriterionToggleOperation,
  buildEvidenceOperation,
  buildProgressOperation,
  buildTaskEditOperations,
  editableTaskKeys,
  editorProgressValueError,
  makeEditorDraft,
  validateWaitingDraft,
} from '../src/web/components/inspector/inspector-operations'
import type { Task } from '../src/shared/model'
import { PROGRESS_VALUE_ERROR } from '../src/shared/progress-pair'
import { makeTask } from './factories'

describe('inspector opening-baseline operation builders', () => {
  it('diffs against the immutable opening task and emits only active section keys', () => {
    const opening = makeTask({
      title: '打开时标题', outcome: '打开时结果', nextAction: '打开时行动',
      waitingFor: { person: '原等待人', since: '2026-11-18', nextFollowUp: null, note: '' },
    })
    const draft = {
      ...makeEditorDraft(opening),
      title: '本地标题',
      nextAction: '本地行动',
      waitingNextFollowUp: '2026-11-22',
    }

    expect(buildTaskEditOperations(opening, draft, opening.criteria, opening.checklist, ['waitingFor'])).toEqual([{
      type: 'task.update',
      taskId: opening.id,
      patch: {
        waitingFor: {
          person: '原等待人', since: '2026-11-18', nextFollowUp: '2026-11-22', note: '',
        },
      },
    }])
    expect(buildTaskEditOperations(opening, draft, opening.criteria, opening.checklist, ['title', 'nextAction'])).toEqual([{
      type: 'task.update',
      taskId: opening.id,
      patch: { title: '本地标题', nextAction: '本地行动' },
    }])
    expect(opening.title).toBe('打开时标题')
  })

  it('excludes the legacy outcome from the editable inspector fields', () => {
    expect(editableTaskKeys).not.toContain('outcome')
    expect(makeEditorDraft(makeTask({ outcome: '旧结果' }))).not.toHaveProperty('outcome')
    const opening = makeTask({ outcome: '旧结果', nextAction: '旧行动' })
    const draft = { ...makeEditorDraft(opening), nextAction: '新行动' }
    expect(buildTaskEditOperations(opening, draft, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: opening.id, patch: { nextAction: '新行动' } },
    ])
  })

  it('returns no operation when the active section is unchanged', () => {
    const task = makeTask({ title: '未修改', nextAction: '保持原样' })
    const draft = makeEditorDraft(task)

    expect(buildTaskEditOperations(task, draft, task.criteria, task.checklist, ['title', 'nextAction'])).toEqual([])
  })

  it('preserves criterion and checklist opening-baseline diffs for the legacy editor', () => {
    const opening = makeTask({
      criteria: [{ id: 'criterion', text: '原始条件', required: true, satisfied: false }],
      checklist: [{ id: 'item', text: '原始清单', done: false }],
    })
    const draft = makeEditorDraft(opening)

    expect(buildTaskEditOperations(
      opening,
      draft,
      [{ id: 'criterion', text: '其他窗口不会覆盖', required: true, satisfied: true }],
      [{ id: 'item', text: '其他窗口不会覆盖', done: true }],
    )).toEqual([
      {
        type: 'criterion.upsert', taskId: opening.id,
        criterion: { id: 'criterion', text: '其他窗口不会覆盖', required: true },
      },
      {
        type: 'criterion.mark', taskId: opening.id, criterionId: 'criterion', satisfied: true, source: 'human-report',
      },
      {
        type: 'checklist.upsert', taskId: opening.id,
        item: { id: 'item', text: '其他窗口不会覆盖', done: true },
      },
    ])
  })

  it('validates partial waiting input before any command is built', () => {
    const task = makeTask()
    expect(validateWaitingDraft({ ...makeEditorDraft(task), waitingNote: '只有说明' })).toBe(
      '等待对象不能为空，请填写等待对象或清空所有等待字段。',
    )
    expect(validateWaitingDraft({ ...makeEditorDraft(task), waitingPerson: '王检视' })).toBe(
      '等待开始日期无效，请填写有效的 YYYY-MM-DD 日期。',
    )
    expect(validateWaitingDraft({
      ...makeEditorDraft(task), waitingPerson: '王检视', waitingSince: '2026-11-18',
    })).toBeNull()
  })

  it('builds real progress and external evidence operations', () => {
    expect(buildProgressOperation('task-1', {
      summary: '人工汇报', stageId: 'review', moveToStage: true,
    })).toEqual({
      type: 'progress.add', taskId: 'task-1', moveToStage: true,
      entry: { kind: 'human-report', summary: '人工汇报', observedStageId: 'review' },
    })
    expect(buildEvidenceOperation('task-1', {
      summary: 'CI 通过', stageId: 'verify', moveToStage: false,
      label: 'CI #9', kind: 'ci', url: 'https://example.test/9', externalId: '9',
      observedAt: '2026-11-19T08:00',
    })).toEqual({
      type: 'progress.add', taskId: 'task-1', moveToStage: false,
      entry: {
        kind: 'external-evidence', summary: 'CI 通过', observedStageId: 'verify',
        externalRef: { kind: 'ci', label: 'CI #9', url: 'https://example.test/9', externalId: '9' },
        observedAt: new Date('2026-11-19T08:00').toISOString(),
      },
    })
  })

  it('builds human toggles and trims only a required completion override', () => {
    expect(buildChecklistToggleOperation(makeTask({
      id: 'task-1', checklist: [{ id: 'item', text: '测试', done: false }],
    }), 'item')).toEqual({
      type: 'checklist.upsert', taskId: 'task-1', item: { id: 'item', text: '测试', done: true },
    })
    expect(buildCriterionToggleOperation('task-1', 'criterion', false)).toEqual({
      type: 'criterion.mark', taskId: 'task-1', criterionId: 'criterion', satisfied: false, source: 'human-report',
    })
    expect(buildCompletionOperation('task-1', true, '  所有者承担风险  ')).toEqual({
      type: 'task.complete', taskId: 'task-1', overrideReason: '所有者承担风险',
    })
    expect(buildCompletionOperation('task-1', false, '不应发送')).toEqual({
      type: 'task.complete', taskId: 'task-1',
    })
  })
})

describe('inspector progress fields', () => {
  it('carries progress into the draft as strings', () => {
    expect(makeEditorDraft(makeTask({ progressCurrent: 3, progressTotal: 5 })))
      .toMatchObject({ progressCurrent: '3', progressTotal: '5' })
    expect(makeEditorDraft(makeTask())).toMatchObject({ progressCurrent: '', progressTotal: '' })
  })

  it('emits both progress keys only when they change', () => {
    const opening = makeTask({ id: 'task-1', progressCurrent: 3, progressTotal: 5 })
    const unchanged = makeEditorDraft(opening)
    expect(buildTaskEditOperations(opening, unchanged, opening.criteria, opening.checklist)).toEqual([])

    const changed = { ...unchanged, progressCurrent: '4', progressTotal: '6' }
    expect(buildTaskEditOperations(opening, changed, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: 'task-1', patch: { progressCurrent: 4, progressTotal: 6 } },
    ])

    const cleared = { ...unchanged, progressCurrent: '', progressTotal: '' }
    expect(buildTaskEditOperations(opening, cleared, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: 'task-1', patch: { progressCurrent: null, progressTotal: null } },
    ])
  })

  it('treats a task stored without progress fields as unchanged', () => {
    const opening = makeTask({ id: 'legacy', title: '旧任务' })
    delete (opening as Partial<Task>).progressCurrent
    delete (opening as Partial<Task>).progressTotal

    expect(buildTaskEditOperations(opening, makeEditorDraft(opening), opening.criteria, opening.checklist)).toEqual([])
    // A real edit still emits only what changed.
    const draft = { ...makeEditorDraft(opening), title: '新标题' }
    expect(buildTaskEditOperations(opening, draft, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: 'legacy', patch: { title: '新标题' } },
    ])
  })

  it('treats other missing nullable fields as unchanged', () => {
    const opening = makeTask({ id: 'legacy', title: '旧任务' })
    delete (opening as Partial<Task>).estimateMinutes

    expect(buildTaskEditOperations(opening, makeEditorDraft(opening), opening.criteria, opening.checklist)).toEqual([])
  })

  it('reports a progress value that is not a whole number', () => {
    const draft = makeEditorDraft(makeTask())
    expect(editorProgressValueError(draft)).toBeNull()
    expect(editorProgressValueError({ ...draft, progressCurrent: '3', progressTotal: '5' })).toBeNull()
    expect(editorProgressValueError({ ...draft, progressCurrent: '7', progressTotal: '5' })).toBeNull()
    expect(editorProgressValueError({ ...draft, progressCurrent: '3', progressTotal: '' })).toBeNull()
    expect(editorProgressValueError({ ...draft, progressCurrent: '1.5', progressTotal: '5' })).toBe(PROGRESS_VALUE_ERROR)
    expect(editorProgressValueError({ ...draft, progressCurrent: '-1', progressTotal: '5' })).toBe(PROGRESS_VALUE_ERROR)
  })

  it('normalizes the progress fields it emits', () => {
    const opening = makeTask({ id: 'p', title: '排查任务' })
    const currentOnly = { ...makeEditorDraft(opening), progressCurrent: '3' }
    expect(buildTaskEditOperations(opening, currentOnly, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 3 } },
    ])
    const totalOnly = { ...makeEditorDraft(opening), progressTotal: '5' }
    expect(buildTaskEditOperations(opening, totalOnly, opening.criteria, opening.checklist)).toEqual([
      { type: 'task.update', taskId: 'p', patch: { progressCurrent: 0, progressTotal: 5 } },
    ])
  })
})
