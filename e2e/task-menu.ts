import { expect, type Locator, type Page } from '@playwright/test'

/** The trigger of a task menu inside `root` (the page, a card or a dialog). */
export function taskTrigger(root: Page | Locator, label: string): Locator {
  // The accessible name is "<label>：<text on show>"; the row button in the card
  // can read "上级任务：…" too, so match the trigger itself.
  return root.locator(`button.task-menu-trigger[aria-label^="${label}："]`)
}

/** The task id a menu holds; '' when nothing is selected. */
export async function taskValue(trigger: Locator): Promise<string> {
  return (await trigger.getAttribute('data-task-id')) ?? ''
}

export async function expectTaskValue(trigger: Locator, taskId: string): Promise<void> {
  if (taskId) await expect(trigger).toHaveAttribute('data-task-id', taskId)
  else await expect(trigger).not.toHaveAttribute('data-task-id')
}

/** The task ids listed at one open level, in order. */
export async function menuIds(page: Page, level = 0): Promise<Array<string | null>> {
  const menu = page.getByRole('menu').nth(level)
  await menu.waitFor({ state: 'visible' })
  return menu.getByRole('menuitem').evaluateAll((items) => items.map((item) => item.getAttribute('data-task-id')))
}

async function reveal(page: Page, taskId: string, level: number): Promise<Locator | null> {
  const menus = page.getByRole('menu')
  const menu = menus.nth(level)
  if (await menu.count() === 0) return null
  const direct = menu.locator(`.task-menu-item[data-task-id="${taskId}"]`)
  if (await direct.count() > 0) return direct
  const parents = menu.getByRole('menuitem')
  const count = await parents.count()
  for (let index = 0; index < count; index += 1) {
    const parent = parents.nth(index)
    if (await parent.getAttribute('aria-haspopup') !== 'menu') continue
    await parent.hover()
    await expect(menus).toHaveCount(level + 2)
    const found = await reveal(page, taskId, level + 1)
    if (found) return found
  }
  return null
}

/** Hovers down to a task in the open menu; null when the menu does not offer it. */
export async function revealTask(page: Page, taskId: string): Promise<Locator | null> {
  return reveal(page, taskId, 0)
}

/** Opens the menu, hovers down to the task and clicks it — the way a person picks it. */
export async function pickTask(page: Page, trigger: Locator, taskId: string): Promise<void> {
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  const item = await reveal(page, taskId, 0)
  if (!item) throw new Error(`任务菜单里找不到 ${taskId}`)
  await item.click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Picks the first entry (不属于其他任务 / 未选择), which selects ''. */
export async function clearTask(page: Page, trigger: Locator): Promise<void> {
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  await page.locator('.task-menu-item[data-task-clear]').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}
