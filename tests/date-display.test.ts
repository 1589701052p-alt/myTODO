import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatShortDate, formatShortDateTime } from '../src/shared/date-display'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function localStamp(iso: string, withSeconds = false): string {
  const date = new Date(iso)
  const base = `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base
}

describe('formatShortDate', () => {
  it('formats a calendar date without the year and without a timezone shift', () => {
    expect(formatShortDate('2026-11-28')).toBe('11月28日')
    expect(formatShortDate('2026-01-05')).toBe('1月5日')
    expect(formatShortDate('2026-12-31')).toBe('12月31日')
    expect(formatShortDate('2028-02-29')).toBe('2月29日')
  })

  it('returns an impossible or unrecognised date unchanged', () => {
    const raw = ['2026-02-30', '2026-13-01', '2026-1-5', '11月28日', '2026-11-28T00:00:00.000Z']
    for (const value of raw) expect(formatShortDate(value)).toBe(value)
    expect(formatShortDate('')).toBe('')
    expect(formatShortDate(null)).toBe('')
    expect(formatShortDate(undefined)).toBe('')
  })
})

describe('formatShortDateTime', () => {
  it('formats a timestamp in local time without the year', () => {
    const iso = '2026-11-28T09:30:05.000Z'
    expect(formatShortDateTime(iso)).toBe(localStamp(iso))
    expect(formatShortDateTime(iso, true)).toBe(localStamp(iso, true))
    expect(formatShortDateTime('2026-11-28T17:12')).toBe('11月28日 17:12')
  })

  it('returns an unparseable timestamp unchanged', () => {
    expect(formatShortDateTime('not-a-time')).toBe('not-a-time')
    expect(formatShortDateTime(null)).toBe('')
    expect(formatShortDateTime(undefined)).toBe('')
  })
})

describe('read-only tooltips', () => {
  it('keeps raw dates out of the card tooltips', () => {
    const source = readFileSync('src/web/components/inspector/CardSections.tsx', 'utf8')
    for (const raw of ['title={waiting.nextFollowUp}', 'title={step.updatedAt}', 'title={record.observedAt}']) {
      expect(source, raw).not.toContain(raw)
    }
  })
})

describe('deadline wording', () => {
  it('keeps 硬截止 out of the source tree', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((relative) => /\.(ts|tsx|css|html|json|md)$/.test(relative))
    const offenders = files.filter((relative) => readFileSync(join('src', relative), 'utf8').includes('硬截止'))
    expect(offenders).toEqual([])
  })
})
