import { describe, expect, it, vi } from 'vitest'
import type { Agenda } from '../src/shared/agenda'
import type { AvailabilityInfo } from '../src/shared/availability'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { scaleSnapshot } from '../e2e/seed-scale'

const getAvailabilityCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/shared/availability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/availability')>()
  return {
    ...actual,
    getAvailability: (...args: Parameters<typeof actual.getAvailability>) => {
      getAvailabilityCalls.count += 1
      return actual.getAvailability(...args)
    },
  }
})

import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'

// The optional map is not in the base signature yet; this cast keeps the RED pin
// type-safe on both sides of the change.
const buildAgendaWithOptionalMap = buildAgenda as unknown as (
  snapshot: WorkspaceSnapshot,
  availabilityById?: ReadonlyMap<string, AvailabilityInfo>,
) => Agenda

describe('buildAgenda optional availability map', () => {
  it('reuses a provided map without recomputing and keeps counts/ordering identical', () => {
    const snapshot = structuredClone(scaleSnapshot)
    const availabilityById = new Map<string, AvailabilityInfo>()
    for (const task of snapshot.tasks) {
      availabilityById.set(task.id, getAvailability(snapshot, task.id))
    }
    getAvailabilityCalls.count = 0

    const withMap = buildAgendaWithOptionalMap(snapshot, availabilityById)
    const callsWithMap = getAvailabilityCalls.count
    getAvailabilityCalls.count = 0
    const withoutMap = buildAgendaWithOptionalMap(snapshot)
    const callsWithoutMap = getAvailabilityCalls.count

    expect(withMap).toEqual(withoutMap)
    expect(callsWithMap).toBe(0)
    expect(callsWithoutMap).toBe(snapshot.tasks.length)
  })
})
