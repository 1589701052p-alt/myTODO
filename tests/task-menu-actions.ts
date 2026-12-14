import { screen, within } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'

type User = ReturnType<typeof userEvent.setup>

/** The trigger of a task menu (选择任务 / 上级任务 / 属于某个上级任务 / 依赖于 …). */
export function taskTrigger(label: string): HTMLElement {
  // By label, not by role: a draft kept inside a collapsed section is still found.
  // The name is "<label>：<text on show>"; the selector keeps the open menu
  // (same label) out of the match.
  return screen.getByLabelText(new RegExp(`^${label}：`), { selector: '.task-menu-trigger' })
}

/** The trigger of a task menu that must not exist (the form is closed). */
export function queryTaskTrigger(label: string): HTMLElement | null {
  return screen.queryByLabelText(new RegExp(`^${label}：`), { selector: '.task-menu-trigger' })
}

/** The task id a menu currently holds; '' when nothing is selected. */
export function taskValue(label: string): string {
  return taskTrigger(label).dataset.taskId ?? ''
}

/** The open menus, level by level: level 0 is the top-level list. */
export function openMenus(): HTMLElement[] {
  return screen.getAllByRole('menu')
}

/** The items of one open level. */
export function menuItems(level = 0): HTMLElement[] {
  const menu = openMenus()[level]
  if (!menu) throw new Error(`第 ${level + 1} 级菜单没有展开`)
  return within(menu).getAllByRole('menuitem')
}

async function reveal(user: User, taskId: string, level: number): Promise<HTMLElement | null> {
  const menu = openMenus()[level]
  if (!menu) return null
  const direct = menu.querySelector<HTMLElement>(`.task-menu-item[data-task-id="${taskId}"]`)
  if (direct) return direct
  for (const item of within(menu).getAllByRole('menuitem')) {
    if (item.getAttribute('aria-haspopup') !== 'menu') continue
    await user.hover(item)
    const found = await reveal(user, taskId, level + 1)
    if (found) return found
  }
  return null
}

/** Hovers down to a task in the open menu; null when the menu does not offer it. */
export async function revealTask(user: User, taskId: string): Promise<HTMLElement | null> {
  return reveal(user, taskId, 0)
}

/** Opens the menu, hovers down to the task and clicks it — the way a person picks it. */
export async function pickTask(user: User, label: string, taskId: string): Promise<void> {
  const trigger = taskTrigger(label)
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
  const item = await reveal(user, taskId, 0)
  if (!item) throw new Error(`任务菜单「${label}」里找不到 ${taskId}`)
  await user.click(item)
}

/** Picks the first entry (不属于其他任务 / 未选择), which selects ''. */
export async function clearTask(user: User, label: string): Promise<void> {
  const trigger = taskTrigger(label)
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
  const item = document.querySelector<HTMLElement>('.task-menu-item[data-task-clear]')
  if (!item) throw new Error(`任务菜单「${label}」没有清空项`)
  await user.click(item)
}
