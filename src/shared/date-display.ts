const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * A read-only calendar date without the year: `2026-11-28` → `11月28日`.
 * The string is checked as a real UTC calendar day, so an impossible date
 * (`2026-02-30`) or anything that is not `YYYY-MM-DD` comes back unchanged
 * and a date never shifts by a timezone offset.
 */
export function formatShortDate(value: string | null | undefined): string {
  if (value === null || value === undefined) return ''
  const match = CALENDAR_DATE.exec(value)
  if (!match) return value
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  // setUTCFullYear keeps years 0000-0099 literal; Date.UTC would remap them to 19xx.
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    return value
  }
  return `${month}月${day}日`
}

/**
 * A read-only timestamp without the year, in local time:
 * `11月28日 17:12`, or `11月28日 17:12:05` with `withSeconds`.
 * An unparseable value comes back unchanged.
 */
export function formatShortDateTime(value: string | null | undefined, withSeconds = false): string {
  if (value === null || value === undefined) return ''
  if (CALENDAR_DATE.test(value)) return formatShortDate(value)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}${withSeconds ? `:${pad2(date.getSeconds())}` : ''}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}
