// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskMenu } from '../src/web/components/TaskMenu'
import type { TaskMenuOption } from '../src/web/view-models/task-options'
import { isMenuTarget } from '../src/web/workspace/keyboard'
import { menuItems, openMenus, taskTrigger } from './task-menu-actions'

const option = (id: string, title: string, children: TaskMenuOption[] = [], reason = ''): TaskMenuOption =>
  ({ id, title, reason, children })

const tree: TaskMenuOption[] = [
  option('a', 'A 顶级', [
    option('a1', 'A1 子任务', [option('a1x', 'A1x 孙任务')]),
    option('a2', 'A2 子任务'),
  ]),
  option('b', 'B 顶级'),
  option('c', 'C 已归档', [option('c1', 'C1 子任务')], '需先恢复'),
]

function setup(props: Partial<React.ComponentProps<typeof TaskMenu>> = {}) {
  const onSelect = vi.fn()
  const view = render(
    <TaskMenu label="选择任务" value="" placeholder="选择任务…" options={tree} onSelect={onSelect} {...props} />,
  )
  return { onSelect, ...view }
}

/** The visible titles of one open level, in order. */
function titles(level: number): string[] {
  return menuItems(level).map((item) => item.querySelector('.task-menu-title')?.textContent ?? '')
}

afterEach(cleanup)

describe('分级任务菜单', () => {
  it('只列出顶级任务；鼠标移到一级选项上才展开它的二级，再移上去展开三级', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(taskTrigger('选择任务'))
    expect(openMenus()).toHaveLength(1)
    expect(titles(0)).toEqual(['A 顶级', 'B 顶级', 'C 已归档'])

    await user.hover(menuItems(0)[0])
    expect(openMenus()).toHaveLength(2)
    expect(titles(1)).toEqual(['A1 子任务', 'A2 子任务'])
    expect(menuItems(0)[0]).toHaveAttribute('aria-expanded', 'true')

    await user.hover(menuItems(1)[0])
    expect(openMenus()).toHaveLength(3)
    expect(titles(2)).toEqual(['A1x 孙任务'])

    // 移到没有下级的选项上：更深的层级收起。
    await user.hover(menuItems(1)[1])
    expect(openMenus()).toHaveLength(2)

    // 移到另一个一级选项上：二级换成它的下级。
    await user.hover(menuItems(0)[2])
    expect(titles(1)).toEqual(['C1 子任务'])
    expect(menuItems(0)[0]).toHaveAttribute('aria-expanded', 'false')
  })

  it('点任务名就是选它：有下级的任务本身也能直接选', async () => {
    const user = userEvent.setup()
    const { onSelect } = setup()
    await user.click(taskTrigger('选择任务'))
    await user.hover(menuItems(0)[0])
    await user.click(menuItems(0)[0])
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('a')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(taskTrigger('选择任务'))
  })

  it('置灰的任务写明原因、点了不选，但仍能展开它的下级', async () => {
    const user = userEvent.setup()
    const { onSelect } = setup()
    await user.click(taskTrigger('选择任务'))
    const archived = menuItems(0)[2]
    expect(archived).toHaveAttribute('aria-disabled', 'true')
    expect(archived).toHaveTextContent('（需先恢复）')
    await user.click(archived)
    expect(onSelect).not.toHaveBeenCalled()
    expect(openMenus()).toHaveLength(2)
    expect(titles(1)).toEqual(['C1 子任务'])
    await user.click(menuItems(1)[0])
    expect(onSelect).toHaveBeenCalledWith('c1')
  })

  it('鼠标移进下级时保持展开；移出菜单后稍等才收起', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(taskTrigger('选择任务'))
    await user.hover(menuItems(0)[0])
    await user.hover(menuItems(1)[0])
    expect(openMenus()).toHaveLength(3)

    // 留出移到下级的余量：移出后不会立刻收起，稍等才收起。
    await user.unhover(menuItems(1)[0])
    expect(openMenus()).toHaveLength(3)
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  })

  it('键盘：↑↓ 移动，→ 展开，← 收起，Enter 选择，Esc 关闭并把焦点还给触发器', async () => {
    const user = userEvent.setup()
    const { onSelect } = setup()
    const trigger = taskTrigger('选择任务')
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    expect(openMenus()).toHaveLength(1)
    expect(document.activeElement).toBe(menuItems(0)[0])
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(menuItems(0)[1])
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(document.activeElement).toBe(menuItems(0)[2])
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(menuItems(0)[0])

    await user.keyboard('{ArrowRight}')
    expect(openMenus()).toHaveLength(2)
    expect(document.activeElement).toBe(menuItems(1)[0])
    await user.keyboard('{ArrowRight}')
    expect(openMenus()).toHaveLength(3)
    expect(document.activeElement).toBe(menuItems(2)[0])
    await user.keyboard('{ArrowLeft}')
    expect(openMenus()).toHaveLength(2)
    expect(document.activeElement).toBe(menuItems(1)[0])
    await user.keyboard('{ArrowLeft}')
    expect(openMenus()).toHaveLength(1)
    expect(document.activeElement).toBe(menuItems(0)[0])

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)
    expect(onSelect).not.toHaveBeenCalled()

    await user.keyboard('{ArrowDown}{Enter}')
    expect(onSelect).toHaveBeenCalledWith('a')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('键盘上下移动时，下级菜单跟着焦点走', async () => {
    const user = userEvent.setup()
    setup()
    taskTrigger('选择任务').focus()
    await user.keyboard('{ArrowDown}{ArrowRight}')
    expect(openMenus()).toHaveLength(2)
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(menuItems(0)[0])
    // B 顶级 没有下级：A 的下级收起。
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(menuItems(0)[1])
    expect(openMenus()).toHaveLength(1)
    // 移回 A：A 的下级重新展开。
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(menuItems(0)[0])
    expect(openMenus()).toHaveLength(2)
    expect(titles(1)).toEqual(['A1 子任务', 'A2 子任务'])
  })

  it('Esc 只关菜单，不冒泡给外层', async () => {
    const user = userEvent.setup()
    const outer = vi.fn()
    render(
      <div onKeyDown={outer}>
        <TaskMenu label="选择任务" value="" placeholder="选择任务…" options={tree} onSelect={vi.fn()} />
      </div>,
    )
    taskTrigger('选择任务').focus()
    await user.keyboard('{ArrowDown}{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    // Only the key that opened the menu reached the wrapper; Esc did not.
    expect(outer.mock.calls.map(([event]) => event.key)).toEqual(['ArrowDown'])
  })

  it('点击菜单以外的地方只关闭菜单，不触发选择', async () => {
    const user = userEvent.setup()
    const { onSelect } = setup()
    await user.click(taskTrigger('选择任务'))
    await user.hover(menuItems(0)[0])
    await user.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('清空项选择空值；触发器显示已选任务的名字', async () => {
    const user = userEvent.setup()
    const { onSelect, rerender } = setup({ value: 'a1', selectedLabel: 'A1 子任务', clearLabel: '不属于其他任务' })
    expect(taskTrigger('选择任务')).toHaveTextContent('A1 子任务')
    await user.click(taskTrigger('选择任务'))
    expect(titles(0)).toEqual(['不属于其他任务', 'A 顶级', 'B 顶级', 'C 已归档'])
    await user.click(menuItems(0)[0])
    expect(onSelect).toHaveBeenCalledWith('')

    rerender(<TaskMenu label="选择任务" value="" placeholder="选择任务…" options={tree} onSelect={onSelect} />)
    expect(taskTrigger('选择任务')).toHaveTextContent('选择任务…')
    expect(taskTrigger('选择任务')).not.toHaveAttribute('data-task-id')
  })

  it('Tab 关闭菜单', async () => {
    const user = userEvent.setup()
    setup()
    taskTrigger('选择任务').focus()
    await user.keyboard('{ArrowDown}{Tab}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('shows the trigger text as the button title only when asked', () => {
    const { rerender } = setup({ placeholder: '选择任务…' })
    expect(taskTrigger('选择任务')).not.toHaveAttribute('title')

    // A long selected name is cut off in the box; the title still carries all of it.
    rerender(<TaskMenu label="选择任务" value="a1" selectedLabel="A1 子任务" placeholder="选择任务…" options={tree} onSelect={vi.fn()} showTriggerTitle />)
    expect(taskTrigger('选择任务')).toHaveAttribute('title', 'A1 子任务')
  })

  it('禁用的触发器打不开', async () => {
    const user = userEvent.setup()
    setup({ disabled: true })
    const trigger = taskTrigger('选择任务')
    expect(trigger).toBeDisabled()
    await user.click(trigger)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('菜单打开时选项变化不会卡在已消失的任务上', async () => {
    const user = userEvent.setup()
    const { rerender } = setup()
    await user.click(taskTrigger('选择任务'))
    await user.hover(menuItems(0)[0])
    expect(openMenus()).toHaveLength(2)
    rerender(<TaskMenu label="选择任务" value="" placeholder="选择任务…" options={[option('b', 'B 顶级')]} onSelect={vi.fn()} />)
    expect(titles(0)).toEqual(['B 顶级'])
    await waitFor(() => expect(openMenus()).toHaveLength(1))
  })

  it('滚动时菜单跟着触发器走；触发器滚出视口才收起', async () => {
    const user = userEvent.setup()
    setup()
    const trigger = taskTrigger('选择任务')
    const rect = { top: 120, bottom: 156, left: 200, right: 380, width: 180, height: 36, x: 200, y: 120, toJSON: () => ({}) }
    const rectSpy = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect)
    await user.click(trigger)
    await user.hover(menuItems(0)[0])
    expect(openMenus()).toHaveLength(2)

    // A scroll that arrives right after opening (the click scrolled the trigger
    // into view) must not drop the menu.
    fireEvent.scroll(document.body)
    expect(openMenus()).toHaveLength(2)
    // Scrolling the menu's own list keeps it open too.
    fireEvent.scroll(openMenus()[1])
    expect(openMenus()).toHaveLength(2)

    rectSpy.mockReturnValue({ ...rect, top: -80, bottom: -44 })
    fireEvent.scroll(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('打开的菜单及其触发器接管按键；关闭后的触发器不再拦截', async () => {
    const user = userEvent.setup()
    setup()
    const trigger = taskTrigger('选择任务')
    expect(isMenuTarget(trigger)).toBe(false)
    expect(isMenuTarget(document.body)).toBe(false)
    expect(isMenuTarget(null)).toBe(false)
    await user.click(trigger)
    expect(isMenuTarget(trigger)).toBe(true)
    expect(isMenuTarget(menuItems(0)[0])).toBe(true)
    await user.keyboard('{Escape}')
    expect(isMenuTarget(trigger)).toBe(false)
  })
})
