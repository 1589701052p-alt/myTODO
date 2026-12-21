// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { GuidedCreateDialog } from '../src/web/components/create/GuidedCreateDialog'
import { InspectorRelations } from '../src/web/components/inspector/InspectorRelations'
import { makeTask } from './factories'
import { menuItems, openMenus, taskTrigger } from './task-menu-actions'

const tasks: Task[] = [
  makeTask({ id: 'b', title: 'B 顶级', order: 1 }),
  makeTask({ id: 'a', title: 'A 顶级', order: 0 }),
  makeTask({ id: 'a2', title: 'A2 子任务', parentId: 'a', order: 1 }),
  makeTask({ id: 'a1', title: 'A1 子任务', parentId: 'a', order: 0 }),
  makeTask({ id: 'a1x', title: 'A1x 孙任务', parentId: 'a1', order: 0 }),
  makeTask({ id: 'cur', title: '当前任务', order: 2 }),
  makeTask({ id: 'cur1', title: '当前任务的步骤', parentId: 'cur', order: 0 }),
]
const current = tasks.find((task) => task.id === 'cur')!
const snapshot: WorkspaceSnapshot = { revision: 0, tasks, dependencies: [], progressEntries: [] }

/** The visible titles of one open level, in order. */
function titles(level: number): string[] {
  return menuItems(level).map((item) => item.querySelector('.task-menu-title')?.textContent ?? '')
}

function item(level: number, title: string): HTMLElement {
  const found = menuItems(level).find((candidate) => candidate.querySelector('.task-menu-title')?.textContent === title)
  if (!found) throw new Error(`第 ${level + 1} 级菜单里没有「${title}」`)
  return found
}

afterEach(cleanup)

describe('every task picker is a cascading menu', () => {
  it('card ＋ 添加关系: 选择任务 lists top-level tasks only and expands on hover', async () => {
    const user = userEvent.setup()
    const onAddRelation = vi.fn().mockResolvedValue(true)
    render(<InspectorRelations snapshot={snapshot} task={current} onSelectTask={vi.fn()} onAddRelation={onAddRelation} />)
    await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
    await user.click(taskTrigger('选择任务'))
    // The task itself is not offered; its step moves up to the top level.
    expect(titles(0)).toEqual(['A 顶级', 'B 顶级', '当前任务的步骤'])
    expect(openMenus()).toHaveLength(1)

    await user.hover(item(0, 'A 顶级'))
    expect(titles(1)).toEqual(['A1 子任务', 'A2 子任务'])
    await user.hover(item(1, 'A1 子任务'))
    expect(titles(2)).toEqual(['A1x 孙任务'])

    // Choosing a task links it at once and closes the control.
    await user.click(item(2, 'A1x 孙任务'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await waitFor(() => expect(onAddRelation).toHaveBeenCalledWith('a1x', 'depends-on'))
    expect(screen.queryByLabelText(/^选择任务：/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '＋ 添加关系' })).toBeInTheDocument()
  })

  it('card 更改上级: 上级任务 lists top-level tasks only, without the task and its descendants', async () => {
    const user = userEvent.setup()
    render(<InspectorRelations snapshot={snapshot} task={current} onSelectTask={vi.fn()} onChangeParent={vi.fn().mockResolvedValue(true)} />)
    await user.click(screen.getByRole('button', { name: '更改上级' }))
    await user.click(taskTrigger('上级任务'))
    expect(titles(0)).toEqual(['不属于其他任务', 'A 顶级', 'B 顶级'])
    expect(openMenus()).toHaveLength(1)

    await user.hover(item(0, 'A 顶级'))
    expect(titles(1)).toEqual(['A1 子任务', 'A2 子任务'])
    await user.hover(item(0, 'B 顶级'))
    expect(openMenus()).toHaveLength(1)
  })

  it('create dialog: 属于某个上级任务 lists top-level tasks only and expands on hover', async () => {
    const user = userEvent.setup()
    render(<GuidedCreateDialog snapshot={snapshot} templateId="simple" onSubmit={vi.fn().mockResolvedValue(true)} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    await user.click(taskTrigger('属于某个上级任务'))
    expect(titles(0)).toEqual(['不属于其他任务', 'A 顶级', 'B 顶级', '当前任务'])

    await user.hover(item(0, '当前任务'))
    expect(titles(1)).toEqual(['当前任务的步骤'])
    await user.click(item(0, 'A 顶级'))
    expect(taskTrigger('属于某个上级任务')).toHaveTextContent('A 顶级')
  })

  it('create dialog: 依赖于 / 被依赖 / 关联任务 cascade, and a chosen task drops out with its children promoted', async () => {
    const user = userEvent.setup()
    render(<GuidedCreateDialog snapshot={snapshot} templateId="simple" onSubmit={vi.fn().mockResolvedValue(true)} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    for (const label of ['依赖于', '被依赖', '关联任务']) {
      await user.click(taskTrigger(label))
      expect(titles(0), label).toEqual(['A 顶级', 'B 顶级', '当前任务'])
      await user.hover(item(0, 'A 顶级'))
      expect(titles(1), label).toEqual(['A1 子任务', 'A2 子任务'])
      await user.hover(item(0, 'B 顶级'))
      expect(openMenus(), label).toHaveLength(1)
      await user.keyboard('{Escape}')
    }

    await user.click(taskTrigger('依赖于'))
    await user.click(item(0, 'A 顶级'))
    expect(screen.getByRole('list', { name: '依赖于已选任务' })).toHaveTextContent('A 顶级')
    await user.click(taskTrigger('依赖于'))
    expect(titles(0)).toEqual(['A1 子任务', 'A2 子任务', 'B 顶级', '当前任务'])
    await user.hover(item(0, 'A1 子任务'))
    expect(titles(1)).toEqual(['A1x 孙任务'])
  })
})
