import { resolve } from 'node:path'
import type { Page } from '@playwright/test'

export const workbenchBaseUrl = 'http://127.0.0.1:3210'
export const e2eDatabasePath = resolve('data', 'workbench.e2e.db')

export async function revealWorkspaceList(page: Page): Promise<void> {
  await page.locator('.workspace-list').evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'auto' }))
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

export async function openConciseInspector(page: Page, title: string): Promise<void> {
  const row = page.getByRole('article', { name: `简洁项：${title}` })
  await row.focus()
  await page.keyboard.press('Enter')
  await page.locator('.task-inspector').waitFor()
}

export async function openConciseEditor(page: Page, title: string): Promise<void> {
  await openConciseInspector(page, title)
  const edit = page.getByRole('button', { name: '编辑详情' })
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click()
  await page.getByLabel('任务标题').focus()
}
