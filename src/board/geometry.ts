/**
 * Camera maths, bounds, anchors and hit tests. No DOM access: text metrics come
 * from an injected Measurer so everything here runs in plain unit tests.
 */
import type { ArrowItem, Board, Endpoint, Id, Item, Point, Rect, TextItem } from './types.ts'

export type Camera = { pan: Point; zoom: number }
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 6

export interface Measurer {
  /** Rendered size of a text item at 100% zoom, in world units. */
  text(item: Pick<TextItem, 'source' | 'format' | 'fontSize' | 'width' | 'role' | 'style'>): { w: number; h: number }
  /** Size of an arrow label. */
  label(text: string): { w: number; h: number }
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const toWorld = (c: Camera, p: Point): Point => ({ x: (p.x - c.pan.x) / c.zoom, y: (p.y - c.pan.y) / c.zoom })
export const toScreen = (c: Camera, w: Point): Point => ({ x: w.x * c.zoom + c.pan.x, y: w.y * c.zoom + c.pan.y })

/** Zoom keeping the world point under `screen` fixed. */
export function zoomAt(c: Camera, screen: Point, scaleFactor: number): Camera {
  const zoom = clamp(c.zoom * scaleFactor, MIN_ZOOM, MAX_ZOOM)
  const w = toWorld(c, screen)
  return { zoom, pan: { x: screen.x - w.x * zoom, y: screen.y - w.y * zoom } }
}

export function fitRect(r: Rect, view: { w: number; h: number }, margin = 64, maxZoom = 1.5): Camera {
  const zoom = clamp(Math.min((view.w - margin * 2) / Math.max(r.w, 1), (view.h - margin * 2) / Math.max(r.h, 1)), MIN_ZOOM, maxZoom)
  return { zoom, pan: { x: view.w / 2 - (r.x + r.w / 2) * zoom, y: view.h / 2 - (r.y + r.h / 2) * zoom } }
}

// ---- rects -----------------------------------------------------------------
export const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h })
export const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
export const pad = (r: Rect, p: number): Rect => ({ x: r.x - p, y: r.y - p, w: r.w + 2 * p, h: r.h + 2 * p })
export const translate = (r: Rect, dx: number, dy: number): Rect => ({ x: r.x + dx, y: r.y + dy, w: r.w, h: r.h })
export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
export const contains = (a: Rect, b: Rect) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h
export const inRect = (r: Rect, p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
export const area = (r: Rect) => r.w * r.h
export function normRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}
export function union(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}
export function pointsBounds(pts: Point[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}
export function rectDistance(a: Rect, b: Rect): number {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w))
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h))
  return Math.hypot(dx, dy)
}

// ---- segments --------------------------------------------------------------
export const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export function projectOnSegment(p: Point, a: Point, b: Point): { t: number; point: Point; d: number } {
  const dx = b.x - a.x, dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1)
  const point = { x: a.x + dx * t, y: a.y + dy * t }
  return { t, point, d: dist(p, point) }
}
export function distToPolyline(p: Point, pts: Point[]): number {
  if (pts.length === 1) return dist(p, pts[0]!)
  let best = Infinity
  for (let i = 1; i < pts.length; i++) best = Math.min(best, projectOnSegment(p, pts[i - 1]!, pts[i]!).d)
  return best
}
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const o = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b)
  if (o1 !== o2 && o3 !== o4) return true
  const on = (p: Point, q: Point, r: Point) =>
    Math.min(p.x, q.x) <= r.x && r.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= r.y && r.y <= Math.max(p.y, q.y)
  return (o1 === 0 && on(a, b, c)) || (o2 === 0 && on(a, b, d)) || (o3 === 0 && on(c, d, a)) || (o4 === 0 && on(c, d, b))
}
export function segmentHitsRect(a: Point, b: Point, r: Rect): boolean {
  if (inRect(r, a) || inRect(r, b)) return true
  const tl = { x: r.x, y: r.y }, tr = { x: r.x + r.w, y: r.y }, br = { x: r.x + r.w, y: r.y + r.h }, bl = { x: r.x, y: r.y + r.h }
  return segmentsIntersect(a, b, tl, tr) || segmentsIntersect(a, b, tr, br) || segmentsIntersect(a, b, br, bl) || segmentsIntersect(a, b, bl, tl)
}
export function polylineHitsRect(pts: Point[], r: Rect): boolean {
  if (pts.length === 1) return inRect(r, pts[0]!)
  for (let i = 1; i < pts.length; i++) if (segmentHitsRect(pts[i - 1]!, pts[i]!, r)) return true
  return false
}
export function polylineLength(pts: Point[]): number {
  let l = 0
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1]!, pts[i]!)
  return l
}
export function pointAlong(pts: Point[], t: number): Point {
  const total = polylineLength(pts)
  if (total === 0 || pts.length < 2) return pts[0]!
  let target = clamp(t, 0, 1) * total
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!, l = dist(a, b)
    if (target <= l || i === pts.length - 1) {
      const k = l === 0 ? 0 : clamp(target / l, 0, 1)
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
    }
    target -= l
  }
  return pts[pts.length - 1]!
}
/** Normalised position along a polyline of the point closest to p. */
export function projectOnPolyline(p: Point, pts: Point[]): { t: number; point: Point; d: number } {
  const total = polylineLength(pts)
  let best = { t: 0, point: pts[0]!, d: Infinity }, run = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!, l = dist(a, b)
    const pr = projectOnSegment(p, a, b)
    if (pr.d < best.d) best = { t: total === 0 ? 0 : (run + pr.t * l) / total, point: pr.point, d: pr.d }
    run += l
  }
  return best
}

/** Ramer–Douglas–Peucker. Endpoints always survive, so dots and tiny hooks are kept. */
export function simplify(pts: Point[], tol: number): Point[] {
  if (pts.length <= 2) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = 1
  keep[pts.length - 1] = 1
  const stack: Array<[number, number]> = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let worst = -1, idx = -1
    for (let i = a + 1; i < b; i++) {
      const d = projectOnSegment(pts[i]!, pts[a]!, pts[b]!).d
      if (d > worst) { worst = d; idx = i }
    }
    if (worst > tol && idx > 0) {
      keep[idx] = 1
      stack.push([a, idx], [idx, b])
    }
  }
  return pts.filter((_, i) => keep[i])
}

// ---- item geometry ---------------------------------------------------------
export const TEXT_ANCHOR_PAD = 5

export function textBounds(it: TextItem, m: Measurer): Rect {
  const s = m.text(it)
  const x = it.align === 'center' ? it.at.x + (it.width - s.w) / 2 : it.at.x
  return { x, y: it.at.y, w: s.w, h: s.h }
}

/** Bounds of a non-arrow item. */
export function solidBounds(it: Exclude<Item, ArrowItem>, m: Measurer): Rect {
  switch (it.kind) {
    case 'ink': return pointsBounds(it.points)
    case 'rect':
    case 'ellipse': return { ...it.box }
    case 'text': return textBounds(it, m)
  }
}

function perimeterPoint(target: Exclude<Item, ArrowItem>, m: Measurer, side: 'n' | 'e' | 's' | 'w' | 'auto', toward: Point): Point {
  const b = target.kind === 'text' || target.kind === 'ink' ? pad(solidBounds(target, m), TEXT_ANCHOR_PAD) : solidBounds(target, m)
  const c = centre(b)
  if (side === 'n') return { x: c.x, y: b.y }
  if (side === 's') return { x: c.x, y: b.y + b.h }
  if (side === 'w') return { x: b.x, y: c.y }
  if (side === 'e') return { x: b.x + b.w, y: c.y }
  const dx = toward.x - c.x, dy = toward.y - c.y
  if (dx === 0 && dy === 0) return { x: c.x, y: b.y }
  const rx = Math.max(b.w / 2, 0.5), ry = Math.max(b.h / 2, 0.5)
  if (target.kind === 'ellipse') {
    const k = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry))
    return { x: c.x + dx * k, y: c.y + dy * k }
  }
  const k = Math.min(dx === 0 ? Infinity : rx / Math.abs(dx), dy === 0 ? Infinity : ry / Math.abs(dy))
  return { x: c.x + dx * k, y: c.y + dy * k }
}

function roughRef(ep: Endpoint, board: Board, m: Measurer, depth: number): Point | null {
  if (ep.type === 'point') return ep.p
  const t = board.items[ep.itemId]
  if (!t) return null
  if (ep.type === 'bound') return t.kind === 'arrow' ? null : centre(solidBounds(t, m))
  if (t.kind !== 'arrow' || depth > 0) return null
  return pointAlong(arrowPoints(t, board, m, depth + 1), ep.t)
}

/** Resolved polyline of an arrow: from, bends, to. Bound ends are clipped to their target's border. */
export function arrowPoints(a: ArrowItem, board: Board, m: Measurer, depth = 0): Point[] {
  const fallback = a.bends[0] ?? { x: 0, y: 0 }
  const fromRef = roughRef(a.from, board, m, depth) ?? fallback
  const toRef = roughRef(a.to, board, m, depth) ?? fromRef
  const resolve = (ep: Endpoint, ref: Point, toward: Point): Point => {
    if (ep.type !== 'bound') return ref
    const t = board.items[ep.itemId]
    return t && t.kind !== 'arrow' ? perimeterPoint(t, m, ep.side, toward) : ref
  }
  const first = resolve(a.from, fromRef, a.bends[0] ?? toRef)
  const last = resolve(a.to, toRef, a.bends[a.bends.length - 1] ?? fromRef)
  return [first, ...a.bends, last]
}

/** Where an arrow's label sits: the midpoint of its longest segment. */
export function arrowLabelBox(a: ArrowItem, pts: Point[], m: Measurer): Rect | null {
  if (!a.label) return null
  let bi = 1, bl = -1
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1]!, pts[i]!)
    if (l > bl) { bl = l; bi = i }
  }
  const p = pts[bi - 1]!, q = pts[bi] ?? p
  const s = m.label(a.label)
  return { x: (p.x + q.x) / 2 - s.w / 2, y: (p.y + q.y) / 2 - s.h / 2, w: s.w, h: s.h }
}

export function boundsOf(it: Item, board: Board, m: Measurer): Rect {
  if (it.kind !== 'arrow') return solidBounds(it, m)
  const pts = arrowPoints(it, board, m)
  const lb = arrowLabelBox(it, pts, m)
  const b = pointsBounds(pts)
  return lb ? union([b, lb])! : b
}

export function boundsOfMany(ids: Iterable<Id>, board: Board, m: Measurer): Rect | null {
  const rs: Rect[] = []
  for (const id of ids) {
    const it = board.items[id]
    if (it) rs.push(boundsOf(it, board, m))
  }
  return union(rs)
}

/** Precise hit test. `tol` is the pointer tolerance already converted to world units. */
export function hitItem(it: Item, p: Point, tol: number, board: Board, m: Measurer): boolean {
  switch (it.kind) {
    case 'ink':
      return inRect(pad(pointsBounds(it.points), tol), p) && distToPolyline(p, it.points) <= tol + it.style.strokeWidth / 2
    case 'text':
      return inRect(pad(textBounds(it, m), Math.min(tol, 3)), p)
    case 'rect': {
      if (!inRect(pad(it.box, tol), p)) return false
      if (it.style.fill) return true
      return !inRect(pad(it.box, -tol), p) || it.box.w <= 2 * tol || it.box.h <= 2 * tol
    }
    case 'ellipse': {
      const c = centre(it.box)
      const n = (rx: number, ry: number) => rx <= 0 || ry <= 0 ? Infinity : ((p.x - c.x) / rx) ** 2 + ((p.y - c.y) / ry) ** 2
      if (n(it.box.w / 2 + tol, it.box.h / 2 + tol) > 1) return false
      if (it.style.fill) return true
      return n(it.box.w / 2 - tol, it.box.h / 2 - tol) >= 1
    }
    case 'arrow': {
      const pts = arrowPoints(it, board, m)
      if (distToPolyline(p, pts) <= tol + it.style.strokeWidth / 2) return true
      const lb = arrowLabelBox(it, pts, m)
      return !!lb && inRect(lb, p)
    }
  }
}

/** Topmost item under p. Text sits above vector marks (brief §6.1 stacking policy). */
export function hitTest(board: Board, p: Point, tol: number, m: Measurer): Id | null {
  for (const textPass of [true, false]) {
    for (let i = board.order.length - 1; i >= 0; i--) {
      const it = board.items[board.order[i]!]
      if (!it || (it.kind === 'text') !== textPass) continue
      if (hitItem(it, p, tol, board, m)) return it.id
    }
  }
  return null
}

/** Does the item's visible mark touch r? Hollow outlines only count along their stroke. */
export function itemTouchesRect(it: Item, r: Rect, board: Board, m: Measurer): boolean {
  const b = boundsOf(it, board, m)
  if (!intersects(pad(b, 0.01), r)) return false
  switch (it.kind) {
    case 'ink': return polylineHitsRect(it.points, r)
    case 'arrow': {
      const pts = arrowPoints(it, board, m)
      const lb = arrowLabelBox(it, pts, m)
      return polylineHitsRect(pts, r) || (!!lb && intersects(lb, r))
    }
    case 'rect': return it.style.fill ? true : !contains(pad(it.box, -it.style.strokeWidth), r)
    case 'ellipse': {
      const c = centre(it.box), rx = it.box.w / 2 - it.style.strokeWidth, ry = it.box.h / 2 - it.style.strokeWidth
      // Wholly outside the outline (a corner of its bounding box): the nearest point of r decides.
      const nx = clamp(c.x, r.x, r.x + r.w) - c.x, ny = clamp(c.y, r.y, r.y + r.h) - c.y
      if ((nx / (it.box.w / 2 + 0.01)) ** 2 + (ny / (it.box.h / 2 + 0.01)) ** 2 > 1) return false
      if (it.style.fill) return true
      if (rx <= 0 || ry <= 0) return true
      const inside = (q: Point) => ((q.x - c.x) / rx) ** 2 + ((q.y - c.y) / ry) ** 2 < 1
      return !(inside({ x: r.x, y: r.y }) && inside({ x: r.x + r.w, y: r.y }) && inside({ x: r.x, y: r.y + r.h }) && inside({ x: r.x + r.w, y: r.y + r.h }))
    }
    default: return true
  }
}

/** A stroke that returns near its start and has some size reads as a loop. */
export function isLoop(points: Point[]): boolean {
  if (points.length < 6) return false
  const b = pointsBounds(points)
  const size = Math.max(b.w, b.h)
  if (size < 24) return false
  const len = polylineLength(points)
  let minGap = Infinity
  const head = Math.max(1, Math.floor(points.length * 0.25))
  for (let i = 0; i < head; i++)
    for (let j = points.length - head; j < points.length; j++) minGap = Math.min(minGap, dist(points[i]!, points[j]!))
  // A closed outline is at least ~1.57x (w+h) long (circle) and 2x for a flat one.
  return minGap < size * 0.35 && len > (b.w + b.h) * 1.35
}
