// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { getSnapshot } from '../src/web/api'
import { makeTask } from './factories'
import { expandCardSection } from './card-actions'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)

function task(overrides: Partial<Task>): Task {
  return makeTask({
    outcome: '可验证结果',
    nextAction: '执行下一行动',
    criteria: [{ id: 'required', text: '必需验收条件', required: true, satisfied: false }],
    ...overrides,
  })
}

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 7, tasks, dependencies, progressEntries }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

afterEach(() => {
  cleanup()
  getSnapshotMock.mockReset()
  window.history.replaceState(null, '', '/')
})

describe('App workspace scope', () => {
  it('keeps the App global filter as an eligibility projection over the full snapshot', async () => {
    const parent = task({ id: 'goal', title: '完全过滤目标', templateId: 'development', stageId: 'implement' })
    const predecessor = task({ id: 'predecessor', title: '隐藏前置', templateId: 'development', stageId: 'review' })
    const child = task({ id: 'child', parentId: parent.id, title: '独特子任务可见', templateId: 'development', stageId: 'acceptance' })
    getSnapshotMock.mockResolvedValue(snapshot(
      [parent, predecessor, child],
      [dependency('app-blocker', predecessor.id, child.id)],
    ))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：7，共 3 项任务')
    await user.type(screen.getByLabelText('搜索任务'), '独特子任务')

    const row = await screen.findByRole('article', { name: '简洁项：独特子任务可见' })
    expect(document.querySelectorAll('.concise-row')).toHaveLength(1)
    await user.click(row)
    // MIGRATED: the visible 关系 section owns all titled relation jumps.
    expandCardSection('关系')
    const inspector = screen.getByRole('complementary', { name: '任务检查器：独特子任务可见' })
    expect(within(inspector).getByRole('button', { name: '上级任务：完全过滤目标' })).toBeInTheDocument()
    expect(within(inspector).getByRole('button', { name: '该任务依赖于：隐藏前置' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: /完全过滤目标/ })).not.toBeInTheDocument()
  })
})
