import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// 所见即所得（仅便携版构建）：页面保持一条 /api/liveness 长连接，最后一个窗口
// 关闭后服务器自行退出，启动器随之结束。普通构建里 VITE_PORTABLE 未定义，
// 这段代码不会执行。
if (import.meta.env.VITE_PORTABLE === '1' && typeof EventSource !== 'undefined') {
  const liveness = new EventSource('/api/liveness')
  // 页面关闭或跳转时自己结束这条连接，服务器随即注销这个窗口。挂在后台
  // （最小化、切到别的标签页）不算关闭：连接照常保持着，工作台继续运行。
  window.addEventListener('pagehide', () => liveness.close())
  // 从往返缓存恢复的页面连接已经结束，重新加载即可。
  window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload() })
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
