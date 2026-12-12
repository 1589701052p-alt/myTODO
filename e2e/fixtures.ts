import { resolve } from 'node:path'
import { expect, type Page } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'

// Default 3210. WORKBENCH_E2E_PORT lets the suite run on another port while
// 3210 is legitimately occupied (e.g. the user's own portable app); the server
// validates the value. Plain `npm run e2e` is unchanged.
export const workbenchBaseUrl = `http://127.0.0.1:${process.env.WORKBENCH_E2E_PORT ?? '3210'}`
export const e2eDatabasePath = resolve('data', 'workbench.e2e.db')

/** Fresh fetch of the same route-backed /api/snapshot response the app reads. */
export async function servedSnapshot(page: Page): Promise<WorkspaceSnapshot> {
  return page.evaluate(async () => (await (await fetch('/api/snapshot')).json()) as WorkspaceSnapshot)
}

export async function revealWorkspaceList(page: Page): Promise<void> {
  await page.locator('.workspace-list').evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'auto' }))
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

export async function openCardMenu(page: Page): Promise<void> {
  const more = page.locator('.task-card-more')
  // A cold deep-link goto can race the inspector mount. Waiting here is the
  // contract: every caller expects an open card, so a missing ⋯ is a real
  // failure, never a silent no-op.
  await expect(more).toHaveCount(1)
  if (await more.getAttribute('aria-expanded') !== 'true') await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
}

/**
 * MIGRATED: 新建任务 now opens the template picker first. Choosing a card is
 * the only path to the existing guided-create dialog, so every standing
 * creation journey must pass through here (no weakened assertions).
 */
export async function chooseCreateTemplate(
  page: Page,
  templateName: '开发流程' | '简单流程' = '简单流程',
  options: { preserveWindowScroll?: boolean } = {},
): Promise<void> {
  const picker = page.getByRole('dialog', { name: '选择流程模板' })
  await expect(picker).toBeVisible()
  if (options.preserveWindowScroll) {
    // Native DOM clicks avoid Playwright's auto-scroll in the scroll-offset journey.
    // Two separate steps with a real assertion between them: the radio change
    // must have landed before the submit is dispatched.
    await page.evaluate((name) => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="选择流程模板"]')
      if (!dialog) throw new Error('Missing template picker')
      const radio = dialog.querySelector<HTMLInputElement>(`input[type="radio"][aria-label="${name}"]`)
      if (!radio) throw new Error('Missing template picker radio')
      radio.click()
    }, templateName)
    await expect(picker.getByRole('radio', { name: templateName })).toBeChecked()
    await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="选择流程模板"]')
      const submit = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
      if (!submit) throw new Error('Missing template picker submit')
      submit.click()
    })
  } else {
    await picker.getByRole('radio', { name: templateName }).check()
    await picker.getByRole('button', { name: '下一步' }).click()
  }
  // The picker unmounts in the same commit that mounts the create dialog;
  // waiting for BOTH ensures the helper never returns mid-transition.
  await expect(picker).toHaveCount(0)
  await expect(page.locator('.guided-create-dialog')).toBeVisible()
}

/** Opens one of the four always-inline stack sections by its stable data-section-id. */
export async function openCardSection(page: Page, id: string): Promise<void> {
  const head = page.locator(`.task-card-sections > .task-card-section[data-section-id="${id}"] .task-card-section-head`)
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
}

/** 最近动态 is folded behind ⋯, never a stack section and never auto-expanded. */
export async function openDynamicsPanel(page: Page): Promise<void> {
  await openCardMenu(page)
  const toggle = page.getByRole('button', { name: '最近动态', exact: true })
  await expect(toggle).toHaveAttribute('aria-controls', /^card-dynamics-/)
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const panel = page.locator('.task-card-dynamics-panel')
  await expect(panel).toHaveCount(1)
  await expect(panel).toBeVisible()
  expect(await panel.evaluate((element) => element.previousElementSibling?.classList.contains('task-card-sections'))).toBe(true)
  await expect(page.getByLabel('记进展')).toBeVisible()
}

export async function closeDynamicsPanel(page: Page): Promise<void> {
  await openCardMenu(page)
  const toggle = page.getByRole('button', { name: '最近动态', exact: true })
  if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()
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
