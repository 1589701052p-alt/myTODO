// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { operationSchema } from '../src/shared/commands'
import { HUMAN_ACTOR, type ProgressEntry, type ProgressKind } from '../src/shared/model'
import { getChangeSets } from '../src/web/api'
import { HistoryPanel } from '../src/web/components/HistoryPanel'
import { InspectorActivity } from '../src/web/components/inspector/InspectorActivity'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getChangeSets: vi.fn() }
})

const getChangeSetsMock = vi.mocked(getChangeSets)

const kinds = ['human-report', 'ai-note', 'external-evidence', 'system'] as const
const labelByKind: Record<ProgressKind, string> = {
  'human-report': '人工报告',
  'ai-note': 'AI 记录',
  'external-evidence': '外部进展',
  system: '系统自动',
}
const activityLabelByKind: Record<ProgressKind, string> = {
  'human-report': '人工汇报',
  'ai-note': 'AI 记录',
  'external-evidence': '外部进展',
  system: '系统自动',
}

function progressEntry(kind: ProgressKind): ProgressEntry {
  return {
    id: `entry-${kind}`, taskId: `task-${kind}`, kind, summary: `摘要-${kind}`,
    observedStageId: null, externalRef: null,
    observedAt: '2026-02-01T10:00:00.000Z', createdAt: '2026-02-01T10:00:00.000Z',
    conflict: false, revision: 1,
  }
}

function changeSetFor(kind: ProgressKind) {
  const title = `任务-${kind}`
  return {
    id: `change-${kind}`,
    workspaceRevision: 1,
    actor: HUMAN_ACTOR,
    reason: `留痕-${kind}`,
    operations: [{ type: 'progress.add' as const, taskId: `task-${kind}`, entry: { kind, summary: `摘要-${kind}` } }],
    changes: [
      {
        entityType: 'task' as const, entityId: `task-${kind}`, before: null,
        after: makeTask({ id: `task-${kind}`, title, revision: 1 }),
      },
      { entityType: 'progress-entry' as const, entityId: `entry-${kind}`, before: null, after: progressEntry(kind) },
    ],
    createdAt: '2026-02-01T10:00:00.000Z',
  }
}

function historyEntry(reason: string): HTMLElement {
  const entry = screen.getByText(`原因：${reason}`).closest('li')
  if (!entry) throw new Error(`History entry not found for ${reason}`)
  return entry
}

function fieldRow(entry: HTMLElement, label: string): HTMLElement {
  const row = within(entry).getByText(label, { selector: 'dt' }).closest('.history-diff-row')
  if (!(row instanceof HTMLElement)) throw new Error(`History field row not found for ${label}`)
  return row
}

beforeEach(() => { getChangeSetsMock.mockReset() })
afterEach(() => { cleanup() })

describe("'system' progress provenance", () => {
  it.each(kinds)('accepts the %s kind in the progress.add command schema', (kind) => {
    expect(operationSchema.parse({
      type: 'progress.add', taskId: 'task-1', entry: { kind, summary: '一条进展' },
    })).toMatchObject({ entry: { kind, summary: '一条进展' } })
  })

  it('still rejects unknown progress kinds', () => {
    expect(() => operationSchema.parse({
      type: 'progress.add', taskId: 'task-1', entry: { kind: 'robot', summary: '一条进展' },
    })).toThrow()
  })

  it('labels every progress kind in the change history, differentiating 系统自动', async () => {
    getChangeSetsMock.mockResolvedValue(kinds.map(changeSetFor))
    render(<HistoryPanel submitCommand={vi.fn()} workspaceRevision={1} />)
    await waitFor(() => expect(screen.getByText('原因：留痕-system')).toBeInTheDocument())

    for (const kind of kinds) {
      const entry = historyEntry(`留痕-${kind}`)
      const kindRow = fieldRow(entry, '类型')
      expect(within(kindRow).getByText(`修改后：${labelByKind[kind]}`)).toBeInTheDocument()
      const summaryRow = fieldRow(entry, '进展摘要')
      expect(within(summaryRow).getByText(`修改后：摘要-${kind}`)).toBeInTheDocument()
    }
  })

  it('labels every progress kind in the activity list, differentiating 系统自动', () => {
    for (const kind of kinds) {
      const rendered = render(
        <InspectorActivity task={makeTask()} entries={[progressEntry(kind)]} onShowHistory={vi.fn()} />,
      )
      expect(screen.getByRole('listitem').querySelector('strong')?.textContent).toBe(activityLabelByKind[kind])
      expect(screen.getByText(`摘要-${kind}`)).toBeInTheDocument()
      rendered.unmount()
    }
  })
})
