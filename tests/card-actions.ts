import { fireEvent, screen } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'

/** 最近动态 is folded behind ⋯; opening it reveals the existing add row. */
export function openDynamicsPanel(): void {
  openCardMenu()
  const toggle = screen.queryByRole('button', { name: '最近动态' })
  if (!toggle) throw new Error('Missing ⋯ 最近动态 entry')
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
}

/** Opens a card section that is collapsed by default. */
export function expandCardSection(name: string): void {
  if (name === '最近动态') { openDynamicsPanel(); return }
  const head = Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-head'))
    .find((candidate) => candidate.querySelector('.task-card-section-name')?.textContent?.trim() === name)
  if (!head) throw new Error(`Missing card section: ${name}`)
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head)
}

/** The ⋯ menu keeps the advanced reading/action panels reachable (collapsed at rest). */
export function openCardMenu(): void {
  const more = screen.queryByRole('button', { name: '卡片更多操作' })
  if (more && more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more)
}

/** Opens a label from the ⋯ menu, or from the advanced panel the menu reveals. */
export async function openCardAction(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
): Promise<void> {
  if (!screen.queryByRole('button', { name: label })) {
    const more = screen.getByRole('button', { name: '卡片更多操作' })
    if (more.getAttribute('aria-expanded') !== 'true') await user.click(more)
  }
  if (!screen.queryByRole('button', { name: label })) {
    const fullEditor = screen.queryByRole('button', { name: '打开完整编辑器' })
    if (fullEditor) await user.click(fullEditor)
  }
  await user.click(screen.getByRole('button', { name: label }))
}
