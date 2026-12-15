import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ChangeSet } from '../../shared/commands'
import type { WorkspaceSnapshot } from '../../shared/model'
import { getChangeSets } from '../api'
import {
  buildDailyCompletions,
  FOLDED_LEVEL,
  levelBucketLabel,
  levelLabel,
  localDateKey,
  summarizeRecentDays,
  type DailyCompletionDay,
  type DailyCompletionLevel,
} from '../view-models/daily-completions'

export interface DailyPanelProps {
  snapshot: WorkspaceSnapshot
  workspaceRevision: number
  /** Opens the task's card in the workspace view. */
  onOpenTask: (taskId: string) => void
}

const DEFAULT_DAYS = 30
const TREND_PLOT_HEIGHT = 56
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function parseDateKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function dayLabel(key: string): string {
  const date = parseDateKey(key)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function weekdayLabel(key: string): string {
  return WEEKDAYS[parseDateKey(key).getDay()]
}

function levelClass(level: number): string {
  return level >= FOLDED_LEVEL ? 'is-other' : `is-level-${level}`
}

function levelsText(levels: readonly DailyCompletionLevel[]): string {
  return levels.map(({ level, count }) => `${levelBucketLabel(level)} ${count} 个`).join('，')
}

function LevelChips({ levels }: { levels: readonly DailyCompletionLevel[] }) {
  return (
    <ul className="daily-levels">
      {levels.map(({ level, count }) => (
        <li key={level}>
          <i className={`daily-swatch ${levelClass(level)}`} />
          {levelBucketLabel(level)} <b>{count}</b>
        </li>
      ))}
    </ul>
  )
}

function Summary({ days, todayKey }: { days: readonly DailyCompletionDay[]; todayKey: string }) {
  const summary = useMemo(() => summarizeRecentDays(days, parseDateKey(todayKey)), [days, todayKey])
  const peak = Math.max(...summary.counts)
  const peakIndex = peak > 0 ? summary.counts.indexOf(peak) : -1
  return (
    <section className="daily-summary" aria-label="近 14 天完成情况">
      <div>
        <p className="daily-summary-label">近 14 天完成</p>
        <p className="daily-hero"><strong>{summary.total}</strong><span>个任务</span></p>
        <LevelChips levels={summary.levels} />
      </div>
      <ul className="daily-trend" aria-label="每日完成数">
        {summary.dates.map((date, index) => {
          const count = summary.counts[index]
          const isToday = date === todayKey
          const label = `${dayLabel(date)}${isToday ? '（今天）' : ''}：${count} 个`
          // Only the peak and today carry a standing number; the rest show on hover and focus.
          const standing = count > 0 && (isToday || index === peakIndex)
          return (
            <li
              key={date}
              className={`daily-trend-col${isToday ? ' is-today' : ''}`}
              tabIndex={0}
              aria-label={label}
              title={label}
            >
              <span className={`daily-trend-value${standing ? '' : ' is-hover-only'}`}>{count}</span>
              <span className="daily-trend-plot">
                <i
                  className="daily-trend-bar"
                  style={{ height: count === 0 ? 0 : Math.max(4, Math.round((count / peak) * TREND_PLOT_HEIGHT)) }}
                />
              </span>
              <span className="daily-trend-tick">{isToday ? '今天' : index === 0 ? dayLabel(date) : ''}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function DayCard({
  day,
  todayKey,
  onOpenTask,
}: {
  day: DailyCompletionDay
  todayKey: string
  onOpenTask: (taskId: string) => void
}) {
  return (
    <section className="daily-day" aria-label={`${dayLabel(day.date)}，完成 ${day.total} 个任务`}>
      <div className="daily-day-head">
        <div className="daily-day-date">
          <h3>{dayLabel(day.date)}</h3>
          <span className="daily-day-week">{weekdayLabel(day.date)}</span>
          {day.date === todayKey && <span className="daily-today">今天</span>}
        </div>
        <p className="daily-day-count"><strong>{day.total}</strong>个任务</p>
      </div>
      <div className="daily-split" role="img" aria-label={levelsText(day.levels)}>
        {day.levels.map(({ level, count }) => (
          <i key={level} className={levelClass(level)} style={{ flex: `${count} 1 0` }} />
        ))}
      </div>
      <LevelChips levels={day.levels} />
      <ul className="daily-tasks">
        {day.tasks.map((entry) => (
          <li key={entry.task.id}>
            <button
              type="button"
              className="daily-task"
              style={{ '--depth': entry.level - 1 } as CSSProperties}
              onClick={() => onOpenTask(entry.task.id)}
            >
              <span className="daily-task-level">
                <i className={`daily-swatch ${levelClass(entry.level)}`} />
                {levelLabel(entry.level)}
              </span>
              <span className="daily-task-title">{entry.task.title || '未命名任务'}</span>
              <span className="daily-task-path">{entry.path.join(' › ')}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * 每日完成情况： every day with completions, newest first, with the count, the
 * split by level and the tasks themselves. It reads the workspace snapshot and
 * the change history, so it ignores the search and filters entirely.
 */
export function DailyPanel({ snapshot, workspaceRevision, onOpenTask }: DailyPanelProps) {
  const [changeSets, setChangeSets] = useState<ChangeSet[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const mountedRef = useRef(false)
  const loadSequenceRef = useRef(0)

  const load = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    setLoading(true)
    try {
      const next = await getChangeSets()
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return
      setChangeSets(next)
      setLoaded(true)
      setError(null)
    } catch (loadError) {
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return
      setError(loadError instanceof Error && loadError.message
        ? loadError.message
        : '无法加载完成记录，请稍后重试')
    } finally {
      if (mountedRef.current && sequence === loadSequenceRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void load()
    return () => {
      mountedRef.current = false
      loadSequenceRef.current += 1
    }
  }, [load, workspaceRevision])

  const days = useMemo(() => buildDailyCompletions(snapshot.tasks, changeSets), [snapshot.tasks, changeSets])
  const todayKey = localDateKey(new Date())
  const visibleDays = showAll ? days : days.slice(0, DEFAULT_DAYS)

  return (
    <section className="daily-panel" aria-label="每日完成情况内容">
      {loading && !loaded && <p role="status">正在加载完成记录…</p>}
      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void load()}>重试</button>
        </div>
      )}
      {loaded && !error && days.length === 0 && <p className="daily-empty">还没有完成的任务。</p>}
      {loaded && days.length > 0 && (
        <>
          <Summary days={days} todayKey={todayKey} />
          {visibleDays.map((day) => (
            <DayCard key={day.date} day={day} todayKey={todayKey} onOpenTask={onOpenTask} />
          ))}
          {days.length > visibleDays.length && (
            <button type="button" className="secondary-button daily-more" onClick={() => setShowAll(true)}>
              显示更早的记录
            </button>
          )}
        </>
      )}
    </section>
  )
}
