export const PROGRESS_PAIR_ERROR = '进度需同时填写当前值和总数；总数至少为 1，当前值在 0 到总数之间'

function isEmpty(value: number | null | undefined): value is null | undefined {
  return value === null || value === undefined
}

/**
 * The single rule for a task's user-entered progress: both sides empty (no
 * progress) or both whole numbers with total >= 1 and 0 <= current <= total.
 * Tasks stored before progress existed have no fields at all, so `undefined`
 * counts as empty. Returns null when the pair is valid.
 */
export function progressPairError(
  current: number | null | undefined,
  total: number | null | undefined,
): string | null {
  if (isEmpty(current) && isEmpty(total)) return null
  if (isEmpty(current) || isEmpty(total)) return PROGRESS_PAIR_ERROR
  if (!Number.isInteger(current) || !Number.isInteger(total)) return PROGRESS_PAIR_ERROR
  if (total < 1 || current < 0 || current > total) return PROGRESS_PAIR_ERROR
  return null
}
