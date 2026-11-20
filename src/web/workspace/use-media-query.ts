import { useEffect, useState } from 'react'

function matchesVisualViewport(query: string): boolean {
  if (typeof window === 'undefined') return false
  const mediaMatches = typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false
  if (query !== '(max-width: 800px)' || mediaMatches) return mediaMatches
  const viewport = window.visualViewport
  return viewport != null && viewport.scale > 1 && viewport.width <= 800
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesVisualViewport(query))

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(query)
    const update = () => setMatches(matchesVisualViewport(query))
    update()
    media.addEventListener('change', update)
    window.visualViewport?.addEventListener('resize', update)
    return () => {
      media.removeEventListener('change', update)
      window.visualViewport?.removeEventListener('resize', update)
    }
  }, [query])

  return matches
}
