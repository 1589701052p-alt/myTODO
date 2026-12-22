// @vitest-environment jsdom

import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { blurTextBoxOnOutsidePress } from '../src/web/workspace/blur-text-box-on-outside-press'

const stops: Array<() => void> = []

afterEach(() => {
  while (stops.length > 0) stops.pop()?.()
  document.body.innerHTML = ''
})

function mount(html: string): void {
  document.body.innerHTML = html
  stops.push(blurTextBoxOnOutsidePress())
}

function byId(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing #${id}`)
  return element
}

const PAGE = '<input id="a" /><div id="blank"></div><button id="btn">按钮</button><h2 id="title">标题</h2>'

describe('blurTextBoxOnOutsidePress', () => {
  it.each([
    ['a blank area', 'blank'],
    ['a button', 'btn'],
    ['a heading', 'title'],
    ['the body', 'body'],
  ])('a press on %s makes the focused text box lose focus', (_label, id) => {
    mount(PAGE)
    const input = byId('a')
    input.focus()
    fireEvent.pointerDown(id === 'body' ? document.body : byId(id))
    expect(input).not.toHaveFocus()
  })

  it('keeps the focused text box while the press lands inside it', () => {
    mount(PAGE)
    const input = byId('a')
    input.focus()
    fireEvent.pointerDown(input)
    expect(input).toHaveFocus()
  })

  it('keeps a focused contenteditable while the press lands on its text', () => {
    mount('<div id="a" contenteditable="true" tabindex="0"><span id="child">文字</span></div><div id="blank"></div>')
    const editable = byId('a')
    editable.focus()
    fireEvent.pointerDown(byId('child'))
    expect(editable).toHaveFocus()
  })

  it('leaves the focused text box to the browser when another text box is pressed', () => {
    mount('<input id="a" /><input id="b" />')
    const first = byId('a')
    first.focus()
    fireEvent.pointerDown(byId('b'))
    expect(first).toHaveFocus()
  })

  it('treats the progress editor shell as part of the text box', () => {
    mount('<span class="concise-progress-editor"><input id="a" /><span id="slash" aria-hidden="true">/</span><input id="b" /></span><div id="blank"></div>')
    const current = byId('a')
    current.focus()
    fireEvent.pointerDown(byId('slash'))
    expect(current).toHaveFocus()
  })

  it.each([
    ['textarea', '<textarea id="a"></textarea>'],
    ['select', '<select id="a"><option>甲</option></select>'],
    ['contenteditable', '<div id="a" contenteditable="true" tabindex="0"></div>'],
  ])('covers a %s', (_label, html) => {
    mount(`${html}<div id="blank"></div>`)
    const field = byId('a')
    field.focus()
    fireEvent.pointerDown(byId('blank'))
    expect(field).not.toHaveFocus()
  })

  it('leaves a focused non-text control alone', () => {
    mount('<button id="btn">按钮</button><div id="blank"></div>')
    const button = byId('btn')
    button.focus()
    fireEvent.pointerDown(byId('blank'))
    expect(button).toHaveFocus()
  })

  it('stops after the returned cleanup runs', () => {
    mount(PAGE)
    stops.pop()?.()
    const input = byId('a')
    input.focus()
    fireEvent.pointerDown(byId('blank'))
    expect(input).toHaveFocus()
  })
})
