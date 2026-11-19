const STRICT_ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

export function parseStrictIsoTimestamp(value: string): number | null {
  const match = STRICT_ISO_TIMESTAMP.exec(value)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  if (match[7] !== 'Z' && (Number(match[8]) > 23 || Number(match[9]) > 59)) return null

  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}
