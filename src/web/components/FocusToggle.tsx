export interface FocusToggleProps {
  title: string
  focused: boolean
  onToggle: () => void
}

export function FocusToggle({ title, focused, onToggle }: FocusToggleProps) {
  return (
    <button
      type="button"
      className="focus-toggle"
      aria-label={`${focused ? '取消' : '加入'}聚焦：${title}`}
      aria-pressed={focused}
      title={focused ? '取消当前聚焦' : '加入当前聚焦'}
      onClick={onToggle}
    >
      <span aria-hidden="true">{focused ? '★' : '☆'}</span>
      <span>{focused ? '已聚焦' : '聚焦'}</span>
    </button>
  )
}
