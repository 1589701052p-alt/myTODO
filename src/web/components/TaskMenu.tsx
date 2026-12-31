import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { TaskMenuOption } from '../view-models/task-options'

export interface TaskMenuProps {
  /** Accessible name of the trigger, e.g. 选择任务. */
  label: string
  /** Selected task id; '' when nothing is selected. */
  value: string
  /** Trigger text while nothing is selected. */
  placeholder: string
  /** Trigger text while a task is selected. */
  selectedLabel?: string
  options: readonly TaskMenuOption[]
  onSelect: (taskId: string) => void
  /** Optional first item of the top level that selects '' (不属于其他任务 / 未选择). */
  clearLabel?: string
  disabled?: boolean
  describedBy?: string
  className?: string
  /** Show the trigger text as a tooltip: for a box that cuts a long name off. */
  showTriggerTitle?: boolean
}

const MARGIN = 8
const HOVER_CLOSE_MS = 280

function findOption(options: readonly TaskMenuOption[], id: string): TaskMenuOption | null {
  for (const option of options) {
    if (option.id === id) return option
    const found = findOption(option.children, id)
    if (found) return found
  }
  return null
}

/**
 * 分级菜单：只列出顶级任务，鼠标移到某个任务上才展开它的下级，逐级展开。
 * 点任务名就是选它；不可选的任务置灰并写明原因，但仍可展开。
 * 键盘：↑↓ 移动，→ 展开，← 收起，Enter / 空格选择，Esc 关闭。
 */
export const TaskMenu = forwardRef<HTMLButtonElement, TaskMenuProps>(function TaskMenu({
  label,
  value,
  placeholder,
  selectedLabel,
  options,
  onSelect,
  clearLabel,
  disabled = false,
  describedBy,
  className,
  showTriggerTitle = false,
}, ref) {
  const menuId = useId()
  const [open, setOpen] = useState(false)
  /** Bumped by a scroll or resize so the menus are positioned again. */
  const [, setLayoutTick] = useState(0)
  /** Ids of the expanded option at each level; level L+1 shows the children of path[L]. */
  const [path, setPath] = useState<string[]>([])
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRefs = useRef<Array<HTMLUListElement | null>>([])
  const itemRefs = useRef(new Map<string, HTMLButtonElement>())
  const closeTimer = useRef<number | undefined>(undefined)
  const pendingFocus = useRef<{ level: number; index: number } | null>(null)

  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    triggerRef.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }, [ref])

  const levels: TaskMenuOption[][] = [[
    ...(clearLabel ? [{ id: '', title: clearLabel, reason: '', children: [] }] : []),
    ...options,
  ]]
  const levelTitles: string[] = [label]
  for (const id of path) {
    const parent = findOption(options, id)
    if (!parent || parent.children.length === 0) break
    levels.push(parent.children)
    levelTitles.push(`${parent.title} 的下级`)
  }

  const close = useCallback((restoreFocus: boolean) => {
    window.clearTimeout(closeTimer.current)
    setOpen(false)
    setPath([])
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  // Positions are written straight to the DOM before paint: a submenu opens to
  // the right of its parent, or to the left when the viewport has no room. A
  // level keeps the side of the level above it, so a cascade that had to turn
  // left does not fold back over the menus it came from.
  useLayoutEffect(() => {
    if (!open) return
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const sides: Array<'right' | 'left'> = []
    for (let level = 0; level < levels.length; level += 1) {
      const menu = menuRefs.current[level]
      if (!menu) continue
      const width = menu.offsetWidth
      const height = menu.offsetHeight
      let left: number
      let top: number
      if (level === 0) {
        const trigger = triggerRef.current?.getBoundingClientRect()
        if (!trigger) continue
        left = trigger.right - width
        if (left < MARGIN) left = Math.max(MARGIN, Math.min(trigger.left, viewportWidth - width - MARGIN))
        top = trigger.bottom + 4
        if (top + height > viewportHeight - MARGIN && trigger.top - height - 4 >= MARGIN) {
          top = trigger.top - height - 4
        }
      } else {
        const parent = itemRefs.current.get(`${level - 1}:${path[level - 1]}`)?.getBoundingClientRect()
        if (!parent) continue
        const preferLeft = sides[level - 1] === 'left'
        const onRight = parent.right - 2
        const onLeft = parent.left - width + 2
        const rightFits = onRight + width <= viewportWidth - MARGIN
        const leftFits = onLeft >= MARGIN
        const side = preferLeft
          ? (leftFits || !rightFits ? 'left' : 'right')
          : (rightFits || !leftFits ? 'right' : 'left')
        sides[level] = side
        left = side === 'right' ? onRight : onLeft
        if (left < MARGIN) left = MARGIN
        top = parent.top - 4
      }
      if (top + height > viewportHeight - MARGIN) top = Math.max(MARGIN, viewportHeight - MARGIN - height)
      menu.style.left = `${Math.round(left)}px`
      menu.style.top = `${Math.round(top)}px`
      menu.style.maxHeight = `${Math.max(120, viewportHeight - top - MARGIN)}px`
    }
  })

  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    pendingFocus.current = null
    const items = levels[pending.level]
    if (!items || items.length === 0) return
    const index = pending.index < 0 ? items.length + pending.index : Math.min(pending.index, items.length - 1)
    itemRefs.current.get(`${pending.level}:${items[index].id}`)?.focus({ preventScroll: true })
  })

  useEffect(() => {
    if (!open) return
    // Closing happens on click, not on pointerdown: the layer must still be
    // there when the click is delivered, or the press lands on whatever sits
    // underneath (a 确认 button would be pressed by the click that dismissed
    // the menu).
    const onOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (target && triggerRef.current?.contains(target)) return
      if (target && menuRefs.current.some((menu) => menu?.contains(target))) return
      close(false)
    }
    // Scrolling a long menu itself keeps it open. Any other scroll moves the
    // trigger, so the menus follow it — a scroll can also arrive just after the
    // menu opened (the click that opened it scrolled the trigger into view),
    // and closing then would drop the menu from under the pointer.
    const onScrollOrResize = (event: Event) => {
      const target = event.target
      if (target instanceof Node && menuRefs.current.some((menu) => menu?.contains(target))) return
      const trigger = triggerRef.current?.getBoundingClientRect()
      const visible = trigger && trigger.bottom > 0 && trigger.top < window.innerHeight
        && trigger.right > 0 && trigger.left < window.innerWidth
      if (!visible) {
        close(false)
        return
      }
      setLayoutTick((tick) => tick + 1)
    }
    document.addEventListener('click', onOutsideClick, true)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('click', onOutsideClick, true)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [open, close])

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  useEffect(() => {
    if (disabled && open) close(false)
  }, [disabled, open, close])

  const cancelClose = () => window.clearTimeout(closeTimer.current)

  const enter = (option: TaskMenuOption, level: number) => {
    cancelClose()
    setPath((current) => {
      const base = current.slice(0, level)
      return option.children.length > 0 ? [...base, option.id] : base
    })
  }

  const leave = () => {
    cancelClose()
    // Leaving any level starts the same short grace: the pointer may be on its
    // way to another level, and entering one cancels the close.
    closeTimer.current = window.setTimeout(() => close(false), HOVER_CLOSE_MS)
  }

  const choose = (option: TaskMenuOption) => {
    cancelClose()
    if (option.reason) return
    onSelect(option.id)
    close(true)
  }

  /** Keyboard focus behaves like the pointer: the level below follows the focused item. */
  const focusItem = (option: TaskMenuOption, level: number) => {
    setPath((current) => {
      const base = current.slice(0, level)
      return option.children.length > 0 ? [...base, option.id] : base
    })
    itemRefs.current.get(`${level}:${option.id}`)?.focus({ preventScroll: true })
  }

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const first = event.key === 'ArrowDown'
      if (!open) {
        pendingFocus.current = { level: 0, index: first ? 0 : -1 }
        setOpen(true)
        return
      }
      const items = levels[0]
      const option = items[first ? 0 : items.length - 1]
      if (option) focusItem(option, 0)
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }

  const onItemKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    option: TaskMenuOption,
    level: number,
    index: number,
  ) => {
    const items = levels[level]
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      focusItem(items[next], level)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusItem(items[event.key === 'Home' ? 0 : items.length - 1], level)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (option.children.length === 0) return
      setPath([...path.slice(0, level), option.id])
      pendingFocus.current = { level: level + 1, index: 0 }
      return
    }
    if (event.key === 'ArrowLeft' && level > 0) {
      event.preventDefault()
      // This level shows the children of path[level - 1]; going back closes it.
      setPath(path.slice(0, level - 1))
      pendingFocus.current = {
        level: level - 1,
        index: Math.max(0, levels[level - 1].findIndex((item) => item.id === path[level - 1])),
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      // Focus returns to the trigger first, so the browser continues tabbing
      // from there instead of from the end of the page.
      close(true)
    }
  }

  const expandedId = (level: number) => (level < path.length ? path[level] : null)
  const triggerText = value ? (selectedLabel ?? placeholder) : placeholder

  return (
    <>
      <button
        type="button"
        ref={setTrigger}
        className={`task-menu-trigger${className ? ` ${className}` : ''}`}
        // Label in Name: the name carries the label and the text on show.
        aria-label={`${label}：${triggerText}`}
        // The box may cut a long name off; the title still shows all of it.
        title={showTriggerTitle ? triggerText : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-describedby={describedBy}
        data-task-id={value || undefined}
        disabled={disabled}
        onClick={() => (open ? close(true) : setOpen(true))}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="task-menu-trigger-text">{triggerText}</span>
        <span className="task-menu-trigger-arrow" aria-hidden="true">▾</span>
      </button>
      {open && createPortal(
        <div className="task-menu-layer">
          {levels.map((items, level) => (
            <ul
              key={level}
              id={level === 0 ? menuId : undefined}
              role="menu"
              aria-label={levelTitles[level]}
              className="task-menu"
              ref={(node) => { menuRefs.current[level] = node }}
              onPointerEnter={cancelClose}
              onPointerLeave={leave}
            >
              {items.map((option, index) => (
                <li key={option.id || '__clear__'} role="none">
                  <button
                    type="button"
                    role="menuitem"
                    data-task-id={option.id}
                    data-task-clear={option.id === '' ? '' : undefined}
                    aria-haspopup={option.children.length > 0 ? 'menu' : undefined}
                    aria-expanded={option.children.length > 0 ? expandedId(level) === option.id : undefined}
                    aria-disabled={option.reason ? true : undefined}
                    className="task-menu-item"
                    ref={(node) => {
                      const key = `${level}:${option.id}`
                      if (node) itemRefs.current.set(key, node)
                      else itemRefs.current.delete(key)
                    }}
                    onPointerEnter={() => enter(option, level)}
                    onClick={() => choose(option)}
                    onKeyDown={(event) => onItemKeyDown(event, option, level, index)}
                  >
                    <span className="task-menu-title">{option.title}</span>
                    {option.reason && <span className="task-menu-reason">（{option.reason}）</span>}
                    {option.children.length > 0 && <span className="task-menu-arrow" aria-hidden="true">›</span>}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
})
