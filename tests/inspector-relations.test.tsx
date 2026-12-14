// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { ComposerContext } from '../src/web/components/inspector/composer-dirty'
import { buildRelationAdjustOperations } from '../src/web/components/inspector/inspector-operations'
import { CardSections } from '../src/web/components/inspector/CardSections'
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

    await user.click(screen.getByRole('button', { name: '依赖于：确认日期' }))
    await user.click(screen.getByRole('button', { name: '被依赖：采购食物' }))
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

    await user.click(screen.getByRole('button', { name: '移除关系：依赖于确认日期' }))
    await user.click(screen.getByRole('button', { name: '移除关系：被依赖采购食物' }))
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

type ChangeParent = (parentId: string | null, order: number) => Promise<boolean>
type Submit = (operations: Operation[], reason?: string) => Promise<boolean>

/** Two top-level parents, a child with a sibling and a grandchild chain, and closed candidates. */
function hierarchy() {
  const p1 = makeTask({ id: 'p1', title: '上级一', order: 0 })
  const p2 = makeTask({ id: 'p2', title: '上级二', order: 3 })
  const current = makeTask({ id: 'c', parentId: 'p1', title: '要改上级的任务', order: 0 })
  const sibling = makeTask({ id: 'c2', parentId: 'p1', title: '同级任务', order: 1 })
  const child = makeTask({ id: 'c3', parentId: 'c', title: '子任务', order: 0 })
  const grandchild = makeTask({ id: 'c4', parentId: 'c3', title: '孙任务', order: 0 })
  const p2Child = makeTask({ id: 'p2c', parentId: 'p2', title: '上级二的现有子任务', order: 0 })
  const done = makeTask({ id: 'd', title: '已完成的候选', lifecycle: 'done', order: 5 })
  const archived = makeTask({ id: 'a', title: '已归档的候选', lifecycle: 'archived', order: 8 })
  const tasks = [p1, p2, current, sibling, child, grandchild, p2Child, done, archived]
  return { tasks, current, sibling, snap: snapshot(tasks, [dependency('dep-done-c', 'd', 'c')]) }
}

function renderRelations(onChangeParent: ChangeParent = vi.fn<ChangeParent>().mockResolvedValue(true)) {
  const { current, snap } = hierarchy()
  render(<InspectorRelations
    snapshot={snap}
    task={current}
    onSelectTask={vi.fn()}
    onCreateRelated={vi.fn()}
    onRemoveRelation={vi.fn()}
    onChangeParent={onChangeParent}
  />)
  return { onChangeParent }
}

function renderSections(options: {
  task?: Task
  snapshot?: WorkspaceSnapshot
  submitCommand?: Mock<Submit>
  onDirtyChange?: (dirty: boolean) => void
  submitting?: boolean
} = {}) {
  const { current, snap } = hierarchy()
  const submitCommand = options.submitCommand ?? vi.fn<Submit>().mockResolvedValue(true)
  const onDirtyChange = options.onDirtyChange ?? vi.fn()
  const props = {
    task: options.task ?? current,
    snapshot: options.snapshot ?? snap,
    entries: [],
    submitCommand,
    submitting: options.submitting ?? false,
    onSelectTask: vi.fn(),
    onCreateRelated: vi.fn(),
    onDirtyChange,
    dynamicsOpen: false,
    dynamicsPanelId: 'dyn-panel',
  }
  const view = render(<CardSections {...props} />)
  return {
    ...view,
    submitCommand,
    onDirtyChange,
    rerenderTask: (task: Task) => view.rerender(<CardSections {...props} task={task} />),
    rerenderSnapshot: (snapshot: WorkspaceSnapshot) => view.rerender(<CardSections {...props} snapshot={snapshot} />),
  }
}

function relationsHead(): HTMLElement {
  const head = document.querySelector<HTMLElement>(
    '.task-card-sections > .task-card-section[data-section-id="relations"] .task-card-section-head',
  )
  if (!head) throw new Error('Missing relations section head')
  return head
}

async function openParentForm(user: ReturnType<typeof userEvent.setup>): Promise<HTMLSelectElement> {
  await user.click(screen.getByRole('button', { name: '更改上级' }))
  return screen.getByLabelText('上级任务') as HTMLSelectElement
}

describe('changing an existing task parent from the relations section', () => {
  it('does not offer 更改上级 without a card submit handler', () => {
    const { current, snap } = hierarchy()
    render(<InspectorRelations snapshot={snap} task={current} onSelectTask={vi.fn()} onCreateRelated={vi.fn()} />)
    expect(screen.getByRole('button', { name: '上级任务：上级一' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更改上级' })).not.toBeInTheDocument()
  })

  it('offers 更改上级 next to the current parent', async () => {
    const { onChangeParent } = renderRelations()
    const user = userEvent.setup()
    expect(screen.getByRole('button', { name: '上级任务：上级一' })).toBeInTheDocument()
    const change = screen.getByRole('button', { name: '更改上级' })
    expect(change).toHaveClass('secondary-button')
    const select = await openParentForm(user)
    expect(select).toHaveValue('p1')
    expect(document.activeElement).toBe(select)
    expect(screen.getByText('只改归属，依赖关系不变')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更改上级' })).not.toBeInTheDocument()
    expect(onChangeParent).not.toHaveBeenCalled()
  })

  it('excludes the task itself and its descendants and disables closed candidates', async () => {
    renderRelations()
    const user = userEvent.setup()
    const select = await openParentForm(user)
    const options = Array.from(select.options)
    expect(options.map((option) => option.value)).toContain('')
    for (const excluded of ['c', 'c3', 'c4']) {
      expect(options.map((option) => option.value)).not.toContain(excluded)
    }
    const done = options.find((option) => option.value === 'd')
    expect(done?.disabled).toBe(true)
    expect(done?.textContent).toContain('需先重开')
    const archived = options.find((option) => option.value === 'a')
    expect(archived?.disabled).toBe(true)
    expect(archived?.textContent).toContain('需先恢复')
    expect(options.find((option) => option.value === 'p1')?.disabled).toBe(false)
    expect(select).toHaveValue('p1')
  })

  it('submits task.move with the target\'s next order', async () => {
    const view = renderSections()
    const user = userEvent.setup()
    expandCardSection('关系')
    let select = await openParentForm(user)
    await user.selectOptions(select, 'p2')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'c', parentId: 'p2', order: 1 },
    ], '更改上级任务'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '更改上级' }))

    // No-op confirm: an unchanged selection closes the form without any command.
    select = await openParentForm(user)
    expect(select).toHaveValue('p1')
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()

    select = await openParentForm(user)
    await user.selectOptions(select, '')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenLastCalledWith([
      { type: 'task.move', taskId: 'c', parentId: null, order: 9 },
    ], '更改上级任务'))
    expect(view.submitCommand).toHaveBeenCalledTimes(2)
    // Only the parent changes: no dependency operation is ever submitted.
    expect(view.submitCommand.mock.calls.flatMap(([operations]) => operations).every((op) => op.type === 'task.move')).toBe(true)
  })

  it('cancels without submitting', async () => {
    const { onChangeParent } = renderRelations()
    const user = userEvent.setup()
    const select = await openParentForm(user)
    await user.selectOptions(select, 'p2')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()
    expect(onChangeParent).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '更改上级' }))
    expect(screen.getByRole('button', { name: '上级任务：上级一' })).toBeInTheDocument()
  })

  it('keeps the selection and stays open when the move is rejected', async () => {
    const submitCommand = vi.fn<Submit>().mockResolvedValue(false)
    renderSections({ submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openParentForm(user)
    await user.selectOptions(select, 'p2')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('上级任务')).toHaveValue('p2')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '更改上级' })).not.toBeInTheDocument()
  })

  it('joins the card dirty union while the selection differs and clears on 取消', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onClose = vi.fn()
    const { current, snap } = hierarchy()
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snap}
      activeAction={null}
      submitCommand={vi.fn<Submit>().mockResolvedValue(true)}
      submitting={false}
      onActionChange={vi.fn()}
      onClose={onClose}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)
    expandCardSection('关系')
    await openParentForm(user)
    await user.selectOptions(screen.getByLabelText('上级任务'), 'p2')
    // The re-parent form is a plain form: Ctrl+S never targets it.
    expect(document.querySelectorAll('form.card-composer[data-composer-dirty="true"]')).toHaveLength(0)
    expect(document.querySelector('.inspector-parent-form')).not.toHaveClass('card-composer')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '取消' }))
    confirm.mockClear()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('resets the open form and dirty report when the card switches tasks', async () => {
    const onDirtyChange = vi.fn()
    const view = renderSections({ onDirtyChange })
    const user = userEvent.setup()
    expandCardSection('关系')
    await openParentForm(user)
    await user.selectOptions(screen.getByLabelText('上级任务'), 'p2')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    const { current, sibling } = hierarchy()
    expect(current.id).not.toBe(sibling.id)
    view.rerenderTask(sibling)
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expandCardSection('关系')
    expect(screen.getByRole('button', { name: '更改上级' })).toBeInTheDocument()
    const select = await openParentForm(user)
    expect(select).toHaveValue('p1')
  })

  it('keeps a dirty 更改上级 draft mounted when 关系 is collapsed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onClose = vi.fn()
    const { current, snap } = hierarchy()
    const user = userEvent.setup()
    render(<TaskInspector
      task={current}
      snapshot={snap}
      activeAction={null}
      submitCommand={vi.fn<Submit>().mockResolvedValue(true)}
      submitting={false}
      onActionChange={vi.fn()}
      onClose={onClose}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />)
    expandCardSection('关系')
    await openParentForm(user)
    await user.selectOptions(screen.getByLabelText('上级任务'), 'p2')

    fireEvent.click(relationsHead())
    expect(relationsHead()).toHaveAttribute('aria-expanded', 'false')
    const hiddenSelect = screen.getByLabelText('上级任务')
    expect(hiddenSelect).toBeInTheDocument()
    expect(hiddenSelect).not.toBeVisible()
    expect(hiddenSelect).toHaveValue('p2')
    confirm.mockClear()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(relationsHead())
    expect(screen.getByLabelText('上级任务')).toHaveValue('p2')
    await user.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(relationsHead())
    expect(document.querySelector('.task-card-section[data-section-id="relations"] .inspector-relations')).toBeNull()
    confirm.mockClear()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('associates the help text with the parent select', async () => {
    renderRelations()
    const user = userEvent.setup()
    await openParentForm(user)
    expect(screen.getByLabelText('上级任务')).toHaveAccessibleDescription('只改归属，依赖关系不变')
  })

  it('appends after gapped sibling orders rather than using the child count', async () => {
    const { snap } = hierarchy()
    const gap = makeTask({ id: 'p2c2', parentId: 'p2', title: '上级二的另一子任务', order: 5 })
    const submitCommand = vi.fn<Submit>().mockResolvedValue(true)
    renderSections({ snapshot: snapshot([...snap.tasks, gap], snap.dependencies), submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    await openParentForm(user)
    await user.selectOptions(screen.getByLabelText('上级任务'), 'p2')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'c', parentId: 'p2', order: 6 },
    ], '更改上级任务'))
  })

  it('drops a dangling parent without reporting dirty or submitting', async () => {
    const { current, snap } = hierarchy()
    const ghost = makeTask({ ...current, parentId: 'ghost' })
    const submitCommand = vi.fn<Submit>().mockResolvedValue(true)
    const onDirtyChange = vi.fn()
    renderSections({ task: ghost, submitCommand, onDirtyChange })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openParentForm(user)
    expect(select).toHaveValue('')
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()
  })

  it('normalises a stale selection when the chosen parent vanishes', async () => {
    const { snap } = hierarchy()
    const submitCommand = vi.fn<Submit>().mockResolvedValue(true)
    const onDirtyChange = vi.fn()
    const view = renderSections({ submitCommand, onDirtyChange })
    const user = userEvent.setup()
    expandCardSection('关系')
    await openParentForm(user)
    await user.selectOptions(screen.getByLabelText('上级任务'), 'p2')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    const withoutP2 = snapshot(
      snap.tasks.filter((task) => task.id !== 'p2')
        .map((task) => task.parentId === 'p2' ? { ...task, parentId: null } : task),
      snap.dependencies,
    )
    view.rerenderSnapshot(withoutP2)
    expect(screen.getByLabelText('上级任务')).toHaveValue('p1')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('上级任务')).not.toBeInTheDocument()
  })

  function parentOption(id: string): HTMLOptionElement {
    const found = Array.from((screen.getByLabelText('上级任务') as HTMLSelectElement).options)
      .find((option) => option.value === id)
    if (!found) throw new Error(`Missing parent option: ${id}`)
    return found
  }

  it('disables a parent that the task or one of its descendants depends on', async () => {
    const a = makeTask({ id: 'a', title: '被移动任务 A' })
    const aChild = makeTask({ id: 'a-child', parentId: 'a', title: 'A 的子任务' })
    const b = makeTask({ id: 'b', title: '前置 B' })
    const bChild = makeTask({ id: 'b-child', parentId: 'b', title: 'B 的子任务' })
    const c = makeTask({ id: 'c', title: '子任务的前置 C' })
    const cChild = makeTask({ id: 'c-child', parentId: 'c', title: 'C 的子任务' })
    const free = makeTask({ id: 'free', title: '无关任务' })
    const onChangeParent = vi.fn<ChangeParent>().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<InspectorRelations
      snapshot={snapshot([a, aChild, b, bChild, c, cChild, free], [
        dependency('b-a', 'b', 'a'), dependency('c-a-child', 'c', 'a-child'),
      ])}
      task={a}
      onSelectTask={vi.fn()}
      onChangeParent={onChangeParent}
    />)

    const select = await openParentForm(user)
    for (const id of ['b', 'b-child', 'c', 'c-child']) {
      expect(parentOption(id).disabled).toBe(true)
      expect(parentOption(id).textContent).toContain('（与依赖关系冲突）')
    }
    expect(parentOption('free').disabled).toBe(false)
    expect(parentOption('free').textContent).not.toContain('与依赖关系冲突')

    // An unrelated candidate is still selectable and submittable.
    await user.selectOptions(select, 'free')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(onChangeParent).toHaveBeenCalledWith('free', 0))
    expect(onChangeParent).toHaveBeenCalledTimes(1)
  })

  it('disables a parent that depends on the task or one of its descendants', async () => {
    const a = makeTask({ id: 'a', title: '被移动任务 A' })
    const c = makeTask({ id: 'c', parentId: 'a', title: 'A 的子任务 C' })
    const pParent = makeTask({ id: 'p-parent', title: 'P 的上级' })
    const p = makeTask({ id: 'p', parentId: 'p-parent', title: '依赖 C 的候选 P' })
    const pChild = makeTask({ id: 'p-child', parentId: 'p', title: 'P 的子任务' })
    const free = makeTask({ id: 'free', title: '无关任务' })
    const user = userEvent.setup()
    render(<InspectorRelations
      snapshot={snapshot([a, c, pParent, p, pChild, free], [dependency('c-p', 'c', 'p')])}
      task={a}
      onSelectTask={vi.fn()}
      onChangeParent={vi.fn<ChangeParent>().mockResolvedValue(true)}
    />)

    await openParentForm(user)
    for (const id of ['p', 'p-child']) {
      expect(parentOption(id).disabled).toBe(true)
      expect(parentOption(id).textContent).toContain('（与依赖关系冲突）')
    }
    expect(parentOption('p-parent').disabled).toBe(false)
    expect(parentOption('p-parent').textContent).not.toContain('与依赖关系冲突')
    expect(parentOption('free').disabled).toBe(false)
  })

  it('refuses a parent that became conflicting while the form was open', async () => {
    const a = makeTask({ id: 'a', title: '被移动任务 A' })
    const p = makeTask({ id: 'p', title: '候选 P' })
    const tasks = [a, p]
    const onChangeParent = vi.fn<ChangeParent>().mockResolvedValue(true)
    const props = (currentSnapshot: WorkspaceSnapshot) => ({
      snapshot: currentSnapshot, task: a, onSelectTask: vi.fn(), onChangeParent,
    })
    const view = render(<InspectorRelations {...props(snapshot(tasks))} />)
    const user = userEvent.setup()
    const select = await openParentForm(user)
    await user.selectOptions(select, 'p')
    expect(select).toHaveValue('p')

    // The edge appears while the form is open (another tab, undo or a refresh).
    view.rerender(<InspectorRelations {...props(snapshot(tasks, [dependency('p-a', 'p', 'a')]))} />)
    await user.click(screen.getByRole('button', { name: '确认' }))

    expect(onChangeParent).not.toHaveBeenCalled()
    const form = document.querySelector<HTMLElement>('.inspector-parent-form')!
    expect(within(form).getByRole('alert')).toHaveTextContent('上级不能是它依赖或依赖它的任务')
    expect(screen.getByLabelText('上级任务')).toHaveValue('p')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
  })

  it('disables a transitive parent deadlock but keeps the safe candidates', async () => {
    // X → Y, E → O, O → X with Q under Y and E under T; moving T under Q
    // makes E wait for X while X → O → E and Y/Q wait for E.
    const x = makeTask({ id: 'x', title: '候选 X' })
    const y = makeTask({ id: 'y', title: '候选 Y' })
    const q = makeTask({ id: 'q', parentId: 'y', title: '候选 Q' })
    const t = makeTask({ id: 't', title: '被移动任务 T' })
    const e = makeTask({ id: 'e', parentId: 't', title: '子任务 E' })
    const o = makeTask({ id: 'o', title: '候选 O' })
    const free = makeTask({ id: 'free', title: '无关任务' })
    const pParent = makeTask({ id: 'p-parent', title: '安全候选' })
    const user = userEvent.setup()
    render(<InspectorRelations
      snapshot={snapshot([x, y, q, t, e, o, free, pParent], [
        dependency('x-y', 'x', 'y'), dependency('e-o', 'e', 'o'), dependency('o-x', 'o', 'x'),
      ])}
      task={t}
      onSelectTask={vi.fn()}
      onChangeParent={vi.fn<ChangeParent>().mockResolvedValue(true)}
    />)

    await openParentForm(user)
    for (const id of ['q', 'x', 'y']) {
      expect(parentOption(id).disabled, id).toBe(true)
      expect(parentOption(id).textContent, id).toContain('（与依赖关系冲突）')
    }
    for (const id of ['free', 'p-parent']) {
      expect(parentOption(id).disabled, id).toBe(false)
      expect(parentOption(id).textContent, id).not.toContain('与依赖关系冲突')
    }
  })

  it('does not grey out unrelated parents because of a cycle elsewhere in the snapshot', async () => {
    const a = makeTask({ id: 'a', title: '环 A' })
    const b = makeTask({ id: 'b', title: '环 B' })
    const t = makeTask({ id: 't', title: '被移动任务' })
    const free = makeTask({ id: 'free', title: '无关任务' })
    const user = userEvent.setup()
    render(<InspectorRelations
      snapshot={snapshot([a, b, t, free], [dependency('a-b', 'a', 'b'), dependency('b-a', 'b', 'a')])}
      task={t}
      onSelectTask={vi.fn()}
      onChangeParent={vi.fn<ChangeParent>().mockResolvedValue(true)}
    />)
    await openParentForm(user)
    expect(parentOption('free').disabled).toBe(false)
  })
})

type AddType = 'depends-on' | 'blocks' | 'related'
type AddRelation = (otherId: string, type: AddType) => Promise<boolean>

/**
 * A neutral open candidate, an ancestor/descendant, an effective-cycle candidate,
 * a closed candidate and tasks that already share an edge with the current task.
 */
function addFixture() {
  const p = makeTask({ id: 'p', title: '上级任务' })
  const current = makeTask({ id: 'a', title: '当前任务', parentId: 'p' })
  const child = makeTask({ id: 'child', title: '下级任务', parentId: 'a' })
  const free = makeTask({ id: 'free', title: '无关系的任务' })
  const b = makeTask({ id: 'b', title: '中间任务' })
  const x = makeTask({ id: 'x', title: '成环候选' })
  const archived = makeTask({ id: 'archived', title: '已归档的任务', lifecycle: 'archived' })
  const linked = makeTask({ id: 'linked', title: '已关联的任务' })
  const snap = snapshot([p, current, child, free, b, x, archived, linked], [
    dependency('a-b', 'a', 'b'),
    dependency('b-x', 'b', 'x'),
    dependency('a-linked', 'a', 'linked', 'related'),
  ])
  return { current, snap }
}

function renderAddRelation(options: {
  onAddRelation?: Mock<AddRelation>
  submitting?: boolean
} = {}) {
  const { current, snap } = addFixture()
  const onAddRelation = options.onAddRelation ?? vi.fn<AddRelation>().mockResolvedValue(true)
  const view = render(<InspectorRelations
    snapshot={snap}
    task={current}
    onSelectTask={vi.fn()}
    onCreateRelated={vi.fn()}
    onRemoveRelation={vi.fn()}
    onAddRelation={onAddRelation}
    submitting={options.submitting ?? false}
  />)
  return { ...view, onAddRelation, current, snap }
}

function renderAddSections(options: {
  submitCommand?: Mock<Submit>
  onDirtyChange?: (dirty: boolean) => void
} = {}) {
  const { current, snap } = addFixture()
  return {
    ...renderSections({
      task: current,
      snapshot: snap,
      submitCommand: options.submitCommand,
      onDirtyChange: options.onDirtyChange,
    }),
    snap, current,
  }
}

function taskSelect(): HTMLSelectElement {
  return screen.getByLabelText('选择任务') as HTMLSelectElement
}

function typeSelect(): HTMLSelectElement {
  return screen.getByLabelText('关系类型') as HTMLSelectElement
}

function typeOption(type: AddType): HTMLOptionElement {
  const found = Array.from(typeSelect().options).find((option) => option.value === type)
  if (!found) throw new Error(`Missing relation type option: ${type}`)
  return found
}

function addTrigger(): HTMLElement {
  return screen.getByRole('button', { name: '＋ 添加关系' })
}

describe('adding a relation to an existing task from the relations section', () => {
  it('does not offer 添加关系 without onAddRelation', () => {
    const { current, snap } = addFixture()
    render(<InspectorRelations snapshot={snap} task={current} onSelectTask={vi.fn()} />)
    expect(screen.getByRole('heading', { name: '依赖与关联' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '＋ 添加关系' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('选择任务')).not.toBeInTheDocument()
  })

  it('adds a relation to an existing task', async () => {
    const submitCommand = vi.fn<Submit>().mockResolvedValue(true)
    const view = renderSections({ submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    const trigger = addTrigger()
    expect(trigger).toHaveClass('secondary-button')
    await user.click(trigger)
    expect(document.activeElement).toBe(taskSelect())
    await user.selectOptions(taskSelect(), 'p2')
    await user.selectOptions(typeSelect(), 'blocks')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([{
      type: 'dependency.add', predecessorId: 'c', successorId: 'p2',
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    }], '添加任务关系'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('选择任务')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(addTrigger())
  })

  it('hides the task itself and already related tasks from the picker', async () => {
    renderAddRelation()
    const user = userEvent.setup()
    await user.click(addTrigger())
    const values = Array.from(taskSelect().options).map((option) => option.value)
    expect(values).toContain('')
    expect(values).toContain('free')
    expect(values).toContain('x')
    expect(values).not.toContain('a')
    expect(values).not.toContain('b')
    expect(values).not.toContain('linked')
    expect(taskSelect().options[0].textContent).toMatch(/选择任务/)
    expect(screen.getByRole('button', { name: '确认' })).toBeDisabled()
  })

  it('disables a type that would deadlock or cycle and shows the reason', async () => {
    renderAddRelation()
    const user = userEvent.setup()
    await user.click(addTrigger())
    expect(typeSelect()).toBeDisabled()
    expect(typeSelect()).toHaveValue('depends-on')
    // The type labels are the plain 依赖于 / 被依赖 / 关联（不阻塞）.
    expect(typeOption('depends-on').textContent).toBe('依赖于')
    expect(typeOption('blocks').textContent).toBe('被依赖')
    expect(typeOption('related').textContent).toBe('关联（不阻塞）')
    expect(screen.getByRole('button', { name: '确认' })).toBeDisabled()

    // A cycle candidate: depends-on is out, blocks is the first enabled type.
    await user.selectOptions(taskSelect(), 'x')
    expect(typeSelect()).toBeEnabled()
    expect(typeOption('depends-on').disabled).toBe(true)
    expect(typeOption('depends-on').textContent).toBe('依赖于（会形成循环）')
    expect(typeSelect()).toHaveValue('blocks')

    // A lineage candidate: both dependency types are out, related is available.
    await user.selectOptions(taskSelect(), 'p')
    expect(typeOption('depends-on').disabled).toBe(true)
    expect(typeOption('blocks').disabled).toBe(true)
    expect(typeOption('depends-on').textContent).toBe('依赖于（上级与下级之间不能建依赖）')
    expect(typeOption('blocks').textContent).toBe('被依赖（上级与下级之间不能建依赖）')
    expect(typeOption('related').disabled).toBe(false)
    expect(typeSelect()).toHaveValue('related')

    await user.selectOptions(taskSelect(), 'child')
    expect(typeOption('blocks').textContent).toBe('被依赖（上级与下级之间不能建依赖）')
    expect(typeSelect()).toHaveValue('related')

    // An archived predecessor would block forever; blocks stays available.
    await user.selectOptions(taskSelect(), 'archived')
    expect(typeOption('depends-on').disabled).toBe(true)
    expect(typeOption('depends-on').textContent).toBe('依赖于（需先恢复）')
    expect(typeOption('blocks').disabled).toBe(false)
    expect(typeOption('related').disabled).toBe(false)
  })

  it('W6 refuses to submit a different type when the chosen one becomes unavailable', async () => {
    const a = makeTask({ id: 'stale-a', title: '上级 A' })
    const b = makeTask({ id: 'stale-b', title: '叶子 B', parentId: 'stale-a' })
    const x = makeTask({ id: 'stale-x', title: '外部 X' })
    const onAddRelation = vi.fn<AddRelation>().mockResolvedValue(true)
    const props = (currentSnapshot: WorkspaceSnapshot) => ({
      snapshot: currentSnapshot, task: b, onSelectTask: vi.fn(), onAddRelation,
    })
    const view = render(<InspectorRelations {...props(snapshot([a, b, x]))} />)
    const user = userEvent.setup()
    await user.click(addTrigger())
    await user.selectOptions(taskSelect(), 'stale-x')
    await user.selectOptions(typeSelect(), 'depends-on')
    expect(typeSelect()).toHaveValue('depends-on')

    // The snapshot changes under the open form: "X 依赖于 A" makes depends-on
    // a wait-for cycle for (B, X). No type may be submitted on the user's behalf.
    view.rerender(<InspectorRelations {...props(snapshot([a, b, x], [
      dependency('a-x', 'stale-a', 'stale-x'),
    ]))} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('之前选择的「依赖于」已不可用（会形成循环），请重新选择关系类型。')
    expect(screen.getByRole('button', { name: '确认' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(onAddRelation).not.toHaveBeenCalled()

    // While stale the select shows a placeholder, so ONE pick of the type the
    // user wants — even the first available one — clears the alert.
    expect(typeSelect()).toHaveValue('')
    expect(typeSelect().querySelector('option[value=""]')).toHaveTextContent('请重新选择…')
    await user.selectOptions(typeSelect(), 'blocks')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(onAddRelation).toHaveBeenCalledWith('stale-x', 'blocks'))
  })

  it('W6 keeps the switch-task convenience (first available type, no alert)', async () => {
    const a = makeTask({ id: 'switch-a', title: '上级 A' })
    const b = makeTask({ id: 'switch-b', title: '叶子 B', parentId: 'switch-a' })
    const x = makeTask({ id: 'switch-x', title: '外部 X' })
    const onAddRelation = vi.fn<AddRelation>().mockResolvedValue(true)
    const props = {
      snapshot: snapshot([a, b, x], [dependency('a-x', 'switch-a', 'switch-x')]),
      task: b, onSelectTask: vi.fn(), onAddRelation,
    }
    render(<InspectorRelations {...props} />)
    const user = userEvent.setup()
    await user.click(addTrigger())
    await user.selectOptions(taskSelect(), 'switch-x')
    expect(typeSelect()).toHaveValue('blocks')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.selectOptions(typeSelect(), 'related')
    // Switching the task still falls back to the first available type, no alert.
    await user.selectOptions(taskSelect(), 'switch-a')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(typeSelect()).toHaveValue('related')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(onAddRelation).toHaveBeenCalledWith('switch-a', 'related'))
  })

  it('keeps the selection and stays open when the server rejects', async () => {
    const onAddRelation = vi.fn<AddRelation>().mockResolvedValue(false)
    renderAddRelation({ onAddRelation })
    const user = userEvent.setup()
    await user.click(addTrigger())
    await user.selectOptions(taskSelect(), 'free')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(onAddRelation).toHaveBeenCalledWith('free', 'depends-on'))
    expect(onAddRelation).toHaveBeenCalledTimes(1)
    expect(taskSelect()).toHaveValue('free')
    expect(typeSelect()).toHaveValue('depends-on')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '＋ 添加关系' })).not.toBeInTheDocument()
  })

  it('joins the dirty union while a task is chosen and clears on 取消', async () => {
    const onDirtyChange = vi.fn()
    renderAddSections({ onDirtyChange })
    const user = userEvent.setup()
    expandCardSection('关系')
    await user.click(addTrigger())
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)
    await user.selectOptions(taskSelect(), 'free')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    // A dirty relation: prefix draft stays mounted while 关系 is collapsed.
    fireEvent.click(relationsHead())
    expect(relationsHead()).toHaveAttribute('aria-expanded', 'false')
    expect(taskSelect()).toHaveValue('free')
    expect(taskSelect()).not.toBeVisible()
    fireEvent.click(relationsHead())

    await user.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(screen.queryByLabelText('选择任务')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(addTrigger())
  })

  it('normalises a vanished task selection', async () => {
    const view = renderAddSections()
    const user = userEvent.setup()
    expandCardSection('关系')
    await user.click(addTrigger())
    await user.selectOptions(taskSelect(), 'free')
    expect(taskSelect()).toHaveValue('free')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()

    view.rerenderSnapshot(snapshot(
      view.snap.tasks.filter((task) => task.id !== 'free'),
      view.snap.dependencies,
    ))
    expect(taskSelect()).toHaveValue('')
    expect(screen.getByRole('button', { name: '确认' })).toBeDisabled()
    expect(typeSelect()).toBeDisabled()
    expect(typeSelect()).toHaveValue('depends-on')
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(view.submitCommand).not.toHaveBeenCalled()
  })
})

type AdjustType = 'depends-on' | 'blocks' | 'related'
type AdjustRelation = (dependencyId: string, type: AdjustType) => Promise<boolean>

/** One upstream, one downstream and one related row, all with neutral candidates. */
function adjustFixture() {
  const current = makeTask({ id: 'a', title: '当前任务' })
  const before = makeTask({ id: 'before', title: '确认日期' })
  const after = makeTask({ id: 'after', title: '采购食物' })
  const related = makeTask({ id: 'related', title: '露营清单' })
  const snap = snapshot([current, before, after, related], [
    dependency('edge-up', 'before', 'a'),
    dependency('edge-down', 'a', 'after'),
    dependency('edge-related', 'a', 'related', 'related'),
  ])
  return { current, snap }
}

function sequenceDependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { ...dependency(id, predecessorId, successorId), role: 'sequence' }
}

function renderAdjustRows(options: {
  snapshot?: WorkspaceSnapshot
  task?: Task
  onAdjustRelation?: Mock<AdjustRelation>
  onRemoveRelation?: (dependencyId: string) => void
} = {}) {
  const { current, snap } = adjustFixture()
  const onAdjustRelation = options.onAdjustRelation ?? vi.fn<AdjustRelation>().mockResolvedValue(true)
  const view = render(<InspectorRelations
    snapshot={options.snapshot ?? snap}
    task={options.task ?? current}
    onSelectTask={vi.fn()}
    onRemoveRelation={options.onRemoveRelation ?? vi.fn()}
    onAdjustRelation={onAdjustRelation}
  />)
  return { ...view, onAdjustRelation, snap, current }
}

function renderAdjustSections(options: {
  submitCommand?: Mock<Submit>
  onDirtyChange?: (dirty: boolean) => void
  snapshot?: WorkspaceSnapshot
} = {}) {
  const { current, snap } = adjustFixture()
  return {
    ...renderSections({
      task: current,
      snapshot: options.snapshot ?? snap,
      submitCommand: options.submitCommand,
      onDirtyChange: options.onDirtyChange,
    }),
    snap, current,
  }
}

function adjustTypeSelect(): HTMLSelectElement {
  return screen.getByLabelText('调整关系类型') as HTMLSelectElement
}

function adjustOption(type: AdjustType): HTMLOptionElement {
  const found = Array.from(adjustTypeSelect().options).find((option) => option.value === type)
  if (!found) throw new Error(`Missing adjust option: ${type}`)
  return found
}

function adjustTrigger(label: string): HTMLElement {
  return screen.getByRole('button', { name: label })
}

async function openAdjust(
  user: ReturnType<typeof userEvent.setup>, label: string,
): Promise<HTMLSelectElement> {
  await user.click(adjustTrigger(label))
  return adjustTypeSelect()
}

const UP_ADJUST = '调整关系：依赖于确认日期'
const DOWN_ADJUST = '调整关系：被依赖确认日期'

describe('adjusting an existing relation from the relations section', () => {
  it('adjusts a dependency direction in place', async () => {
    // MIGRATED: the real submitCommand refreshes the snapshot BEFORE resolving,
    // so the editing row has already unmounted when confirm resumes.
    const post = flippedSnapshot(adjustFixture().snap)
    let view: ReturnType<typeof renderAdjustSections>
    const submitCommand = vi.fn<Submit>().mockImplementation(async () => {
      view.rerenderSnapshot(post)
      return true
    })
    view = renderAdjustSections({ submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openAdjust(user, UP_ADJUST)
    expect(document.activeElement).toBe(select)
    expect(select).toHaveValue('depends-on')
    expect(screen.getByRole('button', { name: '确认' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument()

    await user.selectOptions(select, 'blocks')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([
      { type: 'dependency.remove', dependencyId: 'edge-up' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'before',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ], '调整任务关系'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '被依赖：确认日期' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '依赖于：确认日期' })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(adjustTrigger(DOWN_ADJUST))

    // A later render of the same snapshot must not move focus again.
    view.rerenderSnapshot(post)
    expect(document.activeElement).toBe(adjustTrigger(DOWN_ADJUST))
  })

  it('converts a dependency to a related link', async () => {
    const submitCommand = vi.fn<Submit>().mockResolvedValue(true)
    const view = renderAdjustSections({ submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openAdjust(user, UP_ADJUST)
    await user.selectOptions(select, 'related')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([
      { type: 'dependency.remove', dependencyId: 'edge-up' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'before',
        kind: 'related', role: 'manual', source: 'human-report' },
    ], '调整任务关系'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
  })

  it('does not submit when the type is unchanged', async () => {
    const view = renderAdjustSections()
    const user = userEvent.setup()
    expandCardSection('关系')
    await openAdjust(user, UP_ADJUST)
    await user.click(screen.getByRole('button', { name: '确认' }))
    expect(view.submitCommand).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(adjustTrigger(UP_ADJUST))

    // 取消 drops the changed type, submits nothing and restores focus to that row.
    const select = await openAdjust(user, UP_ADJUST)
    await user.selectOptions(select, 'blocks')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(view.submitCommand).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(adjustTrigger(UP_ADJUST))
    expect(screen.getByRole('button', { name: '依赖于：确认日期' })).toBeInTheDocument()
  })

  it('disables the types that would deadlock or cycle after the replacement', async () => {
    const current = makeTask({ id: 'a', title: '当前任务', parentId: 'p' })
    const parent = makeTask({ id: 'p', title: '上级任务' })
    const child = makeTask({ id: 'child', title: '下级任务', parentId: 'a' })
    const archived = makeTask({ id: 'arch', title: '已归档任务', lifecycle: 'archived' })
    const cycle = makeTask({ id: 'b', title: '成环任务' })
    const middle = makeTask({ id: 'c', title: '中间任务' })
    const snap = snapshot([current, parent, child, archived, cycle, middle], [
      dependency('e-cycle', 'b', 'a'),
      dependency('b-c', 'b', 'c'),
      dependency('c-a', 'c', 'a'),
      dependency('e-parent', 'p', 'a'),
      dependency('e-child', 'a', 'child'),
      dependency('e-arch', 'a', 'arch'),
    ])
    const { onAdjustRelation } = renderAdjustRows({ snapshot: snap, task: current })
    const user = userEvent.setup()

    // Flipping b → a to a → b would close the b → c → a cycle.
    let select = await openAdjust(user, '调整关系：依赖于成环任务')
    expect(select).toHaveValue('depends-on')
    expect(adjustOption('depends-on').disabled).toBe(false)
    expect(adjustOption('blocks').disabled).toBe(true)
    expect(adjustOption('blocks').textContent).toContain('（会形成循环）')
    expect(adjustOption('related').disabled).toBe(false)
    await user.click(screen.getByRole('button', { name: '取消' }))

    // Ancestor and descendant: both dependency types are out, the current one
    // stays selectable so the row can be left unchanged.
    select = await openAdjust(user, '调整关系：依赖于上级任务')
    expect(select).toHaveValue('depends-on')
    expect(adjustOption('depends-on').disabled).toBe(false)
    expect(adjustOption('blocks').disabled).toBe(true)
    expect(adjustOption('blocks').textContent).toContain('（上级与下级之间不能建依赖）')
    expect(adjustOption('related').disabled).toBe(false)
    await user.click(screen.getByRole('button', { name: '取消' }))

    select = await openAdjust(user, '调整关系：被依赖下级任务')
    expect(select).toHaveValue('blocks')
    expect(adjustOption('blocks').disabled).toBe(false)
    expect(adjustOption('depends-on').disabled).toBe(true)
    expect(adjustOption('depends-on').textContent).toContain('（上级与下级之间不能建依赖）')
    await user.click(screen.getByRole('button', { name: '取消' }))

    // An archived predecessor would block forever; the current direction is fine.
    select = await openAdjust(user, '调整关系：被依赖已归档任务')
    expect(select).toHaveValue('blocks')
    expect(adjustOption('blocks').disabled).toBe(false)
    expect(adjustOption('depends-on').disabled).toBe(true)
    expect(adjustOption('depends-on').textContent).toContain('（需先恢复）')
    expect(onAdjustRelation).not.toHaveBeenCalled()
  })

  it('keeps the selection and stays open when the server rejects', async () => {
    const submitCommand = vi.fn<Submit>().mockResolvedValue(false)
    const view = renderAdjustSections({ submitCommand })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openAdjust(user, UP_ADJUST)
    await user.selectOptions(select, 'blocks')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([
      { type: 'dependency.remove', dependencyId: 'edge-up' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'before',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ], '调整任务关系'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
    expect(adjustTypeSelect()).toHaveValue('blocks')
    expect(screen.getByRole('button', { name: '确认' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: UP_ADJUST })).not.toBeInTheDocument()
  })

  it('replaces a sequence edge with a manual edge', async () => {
    const current = makeTask({ id: 'a', title: '当前任务' })
    const step = makeTask({ id: 'step', title: '步骤一', parentId: 'a' })
    const snap = snapshot([current, step], [sequenceDependency('e-seq', 'a', 'step')])
    const view = renderAdjustSections({ snapshot: snap })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openAdjust(user, '调整关系：被依赖步骤一')
    expect(select).toHaveValue('blocks')
    expect(adjustOption('related').disabled).toBe(false)
    await user.selectOptions(select, 'related')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() => expect(view.submitCommand).toHaveBeenCalledWith([
      { type: 'dependency.remove', dependencyId: 'e-seq' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'step',
        kind: 'related', role: 'manual', source: 'human-report' },
    ], '调整任务关系'))
    expect(view.submitCommand).toHaveBeenCalledTimes(1)
  })

  it('joins the dirty union while the type differs and clears on 取消', async () => {
    const { snap, current } = adjustFixture()
    const reports: [string, boolean][] = []
    render(<ComposerContext.Provider value={(id, dirty) => { reports.push([id, dirty]) }}>
      <InspectorRelations
        snapshot={snap}
        task={current}
        onSelectTask={vi.fn()}
        onAdjustRelation={vi.fn<AdjustRelation>().mockResolvedValue(true)}
      />
    </ComposerContext.Provider>)
    const idUser = userEvent.setup()
    const idSelect = await openAdjust(idUser, UP_ADJUST)
    await idUser.selectOptions(idSelect, 'blocks')
    expect(reports).toContainEqual(['relation:adjust:edge-up', true])
    cleanup()

    const onDirtyChange = vi.fn()
    renderAdjustSections({ onDirtyChange })
    const user = userEvent.setup()
    expandCardSection('关系')
    const select = await openAdjust(user, UP_ADJUST)
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)
    await user.selectOptions(select, 'blocks')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    fireEvent.click(relationsHead())
    expect(relationsHead()).toHaveAttribute('aria-expanded', 'false')
    expect(adjustTypeSelect()).toHaveValue('blocks')
    expect(adjustTypeSelect()).not.toBeVisible()
    fireEvent.click(relationsHead())
    expect(adjustTypeSelect()).toHaveValue('blocks')

    await user.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(adjustTrigger(UP_ADJUST))
  })

  it('does not offer 调整 without onAdjustRelation', async () => {
    const { current, snap } = adjustFixture()
    const onRemoveRelation = vi.fn()
    render(<InspectorRelations
      snapshot={snap}
      task={current}
      onSelectTask={vi.fn()}
      onRemoveRelation={onRemoveRelation}
    />)
    expect(screen.queryAllByRole('button').some((button) => button.textContent === '调整')).toBe(false)
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '移除关系：依赖于确认日期' }))
    await user.click(screen.getByRole('button', { name: '移除关系：被依赖采购食物' }))
    await user.click(screen.getByRole('button', { name: '移除关系：关联露营清单' }))
    expect(onRemoveRelation.mock.calls).toEqual([['edge-up'], ['edge-down'], ['edge-related']])
  })

  it('disables 确认 when every type is unavailable', async () => {
    // Historical snapshots can hold both dependency directions plus a related
    // edge for one pair; after ignoring the row's own edge nothing is left to choose.
    const current = makeTask({ id: 'a', title: '当前任务' })
    const other = makeTask({ id: 'b', title: '对方任务' })
    const snap = snapshot([current, other], [
      dependency('e-current', 'b', 'a'),
      dependency('e-other', 'a', 'b'),
      dependency('e-related', 'a', 'b', 'related'),
    ])
    const { onAdjustRelation } = renderAdjustRows({ snapshot: snap, task: current })
    const user = userEvent.setup()
    const select = await openAdjust(user, '调整关系：依赖于对方任务')
    expect(select).toHaveValue('depends-on')
    expect(adjustOption('depends-on').disabled).toBe(false)
    expect(adjustOption('blocks').disabled).toBe(true)
    expect(adjustOption('blocks').textContent).toContain('（已有同样的关系）')
    expect(adjustOption('related').disabled).toBe(true)
    expect(adjustOption('related').textContent).toContain('（已有同样的关系）')
    const confirm = screen.getByRole('button', { name: '确认' })
    expect(confirm).toBeDisabled()
    await user.click(confirm)
    expect(onAdjustRelation).not.toHaveBeenCalled()
    expect(adjustTypeSelect()).toBeInTheDocument()
  })
})

/** The post-adjust snapshot from a realistic `submitCommand` (old edge, new direction). */
function flippedSnapshot(snap: WorkspaceSnapshot): WorkspaceSnapshot {
  return snapshot(snap.tasks, [
    dependency('edge-flipped', 'a', 'before'),
    dependency('edge-down', 'a', 'after'),
    dependency('edge-related', 'a', 'related', 'related'),
  ])
}

/**
 * `useWorkbench.submitCommand` refreshes the snapshot BEFORE resolving true, so
 * the editing row unmounts while the confirm promise is still pending. This
 * harness reproduces that ordering rather than resolving immediately.
 */
function renderRealisticAdjust(postSnapshot: WorkspaceSnapshot) {
  const { snap, current } = adjustFixture()
  const onAddRelation = vi.fn<AddRelation>().mockResolvedValue(true)
  const props = (currentSnapshot: WorkspaceSnapshot, task: Task) => ({
    snapshot: currentSnapshot,
    task,
    onSelectTask: vi.fn(),
    onRemoveRelation: vi.fn(),
    onAddRelation,
  })
  let view: ReturnType<typeof render>
  const onAdjustRelation = vi.fn<AdjustRelation>().mockImplementation(async () => {
    view.rerender(<InspectorRelations {...props(postSnapshot, current)} onAdjustRelation={onAdjustRelation} />)
    return true
  })
  view = render(<InspectorRelations {...props(snap, current)} onAdjustRelation={onAdjustRelation} />)
  return {
    ...view,
    onAdjustRelation,
    snap,
    current,
    postSnapshot,
    rerenderWith: (currentSnapshot: WorkspaceSnapshot, task: Task = current) =>
      view.rerender(<InspectorRelations {...props(currentSnapshot, task)} onAdjustRelation={onAdjustRelation} />),
  }
}

function addRelationTrigger(): HTMLElement {
  return screen.getByRole('button', { name: '＋ 添加关系' })
}

async function realisticallyFlip(user: ReturnType<typeof userEvent.setup>, onAdjustRelation: Mock<AdjustRelation>) {
  const select = await openAdjust(user, UP_ADJUST)
  await user.selectOptions(select, 'blocks')
  await user.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(onAdjustRelation).toHaveBeenCalledWith('edge-up', 'blocks'))
}

describe('adjust focus hand-back with a realistic submit ordering', () => {
  it('returns focus to the flipped row when the snapshot arrives before the command resolves', async () => {
    const view = renderRealisticAdjust(flippedSnapshot(adjustFixture().snap))
    const user = userEvent.setup()
    await realisticallyFlip(user, view.onAdjustRelation)
    expect(screen.getByRole('button', { name: '被依赖：确认日期' })).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(adjustTrigger(DOWN_ADJUST)))
  })

  it('does not steal focus later after a successful adjustment', async () => {
    const view = renderRealisticAdjust(flippedSnapshot(adjustFixture().snap))
    const user = userEvent.setup()
    await realisticallyFlip(user, view.onAdjustRelation)
    addRelationTrigger().focus()
    expect(document.activeElement).toBe(addRelationTrigger())
    // A later render (e.g. the 3-second background refresh) must not move focus.
    view.rerenderWith(view.postSnapshot)
    expect(document.activeElement).toBe(addRelationTrigger())
  })

  it('drops a pending focus that belongs to another task', async () => {
    const view = renderRealisticAdjust(flippedSnapshot(adjustFixture().snap))
    const user = userEvent.setup()
    await realisticallyFlip(user, view.onAdjustRelation)
    addRelationTrigger().focus()
    const otherTask = makeTask({ id: 'other', title: '另一个任务' })
    const otherSnap = snapshot(
      [...view.snap.tasks, otherTask],
      [dependency('other-before', 'other', 'before')],
    )
    view.rerenderWith(otherSnap, otherTask)
    expect(adjustTrigger(DOWN_ADJUST)).toBeInTheDocument()
    expect(document.activeElement).not.toBe(adjustTrigger(DOWN_ADJUST))
    // The other task's own controls must also survive a later render untouched.
    addRelationTrigger().focus()
    expect(document.activeElement).toBe(addRelationTrigger())
    view.rerenderWith(otherSnap, otherTask)
    expect(document.activeElement).toBe(addRelationTrigger())
  })
})

describe('one adjust form and the missing-edge guard', () => {
  it('closes the adjust form synchronously when switching to the other endpoint of the edited edge', async () => {
    const { snap, current } = adjustFixture()
    const otherEndpoint = snap.tasks.find((task) => task.id === 'before')!
    const onAdjustRelation = vi.fn<AdjustRelation>().mockResolvedValue(true)
    const onAddRelation = vi.fn<AddRelation>().mockResolvedValue(true)
    const props = (task: Task) => ({
      snapshot: snap, task, onSelectTask: vi.fn(), onRemoveRelation: vi.fn(),
      onAddRelation, onAdjustRelation,
    })
    const view = render(<InspectorRelations {...props(current)} />)
    const user = userEvent.setup()
    await openAdjust(user, UP_ADJUST)
    expect(screen.getAllByLabelText('调整关系类型')).toHaveLength(1)
    // A probe outside the keyed subtree keeps focus while the Inspector switches.
    const stable = document.createElement('button')
    stable.textContent = '外部焦点探针'
    document.body.appendChild(stable)
    stable.focus()
    expect(document.activeElement).toBe(stable)

    view.rerender(<InspectorRelations {...props(otherEndpoint)} />)
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(stable)
    stable.remove()
  })

  it('keeps a single open adjust form', async () => {
    const { snap, current } = adjustFixture()
    const onAdjustRelation = vi.fn<AdjustRelation>().mockResolvedValue(true)
    const props = (currentSnapshot: WorkspaceSnapshot) => ({
      snapshot: currentSnapshot,
      task: current,
      onSelectTask: vi.fn(),
      onRemoveRelation: vi.fn(),
      onAdjustRelation,
    })
    const view = render(<InspectorRelations {...props(snap)} />)
    const user = userEvent.setup()
    const second = '调整关系：被依赖采购食物'
    const third = '调整关系：关联露营清单'
    await openAdjust(user, UP_ADJUST)
    expect(screen.getAllByLabelText('调整关系类型')).toHaveLength(1)
    expect(adjustTrigger(second)).toBeDisabled()
    expect(adjustTrigger(third)).toBeDisabled()
    expect(screen.getAllByRole('button', { name: '确认' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(adjustTrigger(second)).toBeEnabled()
    expect(adjustTrigger(third)).toBeEnabled()

    // An undo that removes the edge being adjusted cannot leave every trigger disabled.
    await openAdjust(user, UP_ADJUST)
    view.rerender(<InspectorRelations {...props(snapshot(snap.tasks, [
      dependency('edge-down', 'a', 'after'),
      dependency('edge-related', 'a', 'related', 'related'),
    ]))} />)
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(adjustTrigger(second)).toBeEnabled()
    await user.click(adjustTrigger(second))
    expect(adjustTypeSelect()).toHaveValue('blocks')
    expect(screen.getAllByLabelText('调整关系类型')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByLabelText('调整关系类型')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(adjustTrigger(second))
  })

  it('returns no operations for a dependency that is no longer in the snapshot', () => {
    const { snap } = adjustFixture()
    expect(buildRelationAdjustOperations(snap, 'a', 'ghost-edge', 'blocks')).toEqual([])
    expect(buildRelationAdjustOperations(snap, 'a', 'edge-up', 'blocks')).toEqual([
      { type: 'dependency.remove', dependencyId: 'edge-up' },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'before',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ])
  })
})
