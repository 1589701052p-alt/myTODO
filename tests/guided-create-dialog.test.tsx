// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import { GuidedCreateDialog } from '../src/web/components/create/GuidedCreateDialog'
import { CommandService } from '../src/server/command-service'
import { HUMAN_ACTOR, type WorkspaceSnapshot } from '../src/shared/model'
import { getAvailability } from '../src/shared/availability'
import { loadDependencyGraphScene } from '../src/web/components/board/dependency-graph-storage'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'
import { expandCardSection } from './card-actions'
import { clearTask, pickTask, revealTask, taskTrigger, taskValue } from './task-menu-actions'
import { MemoryStore } from './harness'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)
const emptySnapshot: WorkspaceSnapshot = { revision: 0, tasks: [], dependencies: [], progressEntries: [] }

function dialog(onSubmit = vi.fn().mockResolvedValue(true), onClose = vi.fn()) {
  return {
    onSubmit,
    onClose,
    ...render(<GuidedCreateDialog
      snapshot={emptySnapshot}
      templateId="simple"
      onSubmit={onSubmit}
      onClose={onClose}
    />),
  }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset().mockResolvedValue([])
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('GuidedCreateDialog', () => {
  it('asks only for the task initially and focuses the name without legacy fields', () => {
    dialog()

    expect(screen.getByRole('dialog', { name: '新建任务' })).toBeInTheDocument()
    expect(screen.getByLabelText('要做什么？')).toHaveFocus()
    expect(screen.queryByLabelText('期待结果')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('下一行动')).not.toBeInTheDocument()
    expect(screen.queryByText('外部等待')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('工作流')).not.toBeInTheDocument()
  })

  it('guides decomposition and supports keyboard-accessible step reordering', async () => {
    const user = userEvent.setup()
    dialog()

    await user.click(screen.getByRole('button', { name: '拆解这个任务' }))
    await user.type(screen.getByLabelText('第 1 步内容'), '确认日期')
    await user.click(screen.getByRole('button', { name: '添加一步' }))
    await user.type(screen.getByLabelText('第 2 步内容'), '准备装备')
    await user.click(screen.getByRole('button', { name: '上移第 2 步' }))

    expect(screen.getByLabelText('第 1 步内容')).toHaveValue('准备装备')
    expect(screen.getByLabelText('第 2 步内容')).toHaveValue('确认日期')
    expect(screen.getByLabelText('按顺序执行')).toBeChecked()
  })

  it('protects a dirty draft on cancel and keeps it after a failed submit', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const onSubmit = vi.fn().mockResolvedValue(false)
    const onClose = vi.fn()
    const user = userEvent.setup()
    dialog(onSubmit, onClose)

    await user.type(screen.getByLabelText('要做什么？'), '准备露营')
    await user.type(screen.getByLabelText('补充说明（可选）'), '和朋友一起')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('创建失败，已保留当前内容')
    expect(screen.getByLabelText('要做什么？')).toHaveValue('准备露营')
    expect(screen.getByLabelText('补充说明（可选）')).toHaveValue('和朋友一起')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('inherits the workflow whenever a parent is selected manually', async () => {
    const parent = makeTask({ id: 'development-parent', title: '开发目标', templateId: 'development', stageId: 'clarify' })
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [parent] }}
      templateId="simple"
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />)

    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    await pickTask(user, '属于某个上级任务', parent.id)
    await user.type(screen.getByLabelText('要做什么？'), '实现接口')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      templateId: 'development', relations: expect.objectContaining({ parentId: parent.id }),
    }))
  })

  it('disables a parent that the new task depends on or that depends on it, and their descendants', async () => {
    const ancestor = makeTask({ id: 'ancestor', title: '上级 A' })
    const successor = makeTask({ id: 'successor', parentId: 'ancestor', title: '后续 S' })
    const successorChild = makeTask({ id: 'successor-child', parentId: 'successor', title: 'S 的子任务' })
    const predecessor = makeTask({ id: 'predecessor', title: '前置 D' })
    const predecessorChild = makeTask({ id: 'predecessor-child', parentId: 'predecessor', title: 'D 的子任务' })
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [ancestor, successor, successorChild, predecessor, predecessorChild] }}
      templateId="simple"
      preset={{ successorIds: [successor.id] }}
      onSubmit={vi.fn().mockResolvedValue(true)}
      onClose={vi.fn()}
    />)

    const option = async (id: string) => {
      if (taskTrigger('属于某个上级任务').getAttribute('aria-expanded') !== 'true') {
        await user.click(taskTrigger('属于某个上级任务'))
      }
      const found = await revealTask(user, id)
      if (!found) throw new Error(`上级菜单里没有 ${id}`)
      return found
    }
    expect(await option(successor.id)).toHaveAttribute('aria-disabled', 'true')
    expect(await option(successor.id)).toHaveTextContent('（与依赖关系冲突）')
    expect(await option(successorChild.id)).toHaveAttribute('aria-disabled', 'true')
    expect(await option(successorChild.id)).toHaveTextContent('（与依赖关系冲突）')
    expect(await option(ancestor.id)).not.toHaveAttribute('aria-disabled')
    expect(await option(ancestor.id)).not.toHaveTextContent('与依赖关系冲突')

    // The other direction is guarded just as strictly, and updates live.
    await pickTask(user, '依赖于', predecessor.id)
    expect(await option(predecessor.id)).toHaveAttribute('aria-disabled', 'true')
    expect(await option(predecessor.id)).toHaveTextContent('（与依赖关系冲突）')
    expect(await option(predecessorChild.id)).toHaveAttribute('aria-disabled', 'true')
    expect(await option(predecessorChild.id)).toHaveTextContent('（与依赖关系冲突）')
    expect(await option(ancestor.id)).not.toHaveAttribute('aria-disabled')
  })

  it('blocks submission with a direct message when the chosen parent conflicts', async () => {
    // A → P → D: making P the parent and then depending on its ancestor A is the
    // deadlock (A → N, N inherits A's blocking, A waits for its subtree).
    const ancestor = makeTask({ id: 'ancestor', title: '祖先 A' })
    const parent = makeTask({ id: 'parent', parentId: 'ancestor', title: '选中的上级 P' })
    const descendant = makeTask({ id: 'descendant', parentId: 'parent', title: 'P 的后代' })
    const onSubmit = vi.fn().mockResolvedValue(true)
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [ancestor, parent, descendant] }}
      templateId="simple"
      preset={{}}
      onSubmit={onSubmit}
      onClose={onClose}
    />)

    // Choose the parent FIRST, then add a dependency whose conflict set contains
    // that parent: disabling options alone cannot protect this ordering.
    await pickTask(user, '属于某个上级任务', 'parent')
    await pickTask(user, '依赖于', 'ancestor')
    await user.type(screen.getByLabelText('要做什么？'), '不能创建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('上级不能是它依赖或依赖它的任务')
    expect(alert).toHaveTextContent('请换一个上级或移除这条依赖')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('要做什么？')).toHaveValue('不能创建')
    expect(taskValue('属于某个上级任务')).toBe('parent')
    await user.click(taskTrigger('属于某个上级任务'))
    const chosen = await revealTask(user, 'parent')
    expect(chosen).toHaveAttribute('aria-disabled', 'true')
    expect(chosen).toHaveTextContent('选中的上级 P（与依赖关系冲突）')
    const descendantItem = await revealTask(user, 'descendant')
    expect(descendantItem).toHaveAttribute('aria-disabled', 'true')
    expect(descendantItem).toHaveTextContent('P 的后代（与依赖关系冲突）')
    expect(screen.getByRole('list', { name: '依赖于已选任务' })).toHaveTextContent('祖先 A')
  })

  it('refuses a transitive two-edge parent deadlock', async () => {
    const p = makeTask({ id: 'p2-p', title: '上级 P' })
    const z = makeTask({ id: 'p2-z', title: '中间 Z' })
    const a = makeTask({ id: 'p2-a', title: '前置 A' })
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [p, z, a], dependencies: [
        { id: 'p-z', predecessorId: 'p2-p', successorId: 'p2-z', kind: 'finish-to-start', source: 'human-report', revision: 1 },
        { id: 'z-a', predecessorId: 'p2-z', successorId: 'p2-a', kind: 'finish-to-start', source: 'human-report', revision: 1 },
      ] }}
      templateId="simple"
      preset={{}}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />)

    await pickTask(user, '属于某个上级任务', 'p2-p')
    await pickTask(user, '依赖于', 'p2-a')
    await user.click(taskTrigger('属于某个上级任务'))
    const parentOption = await revealTask(user, 'p2-p')
    expect(parentOption).toHaveAttribute('aria-disabled', 'true')
    expect(parentOption).toHaveTextContent('（与依赖关系冲突）')
    await user.type(screen.getByLabelText('要做什么？'), '不能创建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('上级不能是它依赖或依赖它的任务')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('N5 disables the successor that closes a cycle with an inherited dependency', async () => {
    // edge v → w, u is a child of w: u waits for v through inheritance.
    // N depends on u and v depends on N gives N → u → v → N.
    const v = makeTask({ id: 'n5-v', title: '后续 V' })
    const w = makeTask({ id: 'n5-w', title: '父任务 W' })
    const u = makeTask({ id: 'n5-u', title: '前置 U', parentId: 'n5-w' })
    const free = makeTask({ id: 'n5-free', title: '无关任务' })
    const snap = { ...emptySnapshot, tasks: [v, w, u, free], dependencies: [
      { id: 'v-w', predecessorId: 'n5-v', successorId: 'n5-w', kind: 'finish-to-start' as const,
        source: 'human-report' as const, revision: 1 },
    ] }
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog snapshot={snap} templateId="simple" preset={{}} onSubmit={onSubmit} onClose={vi.fn()} />)

    await pickTask(user, '依赖于', 'n5-u')
    await user.click(taskTrigger('被依赖'))
    const unsafe = await revealTask(user, 'n5-v')
    expect(unsafe).toHaveAttribute('aria-disabled', 'true')
    expect(unsafe).toHaveTextContent('（会形成循环）')
    // N → w copies the blocker to w's descendant u, so w is unsafe too.
    const inherited = await revealTask(user, 'n5-w')
    expect(inherited).toHaveAttribute('aria-disabled', 'true')
    expect(inherited).toHaveTextContent('（会形成循环）')
    expect(await revealTask(user, 'n5-free')).not.toHaveAttribute('aria-disabled')

    // A preset that already holds the unsafe combination is refused at submit.
  })

  // MIGRATED (round 2, W7): a relation-only conflict has no parent to change,
  // so the refusal now uses the relation copy instead of the parent copy.
  it('N5 refuses to submit a preset that already holds the deadlocking combination', async () => {
    const v = makeTask({ id: 'n5-v', title: '后续 V' })
    const w = makeTask({ id: 'n5-w', title: '父任务 W' })
    const u = makeTask({ id: 'n5-u', title: '前置 U', parentId: 'n5-w' })
    const snap = { ...emptySnapshot, tasks: [v, w, u], dependencies: [
      { id: 'v-w', predecessorId: 'n5-v', successorId: 'n5-w', kind: 'finish-to-start' as const,
        source: 'human-report' as const, revision: 1 },
    ] }
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={snap} templateId="simple"
      preset={{ dependsOnIds: ['n5-u'], successorIds: ['n5-v'] }}
      onSubmit={onSubmit} onClose={vi.fn()}
    />)
    await user.type(screen.getByLabelText('要做什么？'), '不能创建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('所选的前置任务与后续任务之间已经互相等待')
    expect(alert).toHaveTextContent('请去掉其中一条关系')
    expect(alert).not.toHaveTextContent('上级不能是')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('clears a stale conflict alert when the parent or a relation chip changes', async () => {
    const ancestor = makeTask({ id: 'stale-ancestor', title: '祖先 A' })
    const parent = makeTask({ id: 'stale-parent', parentId: 'stale-ancestor', title: '选中的上级 P' })
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [ancestor, parent] }}
      templateId="simple"
      preset={{}}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />)

    await pickTask(user, '属于某个上级任务', 'stale-parent')
    await pickTask(user, '依赖于', 'stale-ancestor')
    await user.type(screen.getByLabelText('要做什么？'), '不能创建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('上级不能是它依赖或依赖它的任务')
    expect(onSubmit).not.toHaveBeenCalled()

    // Removing a relation chip fixes the draft: the red message must go away.
    await user.click(screen.getByRole('button', { name: '移除依赖于：祖先 A' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    // Re-create the conflict, then fix it through the parent select instead.
    await pickTask(user, '依赖于', 'stale-ancestor')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await clearTask(user, '属于某个上级任务')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('traps Tab, supports Escape/backdrop dismissal and ignores composing Escape', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    dialog(vi.fn().mockResolvedValue(true), onClose)
    const close = screen.getByRole('button', { name: '关闭新建任务' })
    const submit = screen.getByRole('button', { name: '创建并查看' })

    submit.focus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(submit).toHaveFocus()
    fireEvent.keyDown(screen.getByLabelText('要做什么？'), { key: 'Escape', isComposing: true })
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(document.querySelector('.guided-create-backdrop')!)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('cancels only on a real backdrop click and keeps Escape alive after a header click', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onClose = vi.fn()
    const user = userEvent.setup()
    dialog(vi.fn().mockResolvedValue(true), onClose)
    const backdrop = document.querySelector('.guided-create-backdrop')!
    await user.type(screen.getByLabelText('要做什么？'), '未保存的草稿')

    // A press alone must not remove the backdrop (that leaks the click underneath).
    fireEvent.mouseDown(backdrop)
    expect(screen.getByRole('dialog', { name: '新建任务' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()

    // A real backdrop click still cancels, with the existing dirty confirm.
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(1)

    // A press that starts inside the dialog and ends over the backdrop is NOT a cancel.
    fireEvent.mouseDown(within(screen.getByRole('dialog', { name: '新建任务' })).getByRole('heading', { name: '新建任务' }))
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)

    // Escape still reaches the dialog when focus falls on the non-interactive header.
    const dialogElement = screen.getByRole('dialog', { name: '新建任务' })
    expect(dialogElement).toHaveAttribute('tabindex', '-1')
    await user.click(within(dialogElement).getByRole('heading', { name: '新建任务' }))
    expect(document.activeElement).toBe(dialogElement)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('restores the pre-modal trigger focus on unmount', async () => {
    const trigger = document.createElement('button')
    trigger.textContent = '新建触发器'
    document.body.appendChild(trigger)
    trigger.focus()
    const view = render(<GuidedCreateDialog
      snapshot={emptySnapshot}
      templateId="simple"
      onSubmit={vi.fn().mockResolvedValue(true)}
      onClose={vi.fn()}
    />)
    expect(screen.getByLabelText('要做什么？')).toHaveFocus()

    view.unmount()
    expect(trigger).toHaveFocus()
    trigger.remove()
  })

  it('freezes title, steps and relations while submission is pending', async () => {
    let settle!: (value: boolean) => void
    const onSubmit = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
    const onClose = vi.fn()
    const existing = makeTask({ id: 'existing', title: '已有任务' })
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={{ ...emptySnapshot, tasks: [existing] }}
      templateId="simple"
      onSubmit={onSubmit}
      onClose={onClose}
    />)
    await user.type(screen.getByLabelText('要做什么？'), '提交时标题')
    await user.click(screen.getByRole('button', { name: '拆解这个任务' }))
    await user.type(screen.getByLabelText('第 1 步内容'), '提交时步骤')
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    await pickTask(user, '依赖于', 'existing')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    const title = screen.getByLabelText('要做什么？')
    const step = screen.getByLabelText('第 1 步内容')
    const relation = taskTrigger('依赖于')
    expect(title).toBeDisabled()
    expect(step).toBeDisabled()
    expect(relation).toBeDisabled()
    expect(screen.getByRole('button', { name: '添加一步' })).toBeDisabled()
    await user.type(title, '不应被丢弃的后续编辑')
    expect(title).toHaveValue('提交时标题')
    settle(true)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('suppresses a duplicate submit while the first creation is pending', async () => {
    let settle: ((value: boolean) => void) | undefined
    const onSubmit = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
    const user = userEvent.setup()
    dialog(onSubmit)
    await user.type(screen.getByLabelText('要做什么？'), '只创建一次')

    const submit = screen.getByRole('button', { name: '创建并查看' })
    await user.click(submit)
    expect(submit).toBeDisabled()
    await user.click(submit)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    settle!(false)
    await waitFor(() => expect(submit).toBeEnabled())
  })
})

describe('guided creation in App', () => {
  function appWith(tasks = [] as ReturnType<typeof makeTask>[]) {
    const store = new MemoryStore(tasks)
    const service = new CommandService(store)
    getSnapshotMock.mockImplementation(async () => store.read())
    executeCommandMock.mockImplementation(async (envelope) => {
      const result = service.execute(HUMAN_ACTOR, envelope)
      return { result, snapshot: store.read() }
    })
    return store
  }

  // MIGRATED: 新建任务 now opens the template picker first; the chosen card
  // decides which GuidedCreateDialog the workspace opens.
  async function createThroughPicker(user: ReturnType<typeof userEvent.setup>, template = '简单流程') {
    await user.click(screen.getByRole('button', { name: /^新建任务$/ }))
    await user.click(screen.getByRole('radio', { name: template }))
    await user.click(screen.getByRole('button', { name: '下一步' }))
  }

  it('refuses a parent whose existing dependency deadlocks the new task (one edge, nothing created)', async () => {
    // P → A, parent P + 「依赖于」 A gives P → N → A → P.
    const p = makeTask({ id: 'cycle-p', title: '上级 P' })
    const a = makeTask({ id: 'cycle-a', title: '前置 A' })
    const store = appWith([p, a])
    new CommandService(store).execute(HUMAN_ACTOR, {
      expectedRevision: 0,
      operations: [{ type: 'dependency.add', predecessorId: 'cycle-p', successorId: 'cycle-a', kind: 'finish-to-start', source: 'human-report' }],
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：1，共 2 项任务')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '不能创建')
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    await pickTask(user, '属于某个上级任务', 'cycle-p')
    await pickTask(user, '依赖于', 'cycle-a')
    await user.click(taskTrigger('属于某个上级任务'))
    const parentOption = await revealTask(user, 'cycle-p')
    expect(parentOption).toHaveAttribute('aria-disabled', 'true')
    expect(parentOption).toHaveTextContent('（与依赖关系冲突）')

    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    const alert = await within(screen.getByRole('dialog', { name: '新建任务' })).findByRole('alert')
    expect(alert).toHaveTextContent('上级不能是它依赖或依赖它的任务')
    expect(alert).toHaveTextContent('请换一个上级或移除这条依赖')
    expect(store.read().tasks).toHaveLength(2)
    expect(store.read().dependencies).toHaveLength(1)
    expect(screen.getByLabelText('要做什么？')).toHaveValue('不能创建')
  })

  it('creates a general task and reveals its root node in the workspace graph', async () => {
    const store = appWith()
    const user = userEvent.setup()
    render(<App />)
    const actions = document.querySelector<HTMLElement>('.view-actions')
    await screen.findByText('当前快照版本：0，共 0 项任务')
    const initialHeight = actions?.getBoundingClientRect().height

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '买牛奶')
    expect(actions?.getBoundingClientRect().height).toBe(initialHeight)
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(await screen.findByRole('heading', { name: '任务工作台', level: 2 })).toBeInTheDocument()
    expect(store.read().tasks).toHaveLength(1)
    const created = store.read().tasks[0]
    expect(created).toMatchObject({ title: '买牛奶', templateId: 'simple', nextAction: '买牛奶' })
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ view: 'workspace', selectedTask: created.id })
    expect(new URL(window.location.href).searchParams.get('view')).toBeNull()
    await waitFor(() => expect(document.querySelector('.dependency-graph-target.is-selected'))
      .toHaveAttribute('data-graph-target', created.id))
    expect(screen.getByRole('article', { name: `简洁项：${created.title}` })).toBeInTheDocument()
    expect(loadDependencyGraphScene()?.mode).toBe('dependencies')
    expect(screen.getByText('已创建“买牛奶”，已在任务工作台中定位')).toBeInTheDocument()
  })

  it('I4 创建并查看 opens the CLEAN card and a selected-node click then toggles off normally', async () => {
    const store = appWith()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '买牛奶')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    const created = store.read().tasks[0]
    const card = await screen.findByRole('complementary', { name: '任务检查器：买牛奶' })
    expect(card.querySelector('.task-card-title')).toHaveTextContent('买牛奶')
    expect(card.querySelector('.section-editor')).toBeNull()
    expect(card.querySelector('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      view: 'workspace', selectedTask: created.id, inspector: true, activeAction: null,
    })
    const node = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(`.dependency-graph-target[data-graph-target="${created.id}"]`)
      expect(element).toBeInTheDocument()
      return element!
    })
    expect(node).toHaveClass('is-selected')

    // The card was genuinely open, so clicking the selected node toggles off
    // normally instead of the selection-only "nothing happened + deselect" trap.
    await user.click(node)
    await waitFor(() => expect(document.querySelector('.task-card')).toBeNull())
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    expect(parseWorkspaceUrl(window.location.href).inspector).toBe(false)
  })

  it('I5 hidden-filter 清除筛选并查看 opens the CLEAN card for a simple created task', async () => {
    const store = appWith()
    window.history.replaceState(null, '', '/?q=完全不存在的搜索词')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '筛选后新建')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(await screen.findByText('已创建，但当前搜索或筛选隐藏了它')).toBeInTheDocument()
    expect(document.querySelector('.task-card')).toBeNull()
    // The remediation button is the deferred 查看 half of 创建并查看.
    await user.click(screen.getByRole('button', { name: '清除筛选并查看' }))

    const created = store.read().tasks[0]
    const card = await screen.findByRole('complementary', { name: '任务检查器：筛选后新建' })
    expect(card.querySelector('.task-card-title')).toHaveTextContent('筛选后新建')
    expect(card.querySelector('.section-editor')).toBeNull()
    expect(card.querySelector('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      view: 'workspace', selectedTask: created.id, inspector: true, activeAction: null,
    })
    expect(new URL(window.location.href).searchParams.get('q')).toBeNull()
    expect(screen.getByRole('article', { name: '简洁项：筛选后新建' })).toBeInTheDocument()

    // No selection-only trap: the selected node click toggles off normally.
    const node = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(`.dependency-graph-target[data-graph-target="${created.id}"]`)
      expect(element).toBeInTheDocument()
      return element!
    })
    await user.click(node)
    await waitFor(() => expect(document.querySelector('.task-card')).toBeNull())
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
  })

  it('keeps the development entry and creates sequential children in one atomic changeset', async () => {
    const store = appWith()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')

    await createThroughPicker(user, '开发流程')
    await user.type(screen.getByLabelText('要做什么？'), '准备周末露营')
    await user.click(screen.getByRole('button', { name: '拆解这个任务' }))
    await user.type(screen.getByLabelText('第 1 步内容'), '确认日期')
    await user.click(screen.getByRole('button', { name: '添加一步' }))
    await user.type(screen.getByLabelText('第 2 步内容'), '准备装备')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    await screen.findByRole('heading', { name: '任务工作台', level: 2 })
    await waitFor(() => expect(store.read().tasks).toHaveLength(3))
    expect(store.read().tasks.every((task) => task.templateId === 'development')).toBe(true)
    expect(store.read().dependencies).toHaveLength(1)
    expect(store.read().dependencies[0]).toMatchObject({ kind: 'finish-to-start', role: 'sequence' })
    const snapshot = store.read()
    const parent = snapshot.tasks.find((task) => task.parentId === null)!
    const children = snapshot.tasks.filter((task) => task.parentId === parent.id)
    expect(getAvailability(snapshot, children[0].id).status).toBe('ready')
    expect(getAvailability(snapshot, children[1].id).status).toBe('blocked')
    expect(store.listChangeSets()).toHaveLength(1)
    expect(await screen.findByRole('complementary', { name: `任务检查器：${parent.title}` })).toBeInTheDocument()
  })

  it('treats the global workflow filter as creation visibility and clears it only on request', async () => {
    const existing = makeTask({ id: 'development-existing', title: '既有开发任务', templateId: 'development', stageId: 'clarify' })
    const store = appWith([existing])
    window.history.replaceState(null, '', '/?view=workspace')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')
    await user.click(screen.getByText('更多筛选'))
    const workflow = screen.getByRole('combobox', { name: '按工作流' })
    await user.selectOptions(workflow, 'development')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '普通生活任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(await screen.findByText('已创建，但当前搜索或筛选隐藏了它')).toBeInTheDocument()
    expect(workflow).toHaveValue('development')
    expect(screen.queryByRole('article', { name: '简洁项：普通生活任务' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清除筛选并查看' }))
    expect(workflow).toHaveValue('all')
    expect(await screen.findByRole('article', { name: '简洁项：普通生活任务' })).toBeInTheDocument()
    expect(store.read().tasks).toHaveLength(2)
  })

  it('treats the global goal filter as creation visibility and restores it explicitly', async () => {
    const parent = makeTask({ id: 'goal', title: '唯一目标' })
    const child = makeTask({ id: 'goal-child', parentId: 'goal', title: '目标内步骤' })
    const store = appWith([parent, child])
    window.history.replaceState(null, '', '/?view=workspace')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 2 项任务')
    await user.click(screen.getByText('更多筛选'))
    const goalFilter = screen.getByRole('combobox', { name: '所属目标' })
    await user.selectOptions(goalFilter, 'goal')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '目标外任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(await screen.findByText('已创建，但当前搜索或筛选隐藏了它')).toBeInTheDocument()
    expect(goalFilter).toHaveValue('goal')
    await user.click(screen.getByRole('button', { name: '清除筛选并查看' }))
    expect(goalFilter).toHaveValue('')
    expect(await screen.findByRole('article', { name: '简洁项：目标外任务' })).toBeInTheDocument()
    expect(store.read().tasks).toHaveLength(3)
  })

  it('continues decomposition as flat sequential steps in one real command batch', async () => {
    const store = appWith()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '准备周末露营')
    await user.click(screen.getByRole('button', { name: '拆解这个任务' }))
    await user.type(screen.getByLabelText('第 1 步内容'), '确认日期')
    await user.click(screen.getByRole('button', { name: '添加一步' }))
    await user.type(screen.getByLabelText('第 2 步内容'), '准备装备')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await screen.findByText(/已创建“准备周末露营”/)

    const beforeContinuation = store.listChangeSets().length
    await user.click(screen.getByRole('button', { name: '继续拆解' }))
    const continuation = screen.getByRole('dialog', { name: /继续拆解/ })
    await user.type(within(continuation).getByLabelText('要做什么？'), '采购食物')
    await user.click(within(continuation).getByRole('button', { name: '再添加后续步骤' }))
    await user.type(within(continuation).getByLabelText('第 1 步内容'), '装车出发')
    await user.click(within(continuation).getByRole('button', { name: '追加步骤' }))

    await waitFor(() => expect(store.read().tasks).toHaveLength(5))
    const current = store.read()
    const parent = current.tasks.find((task) => task.title === '准备周末露营')!
    const oldTail = current.tasks.find((task) => task.title === '准备装备')!
    const firstNew = current.tasks.find((task) => task.title === '采购食物')!
    const secondNew = current.tasks.find((task) => task.title === '装车出发')!
    expect([firstNew, secondNew].every((task) => task.parentId === parent.id)).toBe(true)
    expect(current.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ predecessorId: oldTail.id, successorId: firstNew.id, role: 'sequence' }),
      expect.objectContaining({ predecessorId: firstNew.id, successorId: secondNew.id, role: 'sequence' }),
    ]))
    expect(current.dependencies).toHaveLength(3)
    expect(store.listChangeSets()).toHaveLength(beforeContinuation + 1)
  })

  // MIGRATED (final fix wave): the shared precedence guard greys out the
  // successor that closes a→b→N→a, so the old "server cycle error inside the
  // modal" journey is no longer reachable through the menu. The submit guard is
  // still pinned here with a draft that already holds the combination: no
  // command, draft kept.
  it('refuses a cycle-forming relation combination in the dialog before any command', async () => {
    const a = makeTask({ id: 'a', title: '确认日期' })
    const b = makeTask({ id: 'b', title: '准备装备' })
    const store = appWith([a, b])
    new CommandService(store).execute(HUMAN_ACTOR, {
      expectedRevision: 0,
      operations: [{ type: 'dependency.add', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report' }],
    })
    const onSubmit = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={store.read()}
      templateId="simple"
      preset={{}}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />)

    await user.type(screen.getByLabelText('要做什么？'), '采购食物')
    await pickTask(user, '依赖于', 'b')
    await user.click(taskTrigger('被依赖'))
    const blocked = await revealTask(user, 'a')
    expect(blocked).toHaveAttribute('aria-disabled', 'true')
    expect(blocked).toHaveTextContent('（会形成循环）')
    await user.keyboard('{Escape}')

    // Greying out cannot protect every ordering (a preset, or a snapshot that
    // changed under the draft): such a combination is refused in place.
    cleanup()
    render(<GuidedCreateDialog
      snapshot={store.read()}
      templateId="simple"
      preset={{ dependsOnIds: ['b'], successorIds: ['a'] }}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />)
    await user.type(screen.getByLabelText('要做什么？'), '采购食物')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    const alert = await within(screen.getByRole('dialog', { name: '新建任务' })).findByRole('alert')
    // MIGRATED (round 2, W7): this draft has no parent, so the refusal uses the
    // relation-only copy rather than the parent copy.
    expect(alert).toHaveTextContent('所选的前置任务与后续任务之间已经互相等待')
    expect(alert).not.toHaveTextContent('上级不能是')
    expect(alert).not.toHaveTextContent('请检查反馈后重试')
    expect(screen.getByLabelText('要做什么？')).toHaveValue('采购食物')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(store.read().tasks).toHaveLength(2)
    expect(store.read().dependencies).toHaveLength(1)
  })

  it('restores the stable create trigger after cancelling a development-template creation', async () => {
    appWith()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    const trigger = screen.getByRole('button', { name: /^新建任务$/ })

    await createThroughPicker(user, '开发流程')
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('returns to the logical parent when a continued-decomposition invoker disappears', async () => {
    const store = appWith()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 0 项任务')
    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '焦点父任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await screen.findByText(/已创建“焦点父任务”/)
    const parentId = store.read().tasks[0].id

    await user.click(screen.getByRole('button', { name: '继续拆解' }))
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.querySelector(`[data-primary-task="${parentId}"]`)).toHaveFocus()
  })

  it('opens the created successor CARD when an Inspector invoker is unmounted after success', async () => {
    const original = makeTask({ id: 'original', title: '原任务' })
    const store = appWith([original])
    window.history.replaceState(null, '', '/?view=workspace')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')
    const originalRow = screen.getByRole('article', { name: '简洁项：原任务' })
    originalRow.focus()
    await user.keyboard('{Enter}')
    const cancelEditor = screen.queryByRole('button', { name: '取消编辑' })
    if (cancelEditor) await user.click(cancelEditor)
    const inspector = screen.getByRole('complementary', { name: '任务检查器：原任务' })
    await user.click(within(inspector).getByRole('button', { name: '卡片更多操作' }))
    // MIGRATED: guided creation presets live in the visible 关系 section.
    expandCardSection('关系')
    await user.click(within(inspector).getByRole('button', { name: '新建后续任务' }))
    await user.type(screen.getByLabelText('要做什么？'), '新后续')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    await waitFor(() => expect(store.read().tasks).toHaveLength(2))
    const created = store.read().tasks.find((task) => task.title === '新后续')!
    const row = await screen.findByRole('article', { name: '简洁项：新后续' })
    expect(row).toHaveAttribute('data-primary-task', created.id)
    // 创建并查看 promises the card: focus lands INSIDE the new clean card now
    // that its Inspector invoker unmounted, rather than on the background row.
    const createdCard = await screen.findByRole('complementary', { name: '任务检查器：新后续' })
    await waitFor(() => expect(document.activeElement?.closest('.task-inspector')).toBe(createdCard))
  })

  it('preserves filters when a new task is hidden and clears them only on request', async () => {
    const existing = makeTask({ id: 'existing', title: '已有任务' })
    const store = appWith([existing])
    window.history.replaceState(null, '', '/?q=完全不存在')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await createThroughPicker(user)
    await user.type(screen.getByLabelText('要做什么？'), '新任务')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))

    expect(await screen.findByText('已创建，但当前搜索或筛选隐藏了它')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '任务工作台', level: 2 })).toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get('q')).toBe('完全不存在')
    await user.click(screen.getByRole('button', { name: '清除筛选并查看' }))
    expect(await screen.findByRole('heading', { name: '任务工作台', level: 2 })).toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get('q')).toBeNull()
    expect(store.read().tasks).toHaveLength(2)
  })

  it('guards a creation-success selection replace with exactly one dirty-draft confirm', async () => {
    const taskA = makeTask({ id: 'task-a', title: '任务 A', nextAction: '行动 A', templateId: 'simple' })
    const store = appWith([taskA])
    window.history.replaceState(null, '', '/?selected=task-a&inspector=1&action=details')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    const view = render(<App />)
    const title = await screen.findByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '任务 A 未保存草稿')

    // Open the header creation flow without letting the desktop click-away guard
    // close the dirty card first. React's root listener runs before this one.
    const openCreate = () => {
      const stop = (event: Event) => {
        event.stopPropagation()
        view.container.removeEventListener('click', stop)
      }
      view.container.addEventListener('click', stop)
      fireEvent.click(screen.getByRole('button', { name: /^新建任务$/ }))
      // MIGRATED: pick 简单流程 inside the dialog (dialog clicks are exempt from
      // the desktop click-away guard), then continue to the create dialog.
      fireEvent.click(screen.getByRole('radio', { name: '简单流程' }))
      fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    }

    openCreate()
    await user.type(screen.getByLabelText('要做什么？'), '创建任务 B')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('task-a')
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')
    expect(screen.getByLabelText('任务标题')).toHaveValue('任务 A 未保存草稿')
    await waitFor(() => expect(store.read().tasks).toHaveLength(2))

    confirm.mockReturnValue(true)
    openCreate()
    await user.type(screen.getByLabelText('要做什么？'), '创建任务 C')
    await user.click(screen.getByRole('button', { name: '创建并查看' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(parseWorkspaceUrl(window.location.href).selectedTask).not.toBe('task-a'))
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    // Accepting the one broker confirm opens the NEW task's clean card, not a
    // selection-only state (and no full editor).
    expect(await screen.findByRole('complementary', { name: '任务检查器：创建任务 C' })).toBeInTheDocument()
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    await waitFor(() => expect(store.read().tasks).toHaveLength(3))
  })
})
