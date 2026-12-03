// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { InspectorOverview } from '../src/web/components/inspector/InspectorOverview'
import { makeTask } from './factories'

function snapshotOf(tasks: Task[]): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies: [], progressEntries: [] }
}

function overviewLine(): string | null {
  return document.querySelector<HTMLElement>('.inspector-next-action')?.textContent?.trim() ?? null
}

afterEach(cleanup)

describe('InspectorOverview plain-language next action', () => {
  it('shows a manual next action with the card wording and no internal field label', () => {
    const leaf = makeTask({ id: 'leaf', title: '叶子任务', nextAction: '  联系 王检视  ' })
    render(<InspectorOverview snapshot={snapshotOf([leaf])} task={leaf} />)

    expect(overviewLine()).toBe('下一步：联系 王检视')
    expect(screen.queryByText(/下一行动：/)).not.toBeInTheDocument()
    expect(screen.queryByText(/可选补一句|尚未填写|请先补充具体行动/)).not.toBeInTheDocument()
  })

  it('shows the first unfinished step with the automatic provenance instead of a hand-written action', () => {
    const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '手写的下一步' })
    const snapshot = snapshotOf([
      goal,
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步' }),
    ])
    render(<InspectorOverview snapshot={snapshot} task={goal} />)

    expect(overviewLine()).toBe('下一步：第二步（自动取自步骤）')
  })

  it('omits the next-action line entirely instead of nagging for a blank field', () => {
    const leaf = makeTask({ id: 'blank', title: '空行动任务', nextAction: '  ' })
    render(<InspectorOverview snapshot={snapshotOf([leaf])} task={leaf} />)

    expect(overviewLine()).toBeNull()
    expect(screen.queryByText(/可选补一句|尚未填写|请先补充具体行动/)).not.toBeInTheDocument()
  })
})
