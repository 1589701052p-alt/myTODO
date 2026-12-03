import { fireEvent, screen } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'

/** Opens a card section that is collapsed by default. */
export function expandCardSection(name: string): void {
  const head = Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-head'))
    .find((candidate) => candidate.querySelector('.task-card-section-name')?.textContent?.trim() === name)
  if (!head) throw new Error(`Missing card section: ${name}`)
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head)
}

/** The ⋯ menu keeps the legacy action forms and reading panels reachable until Task 3. */
export function openCardMenu(): void {
  const more = screen.queryByRole('button', { name: '卡片更多操作' })
  if (more && more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more)
}

/** The ⋯ menu keeps the legacy action forms reachable until Task 3 replaces it. */
export async function openCardAction(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
): Promise<void> {
  if (!screen.queryByRole('button', { name: label })) {
    const more = screen.getByRole('button', { name: '卡片更多操作' })
    if (more.getAttribute('aria-expanded') !== 'true') await user.click(more)
  }
  await user.click(screen.getByRole('button', { name: label }))
}
