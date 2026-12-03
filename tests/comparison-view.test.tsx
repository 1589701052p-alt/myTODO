// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { ComparisonView } from '../src/web/components/ComparisonView'
import { makeTask } from './factories'

function snapshotOf(tasks: Task[]): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies: [], progressEntries: [] }
}

function nextActionCells(): string[] {
  const table = screen.getByRole('table', { name: /只读任务比较/ })
  const row = within(table).getByRole('rowheader', { name: '下一行动' }).closest('tr')!
  return within(row).getAllByRole('cell').map((cell) => cell.firstChild?.textContent?.trim() ?? '')
}

function renderComparison(snapshot: WorkspaceSnapshot, taskIds: string[]) {
  render(<ComparisonView snapshot={snapshot} taskIds={taskIds} onClose={vi.fn()} />)
}

afterEach(() => {
  cleanup()
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('ComparisonView shared plain-language next-action display', () => {
  it('shows the derived first unfinished step for a parent and a trimmed manual next action for a leaf', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '手写的下一步' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步' }),
      makeTask({ id: 'leaf', title: '叶子任务', nextAction: '  联系 王检视  ' }),
    ])

    renderComparison(snapshot, ['goal', 'leaf'])

    expect(nextActionCells()).toEqual([
      '下一行动：第二步（自动取自步骤）',
      '下一行动：联系 王检视',
    ])
  })

  it('uses the shared quiet optional hint for an open leaf with a blank next action', () => {
    const leaf = makeTask({ id: 'leaf', title: '叶子任务', nextAction: '  ' })
    renderComparison(snapshotOf([leaf]), ['leaf'])

    expect(nextActionCells()).toEqual(['下一行动：可选补一句'])
  })

  it('uses the shared closed dash instead of asking a closed task for a next action', () => {
    const done = makeTask({ id: 'closed', title: '已完成任务', nextAction: '', lifecycle: 'done' })
    renderComparison(snapshotOf([done]), ['closed'])

    expect(nextActionCells()).toEqual(['下一行动：—'])
  })
})
