// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { InspectorRelations } from '../src/web/components/inspector/InspectorRelations'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { makeTask } from './factories'
import { expandCardSection } from './card-actions'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string, kind: Dependency['kind'] = 'finish-to-start'): Dependency {
  return { id, predecessorId, successorId, kind, source: 'human-report', revision: 0 }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('inspector relationship language and creation', () => {
  it('states both dependency directions, keeps related separate, and removes real relationships', async () => {
    const current = makeTask({ id: 'current', title: '准备装备' })
    const before = makeTask({ id: 'before', title: '确认日期' })
    const after = makeTask({ id: 'after', title: '采购食物' })
    const related = makeTask({ id: 'related', title: '露营清单' })
    const onSelectTask = vi.fn()
    const onCreateRelated = vi.fn()
    const onRemoveRelation = vi.fn()
    const user = userEvent.setup()
    render(<InspectorRelations
      snapshot={snapshot([current, before, after, related], [
        dependency('before-current', 'before', 'current'),
        dependency('current-after', 'current', 'after'),
        dependency('current-related', 'current', 'related', 'related'),
      ])}
      task={current}
      onSelectTask={onSelectTask}
      onCreateRelated={onCreateRelated}
      onRemoveRelation={onRemoveRelation}
    />)

    await user.click(screen.getByRole('button', { name: '该任务依赖于：确认日期' }))
    await user.click(screen.getByRole('button', { name: '采购食物 依赖于该任务' }))
    await user.click(screen.getByRole('button', { name: '关联任务：露营清单' }))
    expect(onSelectTask.mock.calls).toEqual([['before'], ['after'], ['related']])
    expect(screen.queryByText('前置任务：确认日期')).not.toBeInTheDocument()
    expect(screen.queryByText('后续任务：采购食物')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '新建子任务' }))
    await user.click(screen.getByRole('button', { name: '新建前置任务' }))
    await user.click(screen.getByRole('button', { name: '新建后续任务' }))
    await user.click(screen.getByRole('button', { name: '新建关联任务' }))
    expect(onCreateRelated.mock.calls).toEqual([
      ['child', 'current'], ['predecessor', 'current'], ['successor', 'current'], ['related', 'current'],
    ])

    await user.click(screen.getByRole('button', { name: '移除关系：该任务依赖于确认日期' }))
    await user.click(screen.getByRole('button', { name: '移除关系：采购食物依赖于该任务' }))
    await user.click(screen.getByRole('button', { name: '移除关系：关联露营清单' }))
    expect(onRemoveRelation.mock.calls).toEqual([['before-current'], ['current-after'], ['current-related']])
  })

  it('disables child creation for a completed or archived parent in the Inspector too', () => {
    const current = makeTask({ id: 'current', title: '已验收目标', lifecycle: 'done', stageId: 'acceptance' })
    render(<InspectorRelations
      snapshot={snapshot([current])}
      task={current}
      onSelectTask={vi.fn()}
      onCreateRelated={vi.fn()}
    />)

    expect(screen.getByRole('button', { name: '新建子任务' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '新建前置任务' })).toBeEnabled()
  })

  it('uses the guided creation presets in the real App through one shared entry', async () => {
    const current = makeTask({ id: 'current', title: '准备装备' })
    const onCreateRelated = vi.fn()
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snapshot([current])}
      activeAction={null}
      submitCommand={vi.fn()}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
      onCreateRelated={onCreateRelated}
    />)

    // MIGRATED: guided creation presets live in the visible 关系 section.
    expandCardSection('关系')
    await user.click(screen.getByRole('button', { name: '新建前置任务' }))
    expect(onCreateRelated).toHaveBeenCalledWith('predecessor', 'current')
  })
})

describe('blocked progress guidance', () => {
  it('confirms an exceptional forward report without disabling the real progress path', async () => {
    const predecessor = makeTask({ id: 'before', title: '确认日期' })
    const current = makeTask({ id: 'current', title: '准备装备', stageId: 'work' })
    const submitCommand = vi.fn().mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snapshot([predecessor, current], [dependency('before-current', 'before', 'current')])}
      activeAction="progress"
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)

    await user.selectOptions(screen.getByLabelText('汇报所达阶段'), 'acceptance')
    await user.type(screen.getByLabelText('汇报说明'), '装备已提前备齐')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))
    expect(submitCommand).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})

describe('blocked completion and evidence movement', () => {
  it('requires an dismissible confirmation before completing a blocked task', async () => {
    const predecessor = makeTask({ id: 'before', title: '确认日期' })
    const current = makeTask({ id: 'current', title: '准备装备', stageId: 'acceptance' })
    const submitCommand = vi.fn().mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snapshot([predecessor, current], [dependency('before-current', 'before', 'current')])}
      activeAction="complete"
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)

    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('requires the same confirmation before evidence moves blocked work forward', async () => {
    const predecessor = makeTask({ id: 'before', title: '确认日期' })
    const current = makeTask({ id: 'current', title: '准备装备', stageId: 'work' })
    const submitCommand = vi.fn().mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snapshot([predecessor, current], [dependency('before-current', 'before', 'current')])}
      activeAction="evidence"
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)

    await user.type(screen.getByLabelText('进展说明'), '装备照片已核对')
    await user.type(screen.getByLabelText('进展来源'), '现场照片')
    await user.selectOptions(screen.getByLabelText('进展所达阶段'), 'acceptance')
    await user.click(screen.getByLabelText('按进展更新任务阶段'))
    await user.click(screen.getByRole('button', { name: '提交进展记录' }))
    expect(submitCommand).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '提交进展记录' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})

describe('on-demand waiting guidance', () => {
  it('defaults a new external wait to today and explains follow-up without affecting task dependencies', async () => {
    const current = makeTask({ id: 'current', title: '准备装备' })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snapshot([current])}
      activeAction="waiting"
      submitCommand={vi.fn().mockResolvedValue(true)}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)

    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    expect(screen.getByLabelText('等待开始')).toHaveValue(today)
    expect(screen.getByText(/只用于等待系统外的人或事/)).toBeInTheDocument()
    expect(screen.getByText(/系统内任务请建立依赖/)).toBeInTheDocument()
    expect(screen.getByText(/不会自动完成任务/)).toBeInTheDocument()
    expect(screen.getByText('等待说明（可选）')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '取消操作' }))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('keeps waiting fields out of the advanced details editor', () => {
    const current = makeTask({ id: 'current', title: '准备装备' })
    render(<TaskInspector
      task={current}
      snapshot={snapshot([current])}
      activeAction="details"
      submitCommand={vi.fn()}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)

    expect(screen.queryByLabelText('等待对象')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('等待开始')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('下次跟进')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('等待说明')).not.toBeInTheDocument()
  })
})
