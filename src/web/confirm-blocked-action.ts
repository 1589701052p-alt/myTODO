export function confirmBlockedException(action: '推进' | '完成', blocked: boolean): boolean {
  return !blocked || window.confirm(`该任务仍被前置依赖阻塞，确认记录这次异常${action}吗？`)
}
