import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

const buildAgendaSpy = vi.hoisted(() => vi.fn())

vi.mock('../src/shared/agenda', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/agenda')>()
  return {
    ...actual,
    buildAgenda: (...args: Parameters<typeof actual.buildAgenda>) => {
      buildAgendaSpy(...args)
      return actual.buildAgenda(...args)
    },
  }
})

import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'

describe('performance selectors share their availability map', () => {
  it('passes the precomputed availabilityById map to buildAgenda', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 1,
      tasks: [makeTask({ id: 'a' }), makeTask({ id: 'b' })],
      dependencies: [],
      progressEntries: [],
    }
    buildAgendaSpy.mockClear()

    const selectors = getSnapshotPerformanceSelectors(snapshot)

    expect(buildAgendaSpy).toHaveBeenCalledTimes(1)
    const [passedSnapshot, passedMap] = buildAgendaSpy.mock.calls[0] as [WorkspaceSnapshot, unknown]
    expect(passedSnapshot).toBe(snapshot)
    expect(passedMap).toBe(selectors.availabilityById)
  })
})
