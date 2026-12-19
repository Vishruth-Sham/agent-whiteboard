/**
 * Shape recognition for the shape pen: a rough stroke becomes the rectangle, ellipse, diamond,
 * line or arrow it was meant to be. Ported from Excalidraw's moment-based recognizer
 * (packages/element/src/convertToShape.ts and packages/math/src/pca.ts, MIT, (c) 2020 Excalidraw),
 * reduced to plain {x,y} points and with the Excalidraw element construction left out.
 *
 * It describes the stroke with a few statistics that do not depend on where or how big it was
 * drawn (how closed it is, how elongated, how its turning is spread, hull fill, kurtosis) and
 * picks the nearest prototype, or nothing when no prototype is near enough.
 */
import type { Point, Rect } from '../board/types.ts'

export type Recognized =
  | { type: 'rect' | 'ellipse' | 'diamond'; box: Rect }
  | { type: 'line'; from: Point; to: Point }
  | { type: 'arrow'; from: Point; to: Point }
  | { type: 'none' }

const RESAMPLE_N = 64
/** Smaller than this on screen reads as an accidental scribble. */
const MIN_SCREEN_SIZE = 25
const CLOSED_GAP_MAX_RATIO = 0.15
const LINEAR_MAX_ELONGATION = 0.25
const ARROWHEAD_ZONE_RATIO = 0.5
const LINEAR_MAX_SHAFT_DEVIATION = 0.15
const ARROW_MIN_SKEW = 0.3
const CLOSED_SHAPE_MAX_DISTANCE = 1.5
const TURN_WINDOW = 3
const HULL_FILL_RATIO_TOLERANCE = 0.2
const CORNER_TURN_SHARE_TOLERANCE = 0.2
const KURTOSIS_PRODUCT_TOLERANCE = 0.7
/** An arrow shorter than this is taken as a line: a short tick has no room for a head. */
const MIN_ARROW_LENGTH = 60

const PROTOTYPES = [
  { type: 'rect', hullFillRatio: 1, cornerTurnShare: 0.95, kurtosisProduct: 1.83 },
  { type: 'diamond', hullFillRatio: 0.5, cornerTurnShare: 0.95, kurtosisProduct: 3.24 },
  { type: 'ellipse', hullFillRatio: Math.PI / 4, cornerTurnShare: 0.55, kurtosisProduct: 2.25 },
] as const

const hyp = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

function resample(pts: readonly Point[], n: number): Point[] {
  let total = 0
  for (let i = 1; i < pts.length; i++) total += hyp(pts[i]!, pts[i - 1]!)
  const interval = total / (n - 1)
  let acc = 0
  const out: Point[] = [pts[0]!]
  let prev = pts[0]!
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i]!
    const seg = hyp(cur, prev)
    if (acc + seg >= interval) {
      let remaining = interval - acc
      while (remaining <= seg + 1e-10) {
        const t = remaining / seg
        const p = { x: prev.x + t * (cur.x - prev.x), y: prev.y + t * (cur.y - prev.y) }
        out.push(p)
        if (out.length === n) return out
        prev = p
        remaining += interval
      }
      acc = seg - (remaining - interval)
    } else acc += seg
    prev = cur
  }
  while (out.length < n) out.push(pts[pts.length - 1]!)
  return out
}

function moment(values: readonly number[], order: number): number {
  const n = values.length
  const mean = values.reduce((a, b) => a + b, 0) / n
  let variance = 0, m = 0
  for (const v of values) {
    const d = v - mean
    variance += d * d
    m += d ** order
  }
  variance /= n
  m /= n
  const sigma = Math.sqrt(variance)
  return sigma > Number.EPSILON ? m / sigma ** order : 0
}
const skewness = (v: readonly number[]) => moment(v, 3)
const kurtosis = (v: readonly number[]) => moment(v, 4)

type Axes = { c: Point; major: Point; minor: Point; majorVar: number; minorVar: number }
function principalAxes(pts: readonly Point[]): Axes {
  const c = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length }
  let m20 = 0, m02 = 0, m11 = 0
  for (const p of pts) {
    const dx = p.x - c.x, dy = p.y - c.y
    m20 += dx * dx
    m02 += dy * dy
    m11 += dx * dy
  }
  m20 /= pts.length
  m02 /= pts.length
  m11 /= pts.length
  const trace = m20 + m02
  const diff = Math.hypot(m20 - m02, 2 * m11)
  const majorVar = (trace + diff) / 2, minorVar = (trace - diff) / 2
  let major: Point
  if (Math.abs(m11) > Number.EPSILON) {
    const vx = majorVar - m02, vy = m11, l = Math.hypot(vx, vy)
    major = { x: vx / l, y: vy / l }
  } else major = m20 >= m02 ? { x: 1, y: 0 } : { x: 0, y: 1 }
  return { c, major, minor: { x: -major.y, y: major.x }, majorVar, minorVar }
}
const alongMajor = (pts: readonly Point[], a: Axes) => pts.map((p) => (p.x - a.c.x) * a.major.x + (p.y - a.c.y) * a.major.y)
/** Points the major axis toward the denser end, so skew is never positive. */
function orient(pts: readonly Point[], a: Axes): Axes {
  if (skewness(alongMajor(pts, a)) <= 0) return a
  const major = { x: -a.major.x, y: -a.major.y }
  return { ...a, major, minor: { x: -major.y, y: major.x } }
}

function convexHull(points: readonly Point[]): Point[] {
  if (points.length < 3) return [...points]
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x))
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const half = (pts: Point[]) => {
    const chain: Point[] = []
    for (const p of pts) {
      while (chain.length >= 2 && cross(chain[chain.length - 2]!, chain[chain.length - 1]!, p) <= 0) chain.pop()
      chain.push(p)
    }
    chain.pop()
    return chain
  }
  return [...half(sorted), ...half([...sorted].reverse())]
}
function polygonArea(poly: readonly Point[]): number {
  let s = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!
    s += a.x * b.y - b.x * a.y
  }
  return Math.abs(s) / 2
}
function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** How far the stroke strays from the chord to its farthest point, ignoring the arrowhead zone. */
function shaftDeviationRatio(pts: readonly Point[]): number {
  const start = pts[0]!
  let tip = start, tipD = 0
  for (const p of pts) {
    const d = hyp(p, start)
    if (d > tipD) { tipD = d; tip = p }
  }
  if (!tipD) return 0
  let max = 0
  for (const p of pts) {
    if (hyp(p, tip) <= ARROWHEAD_ZONE_RATIO * tipD) continue
    max = Math.max(max, distToSegment(p, start, tip))
  }
  return max / tipD
}

function windowedTurns(pts: readonly Point[]): number[] {
  const turns: number[] = []
  for (let i = TURN_WINDOW; i < pts.length - TURN_WINDOW; i++) {
    const a = pts[i - TURN_WINDOW]!, b = pts[i]!, c = pts[i + TURN_WINDOW]!
    const v1x = b.x - a.x, v1y = b.y - a.y, v2x = c.x - b.x, v2y = c.y - b.y
    turns.push(Math.abs(Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y)))
  }
  return turns
}
/** Share of the total turning held by the four strongest corners: ~1 for any quadrilateral, ~0.5 for an ellipse. */
function cornerTurnShare(pts: readonly Point[]): number {
  const turns = windowedTurns(pts)
  const total = turns.reduce((s, t) => s + t, 0)
  if (!total) return 0
  const taken = new Array<boolean>(turns.length).fill(false)
  let top = 0
  for (let k = 0; k < 4; k++) {
    let peak = -1, peakTurn = 0
    for (let i = 0; i < turns.length; i++) if (!taken[i] && turns[i]! > peakTurn) { peakTurn = turns[i]!; peak = i }
    if (peak < 0) break
    for (let i = peak - TURN_WINDOW; i <= peak + TURN_WINDOW; i++) {
      if (i >= 0 && i < turns.length && !taken[i]) { top += turns[i]!; taken[i] = true }
    }
  }
  return top / total
}

function boundsOf(pts: readonly Point[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export type Features = { gapRatio: number; elongation: number; majorSkew: number; hullFillRatio: number; cornerTurnShare: number; kurtosisProduct: number; shaftDeviationRatio: number }

export function features(points: readonly Point[]): Features {
  const pts = resample(points, RESAMPLE_N)
  let len = 0
  for (let i = 1; i < pts.length; i++) len += hyp(pts[i]!, pts[i - 1]!)
  const gap = hyp(pts[pts.length - 1]!, pts[0]!)
  const axes = orient(pts, principalAxes(pts))
  const b = boundsOf(pts)
  return {
    gapRatio: len > 0 ? gap / len : 0,
    elongation: axes.majorVar > 0 ? axes.minorVar / axes.majorVar : 1,
    majorSkew: skewness(alongMajor(pts, axes)),
    hullFillRatio: b.w * b.h > 0 ? polygonArea(convexHull(pts)) / (b.w * b.h) : 0,
    cornerTurnShare: cornerTurnShare(pts),
    kurtosisProduct: kurtosis(pts.map((p) => p.x)) * kurtosis(pts.map((p) => p.y)),
    shaftDeviationRatio: shaftDeviationRatio(pts),
  }
}

type Kind = 'rect' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'none'
export function classify(f: Features): Kind {
  if (f.gapRatio > CLOSED_GAP_MAX_RATIO) {
    if (f.elongation > LINEAR_MAX_ELONGATION || f.shaftDeviationRatio > LINEAR_MAX_SHAFT_DEVIATION) return 'none'
    return Math.abs(f.majorSkew) >= ARROW_MIN_SKEW ? 'arrow' : 'line'
  }
  let best: Kind = 'none', bestD = CLOSED_SHAPE_MAX_DISTANCE
  for (const p of PROTOTYPES) {
    const d = Math.hypot(
      (f.hullFillRatio - p.hullFillRatio) / HULL_FILL_RATIO_TOLERANCE,
      (f.cornerTurnShare - p.cornerTurnShare) / CORNER_TURN_SHARE_TOLERANCE,
      (f.kurtosisProduct - p.kurtosisProduct) / KURTOSIS_PRODUCT_TOLERANCE,
    )
    if (d < bestD) { bestD = d; best = p.type }
  }
  return best
}

/**
 * The arrow's tip: the input point farthest from where the stroke started. (Excalidraw picks the
 * input point nearest the far bounding-box corner; with the head's arms widening the box that can
 * land on an arm, so the farthest point is used instead.)
 */
function arrowTip(pts: readonly Point[]): Point {
  const start = pts[0]!
  let best = pts[pts.length - 1]!, far = -1
  for (const p of pts) { const d = hyp(p, start); if (d > far) { far = d; best = p } }
  return best
}

/** Recognize one stroke. `zoom` keeps the minimum size a physical one. */
export function recognize(points: readonly Point[], zoom = 1): Recognized {
  if (points.length < 3) return { type: 'none' }
  const box = boundsOf(points)
  if (Math.max(box.w, box.h) * zoom < MIN_SCREEN_SIZE) return { type: 'none' }
  const kind = classify(features(points))
  switch (kind) {
    case 'rect':
    case 'ellipse':
    case 'diamond':
      return { type: kind, box }
    case 'arrow': {
      const from = points[0]!, to = arrowTip(points)
      return hyp(from, to) < MIN_ARROW_LENGTH ? { type: 'line', from, to } : { type: 'arrow', from, to }
    }
    case 'line':
      return { type: 'line', from: points[0]!, to: points[points.length - 1]! }
    default:
      return { type: 'none' }
  }
}
