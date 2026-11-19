import { describe, expect, it } from 'vitest'
import type { GanttRow } from '../src/shared/gantt'
import { computeGanttLayout } from '../src/web/view-models/gantt-layout'
import { makeTask } from './factories'

function row(id: string, plannedStart: string | null, plannedEnd: string | null, durationDays = 1): GanttRow {
  return { task: makeTask({ id, plannedStart, plannedEnd }), durationDays, critical: false }
}

describe('computeGanttLayout explicit UTC calendar layout', () => {
  it('uses 72px inclusive day cells and leaves 64px non-overlapping label boxes', () => {
    // Catches a layout that uses fixed 48px ticks, exclusive ends, or estimate-derived durations.
    const layout = computeGanttLayout([
      row('two-days', '2026-11-18', '2026-11-19', 2),
      row('last-day', '2026-11-20', '2026-11-20', 1),
    ], 'day')

    expect(layout).toMatchObject({
      zoom: 'day', pixelsPerDay: 72, startDate: '2026-11-18', endDateExclusive: '2026-11-21',
      spanDays: 3, width: 216,
    })
    expect(layout?.bars).toEqual([
      { taskId: 'two-days', x: 0, width: 144 },
      { taskId: 'last-day', x: 144, width: 72 },
    ])
    expect(layout?.ticks.map((tick) => ({
      date: tick.date, label: tick.label, x: tick.x, labelLeft: tick.labelLeft, labelWidth: tick.labelWidth,
    }))).toEqual([
      { date: '2026-11-18', label: '2026-11-18', x: 0, labelLeft: 4, labelWidth: 64 },
      { date: '2026-11-19', label: '2026-11-19', x: 72, labelLeft: 76, labelWidth: 64 },
      { date: '2026-11-20', label: '2026-11-20', x: 144, labelLeft: 148, labelWidth: 64 },
    ])
  })

  it('aligns weeks to Monday with hand-checked month-boundary positions', () => {
    // Catches seven-day buckets anchored to the first task instead of calendar weeks.
    const layout = computeGanttLayout([
      row('november', '2026-11-18', '2026-11-20', 3),
      row('december', '2026-12-01', '2026-12-02', 2),
    ], 'week')

    expect(layout).toMatchObject({
      zoom: 'week', pixelsPerDay: 24, startDate: '2026-11-16', endDateExclusive: '2026-12-07',
      spanDays: 21, width: 504,
    })
    expect(layout?.bars).toEqual([
      { taskId: 'november', x: 48, width: 72 },
      { taskId: 'december', x: 360, width: 48 },
    ])
    expect(layout?.ticks.map((tick) => ({
      date: tick.date, x: tick.x, labelLeft: tick.labelLeft, labelWidth: tick.labelWidth,
    }))).toEqual([
      { date: '2026-11-16', x: 0, labelLeft: 4, labelWidth: 160 },
      { date: '2026-11-23', x: 168, labelLeft: 172, labelWidth: 160 },
      { date: '2026-11-30', x: 336, labelLeft: 340, labelWidth: 160 },
    ])
  })

  it('uses real UTC month lengths rather than a fabricated 30-day month', () => {
    // Catches fixed 30-day months and bars shifted across December.
    const layout = computeGanttLayout([
      row('november', '2026-11-18', '2026-11-20', 3),
      row('december', '2026-12-01', '2026-12-02', 2),
    ], 'month')

    expect(layout).toMatchObject({
      zoom: 'month', pixelsPerDay: 8, startDate: '2026-11-01', endDateExclusive: '2027-01-01',
      spanDays: 61, width: 488,
    })
    expect(layout?.bars).toEqual([
      { taskId: 'november', x: 136, width: 24 },
      { taskId: 'december', x: 240, width: 16 },
    ])
    expect(layout?.ticks.map((tick) => ({
      date: tick.date, x: tick.x, labelLeft: tick.labelLeft, labelWidth: tick.labelWidth,
    }))).toEqual([
      { date: '2026-11-01', x: 0, labelLeft: 4, labelWidth: 232 },
      { date: '2026-12-01', x: 240, labelLeft: 244, labelWidth: 240 },
    ])
  })

  it.each(['day', 'week', 'month'] as const)('keeps %s label boxes disjoint across year and leap-day boundaries', (zoom) => {
    // Catches reused label coordinates and fixed-width month labels at short February boundaries.
    const layout = computeGanttLayout([
      row('before-year', '2027-12-15', '2028-01-10', 27),
      row('leap-day', '2028-02-28', '2028-03-15', 17),
    ], zoom)

    expect(layout).not.toBeNull()
    for (let index = 1; index < layout!.ticks.length; index += 1) {
      const previous = layout!.ticks[index - 1]
      const current = layout!.ticks[index]
      expect(previous.labelLeft + previous.labelWidth).toBeLessThanOrEqual(current.labelLeft)
    }
    const expectedBoundaryTick = zoom === 'day' ? '2028-02-29' : zoom === 'week' ? '2028-02-28' : '2028-03-01'
    expect(layout?.ticks.some((tick) => tick.date === expectedBoundaryTick)).toBe(true)
    expect(layout?.bars[1]?.width).toBe(zoom === 'day' ? 1224 : zoom === 'week' ? 408 : 136)
  })

  it('preserves year 0001 across December and January month boundaries', () => {
    // Catches Date.UTC remapping year 1 to 1901 and producing a modern axis with negative bars.
    const layout = computeGanttLayout([
      row('year-0001', '0001-12-15', '0002-01-10', 27),
    ], 'month')

    expect(layout).toMatchObject({
      zoom: 'month', pixelsPerDay: 8, startDate: '0001-12-01', endDateExclusive: '0002-02-01',
      spanDays: 62, width: 496,
    })
    expect(layout?.ticks.map((tick) => ({
      date: tick.date, label: tick.label, x: tick.x, width: tick.width,
      labelLeft: tick.labelLeft, labelWidth: tick.labelWidth,
    }))).toEqual([
      { date: '0001-12-01', label: '0001-12-01', x: 0, width: 248, labelLeft: 4, labelWidth: 240 },
      { date: '0002-01-01', label: '0002-01-01', x: 248, width: 248, labelLeft: 252, labelWidth: 240 },
    ])
    expect(layout?.bars).toEqual([
      { taskId: 'year-0001', x: 112, width: 216 },
    ])
  })

  it('preserves year 0099 across December and year-0100 month boundaries', () => {
    // Catches Date.UTC remapping year 99 to 1999 while the following year remains 100.
    const layout = computeGanttLayout([
      row('year-0099', '0099-12-15', '0100-01-10', 27),
    ], 'month')

    expect(layout).toMatchObject({
      zoom: 'month', pixelsPerDay: 8, startDate: '0099-12-01', endDateExclusive: '0100-02-01',
      spanDays: 62, width: 496,
    })
    expect(layout?.ticks.map((tick) => ({
      date: tick.date, label: tick.label, x: tick.x, width: tick.width,
      labelLeft: tick.labelLeft, labelWidth: tick.labelWidth,
    }))).toEqual([
      { date: '0099-12-01', label: '0099-12-01', x: 0, width: 248, labelLeft: 4, labelWidth: 240 },
      { date: '0100-01-01', label: '0100-01-01', x: 248, width: 248, labelLeft: 252, labelWidth: 240 },
    ])
    expect(layout?.bars).toEqual([
      { taskId: 'year-0099', x: 112, width: 216 },
    ])
  })

  it('returns no axis or bars for empty, missing, malformed, or reversed schedule inputs', () => {
    // Catches NaN coordinates, default durations, and silent date coercion outside buildGantt.
    expect(computeGanttLayout([], 'day')).toBeNull()
    for (const zoom of ['day', 'week', 'month'] as const) {
      expect(computeGanttLayout([
        row('missing', null, '2026-11-20', 99),
        row('malformed', '2026-02-30', '2026-03-02', 99),
        row('reversed', '2026-05-10', '2026-05-01', -9),
      ], zoom)).toBeNull()
    }
  })
})
