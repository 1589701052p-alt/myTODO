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

export async function openCardAction(page: Page, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true })
  // Deep-linked forms auto-open the ⋯ menu; tolerate the React effect landing one frame later.
  await expect.poll(async () => {
    if (await button.count() > 0) return 'ready'
    await openCardMenu(page)
    return 'pending'
  }, { timeout: 5000 }).toBe('ready')
  await button.click()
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
