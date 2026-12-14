import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ExportButtons } from './ExportButtons'

export interface AppHeaderProps {
  onRefresh: () => void
}

export function AppHeader({ onRefresh }: AppHeaderProps) {
  const [overflowOpen, setOverflowOpen] = useState(false)
  const actionsId = useId()
  const headerRef = useRef<HTMLElement>(null)

  // 冻结顶栏与左侧导航需要真实高度；字体或缩放变化时同步更新 --app-header-height。
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return
    const root = document.documentElement
    const apply = () => root.style.setProperty('--app-header-height', `${header.getBoundingClientRect().height}px`)
    apply()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(apply)
    observer.observe(header)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--app-header-height')
    }
  }, [])

  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    setOverflowOpen(false)
    event.currentTarget.querySelector<HTMLButtonElement>('.overflow-toggle')?.focus()
  }

  return (
    <header className="app-header" ref={headerRef}>
      <div className="app-brand">
        <p className="app-eyebrow">LOCAL WORKBENCH</p>
        <h1>个人任务工作台</h1>
      </div>
      <span className="sync-note" role="img" title="聚焦窗口时同步 · 每 3 秒自动同步" aria-label="同步状态：聚焦窗口时同步，每 3 秒自动同步">●</span>
      <div className="workspace-overflow" onKeyDown={handleKeys}>
        <button
          type="button"
          className="secondary-button overflow-toggle"
          aria-expanded={overflowOpen}
          aria-controls={actionsId}
          onClick={() => setOverflowOpen((open) => !open)}
        >
          更多操作
        </button>
        <div
          id={actionsId}
          className="secondary-actions-content"
          role="group"
          aria-label="次要工作台操作"
          hidden={!overflowOpen}
        >
          <ExportButtons />
          <button type="button" className="refresh-button" onClick={onRefresh}>立即同步</button>
        </div>
      </div>
    </header>
  )
}
