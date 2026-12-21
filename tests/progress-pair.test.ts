import { describe, expect, it } from 'vitest'
import { PROGRESS_VALUE_ERROR, hasProgress, normalizeProgressPair, progressFraction } from '../src/shared/progress-pair'

describe('normalizeProgressPair', () => {
  it('keeps the current value and drops the total when the total is empty or zero', () => {
    expect(normalizeProgressPair(3, null)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(3, undefined)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(3, 0)).toEqual({ progressCurrent: 3, progressTotal: null })
    expect(normalizeProgressPair(null, null)).toEqual({ progressCurrent: null, progressTotal: null })
  })

  it('counts an empty current as zero once a total exists', () => {
    expect(normalizeProgressPair(null, 5)).toEqual({ progressCurrent: 0, progressTotal: 5 })
    expect(normalizeProgressPair(undefined, 5)).toEqual({ progressCurrent: 0, progressTotal: 5 })
  })

  it('keeps a current above the total', () => {
    expect(normalizeProgressPair(7, 5)).toEqual({ progressCurrent: 7, progressTotal: 5 })
  })
})

describe('hasProgress', () => {
  it('is true only for a total of at least one', () => {
    expect(hasProgress(1)).toBe(true)
    expect(hasProgress(5)).toBe(true)
    expect(hasProgress(0)).toBe(false)
    expect(hasProgress(null)).toBe(false)
    expect(hasProgress(undefined)).toBe(false)
  })
})

describe('progressFraction', () => {
  it('runs from zero to one and stops at one', () => {
    expect(progressFraction(0, 5)).toBe(0)
    expect(progressFraction(3, 5)).toBeCloseTo(0.6, 10)
    expect(progressFraction(5, 5)).toBe(1)
    expect(progressFraction(7, 5)).toBe(1)
    expect(progressFraction(null, 5)).toBe(0)
  })
})

describe('PROGRESS_VALUE_ERROR', () => {
  it('names the only remaining input error', () => {
    expect(PROGRESS_VALUE_ERROR).toBe('请输入非负整数')
  })
})
