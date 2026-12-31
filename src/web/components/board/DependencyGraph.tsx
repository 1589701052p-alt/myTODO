import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { Task } from '../../../shared/model'
import { progressFraction } from '../../../shared/progress-pair'
import { taskMenuTree } from '../../view-models/task-options'
import { TaskMenu } from '../TaskMenu'
import { useRelationPick } from '../../workspace/relation-pick'
import {
  traceDependencyGraph,
  type DependencyGraphEdge,
  type DependencyGraphGroup,
  type DependencyGraphModel,
  type DependencyGraphNode,
  type DependencyGraphProgress,
  type DependencyGraphCriteria,
  type DependencyGraphRect,
} from '../../view-models/dependency-graph'
import {
  loadDependencyGraphScene,
  saveDependencyGraphScene,
  applyGraphOffsets,
  loadGraphPositions,
  loadGraphSystemOffsets,
  saveGraphPositions,
  saveGraphSystemOffsets,
  displaceGraphOffsets,
  withoutGraphPushes,
  type GraphOffset,
  type GraphOffsets,
} from './dependency-graph-storage'

export type DependencyGraphTraceMode = 'direct' | 'all'

/** Graph-only hide state, owned by the workspace view (see use-graph-hidden). */
export interface DependencyGraphHiddenProps {
  hideCompleted: boolean
  selectedHidden: 'individual' | 'completed' | null
  onHideTask: (taskId: string) => void
  onUnhideTask: (taskId: string) => void
  onHideCompletedChange: (next: boolean) => void
}
/** 界面大小：正常 / 放大（内容区全宽并撑到窗口底部）/ 全屏（铺满应用窗口）。 */
export type DependencyGraphSize = 'normal' | 'enlarged' | 'fullscreen'

export interface DependencyGraphProps {
  model: DependencyGraphModel
  /** Every task of the workspace; the trace menu needs the hierarchy behind the visible ones. */
  tasks: readonly Task[]
  /** Null is an explicit controlled clear; undefined allows local fallback. */
  selectedTaskId?: string | null
  onSelectTask?: (taskId: string) => void
  /** Re-clicking the selected node toggles selection off; null clears the shared highlight. */
  onDeselectTask?: () => void
  /** Plain selection/edit paths (node click, blocker jump, task bar) stay cold. */
  onEditTask?: (taskId: string) => void
  /** Explicit "details" request: 打开所选任务详情. */
  onOpenDetails?: (taskId: string) => void
  revealRequest?: { taskId: string; nonce: number }
  onRevealComplete?: () => void
  onClearFilters?: () => void
  traceMode?: DependencyGraphTraceMode
  onTraceModeChange?: (traceMode: DependencyGraphTraceMode) => void
  /** Omitted: no hide controls at all. */
  hidden?: DependencyGraphHiddenProps
}

type DependencyGraphTarget = DependencyGraphNode | DependencyGraphGroup

interface ViewportSize { width: number; height: number }
interface Point { x: number; y: number }

/**
 * Pan that keeps the same world point under the viewport centre when the
 * viewport grows or shrinks at an unchanged scale.
 */
export function recenteredPan(pan: Point, scale: number, from: ViewportSize, to: ViewportSize): Point {
  if (from.width === to.width && from.height === to.height) return pan
  const worldX = (from.width / 2 - pan.x) / scale
  const worldY = (from.height / 2 - pan.y) / scale
  return { x: to.width / 2 - worldX * scale, y: to.height / 2 - worldY * scale }
}

const minimumScale = 0.02
const maximumScale = 2.5
const nudgeStep = 16
const nudgeShiftStep = 48
/** Progress pill geometry: the fraction sits inside the bar. */
const NODE_PILL_WIDTH = 196
const NODE_PILL_HEIGHT = 16
const NODE_PILL_Y = 55
const BAND_PILL_WIDTH = 84
const BAND_PILL_HEIGHT = 14
/** Grip sizes are SCREEN pixels: world geometry is inverse-scaled at render. */
const gripHitScreen = 24
const gripVisualScreen = 16
const gripInsetScreen = 3
/**
 * Cap the hit rect below half a node's width (220/2 = 110): a grip sits at the
 * top-right corner and must NEVER reach the box center, or it would intercept
 * ordinary node clicks at low zoom. With the inset cap the pair stays < 110.
 */
const gripMaxWorld = 88
const gripMaxInsetWorld = 8

function clampScale(value: number): number {
  return Math.min(maximumScale, Math.max(minimumScale, value))
}

function shortTitle(title: string): string {
  return title.length > 24 ? `${title.slice(0, 23)}…` : title
}

function progressText(progress: DependencyGraphProgress): string {
  return `${progress.current}/${progress.total}`
}

function criteriaText(criteria: DependencyGraphCriteria): string {
  return `验收 ${criteria.satisfied}/${criteria.total}`
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

const wideCharacter = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︐-︙︰-﹯＀-｠￠-￦]/

/** Deterministic CJK-aware text measurement; no canvas dependency in jsdom/e2e. */
function measureBandText(text: string, fontSize: number, _fontWeight = 700): number {
  return [...text].reduce((width, character) => width + (wideCharacter.test(character) ? fontSize : fontSize * 0.58), 0)
}

/** Fit one title into the band strip left of the status label and drag grip. */
function fitBandTitle(title: string, maxWidth: number): { text: string; width: number } {  const ellipsis = '…'
  const fullWidth = measureBandText(title, 12)
  if (fullWidth <= maxWidth) return { text: title, width: fullWidth }
  if (maxWidth <= 0) return { text: '', width: 0 }
  const ellipsisWidth = measureBandText(ellipsis, 12)
  if (maxWidth <= ellipsisWidth) return { text: ellipsis, width: maxWidth }
  let fitted = ''
  let width = 0
  for (const character of title) {
    const characterWidth = measureBandText(character, 12)
    if (width + characterWidth + ellipsisWidth > maxWidth) break
    fitted += character
    width += characterWidth
  }
  return { text: `${fitted}${ellipsis}`, width: width + ellipsisWidth }
}

/** The least a fitted band title keeps: two wide characters and the ellipsis. */
const BAND_TITLE_MIN_WIDTH = measureBandText('任务', 12) + measureBandText('…', 12)

/** Left edge of a band's title. */
function bandTextX(group: DependencyGraphGroup): number {
  return group.x + (group.kind === 'root' ? 12 : 10)
}

interface MinimapMarker {
  taskId: string
  kind: 'group' | 'leaf'
  depth: number
  order: number
}

const corridorGap = 24

function rectRight(rect: DependencyGraphRect): number {
  return rect.x + rect.width
}

function rectBottom(rect: DependencyGraphRect): number {
  return rect.y + rect.height
}

function rectCenterX(rect: DependencyGraphRect): number {
  return rect.x + rect.width / 2
}

function rectCenterY(rect: DependencyGraphRect): number {
  return rect.y + rect.height / 2
}

function rectContains(outer: DependencyGraphRect, inner: DependencyGraphRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function rectArea(rect: DependencyGraphRect): number {
  return rect.width * rect.height
}

/** Minimal geometric containment (strictly larger box), used only for nested edges. */
function strictlyContains(outer: DependencyGraphRect, inner: DependencyGraphRect): boolean {
  return rectContains(outer, inner) && rectArea(outer) > rectArea(inner)
}

/**
 * 9c2aa65 crossing-boundary fallback for pathological overlaps. The original
 * routing is preserved; a degenerate-touching guard (startX/startY !== endX/endY)
 * was added so one-axis touching falls through to the corridor branches instead
 * of collapsing to a flat, zero-tangent cubic.
 * A back-stretched group box can make the facing boundaries CROSS (e.g. the
 * target's left edge sits left of the source's right edge). Center comparison
 * alone would then send the curve back through the source and leave the
 * arrowhead pointing away from the target. Try the other axis first; when both
 * axes cross, keep both control points outside BOTH rects and enter the target
 * from its outer boundary so the tangent points into the target.
 */
export function crossingFallbackPath(from: DependencyGraphRect, to: DependencyGraphRect): string {
  const fromX = rectCenterX(from)
  const toX = rectCenterX(to)
  const fromY = rectCenterY(from)
  const toY = rectCenterY(to)
  const forwardX = toX > fromX
  const forwardY = toY > fromY

  const startX = forwardX ? rectRight(from) : from.x
  const endX = forwardX ? to.x : rectRight(to)
  const horizontalCrossing = forwardX ? startX > endX : startX < endX
  // A zero-length facing gap (one-axis touching) has no exterior corridor here;
  // fall through to the corridor branches below so the arrow keeps a tangent
  // into the target instead of collapsing to a flat, zero-tangent cubic.
  if (Math.abs(fromX - toX) > 1 && !horizontalCrossing && startX !== endX) {
    const middleX = (startX + endX) / 2
    return `M ${startX} ${fromY} C ${middleX} ${fromY}, ${middleX} ${toY}, ${endX} ${toY}`
  }

  const startY = forwardY ? rectBottom(from) : from.y
  const endY = forwardY ? to.y : rectBottom(to)
  const verticalCrossing = forwardY ? startY > endY : startY < endY
  if (!verticalCrossing && startY !== endY) {
    const middleY = (startY + endY) / 2
    return `M ${fromX} ${startY} C ${fromX} ${middleY}, ${toX} ${middleY}, ${toX} ${endY}`
  }

  // Every control coordinate below stays on the far side of the source's outer
  // boundary, so the cubic cannot re-enter the source interior. The end sits on
  // the target's outer boundary with a tangent aimed into the target box.
  if (forwardX && rectRight(to) >= rectRight(from)) {
    const corridorX = Math.max(rectRight(from), rectRight(to)) + corridorGap
    return `M ${rectRight(from)} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${rectRight(to)} ${toY}`
  }
  if (!forwardX && to.x <= from.x) {
    const corridorX = Math.min(from.x, to.x) - corridorGap
    return `M ${from.x} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${to.x} ${toY}`
  }
  if (forwardY && rectBottom(to) >= rectBottom(from)) {
    const corridorY = Math.max(rectBottom(from), rectBottom(to)) + corridorGap
    return `M ${fromX} ${rectBottom(from)} C ${fromX} ${corridorY}, ${toX} ${corridorY}, ${toX} ${rectBottom(to)}`
  }
  if (!forwardY && to.y <= from.y) {
    const corridorY = Math.min(from.y, to.y) - corridorGap
    return `M ${fromX} ${from.y} C ${fromX} ${corridorY}, ${toX} ${corridorY}, ${toX} ${to.y}`
  }
  // Degenerate full containment: still keep the controls outside both rects.
  const corridorX = Math.max(rectRight(from), rectRight(to)) + corridorGap
  return `M ${rectRight(from)} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${rectRight(to)} ${toY}`
}

/**
 * Where the line from a rect's centre toward `to` crosses the rect's border;
 * `to` itself when it lies inside the rect.
 */
function rectBorderToward(rect: DependencyGraphRect, to: Point): Point {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const dx = to.x - cx
  const dy = to.y - cy
  const across = dx === 0 ? Infinity : rect.width / 2 / Math.abs(dx)
  const down = dy === 0 ? Infinity : rect.height / 2 / Math.abs(dy)
  const t = Math.min(across, down)
  if (t >= 1) return to
  return { x: cx + dx * t, y: cy + dy * t }
}

/** The closest point on a rect's perimeter to an arbitrary target point. */
export function closestPerimeterPoint(rect: DependencyGraphRect, target: Point): Point {
  const right = rectRight(rect)
  const bottom = rectBottom(rect)
  const cx = Math.min(right, Math.max(rect.x, target.x))
  const cy = Math.min(bottom, Math.max(rect.y, target.y))
  if (target.x < rect.x || target.x > right || target.y < rect.y || target.y > bottom) return { x: cx, y: cy }
  const distances = [target.x - rect.x, right - target.x, target.y - rect.y, bottom - target.y]
  const nearest = Math.min(...distances)
  if (nearest === distances[0]) return { x: rect.x, y: target.y }
  if (nearest === distances[1]) return { x: right, y: target.y }
  if (nearest === distances[2]) return { x: target.x, y: rect.y }
  return { x: target.x, y: bottom }
}

export interface NearestAnchors {
  start: Point
  end: Point
  /** Unit outward normal of the source boundary toward the target. */
  normal: Point
  /** Separation along that normal, used to size the cubic control offsets. */
  gap: number
}

/**
 * Mutual closest perimeter points for two disjoint rects. Vertically overlapping
 * rects connect horizontally at the midpoint of their shared y-range; horizontally
 * overlapping ones connect vertically; diagonal rects connect their facing
 * corners. Each returned anchor equals closestPerimeterPoint(rect, otherAnchor).
 */
export function nearestAnchors(from: DependencyGraphRect, to: DependencyGraphRect): NearestAnchors {
  const y0 = Math.max(from.y, to.y)
  const y1 = Math.min(rectBottom(from), rectBottom(to))
  const x0 = Math.max(from.x, to.x)
  const x1 = Math.min(rectRight(from), rectRight(to))
  const fromX = rectCenterX(from)
  const toX = rectCenterX(to)
  const fromY = rectCenterY(from)
  const toY = rectCenterY(to)

  let start: Point
  let end: Point
  if (y1 >= y0) {
    const y = (y0 + y1) / 2
    const forward = toX >= fromX
    start = { x: forward ? rectRight(from) : from.x, y }
    end = { x: forward ? to.x : rectRight(to), y }
  } else if (x1 >= x0) {
    const x = (x0 + x1) / 2
    const down = toY >= fromY
    start = { x, y: down ? rectBottom(from) : from.y }
    end = { x, y: down ? to.y : rectBottom(to) }
  } else {
    const forward = toX >= fromX
    const down = toY >= fromY
    start = { x: forward ? rectRight(from) : from.x, y: down ? rectBottom(from) : from.y }
    end = { x: forward ? to.x : rectRight(to), y: down ? to.y : rectBottom(to) }
  }
  const dx = end.x - start.x
  const dy = end.y - start.y
  const normal: Point = Math.abs(dx) >= Math.abs(dy)
    ? { x: Math.sign(dx), y: 0 }
    : { x: 0, y: Math.sign(dy) }
  return { start, end, normal, gap: Math.abs(dx * normal.x + dy * normal.y) }
}

function nearestAnchorsPath(from: DependencyGraphRect, to: DependencyGraphRect): string {
  const { start, end, normal, gap } = nearestAnchors(from, to)
  // Exactly touching rects have no exterior corridor for a smooth tangent;
  // keep the 9c2aa65 fallback rather than emitting a zero-length arrow.
  if (gap <= 0) return crossingFallbackPath(from, to)
  const offset = Math.min(64, gap * 0.45)
  const c1 = { x: start.x + normal.x * offset, y: start.y + normal.y * offset }
  const c2 = { x: end.x - normal.x * offset, y: end.y - normal.y * offset }
  return `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`
}

/**
 * Smooth cubic between nearest perimeter points. A contained child box uses the
 * owning parent's title-band bottom as the source (or target) boundary, so the
 * edge goes straight to the child top instead of looping through an exterior
 * corridor and crossing sibling spans. Disjoint overlaps keep the unchanged
 * 9c2aa65 crossing fallback.
 */
export function edgePath(edge: DependencyGraphEdge): string {
  const from = edge.fromRect
  const to = edge.toRect
  if (strictlyContains(from, to) && edge.fromBandRect) return nearestAnchorsPath(edge.fromBandRect, to)
  if (strictlyContains(to, from) && edge.toBandRect) return nearestAnchorsPath(from, edge.toBandRect)
  const overlapX = Math.min(rectRight(from), rectRight(to)) - Math.max(from.x, to.x)
  const overlapY = Math.min(rectBottom(from), rectBottom(to)) - Math.max(from.y, to.y)
  // Pathological overlaps AND one-axis touching (an overlap on one axis while
  // the other only touches) leave no exterior corridor for a smooth tangent.
  // Both route to the 9c2aa65 fallback; otherwise a horizontally-overlapping,
  // vertically-touching pair (e.g. a manual-offset child box touching its
  // parent node's bottom) would reverse through the source with an outward arrow.
  const overlappingBoth = overlapX > 0 && overlapY > 0
  const touchingWithOverlap = (overlapX === 0 && overlapY > 0) || (overlapX > 0 && overlapY === 0)
  if (overlappingBoth || touchingWithOverlap) return crossingFallbackPath(from, to)
  return nearestAnchorsPath(from, to)
}

export interface GraphViewportSize { width: number; height: number }

/**
 * AUTO re-frame guard for grown content. Group boxes carry horizontal/bottom
 * insets beyond their descendant shapes and grips sit at their top-right
 * corner, so a leaf-only check can leave a grown box's grip clipped at the
 * canvas edge. The margin covers the grip chip and those insets.
 */
export function graphLayoutFits(
  model: DependencyGraphModel,
  pan: Point,
  scale: number,
  viewport: GraphViewportSize,
  margin = 24,
): boolean {
  const inside = (shape: DependencyGraphRect) => {
    const left = pan.x + (shape.x - margin) * scale
    const top = pan.y + (shape.y - margin) * scale
    const right = pan.x + (shape.x + shape.width + margin) * scale
    const bottom = pan.y + (shape.y + shape.height + margin) * scale
    return left >= 0 && top >= 0 && right <= viewport.width && bottom <= viewport.height
  }
  return model.nodes.every(inside) && model.groups.every(inside)
}

export function DependencyGraph({
  model,
  tasks,
  selectedTaskId,
  onSelectTask,
  onDeselectTask,
  onEditTask,
  onOpenDetails,
  revealRequest,
  onRevealComplete,
  onClearFilters,
  traceMode: controlledTraceMode,
  onTraceModeChange,
  hidden,
}: DependencyGraphProps) {
  const markerId = `dependency-arrow-${useId().replace(/:/g, '')}`
  const sectionRef = useRef<HTMLElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState<DependencyGraphSize>('normal')
  const [initialScene] = useState(() => loadDependencyGraphScene())
  const [initialOffsets] = useState<GraphOffsets>(() => loadGraphPositions())
  const [offsets, setOffsets] = useState<GraphOffsets>(initialOffsets)
  /** Synchronous mirror for pointer/keyboard handlers; updated only by commitOffsets. */
  const offsetsRef = useRef<GraphOffsets>(initialOffsets)
  // System-owned displacement (pushes and stacking) has its own ledger, so the
  // next interaction strips and recomputes it after a reload as well.
  const [initialSystem] = useState<GraphOffsets>(() => loadGraphSystemOffsets())
  const pushedRef = useRef<GraphOffsets>(initialSystem)
  const [scale, setScale] = useState(initialScene?.scale ?? 1)
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const [pan, setPan] = useState<Point>(initialScene?.pan ?? { x: 0, y: 0 })
  const [localSelected, setLocalSelected] = useState<string | null>(null)
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null)
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null)
  const [internalTraceMode, setInternalTraceMode] = useState<DependencyGraphTraceMode>('all')
  const traceMode = controlledTraceMode ?? internalTraceMode
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 900, height: 560 })
  const [revealedTaskId, setRevealedTaskId] = useState<string | null>(null)
  const lastRevealNonce = useRef<number | null>(null)
  const panning = useRef<{ pointerId: number; start: Point; origin: Point } | null>(null)
  const dragging = useRef<{ taskId: string; pointerId: number; start: Point; origin: GraphOffset } | null>(null)
  const effectiveSelected = selectedTaskId === null ? null : selectedTaskId ?? localSelected
  /** AUTO layout runs on the model only; manual subtree offsets overlay it. */
  const layout = useMemo(() => applyGraphOffsets(model, offsets), [model, offsets])
  const nodeById = useMemo(() => new Map(layout.nodes.map((node) => [node.taskId, node])), [layout.nodes])
  const groupById = useMemo(() => new Map(layout.groups.map((group) => [group.taskId, group])), [layout.groups])
  const targetById = useMemo(() => {
    const targets = new Map<string, DependencyGraphTarget>()
    for (const node of layout.nodes) targets.set(node.taskId, node)
    for (const group of layout.groups) targets.set(group.taskId, group)
    return targets
  }, [layout.groups, layout.nodes])
  /** 分级菜单：被筛选隐藏的任务不出现，它们的下级上提一级。 */
  const traceMenuOptions = useMemo(() => {
    const visible = new Set(layout.taskIds)
    const hidden = new Set(tasks.filter((task) => !visible.has(task.id)).map((task) => task.id))
    return taskMenuTree(tasks, { exclude: hidden })
  }, [layout.taskIds, tasks])
  /** Parent targets use their whole box center; leaves use their node center. */
  const targetRectById = useMemo(() => {
    const targets = new Map<string, DependencyGraphRect>()
    for (const node of layout.nodes) targets.set(node.taskId, { x: node.x, y: node.y, width: node.width, height: node.height })
    for (const group of layout.groups) targets.set(group.taskId, { x: group.x, y: group.y, width: group.width, height: group.height })
    return targets
  }, [layout.groups, layout.nodes])

  /** Last 适应画布 result: the view counts as "at fit" while nothing has moved it. */
  const lastFit = useRef<{ scale: number; pan: Point } | null>(null)
  const fitTo = useCallback((size: ViewportSize) => {
    const availableWidth = Math.max(100, size.width - 32)
    const availableHeight = Math.max(100, size.height - 32)
    const nextScale = clampScale(Math.min(availableWidth / layout.width, availableHeight / layout.height, 1))
    const nextPan = {
      x: (size.width - layout.width * nextScale) / 2,
      y: (size.height - layout.height * nextScale) / 2,
    }
    lastFit.current = { scale: nextScale, pan: nextPan }
    setScale(nextScale)
    setPan(nextPan)
  }, [layout.height, layout.width])
  const fit = useCallback(() => fitTo(viewportSize), [fitTo, viewportSize])

  /** View to restore on 还原: layout, scroll position and zoom from before the first enlarge. */
  const savedView = useRef<{ scale: number; pan: Point; scrollY: number; atFit: boolean } | null>(null)
  /** What the content should do once the panel has its new viewport size. */
  const pendingView = useRef<
    { kind: 'fit' } | { kind: 'center'; scale: number; pan: Point; from: ViewportSize } | null
  >(null)
  /** Page scroll to put back once the panel is in the normal flow again. */
  const pendingScroll = useRef<number | null>(null)
  const changeSize = useCallback((next: DependencyGraphSize) => {
    if (next === size) return
    const fit = lastFit.current
    const atFit = fit !== null && fit.scale === scale && fit.pan.x === pan.x && fit.pan.y === pan.y
    if (size === 'normal') savedView.current = { scale, pan, scrollY: window.scrollY, atFit }
    if (next === 'normal') {
      const saved = savedView.current
      pendingView.current = null
      savedView.current = null
      if (saved) {
        setScale(saved.scale)
        setPan(saved.pan)
        lastFit.current = saved.atFit ? { scale: saved.scale, pan: saved.pan } : null
        // The page is shorter while the panel is pinned, so the browser may have
        // clamped the scroll; put it back after the panel is in the flow again.
        pendingScroll.current = saved.scrollY
      }
    } else {
      // An untouched 适应画布 view re-fits to the bigger canvas; a manual zoom keeps
      // its scale and the world point under the viewport centre.
      pendingView.current = atFit ? { kind: 'fit' } : { kind: 'center', scale, pan, from: viewportSize }
    }
    setSize(next)
  }, [pan, scale, size, viewportSize])

  /** Esc restores only from inside the graph, and never while a menu owns the key. */
  useEffect(() => {
    if (size === 'normal') return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const section = sectionRef.current
      if (!section || !section.contains(document.activeElement)) return
      if (section.querySelector('.task-menu')) return
      event.preventDefault()
      changeSize('normal')
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [changeSize, size])

  /**
   * Everything the enlarged/fullscreen panel covers leaves the tab order. Only
   * siblings of the graph's ancestors are touched (never the graph itself, the
   * task inspector or a dialog), and only what this effect added is removed.
   */
  useEffect(() => {
    if (size === 'normal') return
    const section = sectionRef.current
    if (!section) return
    const covered: Element[] = []
    for (let node = section.parentElement; node; node = node.parentElement) {
      for (const sibling of node.children) {
        if (sibling.contains(section) || sibling.hasAttribute('inert')) continue
        if (sibling.matches('.task-inspector, [role="dialog"]')) continue
        // 放大 keeps the app header and the left nav usable; 全屏 covers them too.
        if (size === 'enlarged' && sibling.matches('.app-header, .app-nav')) continue
        sibling.setAttribute('inert', '')
        covered.push(sibling)
      }
      if (node.classList.contains('workspace-background')) break
    }
    return () => { for (const element of covered) element.removeAttribute('inert') }
  }, [size])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const measure = () => {
      const bounds = viewport.getBoundingClientRect()
      if (bounds.width <= 0 || bounds.height <= 0) return
      setViewportSize((current) => (current.width === bounds.width && current.height === bounds.height
        ? current
        : { width: bounds.width, height: bounds.height }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  /** Consume a pending size change once the panel really has its new viewport size. */
  useLayoutEffect(() => {
    const pending = pendingView.current
    if (!pending) return
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
    pendingView.current = null
    const to = { width: bounds.width, height: bounds.height }
    if (pending.kind === 'fit') fitTo(to)
    else setPan(recenteredPan(pending.pan, pending.scale, pending.from, to))
    setViewportSize(to)
  }, [fitTo, size, viewportSize])

  useLayoutEffect(() => {
    const scrollY = pendingScroll.current
    if (scrollY === null) return
    pendingScroll.current = null
    // Reading the scroll height flushes layout first: the panel is back in the
    // flow, but a scrollTo on stale layout is clamped to the short page's range.
    void document.documentElement.scrollHeight
    if (window.scrollY !== scrollY) window.scrollTo(0, scrollY)
  }, [size])

  const didInitialFit = useRef(Boolean(initialScene?.transformSaved))
  useLayoutEffect(() => {
    if (didInitialFit.current) return
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
    didInitialFit.current = true
    fitTo({ width: bounds.width, height: bounds.height })
  }, [fitTo])

  /**
   * A creation reveal focuses ONE task; when steps are then added the cluster
   * grows and the new boxes (and their drag grips) can sit outside the clipped
   * viewport, making them pointer-dead. Re-frame on target-set GROWTH only, and
   * never override a restored session transform (reveal/zoom semantics intact).
   * Counting taskIds (not leaf node rects) catches a leaf becoming a parent band.
   */
  const targetCount = layout.taskIds.length
  const fittedTargetCount = useRef<number | null>(null)
  useEffect(() => {
    const previous = fittedTargetCount.current
    fittedTargetCount.current = targetCount
    if (previous === null || targetCount <= previous || initialScene?.transformSaved) return
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
    // A reveal that already framed the new hierarchy is left untouched; only
    // re-frame when grown NODES or GROUP BOXES (with their insets/grips) fall
    // outside the clipped canvas.
    if (!graphLayoutFits(layout, pan, scale, { width: bounds.width, height: bounds.height })) fit()
  }, [fit, initialScene, layout, pan.x, pan.y, scale, targetCount])

  const reveal = useCallback((taskId: string) => {
    const selected = targetRectById.get(taskId)
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!selected || !bounds || bounds.width <= 0 || bounds.height <= 0) return false
    const neighborhood = new Set([taskId])
    for (const edge of layout.edges) {
      if (edge.fromTaskId === taskId) neighborhood.add(edge.toTaskId)
      if (edge.toTaskId === taskId) neighborhood.add(edge.fromTaskId)
    }
    for (const group of layout.groups) {
      if (group.taskIds.includes(taskId)) for (const id of group.taskIds) neighborhood.add(id)
    }
    const rects = [...neighborhood]
      .map((id) => targetRectById.get(id))
      .filter((rect): rect is DependencyGraphRect => Boolean(rect))
    if (rects.length === 0) return false
    const minX = Math.min(...rects.map((rect) => rect.x))
    const minY = Math.min(...rects.map((rect) => rect.y))
    const maxX = Math.max(...rects.map((rect) => rect.x + rect.width))
    const maxY = Math.max(...rects.map((rect) => rect.y + rect.height))
    const padding = 32
    const nextScale = clampScale(Math.min(
      1,
      Math.max(100, bounds.width - padding * 2) / Math.max(1, maxX - minX + padding * 2),
      Math.max(100, bounds.height - padding * 2) / Math.max(1, maxY - minY + padding * 2),
    ))
    setScale(nextScale)
    setPan({
      x: bounds.width / 2 - ((minX + maxX) / 2) * nextScale,
      y: bounds.height / 2 - ((minY + maxY) / 2) * nextScale,
    })
    setRevealedTaskId(taskId)
    return true
  }, [layout.edges, layout.groups, targetRectById])

  useLayoutEffect(() => {
    if (!revealRequest || lastRevealNonce.current === revealRequest.nonce) return
    if (!reveal(revealRequest.taskId)) return
    lastRevealNonce.current = revealRequest.nonce
    didInitialFit.current = true
    onRevealComplete?.()
  }, [onRevealComplete, reveal, revealRequest])

  useEffect(() => {
    saveDependencyGraphScene({ scale, pan })
  }, [pan, scale])

  // Manual offsets are user-owned view state: persisted (try/catch inside the
  // storage module), applied on top of AUTO layout, and never mutate the model.
  // Pushed offsets share the same flat map (and therefore the same storage).
  useEffect(() => {
    saveGraphPositions(offsets)
  }, [offsets])

  const lastSavedSystem = useRef<string | null>(null)
  const persistSystem = (system: GraphOffsets) => {
    const json = JSON.stringify(system)
    if (json === lastSavedSystem.current) return
    lastSavedSystem.current = json
    saveGraphSystemOffsets(system)
  }
  const commitOffsets = useCallback((next: GraphOffsets, pushed: GraphOffsets) => {
    offsetsRef.current = next
    pushedRef.current = pushed
    persistSystem(pushed)
    setOffsets(next)
  }, [])
  /**
   * The user is placing this task: the system deltas on it, on the boxes that
   * hold it and on what it holds become user-owned. The next move is then a
   * step from where things are, not a jump back to the automatic layout.
   */
  const adoptSystemOffsets = useCallback((taskId: string) => {
    const family = [
      taskId,
      ...model.groups.filter((group) => group.taskIds.includes(taskId)).map((group) => group.taskId),
      ...(model.groups.find((group) => group.taskId === taskId)?.taskIds ?? []),
    ]
    let nextPushed: GraphOffsets | null = null
    for (const id of family) {
      if (!pushedRef.current[id]) continue
      nextPushed ??= { ...pushedRef.current }
      delete nextPushed[id]
    }
    if (!nextPushed) return
    pushedRef.current = nextPushed
    persistSystem(nextPushed)
  }, [model])
  /** Every interaction recomputes pushes from the user offsets, then persists both. */
  const changeOffset = useCallback((mutate: (base: GraphOffsets) => GraphOffsets, pinnedIds: string[] = []) => {
    const base = mutate(withoutGraphPushes(offsetsRef.current, pushedRef.current))
    const settled = displaceGraphOffsets(model, base, Object.keys(base), pinnedIds)
    commitOffsets(settled.offsets, settled.pushed)
  }, [commitOffsets, model])
  const setOffset = useCallback((taskId: string, next: GraphOffset | null) => {
    changeOffset((base) => {
      const copy = { ...base }
      if (next === null) delete copy[taskId]
      else copy[taskId] = next
      return copy
    }, next === null ? [taskId] : [])
  }, [changeOffset])
  const resetOffset = useCallback((taskId: string) => setOffset(taskId, null), [setOffset])
  const resetLayout = () => commitOffsets({}, {})
  const nudge = (taskId: string, dx: number, dy: number) => {
    adoptSystemOffsets(taskId)
    changeOffset((base) => {
      const current = base[taskId] ?? { x: 0, y: 0 }
      return { ...base, [taskId]: { x: current.x + dx, y: current.y + dy } }
    })
  }
  const arrowStep = (event: KeyboardEvent<SVGGElement>): Point | undefined => {
    const steps: Record<string, Point> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    }
    return steps[event.key]
  }
  /** Focusable grip (role=button): Enter/Space reset, Arrow nudge 16/Shift 48. */
  const handleGripKeyDown = (taskId: string) => (event: KeyboardEvent<SVGGElement>) => {
    // A role="button" control must answer Enter and Space as well as the Arrow
    // nudges; here activation resets that task's manual offset (same as dblclick).
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      resetOffset(taskId)
      return
    }
    const step = arrowStep(event)
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    const amount = event.shiftKey ? nudgeShiftStep : nudgeStep
    nudge(taskId, step.x * amount, step.y * amount)
  }

  /** The title band is a complete button: click/Enter details, Space select, Arrow nudge. */
  const handleBandKeyDown = (taskId: string) => (event: KeyboardEvent<SVGGElement>) => {
    // Enter is not a shortcut here: a click (or Space) already opens the card,
    // and the full editor is one control away inside it.
    if (event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      select(taskId)
      return
    }
    const step = arrowStep(event)
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    const amount = event.shiftKey ? nudgeShiftStep : nudgeStep
    nudge(taskId, step.x * amount, step.y * amount)
  }

  const hoverHandlers = (taskId: string) => ({
    onPointerEnter: () => setHoveredTaskId(taskId),
    onPointerLeave: () => setHoveredTaskId((current) => current === taskId ? null : current),
    onFocus: () => setFocusedTaskId(taskId),
    onBlur: () => setFocusedTaskId((current) => current === taskId ? null : current),
  })

  const beginDrag = (taskId: string) => (event: PointerEvent<SVGGElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    // Pointer capture is optional: jsdom and locked-down browsers degrade to
    // plain pointermove/up on the grip without breaking the drag.
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* optional */ }
    // The drag starts from the task's current full offset: the first
    // pointermove must be a smooth 1px/scale step, not a teleport back to AUTO.
    const adopted = offsetsRef.current[taskId] ?? { x: 0, y: 0 }
    dragging.current = {
      taskId,
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: adopted,
    }
  }
  const moveDrag = (event: PointerEvent<SVGGElement>) => {
    const active = dragging.current
    if (!active || active.pointerId !== event.pointerId) return
    event.preventDefault()
    const scaleNow = scaleRef.current || 1
    // A press alone changes nothing; the first real move adopts what the system moved.
    adoptSystemOffsets(active.taskId)
    setOffset(active.taskId, {
      x: active.origin.x + (event.clientX - active.start.x) / scaleNow,
      y: active.origin.y + (event.clientY - active.start.y) / scaleNow,
    })
  }
  const endDrag = (event: PointerEvent<SVGGElement>) => {
    if (dragging.current?.pointerId !== event.pointerId) return
    dragging.current = null
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    } catch { /* optional */ }
  }

  const select = useCallback((taskId: string, allowDeselect = true) => {
    setRevealedTaskId(null)
    if (allowDeselect && taskId === effectiveSelected) {
      if (selectedTaskId === undefined) setLocalSelected(null)
      onDeselectTask?.()
      return
    }
    if (selectedTaskId === undefined) setLocalSelected(taskId)
    onSelectTask?.(taskId)
  }, [effectiveSelected, onDeselectTask, onSelectTask, selectedTaskId])

  /** Only an explicit 详情 request opens the full editor; plain clicks stay cold. */
  const openDetails = (taskId: string) => {
    if (onOpenDetails) onOpenDetails(taskId)
    else onEditTask?.(taskId)
  }

  const zoom = (factor: number) => setScale((current) => clampScale(current * factor))
  const reset = () => {
    setScale(1)
    setPan({ x: 0, y: 0 })
  }

  const handleCanvasKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      zoom(1.2)
    } else if (event.key === '-') {
      event.preventDefault()
      zoom(1 / 1.2)
    } else if (event.key === '0') {
      event.preventDefault()
      fit()
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault()
      const delta = event.shiftKey ? 120 : 48
      setPan((current) => ({
        x: current.x + (event.key === 'ArrowLeft' ? delta : event.key === 'ArrowRight' ? -delta : 0),
        y: current.y + (event.key === 'ArrowUp' ? delta : event.key === 'ArrowDown' ? -delta : 0),
      }))
    }
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const wheel = (event: globalThis.WheelEvent) => {
      event.preventDefault()
      setScale((current) => clampScale(current * Math.exp(-event.deltaY * 0.001)))
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [])

  const beginPan = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest('.dependency-pan-surface')) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    panning.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: pan }
  }
  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    const active = panning.current
    if (!active || active.pointerId !== event.pointerId) return
    setPan({
      x: active.origin.x + event.clientX - active.start.x,
      y: active.origin.y + event.clientY - active.start.y,
    })
  }
  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    if (panning.current?.pointerId !== event.pointerId) return
    panning.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const allTrace = useMemo(() => effectiveSelected
    ? traceDependencyGraph(layout, effectiveSelected)
    : { upstream: new Set<string>(), downstream: new Set<string>(), related: new Set<string>() },
  [effectiveSelected, layout])
  const trace = useMemo(() => {
    if (traceMode === 'all' || !effectiveSelected) return allTrace
    const upstream = new Set<string>()
    const downstream = new Set<string>()
    for (const edge of layout.edges) {
      if (edge.kind !== 'finish-to-start' || edge.source !== 'human-report') continue
      if (edge.toTaskId === effectiveSelected) upstream.add(edge.fromTaskId)
      if (edge.fromTaskId === effectiveSelected) downstream.add(edge.toTaskId)
    }
    return { upstream, downstream, related: allTrace.related }
  }, [allTrace, effectiveSelected, layout.edges, traceMode])
  const revealedHighlight = new Set<string>()
  if (revealedTaskId) {
    revealedHighlight.add(revealedTaskId)
    for (const edge of layout.edges) {
      if (edge.fromTaskId === revealedTaskId) revealedHighlight.add(edge.toTaskId)
      if (edge.toTaskId === revealedTaskId) revealedHighlight.add(edge.fromTaskId)
    }
    for (const group of layout.groups) {
      if (group.taskIds.includes(revealedTaskId)) for (const id of group.taskIds) revealedHighlight.add(id)
    }
  }
  // Relation picking: while a task's add-relation form is open, a click on a task links it.
  const { pickingTaskId, ineligibleIds, pick } = useRelationPick()
  const picking = pickingTaskId !== null
  const highlighted = new Set<string>([
    ...(effectiveSelected ? [effectiveSelected] : []), ...trace.upstream, ...trace.downstream, ...trace.related,
    ...revealedHighlight,
  ])
  // A pick offers every task as a target, so the selection's dimming steps aside.
  const isDimmed = (taskId: string) => !picking && Boolean(effectiveSelected) && !highlighted.has(taskId)
  const stateClass = (taskId: string) => `${effectiveSelected === taskId ? ' is-selected' : ''}`
    + `${trace.upstream.has(taskId) ? ' is-upstream' : ''}`
    + `${trace.downstream.has(taskId) ? ' is-downstream' : ''}`
    + `${trace.related.has(taskId) ? ' is-related' : ''}`
    + `${isDimmed(taskId) ? ' is-dimmed' : ''}`
    + `${hoveredTaskId === taskId ? ' is-hovered' : ''}`
    + `${focusedTaskId === taskId ? ' is-focused' : ''}`
  const directRelations = effectiveSelected ? layout.edges.filter((edge) =>
    edge.fromTaskId === effectiveSelected || edge.toTaskId === effectiveSelected) : []
  const selectedTarget = effectiveSelected ? targetById.get(effectiveSelected) : undefined

  const minimapPosition = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const worldX = (event.clientX - bounds.left) / bounds.width * layout.width
    const worldY = (event.clientY - bounds.top) / bounds.height * layout.height
    setPan({
      x: viewportSize.width / 2 - worldX * scale,
      y: viewportSize.height / 2 - worldY * scale,
    })
  }

  /** One ⋮ grip per task: on its group box when it owns a subtree, else on its node. */
  const gripTargets = useMemo(() => {
    const grouped = new Set(layout.groups.map((group) => group.taskId))
    return [
      ...layout.groups.map((group) => ({
        taskId: group.taskId,
        title: group.title,
        completed: group.completed,
        rect: { x: group.x, y: group.y, width: group.width, height: group.height },
      })),
      ...layout.nodes.filter((node) => !grouped.has(node.taskId)).map((node) => ({
        taskId: node.taskId,
        title: node.title,
        completed: node.completed,
        rect: { x: node.x, y: node.y, width: node.width, height: node.height },
      })),
    ]
  }, [layout.groups, layout.nodes])

  // Inverse-scale the grip geometry: the hit target is ~24 SCREEN px at any zoom
  // (capped in world units so extreme zoom-out cannot blanket the canvas).
  const gripScale = Math.max(minimumScale, scale)
  const hitWorld = Math.min(gripHitScreen / gripScale, gripMaxWorld)
  const visualWorld = Math.min(gripVisualScreen / gripScale, hitWorld)
  const insetWorld = Math.min(gripInsetScreen / gripScale, gripMaxInsetWorld)
  const gripFont = hitWorld * 0.58

  /** Left edge of a band's status area: the progress pill, or the grip when there is none. */
  const bandPillX = (group: DependencyGraphGroup) => {
    // A completed box carries the 隐 chip left of the grip: keep the bar clear of it.
    const reservedRight = hitWorld + insetWorld + 6
      + (hidden && group.completed ? hitWorld + 4 / gripScale : 0)
    const metaX = group.x + group.width - reservedRight
    return group.progress ? metaX - BAND_PILL_WIDTH : metaX
  }
  /**
   * A band's acceptance label, left of the progress pill. A band too narrow for both
   * (one child, low zoom) keeps its title and drops the label; the count then stays
   * in the tooltip and the accessible name.
   */
  const bandCriteria = (group: DependencyGraphGroup) => {
    if (!group.criteria) return null
    const pillX = bandPillX(group)
    const label = criteriaText(group.criteria)
    const width = measureBandText(label, 10, 600) + 12
    const shown = width + 8 + BAND_TITLE_MIN_WIDTH <= pillX - 8 - bandTextX(group)
    // x is only ever read when shown: a hidden label would start left of the title.
    return { label, width, shown, x: pillX - 8 - width }
  }

  /**
   * Every text of the canvas, painted again above the related lines so that
   * text alone may cover them. A copy is a <use> of the original: nothing is
   * duplicated in the DOM, and a dimmed task's copy dims with it.
   */
  const textCopies: Array<{ id: string; x: number; y: number; dimmed: boolean; ineligible: boolean }> = []
  const addTextCopy = (taskId: string, name: string, x: number, y: number) => {
    textCopies.push({
      id: `${markerId}-${name}-${taskId}`, x, y, dimmed: isDimmed(taskId),
      ineligible: pickingTaskId !== taskId && ineligibleIds.has(taskId),
    })
  }
  for (const taskId of layout.taskIds) {
    const group = groupById.get(taskId)
    if (group) {
      addTextCopy(taskId, 'band-title', 0, 0)
      if (bandCriteria(group)?.shown) addTextCopy(taskId, 'band-criteria', 0, 0)
      if (group.progress) addTextCopy(taskId, 'band-progress', 0, 0)
      continue
    }
    const node = nodeById.get(taskId)
    if (!node) continue
    addTextCopy(taskId, 'node-title', node.x, node.y)
    addTextCopy(taskId, 'node-meta', node.x, node.y)
    if (node.criteria) addTextCopy(taskId, 'node-criteria', node.x, node.y)
    if (node.progress) addTextCopy(taskId, 'node-progress', node.x, node.y)
  }
  for (const target of gripTargets) {
    addTextCopy(target.taskId, 'grip', 0, 0)
    if (hidden && target.completed) addTextCopy(target.taskId, 'hide', 0, 0)
  }

  /**
   * Minimap paint order is containment order, NOT alphabetical ID order: UUID
   * descendants often sort before their ancestor. Ancestor boxes paint first
   * and are translucent; edges then paint above them; leaves and the selected
   * leaf marker paint last so nested content and highlights stay readable.
   */
  const { minimapGroupMarkers, minimapLeafMarkers } = useMemo(() => {
    const grouped = new Set(layout.groups.map((group) => group.taskId))
    const containmentDepth = (taskId: string) => layout.groups.reduce(
      (count, group) => count + (group.taskId !== taskId && group.taskIds.includes(taskId) ? 1 : 0),
      0,
    )
    const groupMarkers: MinimapMarker[] = [...layout.groups]
      .sort((left, right) => containmentDepth(left.taskId) - containmentDepth(right.taskId)
        || right.width * right.height - left.width * left.height
        || compareIds(left.taskId, right.taskId))
      .map((group, index) => ({
        taskId: group.taskId, kind: 'group', depth: containmentDepth(group.taskId), order: index,
      }))
    const selectedLeafId = effectiveSelected && !grouped.has(effectiveSelected) && targetRectById.has(effectiveSelected)
      ? effectiveSelected
      : null
    const leaves = layout.nodes
      .filter((node) => !grouped.has(node.taskId) && node.taskId !== selectedLeafId)
      .sort((left, right) => containmentDepth(left.taskId) - containmentDepth(right.taskId)
        || compareIds(left.taskId, right.taskId))
    const leafMarkers: MinimapMarker[] = leaves.map((node, index) => ({
      taskId: node.taskId, kind: 'leaf', depth: containmentDepth(node.taskId), order: groupMarkers.length + index,
    }))
    if (selectedLeafId) leafMarkers.push({
      taskId: selectedLeafId,
      kind: 'leaf',
      depth: containmentDepth(selectedLeafId),
      order: groupMarkers.length + leafMarkers.length,
    })
    return { minimapGroupMarkers: groupMarkers, minimapLeafMarkers: leafMarkers }
  }, [effectiveSelected, layout.groups, layout.nodes, targetRectById])

  const renderMinimapMarker = (marker: MinimapMarker) => {
    const rect = targetRectById.get(marker.taskId)
    if (!rect) return null
    const className = `${marker.kind === 'group' ? 'is-group' : 'is-leaf'}${effectiveSelected === marker.taskId ? ' is-selected' : ''}`
    return (
      <rect
        key={marker.taskId}
        data-graph-minimap-target={marker.taskId}
        data-graph-minimap-order={marker.order}
        data-graph-minimap-depth={marker.depth}
        className={className}
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
      />
    )
  }

  // The band runs from the source's border to the pointer, or to the border of the
  // task under it. A parent task's band stands for its title strip.
  const [pickPointer, setPickPointer] = useState<Point | null>(null)
  // A new pick starts without a band: the pointer's last place on the canvas means nothing.
  useEffect(() => { setPickPointer(null) }, [pickingTaskId])
  const pickRect = (taskId: string): DependencyGraphRect | undefined => {
    const group = groupById.get(taskId)
    return group
      ? { x: group.x, y: group.y, width: group.width, height: group.bandHeight }
      : targetRectById.get(taskId)
  }
  const pickSource = pickingTaskId ? pickRect(pickingTaskId) : undefined
  // A double-click that starts as a pick is one pick: its second click must not
  // pick again, select the task, or reset the position the user gave it.
  const justPicked = useRef<string | null>(null)
  const pickNode = (taskId: string) => {
    if (!pickingTaskId || taskId === pickingTaskId || ineligibleIds.has(taskId)) return
    justPicked.current = taskId
    pick(pickingTaskId, taskId)
  }
  /** A click on a task: a pick while the form is open, otherwise the usual selection. */
  const clickTask = (taskId: string, detail: number) => {
    const secondOfPick = detail > 1 && justPicked.current === taskId
    if (detail <= 1) justPicked.current = null
    if (secondOfPick) return
    if (picking) pickNode(taskId)
    else select(taskId)
  }
  const doubleClickTask = (taskId: string) => {
    if (justPicked.current === taskId) {
      justPicked.current = null
      return
    }
    // Every other double-click resets the position, picking or not, as it always has.
    resetOffset(taskId)
  }
  const pickClass = (taskId: string) => pickingTaskId === taskId ? ' is-pick-source'
    : ineligibleIds.has(taskId) ? ' is-pick-ineligible' : ''
  const trackPickPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!picking) return
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds) return
    setPickPointer({ x: (event.clientX - bounds.left - pan.x) / scale, y: (event.clientY - bounds.top - pan.y) / scale })
  }
  const pickBand = (() => {
    if (!picking || !pickPointer || !pickSource) return null
    const sourceCentre = { x: pickSource.x + pickSource.width / 2, y: pickSource.y + pickSource.height / 2 }
    const under = hoveredTaskId && hoveredTaskId !== pickingTaskId && !ineligibleIds.has(hoveredTaskId)
      ? pickRect(hoveredTaskId)
      : undefined
    const end = under ? rectBorderToward(under, sourceCentre) : pickPointer
    const start = rectBorderToward(pickSource, end)
    // The pointer is inside the source: there is nothing to point at.
    if (start.x === end.x && start.y === end.y) return null
    return { start, end, snapped: Boolean(under) }
  })()

  return (
    <section ref={sectionRef} className={`dependency-graph${size === 'normal' ? '' : ` is-${size}`}${picking ? ' is-picking' : ''}`} aria-label="任务依赖总览">
      <div className="dependency-graph-toolbar" role="group" aria-label="依赖图工具">
        <div className="dependency-graph-zoom">
          <button type="button" className="secondary-button" onClick={() => zoom(1 / 1.2)} disabled={scale <= minimumScale}>缩小</button>
          <output aria-live="polite" aria-label="当前缩放">{Math.round(scale * 100)}%</output>
          <button type="button" className="secondary-button" onClick={() => zoom(1.2)} disabled={scale >= maximumScale}>放大</button>
          <button type="button" className="secondary-button" onClick={fit}>适应画布</button>
          <button type="button" className="secondary-button" onClick={reset}>重置视图</button>
          <button type="button" className="secondary-button" onClick={resetLayout}>重置布局</button>
        </div>
        <label>追溯范围
          <select aria-label="追溯范围" value={traceMode} onChange={(event) => {
            const next = event.target.value as DependencyGraphTraceMode
            if (controlledTraceMode === undefined) setInternalTraceMode(next)
            onTraceModeChange?.(next)
          }}>
            <option value="direct">直接关系</option>
            <option value="all">全部上下游</option>
          </select>
        </label>
        <label>选择追溯任务
          <TaskMenu
            label="选择追溯任务"
            value={effectiveSelected ?? ''}
            placeholder="未选择"
            clearLabel="未选择"
            selectedLabel={effectiveSelected ? targetById.get(effectiveSelected)?.title : undefined}
            options={traceMenuOptions}
            showTriggerTitle
            onSelect={(taskId) => { if (taskId) select(taskId) }}
          />
        </label>
        <div className="dependency-graph-size" role="group" aria-label="界面大小">
          <button type="button" className="secondary-button" aria-pressed={size === 'enlarged'} onClick={() => changeSize('enlarged')}>放大界面</button>
          <button type="button" className="secondary-button" aria-pressed={size === 'fullscreen'} onClick={() => changeSize('fullscreen')}>放大到全屏</button>
          <button type="button" className="secondary-button" onClick={() => changeSize('normal')} disabled={size === 'normal'}>还原</button>
        </div>
        {hidden && (
          <button
            type="button"
            role="switch"
            aria-checked={hidden.hideCompleted}
            className={`dependency-graph-switch${hidden.hideCompleted ? ' is-on' : ''}`}
            onClick={() => hidden.onHideCompletedChange(!hidden.hideCompleted)}
          >
            {hidden.hideCompleted
              ? <EyeOff className="dependency-graph-switch-icon" size={16} aria-hidden="true" />
              : <Eye className="dependency-graph-switch-icon" size={16} aria-hidden="true" />}
            <span>隐藏已完成</span>
            <span className="dependency-graph-switch-track" aria-hidden="true"><span className="dependency-graph-switch-thumb" /></span>
          </button>
        )}
      </div>
      {layout.hiddenRelationTaskCount > 0 && (
        <div className="dependency-graph-hidden" role="status">
          <span>{layout.hiddenRelationTaskCount} 个关联端点被当前筛选隐藏</span>
          {onClearFilters && <button type="button" className="secondary-button" onClick={onClearFilters}>清除筛选以显示隐藏端点</button>}
        </div>
      )}
      {hidden?.selectedHidden && effectiveSelected !== null && (
        <div className="dependency-graph-hidden" role="status">
          <span>所选任务已隐藏</span>
          <button type="button" className="secondary-button" onClick={() => hidden.onUnhideTask(effectiveSelected)}>取消隐藏</button>
        </div>
      )}
      {layout.taskIds.length === 0 ? (
        <p className="dependency-graph-empty">当前筛选下没有可显示的任务。</p>
      ) : (
        <div
          ref={viewportRef}
          className="dependency-graph-viewport"
          role="region"
          aria-label="依赖图画布"
          tabIndex={0}
          onKeyDown={handleCanvasKeyboard}
          onPointerDown={beginPan}
          onPointerMove={(event) => { movePan(event); trackPickPointer(event) }}
          onPointerLeave={() => setPickPointer(null)}
          onPointerUp={endPan}
          onPointerCancel={endPan}
        >
          <svg
            className="dependency-graph-canvas"
            width={viewportSize.width}
            height={viewportSize.height}
            viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
            data-scale={scale}
            data-pan-x={pan.x}
            data-pan-y={pan.y}
            data-revealed-task={revealedTaskId ?? undefined}
            aria-label="任务依赖图"
          >
            <defs>
              <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" className="dependency-arrow-head" />
              </marker>
            </defs>
            <rect className="dependency-pan-surface" x="0" y="0" width={viewportSize.width} height={viewportSize.height} />
            <g transform={`translate(${pan.x} ${pan.y}) scale(${scale})`}>
              {/* Background boxes stay behind edges; state classes mirror their title bands. */}
              <g className="dependency-graph-group-layer">
                {layout.groups.map((group) => (
                  <g
                    key={group.taskId}
                    className={`dependency-graph-group ${group.availability}${stateClass(group.taskId)}`}
                    data-group-id={group.taskId}
                    data-group-kind={group.kind}
                    data-group-depth={group.depth}
                    data-group-task-ids={group.taskIds.join(',')}
                  >
                    <rect x={group.x} y={group.y} width={group.width} height={group.height} rx={group.kind === 'root' ? 12 : 10} />
                  </g>
                ))}
              </g>
              {layout.edges.filter((edge) => edge.kind !== 'related').map((edge) => {
                const path = edgePath(edge)
                const suggested = edge.source === 'ai-suggested'
                const traced = !(suggested && edge.kind === 'finish-to-start')
                  && highlighted.has(edge.fromTaskId) && highlighted.has(edge.toTaskId)
                const completed = targetById.get(edge.fromTaskId)?.completed === true
                return (
                  <path
                    key={edge.id}
                    data-edge-id={edge.id}
                    className={`dependency-graph-edge ${edge.kind}${suggested ? ' ai-suggested' : ''}${completed ? ' is-completed' : ''}${effectiveSelected && traced ? ' is-traced' : ''}${!picking && effectiveSelected && !traced ? ' is-dimmed' : ''}`}
                    d={path}
                    markerEnd={edge.kind === 'finish-to-start' ? `url(#${markerId})` : undefined}
                    strokeDasharray={edge.kind === 'related' ? '6 4' : suggested ? '2 4' : undefined}
                  />
                )
              })}
              {/* One ordered interaction target per task: bands for parents, rects for leaves. */}
              <g className="dependency-graph-target-layer">
                {layout.taskIds.map((taskId, index) => {
                  const group = groupById.get(taskId)
                  if (group) {
                    const radius = group.kind === 'root' ? 12 : 10
                    const textX = bandTextX(group)
                    const textY = group.y + (group.kind === 'root' ? 18 : 16)
                    const pillX = bandPillX(group)
                    const pillY = group.y + (group.bandHeight - BAND_PILL_HEIGHT) / 2
                    // The acceptance label sits left of the progress pill (or of the grip).
                    const criteria = bandCriteria(group)
                    const criteriaLabel = criteria?.label ?? null
                    const titleMaxWidth = Math.max(0, (criteria?.shown ? criteria.x : pillX) - 8 - textX)
                    const fittedTitle = fitBandTitle(group.title, titleMaxWidth)
                    const semanticName = `图节点：${group.title} ${group.stageLabel}${group.progress ? ` 进度 ${progressText(group.progress)}` : ''}${criteriaLabel ? ` ${criteriaLabel}` : ''}`
                    return (
                      <g
                        key={taskId}
                        className={`dependency-graph-target dependency-graph-band ${group.availability}${stateClass(taskId)}${pickClass(taskId)}`}
                        data-graph-target={taskId}
                        data-graph-target-order={index}
                        data-graph-target-kind="band"
                        data-graph-band={taskId}
                        role="button"
                        tabIndex={0}
                        aria-label={`${semanticName} ${fittedTitle.text}`}
                        aria-pressed={effectiveSelected === taskId}
                        onClick={(event) => clickTask(taskId, event.detail)}
                        onDoubleClick={(event) => { event.stopPropagation(); doubleClickTask(taskId) }}
                        onKeyDown={(event) => {
                          if (picking && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault()
                            event.stopPropagation()
                            pickNode(taskId)
                            return
                          }
                          handleBandKeyDown(taskId)(event)
                        }}
                        {...hoverHandlers(taskId)}
                      >
                        <title>{group.title}{criteriaLabel ? `；${criteriaLabel}` : ''}</title>
                        {/* Full-box geometry proxy: first rect for DOM geometry, never a node. */}
                        <rect className="dependency-graph-band-box" x={group.x} y={group.y} width={group.width} height={group.height} rx={radius} />
                        <rect className="dependency-graph-band-fill" x={group.x} y={group.y} width={group.width} height={group.bandHeight} rx={radius} />
                        <text
                          id={`${markerId}-band-title-${group.taskId}`}
                          aria-hidden="true"
                          className="dependency-graph-band-title"
                          x={textX}
                          y={textY}
                          data-graph-band-title-x={textX}
                          data-graph-band-title-width={fittedTitle.width}
                          data-graph-band-title-max-width={titleMaxWidth}
                        >{fittedTitle.text}</text>
                        {criteria?.shown && criteria && (
                          <>
                            <rect className="dependency-graph-criteria-pill" x={criteria.x} y={pillY} width={criteria.width} height={BAND_PILL_HEIGHT} rx={BAND_PILL_HEIGHT / 2} />
                            <text id={`${markerId}-band-criteria-${group.taskId}`} aria-hidden="true" className="dependency-graph-criteria-text is-band" x={criteria.x + criteria.width / 2} y={pillY + BAND_PILL_HEIGHT / 2 + 3.5} textAnchor="middle">{criteria.label}</text>
                          </>
                        )}
                        {group.progress && (
                          <>
                            <rect className="dependency-progress-track" x={pillX} y={pillY} width={BAND_PILL_WIDTH} height={BAND_PILL_HEIGHT} rx={BAND_PILL_HEIGHT / 2} />
                            <rect className="dependency-progress-fill" x={pillX} y={pillY} width={BAND_PILL_WIDTH * progressFraction(group.progress.current, group.progress.total)} height={BAND_PILL_HEIGHT} rx={BAND_PILL_HEIGHT / 2} />
                            <rect className="dependency-progress-outline" x={pillX} y={pillY} width={BAND_PILL_WIDTH} height={BAND_PILL_HEIGHT} rx={BAND_PILL_HEIGHT / 2} fill="none" />
                            <text id={`${markerId}-band-progress-${group.taskId}`} aria-hidden="true" className="dependency-progress-text is-band" x={pillX + BAND_PILL_WIDTH / 2} y={pillY + BAND_PILL_HEIGHT / 2 + 3.5} textAnchor="middle">{progressText(group.progress)}</text>
                          </>
                        )}
                      </g>
                    )
                  }
                  const node = nodeById.get(taskId)
                  if (!node) return null
                  // The acceptance label sits at the right end of the second line.
                  const criteriaLabel = node.criteria ? criteriaText(node.criteria) : null
                  const criteriaWidth = criteriaLabel ? measureBandText(criteriaLabel, 11, 600) + 14 : 0
                  const criteriaX = node.width - 12 - criteriaWidth
                  return (
                    <g
                      key={taskId}
                      className={`dependency-graph-target dependency-graph-node ${node.availability}${stateClass(taskId)}${pickClass(taskId)}`}
                      transform={`translate(${node.x} ${node.y})`}
                      data-graph-target={taskId}
                      data-graph-target-order={index}
                      data-graph-target-kind="node"
                      data-graph-node={taskId}
                      role="button"
                      tabIndex={0}
                      aria-label={`图节点：${shortTitle(node.title)} ${node.stageLabel}${node.progress ? ` 进度 ${progressText(node.progress)}` : ''}${criteriaLabel ? ` ${criteriaLabel}` : ''}`}
                      aria-pressed={effectiveSelected === taskId}
                      onClick={(event) => clickTask(taskId, event.detail)}
                      onDoubleClick={(event) => { event.stopPropagation(); doubleClickTask(taskId) }}
                      onKeyDown={(event) => {
                        // Enter is not a shortcut here: a click (or Space) already
                        // opens the card, and the full editor is one control away in it.
                        // While picking, Enter picks as well.
                        if (event.key === ' ' || (picking && event.key === 'Enter')) {
                          event.preventDefault()
                          event.stopPropagation()
                          if (picking) pickNode(taskId)
                          else select(taskId)
                        }
                      }}
                      {...hoverHandlers(taskId)}
                    >
                      <title>{node.title}；{node.stageLabel}{node.progress ? `；进度 ${progressText(node.progress)}` : ''}{criteriaLabel ? `；${criteriaLabel}` : ''}</title>
                      <rect width={node.width} height={node.height} rx={8} />
                      <text id={`${markerId}-node-title-${taskId}`} aria-hidden="true" className="dependency-node-title" x="12" y="25">{shortTitle(node.title)}</text>
                      <text id={`${markerId}-node-meta-${taskId}`} aria-hidden="true" className="dependency-node-meta" x="12" y="49">{node.stageLabel}</text>
                      {criteriaLabel && (
                        <>
                          <rect className="dependency-graph-criteria-pill" x={criteriaX} y={37} width={criteriaWidth} height={16} rx={8} />
                          <text id={`${markerId}-node-criteria-${taskId}`} aria-hidden="true" className="dependency-graph-criteria-text" x={criteriaX + criteriaWidth / 2} y={37 + 8 + 4} textAnchor="middle">{criteriaLabel}</text>
                        </>
                      )}
                      {node.progress && (
                        <>
                          <rect className="dependency-progress-track" x="12" y={NODE_PILL_Y} width={NODE_PILL_WIDTH} height={NODE_PILL_HEIGHT} rx={NODE_PILL_HEIGHT / 2} />
                          <rect className="dependency-progress-fill" x="12" y={NODE_PILL_Y} width={NODE_PILL_WIDTH * progressFraction(node.progress.current, node.progress.total)} height={NODE_PILL_HEIGHT} rx={NODE_PILL_HEIGHT / 2} />
                          <rect className="dependency-progress-outline" x="12" y={NODE_PILL_Y} width={NODE_PILL_WIDTH} height={NODE_PILL_HEIGHT} rx={NODE_PILL_HEIGHT / 2} fill="none" />
                          <text id={`${markerId}-node-progress-${taskId}`} aria-hidden="true" className="dependency-progress-text" x={12 + NODE_PILL_WIDTH / 2} y={NODE_PILL_Y + NODE_PILL_HEIGHT / 2 + 4} textAnchor="middle">{progressText(node.progress)}</text>
                        </>
                      )}
                    </g>
                  )
                })}
              </g>
              {/* LAST layer in the SVG: grips always paint above nodes and boxes. */}
              <g className="dependency-graph-grips">
                {gripTargets.map(({ taskId, title, completed, rect }) => {
                  const gx = rect.x + rect.width - hitWorld - insetWorld
                  const gy = rect.y + insetWorld
                  const vx = gx + (hitWorld - visualWorld) / 2
                  const vy = gy + (hitWorld - visualWorld) / 2
                  // Completed targets that are drawn get 隐; hidden ones are not drawn at all.
                  const hideMode = hidden && completed ? 'hide' : null
                  const hx = gx - hitWorld - 4 / gripScale
                  const toggleHidden = () => {
                    if (hideMode === 'hide') hidden?.onHideTask(taskId)
                  }
                  return (
                    <Fragment key={taskId}>
                    <g
                      className="dependency-graph-grip"
                      data-graph-grip={taskId}
                      role="button"
                      tabIndex={0}
                      aria-label={`调整图节点位置：${shortTitle(title)}，方向键微调，双击复位`}
                      onPointerDown={beginDrag(taskId)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onKeyDown={handleGripKeyDown(taskId)}
                      onDoubleClick={(event) => { event.stopPropagation(); resetOffset(taskId) }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      {/* Transparent, pointer-events:all hit target wins elementFromPoint. */}
                      <rect className="dependency-graph-grip-hit" x={gx} y={gy} width={hitWorld} height={hitWorld} rx={3 / gripScale} />
                      {/* Subtle visible chip never steals pointer events. */}
                      <rect className="dependency-graph-grip-visual" x={vx} y={vy} width={visualWorld} height={visualWorld} rx={3 / gripScale} />
                      <text
                        id={`${markerId}-grip-${taskId}`}
                        className="dependency-graph-grip-text"
                        x={gx + hitWorld / 2}
                        y={gy + hitWorld / 2 + gripFont * 0.35}
                        textAnchor="middle"
                        fontSize={gripFont}
                        aria-hidden="true"
                      >⋮</text>
                    </g>
                    {hideMode && (
                      <g
                        className="dependency-graph-hide"
                        data-graph-hide={taskId}
                        role="button"
                        tabIndex={0}
                        aria-label={`隐藏已完成节点：${shortTitle(title)}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => { event.stopPropagation(); toggleHidden() }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter' && event.key !== ' ') return
                          event.preventDefault()
                          event.stopPropagation()
                          toggleHidden()
                        }}
                      >
                        <rect className="dependency-graph-hide-hit" x={hx} y={gy} width={hitWorld} height={hitWorld} rx={3 / gripScale} />
                        <rect className="dependency-graph-hide-visual" x={hx + (hitWorld - visualWorld) / 2} y={vy} width={visualWorld} height={visualWorld} rx={3 / gripScale} />
                        <text
                          id={`${markerId}-hide-${taskId}`}
                          className="dependency-graph-hide-text"
                          x={hx + hitWorld / 2}
                          y={gy + hitWorld / 2 + gripFont * 0.35}
                          textAnchor="middle"
                          fontSize={gripFont}
                          aria-hidden="true"
                        >隐</text>
                      </g>
                    )}
                    </Fragment>
                  )
                })}
              </g>
              {/* Related links are dashed: nothing but text may cover them. They paint
                  above every box, node, pill and grip chip; the texts then paint again on top. */}
              <g className="dependency-graph-related-layer" pointer-events="none">
                {layout.edges.filter((edge) => edge.kind === 'related').map((edge) => {
                  const path = edgePath(edge)
                  const suggested = edge.source === 'ai-suggested'
                  const traced = !(suggested && edge.kind === 'finish-to-start')
                    && highlighted.has(edge.fromTaskId) && highlighted.has(edge.toTaskId)
                  const completed = targetById.get(edge.fromTaskId)?.completed === true
                  return (
                    <path
                      key={edge.id}
                      data-edge-id={edge.id}
                      className={`dependency-graph-edge ${edge.kind}${suggested ? ' ai-suggested' : ''}${completed ? ' is-completed' : ''}${effectiveSelected && traced ? ' is-traced' : ''}${!picking && effectiveSelected && !traced ? ' is-dimmed' : ''}`}
                      d={path}
                      strokeDasharray="6 4"
                    />
                  )
                })}
              </g>
              <g className="dependency-graph-text-layer" pointer-events="none" aria-hidden="true">
                {textCopies.map((copy) => (
                  <use
                    key={copy.id}
                    href={`#${copy.id}`}
                    x={copy.x}
                    y={copy.y}
                    className={copy.dimmed ? 'is-dimmed' : copy.ineligible ? 'is-pick-ineligible' : undefined}
                  />
                ))}
              </g>
              {pickBand && (
                <g className="dependency-graph-pick-layer" pointer-events="none">
                  <line
                    className="dependency-graph-pick-band"
                    x1={pickBand.start.x}
                    y1={pickBand.start.y}
                    x2={pickBand.end.x}
                    y2={pickBand.end.y}
                  />
                  {pickBand.snapped && (
                    <circle className="dependency-graph-pick-dot" cx={pickBand.end.x} cy={pickBand.end.y} r={4} />
                  )}
                </g>
              )}
            </g>
          </svg>
          <button
            type="button"
            className="dependency-minimap"
            aria-label="小地图：点击定位，回车适应画布"
            onPointerDown={minimapPosition}
            onClick={(event) => { if (event.detail === 0) fit() }}
          >
            <svg viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
              <rect className="dependency-minimap-background" x="0" y="0" width={layout.width} height={layout.height} />
              {minimapGroupMarkers.map(renderMinimapMarker)}
              {layout.edges.map((edge) => {
                const source = targetRectById.get(edge.fromTaskId)
                const target = targetRectById.get(edge.toTaskId)
                if (!source || !target) return null
                return <line key={edge.id} data-minimap-edge-id={edge.id} className={edge.kind === 'related' ? 'is-related' : undefined} x1={source.x + source.width / 2} y1={source.y + source.height / 2} x2={target.x + target.width / 2} y2={target.y + target.height / 2} />
              })}
              {minimapLeafMarkers.map(renderMinimapMarker)}
              <rect className="dependency-minimap-viewport" x={-pan.x / scale} y={-pan.y / scale} width={viewportSize.width / scale} height={viewportSize.height / scale} />
            </svg>
          </button>
        </div>
      )}
      <section className="dependency-graph-list" aria-label="依赖关系列表">
        <div className="dependency-graph-list-heading">
          <h3>关系列表</h3>
          {effectiveSelected && <p aria-live="polite">上游 {trace.upstream.size} · 下游 {trace.downstream.size} · 关联 {trace.related.size}</p>}
        </div>
        {!effectiveSelected ? <p>选择任务后，可用此列表完成同样的上下游追溯。</p> : (
          <>
            <p>当前任务：{targetById.get(effectiveSelected)?.title ?? effectiveSelected}</p>
            {selectedTarget && selectedTarget.blockers.length > 0 && (
              <section className="dependency-graph-blockers" aria-label="阻塞原因">
                <h4>阻塞原因</h4>
                <ul>
                  {selectedTarget.blockers.map((blocker) => (
                    <li key={blocker.dependencyId}>
                      <button
                        type="button"
                        className="dependency-list-link"
                        aria-label={`打开阻塞前置：${blocker.predecessorTitle}`}
                        onClick={() => onEditTask ? onEditTask(blocker.predecessorTaskId) : select(blocker.predecessorTaskId)}
                      >{blocker.predecessorTitle}</button>
                      {blocker.inheritedFromTitle && <small>继承自上级任务：{blocker.inheritedFromTitle}</small>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <ul>
              {directRelations.map((edge) => {
                const upstream = edge.kind === 'finish-to-start' && edge.toTaskId === effectiveSelected
                const downstream = edge.kind === 'finish-to-start' && edge.fromTaskId === effectiveSelected
                const relatedId = upstream ? edge.fromTaskId : downstream ? edge.toTaskId
                  : edge.fromTaskId === effectiveSelected ? edge.toTaskId : edge.fromTaskId
                const relatedTarget = targetById.get(relatedId)
                if (!relatedTarget) return null
                const suggested = edge.source === 'ai-suggested'
                const label = edge.kind === 'related'
                  ? suggested ? `AI 建议关联任务：${relatedTarget.title}（不阻塞）` : `关联任务：${relatedTarget.title}`
                  : suggested
                    ? upstream ? `AI 建议前置任务：${relatedTarget.title}（不阻塞）` : `AI 建议后续任务：${relatedTarget.title}（不阻塞）`
                    : upstream ? `依赖于：${relatedTarget.title}` : `被依赖：${relatedTarget.title}`
                return <li key={edge.id}><button type="button" className="dependency-list-link" onClick={() => select(relatedId)}>{label}</button></li>
              })}
            </ul>
            {traceMode === 'all' && (
              <div className="dependency-graph-transitive-lists">
                {([
                  ['upstream', '全部上游任务', trace.upstream],
                  ['downstream', '全部下游任务', trace.downstream],
                ] as const).map(([kind, heading, taskIds]) => (
                  <section key={kind} aria-label={heading}>
                    <h4>{heading}</h4>
                    {taskIds.size === 0 ? <p>暂无</p> : (
                      <ul>
                        {[...taskIds].sort().map((taskId) => {
                          const target = targetById.get(taskId)
                          if (!target) return null
                          return (
                            <li key={taskId}>
                              <button type="button" className="dependency-list-link" aria-label={`${heading}：${target.title}`} onClick={() => select(taskId)}>
                                {target.title}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
            )}
            {(onOpenDetails || onEditTask) && effectiveSelected && targetById.has(effectiveSelected) && (
              <button
                type="button"
                className="secondary-button"
                title="打开所选任务的详情编辑器"
                onClick={() => openDetails(effectiveSelected)}
              >打开所选任务详情</button>
            )}
          </>
        )}
      </section>
    </section>
  )
}
