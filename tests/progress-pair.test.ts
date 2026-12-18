import { describe, expect, it } from 'vitest'
import { PROGRESS_PAIR_ERROR, progressPairError } from '../src/shared/progress-pair'

describe('progressPairError', () => {
  it('accepts an empty pair as no progress', () => {
    expect(progressPairError(null, null)).toBeNull()
    expect(progressPairError(undefined, undefined)).toBeNull()
    expect(progressPairError(null, undefined)).toBeNull()
  })

  it('accepts whole-number pairs within range', () => {
    expect(progressPairError(0, 1)).toBeNull()
    expect(progressPairError(3, 5)).toBeNull()
    expect(progressPairError(5, 5)).toBeNull()
  })

  it('rejects a half-filled pair', () => {
    const pairs: Array<[number | null | undefined, number | null | undefined]> = [
      [3, null], [null, 5], [3, undefined], [undefined, 5],
    ]
    for (const [current, total] of pairs) {
      expect(progressPairError(current, total)).toBe(PROGRESS_PAIR_ERROR)
    }
  })

  it('rejects totals below one and currents outside the total', () => {
    const pairs: Array<[number, number]> = [[0, 0], [0, -1], [6, 5], [-1, 5]]
    for (const [current, total] of pairs) {
      expect(progressPairError(current, total)).toBe(PROGRESS_PAIR_ERROR)
    }
  })

  it('rejects fractions and NaN', () => {
    const pairs: Array<[number, number]> = [[1.5, 5], [3, 5.5], [NaN, 5], [3, NaN]]
    for (const [current, total] of pairs) {
      expect(progressPairError(current, total)).toBe(PROGRESS_PAIR_ERROR)
    }
  })
})
