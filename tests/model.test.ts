import { describe, expect, it } from 'vitest'
import { isClosedLifecycle, type Lifecycle } from '../src/shared/model'

describe('isClosedLifecycle', () => {
  it.each<[Lifecycle, boolean]>([
    ['inbox', false],
    ['active', false],
    ['done', true],
    ['archived', true],
    ['discarded', true],
  ])('returns %s as closed=%s', (lifecycle, expected) => {
    expect(isClosedLifecycle(lifecycle)).toBe(expected)
  })
})
