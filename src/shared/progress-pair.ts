/** The only input error left: a value that is not a non-negative whole number. */
export const PROGRESS_VALUE_ERROR = '请输入非负整数'

export interface ProgressPair {
  progressCurrent: number | null
  progressTotal: number | null
}

/**
 * No total (or a total below 1) means no progress; the current value is kept as
 * typed so it reappears when a total is filled in. With a total, an empty
 * current counts as 0.
 */
export function normalizeProgressPair(
  current: number | null | undefined,
  total: number | null | undefined,
): ProgressPair {
  if (total === null || total === undefined || total < 1) {
    return { progressCurrent: current ?? null, progressTotal: null }
  }
  return { progressCurrent: current ?? 0, progressTotal: total }
}

/** The one display rule: a bar exists only while a total of at least 1 exists. */
export function hasProgress(total: number | null | undefined): total is number {
  return total !== null && total !== undefined && total >= 1
}

/** Bar width as a fraction, never above one. */
export function progressFraction(current: number | null | undefined, total: number): number {
  return Math.min(1, Math.max(0, (current ?? 0) / total))
}
