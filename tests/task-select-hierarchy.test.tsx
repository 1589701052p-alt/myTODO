// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { GuidedCreateDialog } from '../src/web/components/create/GuidedCreateDialog'
import { InspectorRelations } from '../src/web/components/inspector/InspectorRelations'
import { makeTask } from './factories'

const LEVEL = '　'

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

/** Tree order with levels: parents first, siblings by order. */
const all = [
  { value: 'a', text: 'A 顶级' },
  { value: 'a1', text: `${LEVEL}└ A1 子任务` },
  { value: 'a1x', text: `${LEVEL}${LEVEL}└ A1x 孙任务` },
  { value: 'a2', text: `${LEVEL}└ A2 子任务` },
  { value: 'b', text: 'B 顶级' },
  { value: 'cur', text: '当前任务' },
  { value: 'cur1', text: `${LEVEL}└ 当前任务的步骤` },
]

function optionsOf(select: HTMLSelectElement) {
  return Array.from(select.options)
    .filter((option) => option.value !== '')
    .map((option) => ({ value: option.value, text: option.textContent ?? '' }))
}

afterEach(cleanup)

describe('every task dropdown shows the hierarchy', () => {
  it('card ＋ 添加关系: 选择任务 is in tree order; an excluded parent does not flatten its child', async () => {
    const user = userEvent.setup()
    render(<InspectorRelations snapshot={snapshot} task={current} onSelectTask={vi.fn()} onAddRelation={vi.fn().mockResolvedValue(true)} />)
    await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
    const select = screen.getByLabelText('选择任务') as HTMLSelectElement
    expect(optionsOf(select)).toEqual(all.filter((option) => option.value !== 'cur'))
    // The level is visual; the accessible name stays the plain title.
    expect(within(select).getByRole('option', { name: 'A1 子任务' })).toBeInTheDocument()
  })

  it('card 更改上级: 上级任务 is in tree order without the task and its descendants', async () => {
    const user = userEvent.setup()
    render(<InspectorRelations snapshot={snapshot} task={current} onSelectTask={vi.fn()} onChangeParent={vi.fn().mockResolvedValue(true)} />)
    await user.click(screen.getByRole('button', { name: '更改上级' }))
    const select = screen.getByLabelText('上级任务') as HTMLSelectElement
    expect(optionsOf(select)).toEqual(all.filter((option) => option.value !== 'cur' && option.value !== 'cur1'))
  })

  it('create dialog: 属于某个上级任务 is in tree order', async () => {
    const user = userEvent.setup()
    render(<GuidedCreateDialog snapshot={snapshot} templateId="simple" onSubmit={vi.fn().mockResolvedValue(true)} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    expect(optionsOf(screen.getByLabelText('属于某个上级任务') as HTMLSelectElement)).toEqual(all)
  })

  it('create dialog: 依赖于 / 被依赖 / 关联任务 are in tree order and keep levels when a parent is chosen', async () => {
    const user = userEvent.setup()
    render(<GuidedCreateDialog snapshot={snapshot} templateId="simple" onSubmit={vi.fn().mockResolvedValue(true)} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    for (const label of ['依赖于', '被依赖', '关联任务']) {
      expect(optionsOf(screen.getByLabelText(label) as HTMLSelectElement), label).toEqual(all)
    }
    await user.selectOptions(screen.getByLabelText('依赖于'), 'a')
    expect(optionsOf(screen.getByLabelText('依赖于') as HTMLSelectElement)).toEqual(all.filter((option) => option.value !== 'a'))
    expect(screen.getByRole('list', { name: '依赖于已选任务' })).toHaveTextContent('A 顶级')
  })
})
