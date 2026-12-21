// @vitest-environment jsdom

import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import type { AutoSaveItem } from '../src/web/auto-save-queue'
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

function cardElement(
  fixture: CardFixture,
  submitCommand: ReturnType<typeof successfulSubmit>,
  autoSave: (item: AutoSaveItem) => void,
) {
  return (
    <TaskInspector
      task={fixture.task}
      snapshot={fixture.snapshot}
      activeAction={null}
      submitCommand={submitCommand}
      autoSave={autoSave}
      autoSaveStatus={{}}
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
  const autoSave = vi.fn<(item: AutoSaveItem) => void>()
  const view = render(cardElement(fixture, submitCommand, autoSave))
  return { fixture, submitCommand, autoSave, view }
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

    await user.keyboard('{Escape}')
    fireEvent.keyDown(descriptionElement(), { key: 'F2' })
    expect(editor().selectionStart).toBe(MULTILINE.length)
    expect(editor().selectionEnd).toBe(MULTILINE.length)
  })

  it('saves as it is typed and trims on Ctrl+Enter, keeping inner line breaks', async () => {
    const { submitCommand, autoSave } = renderCard()
    const user = userEvent.setup()

    await user.click(descriptionElement())
    fireEvent.change(editor(), { target: { value: '  第一行\n第二行  ' } })
    // The typed text is queued at once; leaving the editor queues the trimmed text.
    expect(autoSave).toHaveBeenCalledTimes(1)
    expect(autoSave.mock.calls[0][0].operations).toEqual([{
      type: 'task.update', taskId: 'desc-task', patch: { description: '  第一行\n第二行  ' },
    }])
    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'desc-task', patch: { description: '第一行\n第二行' },
    }])
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('closes with Escape without submitting a command', async () => {
    const { submitCommand, autoSave } = renderCard()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()

    await user.click(descriptionElement())
    fireEvent.change(editor(), { target: { value: '已自动保存的描述草稿' } })
    await user.keyboard('{Escape}')

    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(autoSave).toHaveBeenCalledTimes(1)
    expect(confirm).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('does not start a card drag from the description', () => {
    renderCard()
    fireEvent.pointerDown(descriptionElement(), { clientX: 110, clientY: 110 })
    expect(document.querySelector('.task-card')).not.toHaveClass('is-dragging')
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

  it('restores the display scroll position after saving', async () => {
    const setter = vi.spyOn(Element.prototype, 'scrollTop', 'set')
    const user = userEvent.setup()
    renderCard()

    await user.click(descriptionElement())
    const textarea = editor()
    Object.defineProperty(textarea, 'scrollTop', { configurable: true, writable: true, value: 240 })
    fireEvent.scroll(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument())
    expect(setter).toHaveBeenCalledWith(240)
  })

  it('restores the display scroll position after cancelling', async () => {
    const setter = vi.spyOn(Element.prototype, 'scrollTop', 'set')
    const user = userEvent.setup()
    renderCard()

    await user.click(descriptionElement())
    const textarea = editor()
    Object.defineProperty(textarea, 'scrollTop', { configurable: true, writable: true, value: 240 })
    fireEvent.scroll(textarea)
    await user.keyboard('{Escape}')

    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(setter).toHaveBeenCalledWith(240)
  })

  it('returns focus to the description after Escape', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(descriptionElement())
    await user.keyboard('{Escape}')

    expect(document.activeElement).toBe(descriptionElement())
  })

  it('returns focus to the description after saving', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(descriptionElement())
    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(document.activeElement).toBe(descriptionElement()))
  })

  it('hands focus to ＋ 添加描述 when an edit ends on an empty description', async () => {
    const { fixture, submitCommand, autoSave, view } = renderCard()
    const user = userEvent.setup()

    await user.click(descriptionElement())
    fireEvent.change(editor(), { target: { value: '' } })
    fireEvent.keyDown(editor(), { key: 'Enter', ctrlKey: true })
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'desc-task', patch: { description: '' },
    }])

    // The saved snapshot arrives with the empty description.
    const emptied = makeTask({ ...fixture.task, description: '' })
    const emptyFixture = { task: emptied, snapshot: { revision: 2, tasks: [emptied], dependencies: [], progressEntries: [] } }
    await act(async () => { view.rerender(cardElement(emptyFixture, submitCommand, autoSave)) })

    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加描述' }))
  })

  it('hands focus to ＋ 添加描述 when an undo empties a focused description', async () => {
    const { fixture, submitCommand, autoSave, view } = renderCard()
    descriptionElement().focus()
    expect(document.activeElement).toBe(descriptionElement())

    const emptied = makeTask({ ...fixture.task, description: '' })
    const emptyFixture = { task: emptied, snapshot: { revision: 2, tasks: [emptied], dependencies: [], progressEntries: [] } }
    await act(async () => { view.rerender(cardElement(emptyFixture, submitCommand, autoSave)) })

    expect(screen.queryByRole('textbox', { name: /任务描述/ })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加描述' }))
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
