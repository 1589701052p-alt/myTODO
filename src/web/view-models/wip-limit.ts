export const WIP_LIMIT_STORAGE_KEY = 'local-workbench.agenda.wip-limit'
export const DEFAULT_WIP_LIMIT = 3

export function validWipLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 1
}

export function readWipLimit(): number {
  try {
    const stored = window.localStorage.getItem(WIP_LIMIT_STORAGE_KEY)
    if (stored === null) return DEFAULT_WIP_LIMIT
    const value = Number(stored)
    return validWipLimit(value) ? value : DEFAULT_WIP_LIMIT
  } catch {
    return DEFAULT_WIP_LIMIT
  }
}

export function writeWipLimit(value: number): void {
  if (!validWipLimit(value)) return
  try {
    window.localStorage.setItem(WIP_LIMIT_STORAGE_KEY, String(value))
  } catch {
    // The preference still applies for this view when browser storage is unavailable.
  }
}
