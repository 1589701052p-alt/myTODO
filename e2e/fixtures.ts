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

/** The v2 card auto-expands its most relevant section: collapse all four for a stable geometry baseline. */
export async function collapseCardSections(page: Page): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    const open = page.locator('.task-card-section-head[aria-expanded="true"]').first()
    if (await open.count() === 0) return
    await open.click()
  }
}

/** Opens one of the four always-inline sections by its stable data-section-id. */
export async function openCardSection(page: Page, id: string): Promise<void> {
  const head = page.locator(`.task-card-section[data-section-id="${id}"] .task-card-section-head`)
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
}

/** Stage advance is the 「阶段：xx ▾」 chip; it opens the existing stage quick action. */
export async function advanceStageFromChip(page: Page): Promise<void> {
  await page.locator('.task-card-stage-chip').click()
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
