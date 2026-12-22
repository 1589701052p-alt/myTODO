const TEXT_BOX = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .concise-progress-editor'

/**
 * A press that does not land on a text box makes the focused text box lose focus.
 *
 * Surfaces that start a drag (the card header, the graph minimap) cancel the
 * browser's own focus move, so a text box would stay focused and open after a
 * press on them. This rule restores it: whatever the press target does, a text
 * box is left first. Each editor's own blur handling still decides what leaving
 * means (closing the editor, ending its undo step, keeping an unsaved one open).
 */
export function blurTextBoxOnOutsidePress(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.matches(TEXT_BOX)) return
    const target = event.target
    if (target instanceof Element && target.closest(TEXT_BOX)) return
    active.blur()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  return () => document.removeEventListener('pointerdown', onPointerDown, true)
}
