// @vitest-environment jsdom

import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAgenda, type Agenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { CardSections } from '../src/web/components/inspector/CardSections'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { makeTask } from './factories'

const harness = vi.hoisted(() => ({
  unlockOverride: null as ReadonlyMap<string, number> | null,
}))

// Delegate to the real cached selectors by default; one pin overrides ONLY the
// unlockCountById map so a CLOSED origin can be given a NONZERO projection.
vi.mock('../src/web/view-models/performance-selectors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/view-models/performance-selectors')>()
  return {
    ...actual,
    getSnapshotPerformanceSelectors: (input: WorkspaceSnapshot) => {
      const real = actual.getSnapshotPerformanceSelectors(input)
      if (!harness.unlockOverride) return real
      return { ...real, agenda: { ...real.agenda, unlockCountById: harness.unlockOverride } }
    },
  }
})

/**
 * Task 3 RED pins: the card's 关系 body shows ONE restrained line driven by the
 * shared agenda projection. It must not be a button, a badge or a placeholder:
 * N=0 / closed lifecycle render nothing at all (空字段不占位).
 */
function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

/** X -> G (parent of C) -> Z (parent of ZC): X projects 4, parent G projects 2. */
function chainFixture(): { task: Task; snapshot: WorkspaceSnapshot } {
  const x = makeTask({ id: 'x', title: '起点', nextAction: '完成起点' })
  const g = makeTask({ id: 'g', title: '第一层父目标' })
  const c = makeTask({ id: 'c', parentId: 'g', title: '第一层子步骤' })
  const z = makeTask({ id: 'z', title: '第二层父目标' })
  const zc = makeTask({ id: 'zc', parentId: 'z', title: '第二层子步骤' })
  return {
    task: x,
    snapshot: {
      revision: 1, tasks: [x, g, c, z, zc], progressEntries: [],
      dependencies: [dependency('x-g', 'x', 'g'), dependency('g-z', 'g', 'z')],
    },
  }
}

function simulationCount(agenda: Agenda, taskId: string): number {
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  const reason = item?.reasons.find((candidate) => /^验收或完成后可解锁 \d+ 项工作$/.test(candidate))
  return reason ? Number(reason.match(/\d+/)![0]) : 0
}

function renderCard(task: Task, snapshot: WorkspaceSnapshot): void {
  const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
  render(
    <CardSections
      task={task}
      snapshot={snapshot}
      entries={[]}
      submitCommand={submitCommand}
      autoSave={vi.fn()}
      autoSaveStatus={{}}
      submitting={false}
      onSelectTask={vi.fn()}
      dynamicsOpen={false}
      dynamicsPanelId="card-dynamics-unlock-pins"
    />,
  )
}

function relations(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.task-card-section[data-section-id="relations"]')
  if (!element) throw new Error('Missing card 关系 section')
  return element
}

function openRelations(): void {
  const head = relations().querySelector<HTMLElement>('.task-card-section-head')!
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head)
}

function influenceLine(): HTMLElement | null {
  return relations().querySelector<HTMLElement>('[data-unlock-count]')
}

afterEach(() => {
  cleanup()
  harness.unlockOverride = null
  vi.restoreAllMocks()
})

describe('card 关系区 unlock influence line', () => {
  it('renders ONE muted line with the exact agenda projection when the open card has N>0', () => {
    const { task, snapshot } = chainFixture()
    renderCard(task, snapshot)
    // The 关系 body is lazy: a collapsed card section must not reserve a placeholder.
    expect(influenceLine()).toBeNull()

    openRelations()
    const line = influenceLine()
    expect(line).not.toBeNull()
    expect(line!.tagName).toBe('P')
    expect(line).toBeVisible()
    expect(line!.textContent).toBe('完成/验收后可解锁 4 项下游')
    expect(line).toHaveAttribute('data-unlock-count', '4')
    expect(line).toHaveClass('inspector-field-help')
    expect(line!.getAttribute('style')).toBeNull()
    expect(line!.getAttribute('aria-label')).toBeNull()
    expect(within(relations()).queryByRole('button', { name: /完成\/验收后可解锁/ })).toBeNull()
    expect(relations().querySelectorAll('[data-unlock-count]')).toHaveLength(1)
    // Near the 上游/下游/关联 summary: first child of the relations body.
    expect(relations().querySelector('.task-card-section-body')!.firstElementChild).toBe(line)

    const agenda = buildAgenda(snapshot)
    expect(simulationCount(agenda, 'x')).toBe(4)
    expect(line!.textContent).toBe(`完成/验收后可解锁 ${simulationCount(agenda, 'x')} 项下游`)
  })

  it('uses the shared projection for a PARENT goal that agenda sections skip', () => {
    const { snapshot } = chainFixture()
    const parent = snapshot.tasks.find((task) => task.id === 'g')!
    renderCard(parent, snapshot)
    openRelations()
    expect(influenceLine()?.textContent).toBe('完成/验收后可解锁 2 项下游')
    expect(influenceLine()).toHaveAttribute('data-unlock-count', '2')
  })

  it('renders nothing when N=0 (空字段不占位)', () => {
    const task = makeTask({ id: 'solo', title: '孤立任务' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
    renderCard(task, snapshot)
    openRelations()
    expect(simulationCount(buildAgenda(snapshot), 'solo')).toBe(0)
    expect(influenceLine()).toBeNull()
    expect(relations().textContent).not.toContain('完成/验收后可解锁')
    expect(relations().querySelector('.task-card-section-body')!.firstElementChild?.tagName).not.toBe('P')
  })

  it('renders nothing for a closed lifecycle even with a still-linked downstream chain', () => {
    const { snapshot } = chainFixture()
    const closed: WorkspaceSnapshot = {
      ...snapshot,
      tasks: snapshot.tasks.map((task) => task.id === 'x' ? { ...task, lifecycle: 'done' as const } : task),
    }
    const task = closed.tasks.find((candidate) => candidate.id === 'x')!
    // Honest boundary: a done predecessor already unblocks its successors, so the
    // simulation itself is 0; the card must still never show a stale line.
    expect(getAvailability(closed, 'g').status).toBe('ready')
    expect(simulationCount(buildAgenda(closed), 'x')).toBe(0)
    renderCard(task, closed)
    openRelations()
    expect(influenceLine()).toBeNull()
    expect(relations().textContent).not.toContain('完成/验收后可解锁')
  })

  it('never renders a stale line for a CLOSED task even when the projection is nonzero', () => {
    const { snapshot } = chainFixture()
    const closed: WorkspaceSnapshot = {
      ...snapshot,
      tasks: snapshot.tasks.map((task) => task.id === 'x' ? { ...task, lifecycle: 'done' as const } : task),
    }
    const task = closed.tasks.find((candidate) => candidate.id === 'x')!
    // Force a NONZERO projection for the closed origin. Without the
    // isClosedLifecycle guard CardSections would render 「完成/验收后可解锁 7 项下游」,
    // so this pin (unlike the real-simulation pin above) actually BITES.
    harness.unlockOverride = new Map<string, number>([['x', 7]])
    expect(getSnapshotPerformanceSelectors(closed).agenda.unlockCountById.get('x')).toBe(7)
    expect(simulationCount(buildAgenda(closed), 'x')).toBe(0)

    renderCard(task, closed)
    openRelations()
    expect(influenceLine()).toBeNull()
    expect(relations().textContent).not.toContain('完成/验收后可解锁')
  })
})
