// @vitest-environment jsdom

import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { makeTask } from './factories'

const MULTILINE = '第一行\n第二行\n\n第四行'

type CaretDocument = { caretRangeFromPoint?: (x: number, y: number) => Range | null }
const caretDoc = () => document as unknown as CaretDocument

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

interface CardFixture {
  task: Task
  snapshot: WorkspaceSnapshot
}

function multilineCard(): CardFixture {
  const task = makeTask({ id: 'desc-task', title: '描述任务', description: MULTILINE })
  return { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }
}

function cardElement(fixture: CardFixture, submitCommand: ReturnType<typeof successfulSubmit>) {
  return (
    <TaskInspector
      task={fixture.task}
      snapshot={fixture.snapshot}
      activeAction={null}
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />
  )
}

/** Same render harness as tests/card-visible-editable.test.tsx (renderCard is not exported). */
function renderCard(submitCommand = successfulSubmit()) {
  const fixture = multilineCard()
  render(cardElement(fixture, submitCommand))
  return { fixture, submitCommand }
}

function descriptionElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.task-card-desc')
  if (!element) throw new Error('Missing .task-card-desc')
  return element
}

function editor(): HTMLTextAreaElement {
  return screen.getByLabelText('任务描述') as HTMLTextAreaElement
}

function selectText(node: Node, start: number, end: number) {
  const selection = window.getSelection()
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  selection?.removeAllRanges()
  selection?.addRange(range)
}

beforeEach(() => {
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete caretDoc().caretRangeFromPoint
  window.getSelection()?.removeAllRanges()
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

describe('card description field', () => {
  it('shows the description with its line breaks in a read-only textbox', () => {
    renderCard()
    const display = descriptionElement()
    expect(display.textContent).toBe(MULTILINE)
    expect(display.childNodes).toHaveLength(1)
    expect(display.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(display.tagName).not.toBe('BUTTON')
    expect(display).toHaveAttribute('role', 'textbox')
    expect(display).toHaveAttribute('aria-readonly', 'true')
    expect(display).toHaveAttribute('aria-multiline', 'true')
    expect(display).toHaveAttribute('tabindex', '0')
    expect(display).toHaveAttribute('aria-label', '任务描述（只读，按 Enter 或点击编辑）')
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
  })

  it('opens the editor at the clicked position', async () => {
    const user = userEvent.setup()
    renderCard()
    const text = descriptionElement().firstChild!
    ;caretDoc().caretRangeFromPoint = vi.fn(() => {
      const range = document.createRange()
      range.setStart(text, 5)
      range.setEnd(text, 5)
      return range
    })

    await user.click(descriptionElement())
    const textarea = editor()
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea).toHaveValue(MULTILINE)
    expect(caretDoc().caretRangeFromPoint).toHaveBeenCalled()
    expect(textarea.selectionStart).toBe(5)
    expect(textarea.selectionEnd).toBe(5)
  })

  it('keeps an existing selection when the user clicks again', () => {
    renderCard()
    const display = descriptionElement()
    selectText(display.firstChild!, 2, 6)

    const down = createEvent.mouseDown(display)
    fireEvent(display, down)
    expect(down.defaultPrevented).toBe(true)
    fireEvent.click(display)

    const textarea = editor()
    expect(textarea).toHaveValue(MULTILINE)
    expect(textarea.selectionStart).toBe(2)
    expect(textarea.selectionEnd).toBe(6)
  })

  it('does not open the editor after a drag selection', () => {
    renderCard()
    const display = descriptionElement()
    fireEvent.mouseDown(display)
    selectText(display.firstChild!, 2, 6)
    fireEvent.mouseUp(display)
    fireEvent.click(display)

    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(window.getSelection()?.isCollapsed).toBe(false)
  })

  it('opens with the caret at the end on Enter and on F2', async () => {
    const user = userEvent.setup()
    renderCard()

    fireEvent.keyDown(descriptionElement(), { key: 'Enter' })
    expect(editor().selectionStart).toBe(MULTILINE.length)
    expect(editor().selectionEnd).toBe(MULTILINE.length)

    await user.click(screen.getByRole('button', { name: '取消描述' }))
    fireEvent.keyDown(descriptionElement(), { key: 'F2' })
    expect(editor().selectionStart).toBe(MULTILINE.length)
    expect(editor().selectionEnd).toBe(MULTILINE.length)
  })

  it('saves with Ctrl+Enter and keeps inner line breaks', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderCard(submitCommand)

    await user.click(descriptionElement())
    fireEvent.change(editor(), { target: { value: '  第一行\n第二行  ' } })
    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.update', taskId: 'desc-task', patch: { description: '第一行\n第二行' },
    }], '编辑任务描述')
  })

  it('cancels with Escape without submitting', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard(submitCommand)

    await user.click(descriptionElement())
    fireEvent.change(editor(), { target: { value: '未保存的描述草稿' } })
    await user.keyboard('{Escape}')

    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(descriptionElement().textContent).toBe(MULTILINE)
    expect(confirm).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('does not start a card drag from the description', () => {
    renderCard()
    fireEvent.pointerDown(descriptionElement(), { clientX: 110, clientY: 110 })
    expect(document.querySelector('.task-card')).not.toHaveClass('is-dragging')
  })

  it('drags the display scrollbar without opening the editor', () => {
    renderCard()
    const display = descriptionElement()
    // Real Chrome paints the 10px custom thumb over the rightmost pixels of the
    // card's fixed portal-host descendant; jsdom has no layout, so stub metrics.
    for (const [key, value] of [
      ['clientWidth', 576], ['offsetWidth', 578], ['scrollHeight', 880], ['clientHeight', 318],
    ] as const) Object.defineProperty(display, key, { configurable: true, value })
    vi.spyOn(display, 'getBoundingClientRect').mockReturnValue({
      left: 817, right: 1395, top: 246, bottom: 566, width: 578, height: 320,
      x: 817, y: 246, toJSON: () => ({}),
    } as DOMRect)
    display.scrollTop = 0

    const down = createEvent.mouseDown(display, { clientX: 1389, clientY: 286 })
    fireEvent.pointerDown(display, { clientX: 1389, clientY: 286, pointerId: 1, pointerType: 'mouse', button: 0 })
    fireEvent(display, down)
    expect(down.defaultPrevented).toBe(false)
    fireEvent.pointerMove(display, { clientY: 436, pointerId: 1, pointerType: 'mouse' })
    fireEvent.pointerUp(display, { pointerId: 1, pointerType: 'mouse' })
    fireEvent.click(display, { clientX: 1389, clientY: 436 })

    expect(display.scrollTop).toBeGreaterThan(0)
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
  })

  it('grows the editor with its content', async () => {
    const user = userEvent.setup()
    const scrollHeight = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(300)
    renderCard()

    await user.click(descriptionElement())
    expect(editor().style.height).toBe('302px')

    scrollHeight.mockReturnValue(420)
    fireEvent.change(editor(), { target: { value: `${MULTILINE}\n更多内容` } })
    expect(editor().style.height).toBe('422px')
  })

  it('styles the description editor through its real form class', async () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const block = css.match(/\.task-card-description-form textarea\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(block).toMatch(/max-height:\s*min\(40vh,\s*320px\)/)
    expect(block).toMatch(/resize:\s*none/)
    expect(css).not.toContain('.task-card-desc-form textarea')

    const user = userEvent.setup()
    renderCard()
    await user.click(descriptionElement())
    expect(document.querySelector('form.task-card-description-form textarea')).toBe(editor())
  })

  it('pins the display CSS', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const block = css.match(/\.task-card-desc\s*\{([^}]*)\}/)?.[1] ?? ''
    const triggerBlock = css.match(/\.task-card-desc-trigger\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(block).toMatch(/white-space:\s*pre-wrap/)
    expect(block).toMatch(/overflow-y:\s*auto/)
    expect(block).toMatch(/max-height:\s*min\(40vh,\s*320px\)/)
    expect(block).not.toMatch(/text-overflow:\s*ellipsis/)
    expect(triggerBlock).not.toMatch(/text-overflow:\s*ellipsis/)
  })
})
