interface ScrollLockState {
  owners: number
  originalOverflow: string
}

const locks = new WeakMap<HTMLElement, ScrollLockState>()

export function acquireScrollLock(options: { documentElement?: boolean } = {}): () => void {
  const targets = options.documentElement
    ? [document.body, document.documentElement]
    : [document.body]

  for (const target of targets) {
    const existing = locks.get(target)
    if (existing) {
      existing.owners += 1
    } else {
      locks.set(target, { owners: 1, originalOverflow: target.style.overflow })
      target.style.overflow = 'hidden'
    }
  }

  let released = false
  return () => {
    if (released) return
    released = true
    for (const target of targets) {
      const lock = locks.get(target)
      if (!lock) continue
      lock.owners -= 1
      if (lock.owners > 0) continue
      target.style.overflow = lock.originalOverflow
      locks.delete(target)
    }
  }
}
