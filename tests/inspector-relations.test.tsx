// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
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
})
