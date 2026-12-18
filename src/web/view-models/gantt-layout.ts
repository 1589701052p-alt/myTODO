import type { GanttRow } from '../../shared/gantt'
import { formatShortDate } from '../../shared/date-display'

export type GanttZoom = 'day' | 'week' | 'month'

export interface GanttTickLayout {
  day: number
  date: string
  label: string
  x: number
  width: number
  labelLeft: number
  labelWidth: number
}

export interface GanttBarLayout {
  taskId: string
  x: number
  width: number
}

export interface GanttLayout {
  zoom: GanttZoom
  pixelsPerDay: number
  startDay: number
  endDayExclusive: number
  startDate: string
  endDateExclusive: string
  spanDays: number
  width: number
  ticks: GanttTickLayout[]
  bars: GanttBarLayout[]
}

export const GANTT_ROW_HEIGHT = 64
export const GANTT_HEADER_HEIGHT = 44

const DAY_MILLISECONDS = 86_400_000
const PIXELS_PER_DAY: Record<GanttZoom, number> = { day: 72, week: 24, month: 8 }
const LABEL_PADDING = 4

interface ValidRow {
  row: GanttRow
  startDay: number
  endDay: number
}

function parseUtcDay(value: string | null): number | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null
  return timestamp / DAY_MILLISECONDS
}

function formatUtcDay(day: number): string {
  const date = new Date(day * DAY_MILLISECONDS)
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dateOfMonth = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${dateOfMonth}`
}

function mondayAtOrBefore(day: number): number {
  const daysSinceMonday = (new Date(day * DAY_MILLISECONDS).getUTCDay() + 6) % 7
  return day - daysSinceMonday
}

function utcMonthStart(year: number, month: number): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 1)
  return date.getTime() / DAY_MILLISECONDS
}

function monthStart(day: number): number {
  const date = new Date(day * DAY_MILLISECONDS)
  return utcMonthStart(date.getUTCFullYear(), date.getUTCMonth())
}

function nextMonthStart(day: number): number {
  const date = new Date(day * DAY_MILLISECONDS)
  return utcMonthStart(date.getUTCFullYear(), date.getUTCMonth() + 1)
}

function tick(day: number, x: number, width: number): GanttTickLayout {
  const date = formatUtcDay(day)
  return {
    day,
    date,
    label: formatShortDate(date),
    x,
    width,
    labelLeft: x + LABEL_PADDING,
    labelWidth: width - LABEL_PADDING * 2,
  }
}

export function computeGanttLayout(rows: GanttRow[], zoom: GanttZoom): GanttLayout | null {
  const validRows = rows.flatMap<ValidRow>((row) => {
    const startDay = parseUtcDay(row.task.plannedStart)
    const endDay = parseUtcDay(row.task.plannedEnd)
    if (startDay === null || endDay === null || !Number.isInteger(row.durationDays) || row.durationDays <= 0) return []
    if (endDay < startDay || endDay - startDay + 1 !== row.durationDays) return []
    return [{ row, startDay, endDay }]
  })
  if (validRows.length === 0) return null

  const firstTaskDay = Math.min(...validRows.map((row) => row.startDay))
  const lastTaskDay = Math.max(...validRows.map((row) => row.endDay))
  const startDay = zoom === 'week' ? mondayAtOrBefore(firstTaskDay)
    : zoom === 'month' ? monthStart(firstTaskDay) : firstTaskDay
  const endDayExclusive = zoom === 'week' ? mondayAtOrBefore(lastTaskDay) + 7
    : zoom === 'month' ? nextMonthStart(lastTaskDay) : lastTaskDay + 1
  const pixelsPerDay = PIXELS_PER_DAY[zoom]
  const spanDays = endDayExclusive - startDay
  const ticks: GanttTickLayout[] = []

  if (zoom === 'month') {
    for (let day = startDay; day < endDayExclusive; day = nextMonthStart(day)) {
      const next = nextMonthStart(day)
      ticks.push(tick(day, (day - startDay) * pixelsPerDay, (next - day) * pixelsPerDay))
    }
  } else {
    const interval = zoom === 'week' ? 7 : 1
    for (let day = startDay; day < endDayExclusive; day += interval) {
      ticks.push(tick(day, (day - startDay) * pixelsPerDay, interval * pixelsPerDay))
    }
  }

  return {
    zoom,
    pixelsPerDay,
    startDay,
    endDayExclusive,
    startDate: formatUtcDay(startDay),
    endDateExclusive: formatUtcDay(endDayExclusive),
    spanDays,
    width: spanDays * pixelsPerDay,
    ticks,
    bars: validRows.map((valid) => ({
      taskId: valid.row.task.id,
      x: (valid.startDay - startDay) * pixelsPerDay,
      width: valid.row.durationDays * pixelsPerDay,
    })),
  }
}
