import { expect, test } from '@playwright/test'

test('loads the workbench in system Chrome without uncaught page errors', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto('/')

  await expect(page.getByRole('heading', { name: '个人任务工作台', exact: true })).toBeVisible()
  expect(pageErrors).toEqual([])
})
