// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { ApiError, RevisionConflictError, executeCommand, getSnapshot } from '../src/web/api'
import { TaskCreateButton } from '../src/web/components/TaskCreateButton'
import { TaskEditor } from '../src/web/components/TaskEditor'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return {
    ...actual,
    getSnapshot: vi.fn(),
    executeCommand: vi.fn(),
  }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function makeSnapshot(task: Task, revision = 0): WorkspaceSnapshot {
  return {
    revision,
    tasks: [{ ...task, revision }],
    dependencies: [],
    progressEntries: [],
  }
}

function successfulSubmit() {
  return vi.fn().mockResolvedValue(true)
}

function submittedOperations(submitCommand: ReturnType<typeof successfulSubmit>): Operation[] {
  expect(submitCommand).toHaveBeenCalledTimes(1)
  return submitCommand.mock.calls[0][0] as Operation[]
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('task creation', () => {
  it.each([
    { workflow: '开发流程', templateId: 'development' },
    { workflow: '简单流程', templateId: 'simple' },
  ] as const)('creates a $templateId task through one command batch', async ({ workflow, templateId }) => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskCreateButton submitCommand={submitCommand} />)

    await user.click(screen.getByRole('button', { name: '新建任务' }))
    await user.selectOptions(screen.getByLabelText('工作流'), templateId)
    expect(screen.getByLabelText('工作流')).toHaveTextContent(workflow)
    await user.type(screen.getByLabelText('任务标题'), '迁移接口')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.create',
      input: expect.objectContaining({ title: '迁移接口', templateId }),
    }])
    expect(await waitFor(() => screen.queryByRole('button', { name: '保存修改' }))).not.toBeInTheDocument()
  })

  it('creates all editable planning and waiting fields with native input conversion', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskCreateButton submitCommand={submitCommand} />)

    await user.click(screen.getByRole('button', { name: '新建任务' }))
    await user.type(screen.getByLabelText('任务标题'), '完成迁移')
    await user.type(screen.getByLabelText('期望结果'), '全部接口完成迁移')
    await user.type(screen.getByLabelText('下一行动'), '整理接口清单')
    await user.type(screen.getByLabelText('计划开始'), '2026-11-20')
    await user.type(screen.getByLabelText('计划结束'), '2026-11-25')
    await user.type(screen.getByLabelText('硬截止'), '2026-11-26')
    await user.type(screen.getByLabelText('软提醒'), '2026-11-24')
    await user.type(screen.getByLabelText('预估分钟'), '240')
    await user.type(screen.getByLabelText('剩余分钟'), '120')
    await user.selectOptions(screen.getByLabelText('进度获取方式'), 'hybrid')
    await user.type(screen.getByLabelText('等待对象'), '检视人甲')
    await user.type(screen.getByLabelText('等待开始'), '2026-11-18')
    await user.type(screen.getByLabelText('下次跟进'), '2026-11-21')
    await user.type(screen.getByLabelText('等待说明'), '等待代码检视')
    await user.type(screen.getByLabelText('阻塞的人或工作（每行一项）'), '同事乙\n接口负责人丙')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.create',
      input: {
        title: '完成迁移',
        templateId: 'simple',
        description: '',
        outcome: '全部接口完成迁移',
        nextAction: '整理接口清单',
        priority: 'normal',
        plannedStart: '2026-11-20',
        plannedEnd: '2026-11-25',
        hardDue: '2026-11-26',
        softDue: '2026-11-24',
        estimateMinutes: 240,
        remainingMinutes: 120,
        progressMode: 'hybrid',
        waitingFor: {
          person: '检视人甲',
          since: '2026-11-18',
          nextFollowUp: '2026-11-21',
          note: '等待代码检视',
        },
        blockedPeople: ['同事乙', '接口负责人丙'],
      },
    }])
  })
})

describe('waiting validation', () => {
  it('requires waiting person and start with Chinese field-specific messages before one atomic save', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={null} submitCommand={submitCommand} />)

    await user.type(screen.getByLabelText('任务标题'), '等待检视')
    await user.type(screen.getByLabelText('等待说明'), '等待反馈')
    expect(screen.getByLabelText('等待对象')).toBeRequired()
    expect(screen.getByLabelText('等待开始')).toBeRequired()
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(screen.getByRole('alert')).toHaveTextContent('等待对象不能为空')
    expect(submitCommand).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('等待对象'), '检视人甲')
    await user.click(screen.getByRole('button', { name: '保存修改' }))
    expect(screen.getByRole('alert')).toHaveTextContent('等待开始日期无效')
    expect(submitCommand).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('等待开始'), '2026-11-18')
    await user.click(screen.getByRole('button', { name: '保存修改' }))
    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.create',
      input: expect.objectContaining({
        title: '等待检视',
        waitingFor: {
          person: '检视人甲', since: '2026-11-18', nextFollowUp: null, note: '等待反馈',
        },
      }),
    }])
  })
})

describe('task editing', () => {
  it('edits fields and adds/marks criteria and checklist items in one atomic batch without mutating the task', async () => {
    const task = makeTask({
      title: '原始任务',
      criteria: [{ id: 'criterion-1', text: '代码已检视', required: true, satisfied: false }],
      checklist: [{ id: 'item-1', text: '运行测试', done: false }],
    })
    const original = structuredClone(task)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={task} submitCommand={submitCommand} />)

    expect(screen.getByLabelText('计划开始')).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText('计划开始')).toHaveValue('')
    expect(screen.getByLabelText('预估分钟')).toHaveAttribute('type', 'number')
    expect(screen.getByLabelText('预估分钟')).toHaveValue(null)

    await user.type(screen.getByLabelText('期望结果'), '接口全部可用')
    await user.type(screen.getByLabelText('下一行动'), '提交检视')
    await user.type(screen.getByLabelText('计划开始'), '2026-12-01')
    await user.type(screen.getByLabelText('计划结束'), '2026-12-05')
    await user.type(screen.getByLabelText('预估分钟'), '300')
    await user.type(screen.getByLabelText('剩余分钟'), '180')
    await user.selectOptions(screen.getByLabelText('进度获取方式'), 'ai-verify')
    await user.type(screen.getByLabelText('等待对象'), '检视人')
    await user.type(screen.getByLabelText('等待开始'), '2026-12-02')
    await user.type(screen.getByLabelText('等待说明'), '等待反馈')
    await user.type(screen.getByLabelText('阻塞的人或工作（每行一项）'), '上游负责人')

    await user.click(screen.getByRole('button', { name: '添加完成条件' }))
    await user.type(screen.getByLabelText('完成条件 2'), '文档已更新')
    await user.click(screen.getByLabelText('条件 1 已满足'))
    await user.click(screen.getByLabelText('条件 2 已满足'))
    await user.click(screen.getByRole('button', { name: '添加清单项' }))
    await user.type(screen.getByLabelText('清单项 2'), '更新记录')
    await user.click(screen.getByLabelText('清单项 1 已完成'))
    await user.click(screen.getByLabelText('清单项 2 已完成'))
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    const operations = submittedOperations(submitCommand)
    expect(operations).toHaveLength(6)
    expect(operations[0]).toEqual({
      type: 'task.update',
      taskId: 'task-1',
      patch: {
        outcome: '接口全部可用',
        nextAction: '提交检视',
        plannedStart: '2026-12-01',
        plannedEnd: '2026-12-05',
        estimateMinutes: 300,
        remainingMinutes: 180,
        progressMode: 'ai-verify',
        waitingFor: {
          person: '检视人', since: '2026-12-02', nextFollowUp: null, note: '等待反馈',
        },
        blockedPeople: ['上游负责人'],
      },
    })
    expect(operations).toEqual(expect.arrayContaining([
      {
        type: 'criterion.mark', taskId: 'task-1', criterionId: 'criterion-1',
        satisfied: true, source: 'human-report',
      },
      {
        type: 'criterion.upsert', taskId: 'task-1',
        criterion: { id: expect.any(String), text: '文档已更新', required: true },
      },
      {
        type: 'checklist.upsert', taskId: 'task-1',
        item: { id: 'item-1', text: '运行测试', done: true },
      },
      {
        type: 'checklist.upsert', taskId: 'task-1',
        item: { id: expect.any(String), text: '更新记录', done: true },
      },
    ]))
    const newCriterion = operations.find((operation) =>
      operation.type === 'criterion.upsert' && operation.criterion.text === '文档已更新')
    expect(newCriterion).toBeDefined()
    if (newCriterion?.type !== 'criterion.upsert') throw new Error('Missing new criterion operation')
    expect(operations).toContainEqual({
      type: 'criterion.mark', taskId: 'task-1', criterionId: newCriterion.criterion.id,
      satisfied: true, source: 'human-report',
    })
    expect(task).toEqual(original)
  })

  it('emits only local changes after refreshed props change untouched fields and items', async () => {
    const openingTask = makeTask({
      title: '原始任务',
      outcome: '原始结果',
      nextAction: '原始行动',
      criteria: [{ id: 'criterion-1', text: '原始条件', required: true, satisfied: false }],
      checklist: [{ id: 'item-1', text: '原始清单项', done: false }],
    })
    const refreshedTask = makeTask({
      title: '原始任务',
      outcome: '其他窗口的结果',
      nextAction: '原始行动',
      criteria: [{ id: 'criterion-1', text: '其他窗口的条件', required: false, satisfied: true }],
      checklist: [{ id: 'item-1', text: '其他窗口的清单项', done: true }],
      revision: 1,
    })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { rerender } = render(<TaskEditor task={openingTask} submitCommand={submitCommand} />)

    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '本地修改的行动')
    rerender(<TaskEditor task={refreshedTask} submitCommand={submitCommand} />)
    expect(screen.getByLabelText('期望结果')).toHaveValue('原始结果')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.update',
      taskId: 'task-1',
      patch: { nextAction: '本地修改的行动' },
    }])
  })

  it('converts cleared native date and number inputs to null', async () => {
    const task = makeTask({
      title: '原始任务',
      plannedStart: '2026-11-20', plannedEnd: '2026-11-21',
      hardDue: '2026-11-22', softDue: '2026-11-19',
      estimateMinutes: 90, remainingMinutes: 45,
    })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={task} submitCommand={submitCommand} />)

    for (const label of ['计划开始', '计划结束', '硬截止', '软提醒', '预估分钟', '剩余分钟']) {
      await user.clear(screen.getByLabelText(label))
      expect(screen.getByLabelText(label)).toHaveValue(label.includes('分钟') ? null : '')
    }
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.update',
      taskId: 'task-1',
      patch: {
        plannedStart: null, plannedEnd: null, hardDue: null, softDue: null,
        estimateMinutes: null, remainingMinutes: null,
      },
    }])
  })
})

describe('human workflow controls', () => {
  it('submits a human stage report and keeps external AI advance visibly disabled', async () => {
    const task = makeTask({ templateId: 'development', stageId: 'build' })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={task} submitCommand={submitCommand} />)

    const aiAdvance = screen.getByLabelText('允许 AI 自动推进中间阶段')
    expect(aiAdvance).toBeDisabled()
    expect(screen.getByText('外部 AI 查验将在后续版本接入')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认完成' })).not.toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('汇报所达阶段'), 'self-review')
    await user.type(screen.getByLabelText('汇报说明'), '开发及编译完成')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'progress.add',
      taskId: 'task-1',
      moveToStage: true,
      entry: {
        kind: 'human-report',
        summary: '开发及编译完成',
        observedStageId: 'self-review',
      },
    }])
  })

  it('uses the refreshed stage for an untouched report target', async () => {
    const openingTask = makeTask({ templateId: 'development', stageId: 'build' })
    const refreshedTask: Task = { ...openingTask, stageId: 'review', revision: 1 }
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { rerender } = render(<TaskEditor task={openingTask} submitCommand={submitCommand} />)

    rerender(<TaskEditor task={refreshedTask} submitCommand={submitCommand} />)
    await user.type(screen.getByLabelText('汇报说明'), '同步其他窗口的新阶段')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'progress.add',
      taskId: 'task-1',
      moveToStage: true,
      entry: {
        kind: 'human-report',
        summary: '同步其他窗口的新阶段',
        observedStageId: 'review',
      },
    }])
  })

  it('preserves a deliberately selected report target across snapshot refreshes', async () => {
    const openingTask = makeTask({ templateId: 'development', stageId: 'build' })
    const refreshedTask: Task = { ...openingTask, stageId: 'review', revision: 1 }
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { rerender } = render(<TaskEditor task={openingTask} submitCommand={submitCommand} />)

    await user.selectOptions(screen.getByLabelText('汇报所达阶段'), 'self-review')
    rerender(<TaskEditor task={refreshedTask} submitCommand={submitCommand} />)
    await user.type(screen.getByLabelText('汇报说明'), '保留用户选择的阶段')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'progress.add',
      taskId: 'task-1',
      moveToStage: true,
      entry: {
        kind: 'human-report',
        summary: '保留用户选择的阶段',
        observedStageId: 'self-review',
      },
    }])
  })

  it('requires an override reason for unsatisfied required criteria at acceptance', async () => {
    const task = makeTask({
      stageId: 'acceptance',
      criteria: [{ id: 'criterion-1', text: '所有者验收', required: true, satisfied: false }],
    })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={task} submitCommand={submitCommand} />)

    await user.click(screen.getByRole('button', { name: '确认完成' }))
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('请填写完成覆盖原因')

    await user.type(screen.getByLabelText('完成覆盖原因'), '所有者接受剩余风险')
    await user.click(screen.getByRole('button', { name: '确认完成' }))
    expect(submittedOperations(submitCommand)).toEqual([{
      type: 'task.complete', taskId: 'task-1', overrideReason: '所有者接受剩余风险',
    }])
  })

  it('completes accepted work without an override when required criteria are satisfied', async () => {
    const task = makeTask({
      stageId: 'acceptance',
      criteria: [{ id: 'criterion-1', text: '所有者验收', required: true, satisfied: true }],
    })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<TaskEditor task={task} submitCommand={submitCommand} />)

    expect(screen.queryByLabelText('完成覆盖原因')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认完成' }))
    expect(submittedOperations(submitCommand)).toEqual([{ type: 'task.complete', taskId: 'task-1' }])
  })
})

describe('editor and shell error preservation', () => {
  it('does not emit concurrently edited fields or items when retrying after a revision conflict', async () => {
    const originalTask = makeTask({
      title: '原始任务',
      outcome: '原始结果',
      nextAction: '原始行动',
      criteria: [{ id: 'criterion-1', text: '原始条件', required: true, satisfied: false }],
      checklist: [{ id: 'item-1', text: '原始清单项', done: false }],
    })
    const refreshedTask = makeTask({
      title: '原始任务',
      outcome: '其他窗口的结果',
      nextAction: '原始行动',
      criteria: [{ id: 'criterion-1', text: '其他窗口的条件', required: false, satisfied: true }],
      checklist: [{ id: 'item-1', text: '其他窗口的清单项', done: true }],
    })
    const savedSnapshot = makeSnapshot(makeTask({
      title: '原始任务',
      outcome: '其他窗口的结果',
      nextAction: '本地修改的行动',
      criteria: [{ id: 'criterion-1', text: '其他窗口的条件', required: false, satisfied: true }],
      checklist: [{ id: 'item-1', text: '其他窗口的清单项', done: true }],
    }), 4)
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot(originalTask, 2))
      .mockResolvedValueOnce(makeSnapshot(refreshedTask, 3))
      .mockResolvedValueOnce(savedSnapshot)
    executeCommandMock
      .mockRejectedValueOnce(new RevisionConflictError(2, 3))
      .mockResolvedValueOnce({
        result: { revision: 4, changeSetId: 'change-set-1', changedTaskIds: ['task-1'] },
        snapshot: savedSnapshot,
      })
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: '查看详情：原始任务' }))
    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '本地修改的行动')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('数据已被其他窗口更新，请重试')
    expect(await screen.findByText('当前快照版本：3，共 1 项任务')).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(executeCommandMock.mock.calls[0][0].operations).toEqual([{
      type: 'task.update', taskId: 'task-1', patch: { nextAction: '本地修改的行动' },
    }])

    await user.click(screen.getByRole('button', { name: '保存修改' }))

    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0]).toEqual({
      expectedRevision: 3,
      reason: '编辑任务',
      operations: [{
        type: 'task.update', taskId: 'task-1', patch: { nextAction: '本地修改的行动' },
      }],
    })
    expect(await screen.findByText('当前快照版本：4，共 1 项任务')).toBeInTheDocument()
  })

  it.each([
    {
      name: 'revision conflict',
      error: new RevisionConflictError(2, 3),
      message: '数据已被其他窗口更新，请重试',
    },
    {
      name: 'server validation',
      error: new ApiError('Invalid command envelope', 400),
      message: 'Invalid command envelope',
    },
  ])('preserves the editor draft after a $name', async ({ error, message }) => {
    const originalTask = makeTask({ title: '原始任务', outcome: '原始结果', nextAction: '原始行动' })
    getSnapshotMock.mockResolvedValue(makeSnapshot(originalTask, 2))
    if (error instanceof RevisionConflictError) {
      getSnapshotMock
        .mockResolvedValueOnce(makeSnapshot(originalTask, 2))
        .mockResolvedValueOnce(makeSnapshot(originalTask, 3))
    }
    executeCommandMock.mockRejectedValue(error)
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('button', { name: '查看详情：原始任务' }))
    const outcome = screen.getByLabelText('期望结果')
    await user.clear(outcome)
    await user.type(outcome, '尚未保存的新结果')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(outcome).toHaveValue('尚未保存的新结果')
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(executeCommandMock.mock.calls[0][0].operations).toEqual([{
      type: 'task.update', taskId: 'task-1', patch: { outcome: '尚未保存的新结果' },
    }])
  })
})
