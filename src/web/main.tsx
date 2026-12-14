import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// 所见即所得（仅便携版构建）：页面保持一条 /api/liveness 长连接，最后一个窗口
// 关闭后服务器自行退出，启动器随之结束。普通构建里 VITE_PORTABLE 未定义，
// 这段代码不会执行。
if (import.meta.env.VITE_PORTABLE === '1' && typeof EventSource !== 'undefined') {
  new EventSource('/api/liveness')
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
