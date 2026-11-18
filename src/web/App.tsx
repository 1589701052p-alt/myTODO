import { useState } from 'react'
import { TaskCreateButton } from './components/TaskCreateButton'
import { TaskEditor } from './components/TaskEditor'
import { ExportButtons } from './components/ExportButtons'
import { HistoryPanel } from './components/HistoryPanel'
import { useWorkbench } from './useWorkbench'
import { BoardView } from './views/BoardView'
import { AgendaView } from './views/AgendaView'
import { TaskMapView } from './views/TaskMapView'
import { GanttView } from './views/GanttView'

const views = [
  { id: 'map', label: '任务地图', placeholder: '目标树与任务关系将在这里展示。' },
  { id: 'board', label: '看板', placeholder: '按工作阶段整理的任务卡片将在这里展示。' },
  { id: 'agenda', label: '执行清单', placeholder: '现在可以推进、正在等待和受到阻塞的工作将在这里展示。' },
  { id: 'gantt', label: '甘特图', placeholder: '已有排期和依赖冲突将在这里展示。' },
  { id: 'history', label: '修改历史', placeholder: '人与 AI 的修改记录将在这里展示。' },
] as const

type ViewId = (typeof views)[number]['id']

export default function App() {
  const [activeViewId, setActiveViewId] = useState<ViewId>('map')
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const workbench = useWorkbench()
  const activeView = views.find((view) => view.id === activeViewId) ?? views[0]
  const editingTask = workbench.snapshot?.tasks.find((task) => task.id === editingTaskId) ?? null

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <p className="app-eyebrow">LOCAL WORKBENCH</p>
          <h1>个人任务工作台</h1>
        </div>
        <p className="sync-note">聚焦窗口时同步 · 每 3 秒自动同步</p>
      </header>

      <div className="app-body">
        <nav className="app-nav" aria-label="主导航">
          {views.map((view) => (
            <button
              key={view.id}
              type="button"
              className={view.id === activeViewId ? 'nav-button active' : 'nav-button'}
              aria-current={view.id === activeViewId ? 'page' : undefined}
              onClick={() => setActiveViewId(view.id)}
            >
              {view.label}
            </button>
          ))}
        </nav>

        <main className="app-main">
          <div className="view-heading">
            <div>
              <p className="view-kicker">工作视图</p>
              <h2>{activeView.label}</h2>
            </div>
            <div className="view-actions">
              <TaskCreateButton submitCommand={workbench.submitCommand} submitting={workbench.submitting} />
              <ExportButtons />
              <button type="button" className="refresh-button" onClick={() => void workbench.refresh()}>
                立即同步
              </button>
            </div>
          </div>

          {workbench.error && (
            <div className="error-banner" role="alert">
              <span>{workbench.error}</span>
              <button type="button" onClick={() => void workbench.refresh()}>重试</button>
            </div>
          )}
          {workbench.submitting && <p role="status">正在保存修改…</p>}

          {workbench.snapshot && activeViewId === 'map' ? (
            <TaskMapView snapshot={workbench.snapshot} onEditTask={setEditingTaskId} />
          ) : workbench.snapshot && activeViewId === 'board' ? (
            <BoardView
              snapshot={workbench.snapshot}
              submitCommand={workbench.submitCommand}
              submitting={workbench.submitting}
              onEditTask={setEditingTaskId}
            />
          ) : workbench.snapshot && activeViewId === 'agenda' ? (
            <AgendaView snapshot={workbench.snapshot} onEditTask={setEditingTaskId} />
          ) : workbench.snapshot && activeViewId === 'gantt' ? (
            <GanttView snapshot={workbench.snapshot} onEditTask={setEditingTaskId} />
          ) : workbench.snapshot && activeViewId === 'history' ? (
            <HistoryPanel
              submitCommand={workbench.submitCommand}
              submitting={workbench.submitting}
              workspaceRevision={workbench.snapshot.revision}
            />
          ) : (
            <section className="view-placeholder" aria-label={`${activeView.label}内容`}>
              <p>{activeView.placeholder}</p>
              {workbench.loading && !workbench.snapshot && (
                <p role="status">正在加载工作台数据…</p>
              )}
              {workbench.snapshot && workbench.snapshot.tasks.length > 0 && (
                <ul className="task-list" aria-label="任务列表">
                  {workbench.snapshot.tasks.map((task) => {
                    const title = task.title || '未命名任务'
                    return (
                      <li key={task.id}>
                        <span>{title}</span>
                        <button
                          type="button"
                          className="secondary-button"
                          aria-label={`编辑任务：${title}`}
                          onClick={() => setEditingTaskId(task.id)}
                        >
                          编辑
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}
          <p className="snapshot-summary">
            当前快照版本：{workbench.snapshot?.revision ?? '无'}，共 {workbench.snapshot?.tasks.length ?? 0} 项任务
          </p>

          {editingTask && (
            <TaskEditor
              key={editingTask.id}
              task={editingTask}
              submitCommand={workbench.submitCommand}
              submitting={workbench.submitting}
              onSaved={() => setEditingTaskId(null)}
              onCancel={() => setEditingTaskId(null)}
            />
          )}
        </main>
      </div>
    </div>
  )
}
