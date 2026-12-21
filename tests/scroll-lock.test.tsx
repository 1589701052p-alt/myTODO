// @vitest-environment jsdom

import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { GuidedCreateDialog } from '../src/web/components/create/GuidedCreateDialog'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { acquireScrollLock as acquireSharedScrollLock } from '../src/web/workspace/scroll-lock'

const releases: Array<() => void> = []
const emptySnapshot: WorkspaceSnapshot = { revision: 0, tasks: [], dependencies: [], progressEntries: [] }

function acquireScrollLock(options?: { documentElement?: boolean }) {
  const release = acquireSharedScrollLock(options)
  releases.push(release)
  return release
}

function stubMedia(initialMatches: boolean) {
  let matches = initialMatches
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const media = {
    get matches() { return matches },
    media: '(max-width: 800px)',
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
  } as unknown as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  return {
    setMatches(next: boolean) {
      matches = next
      const event = { matches: next, media: media.media } as MediaQueryListEvent
      for (const listener of [...listeners]) listener(event)
    },
  }
}

function LockHarness({ dialog, inspector }: { dialog: boolean; inspector: boolean }) {
  return (
    <>
      {dialog && (
        <GuidedCreateDialog
          snapshot={emptySnapshot}
          templateId="simple"
          onSubmit={vi.fn()}
          onClose={vi.fn()}
        />
      )}
      {inspector && (
        <TaskInspector
          task={null}
          snapshot={emptySnapshot}
          activeAction={null}
          submitCommand={async () => true}
          onActionChange={vi.fn()}
          onClose={vi.fn()}
          onSelectTask={vi.fn()}
          onShowHistory={vi.fn()}
         autoSave={vi.fn()} autoSaveStatus={{}} />
      )}
    </>
  )
}

afterEach(() => {
  cleanup()
  for (const release of releases.splice(0)) release()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('shared nested scroll-lock ownership', () => {
  it('restores first inline originals only after the last owner releases in either order', () => {
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'

    const releaseOverlay = acquireScrollLock({ documentElement: true })
    const releaseInspector = acquireScrollLock()
    releaseOverlay()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('auto')
    releaseInspector()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')

    const releaseInspectorFirst = acquireScrollLock()
    const releaseOverlaySecond = acquireScrollLock({ documentElement: true })
    releaseInspectorFirst()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    releaseOverlaySecond()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')
  })

  it('makes duplicate and stale releases harmless across repeated acquisition cycles', () => {
    document.body.style.overflow = 'scroll'
    document.documentElement.style.overflow = 'auto'
    const first = acquireScrollLock({ documentElement: true })
    const second = acquireScrollLock({ documentElement: true })
    first()
    first()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    second()
    expect(document.body.style.overflow).toBe('scroll')
    expect(document.documentElement.style.overflow).toBe('auto')

    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = ''
    const nextEffect = acquireScrollLock({ documentElement: true })
    second()
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    nextEffect()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('')
  })
})

describe('component scroll-lock cleanup and responsive ownership', () => {
  it('survives StrictMode reacquisition and nested mobile/desktop transitions without stale originals', () => {
    const media = stubMedia(true)
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'
    const view = render(<StrictMode><LockHarness dialog inspector /></StrictMode>)
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')

    act(() => media.setMatches(false))
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    view.rerender(<StrictMode><LockHarness dialog={false} inspector /></StrictMode>)
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')

    act(() => media.setMatches(true))
    act(() => media.setMatches(true))
    expect(document.body.style.overflow).toBe('hidden')
    act(() => media.setMatches(false))
    expect(document.body.style.overflow).toBe('clip')
    act(() => media.setMatches(true))
    expect(document.body.style.overflow).toBe('hidden')
    view.unmount()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')
  })

  it('releases only the Inspector body lock on desktop and repeated media changes', () => {
    const media = stubMedia(false)
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'
    const view = render(<LockHarness dialog={false} inspector />)
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')

    act(() => media.setMatches(true))
    act(() => media.setMatches(true))
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('auto')
    act(() => media.setMatches(false))
    act(() => media.setMatches(false))
    expect(document.body.style.overflow).toBe('clip')
    act(() => media.setMatches(true))
    expect(document.body.style.overflow).toBe('hidden')
    view.unmount()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')
  })
})
