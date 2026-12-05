import { resolve } from 'node:path'
import { expect, type Page } from '@playwright/test'

export const workbenchBaseUrl = 'http://127.0.0.1:3210'
export const e2eDatabasePath = resolve('data', 'workbench.e2e.db')

export async function revealWorkspaceList(page: Page): Promise<void> {
  await page.locator('.workspace-list').evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'auto' }))
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

export async function openCardMenu(page: Page): Promise<void> {
  const more = page.locator('.task-card-more')
  if (await more.count() === 0) return
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
}

/** Opens one of the four always-inline sections by its stable data-section-id. */
export async function openCardSection(page: Page, id: string): Promise<void> {
  const head = page.locator(`.task-card-section[data-section-id="${id}"] .task-card-section-head`)
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
}

/** The chip advances one stage instantly; arbitrary stage choice lives in ⋯/full editor. */
export async function openStageForm(page: Page): Promise<void> {
  await openCardAction(page, '推进阶段')
}

export async function openCardAction(page: Page, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true })
  // A deep link opens its form directly and closes ⋯; when no form is open the
  // target may live behind ⋯, so retry after opening it (React effect may land a frame later).
  await expect.poll(async () => {
    if (await button.count() > 0) return 'ready'
    await openCardMenu(page)
    return 'pending'
  }, { timeout: 5000 }).toBe('ready')
  // An action opening closes ⋯, so this button unmounts as a direct result of
  // the click. Dispatch the real DOM click: Playwright's click retries a target
  // detached mid-action, which flakes on React's same-tick menu close.
  await button.evaluate((element) => (element as HTMLElement).click())
}

export async function dismissFloatingCard(page: Page): Promise<void> {
  if (await page.locator('.task-card').count() === 0) return
  await page.keyboard.press('Escape')
  await expect(page.locator('.task-card')).toHaveCount(0)
}

export async function openConciseInspector(page: Page, title: string): Promise<void> {
  const row = page.getByRole('article', { name: `简洁项：${title}` })
  await row.focus()
  await page.keyboard.press('Enter')
  await page.locator('.task-inspector').waitFor()
}

export async function openConciseEditor(page: Page, title: string): Promise<void> {
  await openConciseInspector(page, title)
  if (await page.getByLabel('任务标题').count() === 0) await openCardAction(page, '打开完整编辑器')
  await page.getByLabel('任务标题').focus()
}
