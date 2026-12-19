/**
 * The hand-drawn look: shapes and arrows through roughjs, the person's pen through perfect-freehand.
 * Both are MIT. Each item's wobble is seeded from its id, so a mark that is redrawn (while it
 * streams in, when a bound arrow follows its box, on every frame of a drag) keeps the same wobble
 * instead of shimmering. "Clean" turns all of this off and the board draws crisp SVG as before.
 */
import rough from 'roughjs'
import { getStroke } from 'perfect-freehand'
import type { Point } from '../board/types.ts'

export type Look = 'sketch' | 'clean'
const KEY = 'wb.look'
function load(): Look {
  try { return localStorage.getItem(KEY) === 'clean' ? 'clean' : 'sketch' } catch { return 'sketch' }
}
let look: Look = typeof window === 'undefined' ? 'sketch' : load()
export const getLook = (): Look => look
/** Saves the choice and reloads, so every cached render is redrawn. */
export function setLook(l: Look): void {
  try { localStorage.setItem(KEY, l) } catch { /* private mode */ }
  location.reload()
}
/** For tests and the crop renderer. */
export function withLook<T>(l: Look, fn: () => T): T {
  const was = look
  look = l
  try { return fn() } finally { look = was }
}

const gen = rough.generator()
const n = (v: number) => (Math.round(v * 100) / 100).toString()

/** FNV-1a of the id: a stable, non-zero 31-bit seed. */
export function seedOf(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return (h >>> 0) % 2147483646 + 1
}

type Paint = { stroke: string; width: number; fill?: string; dash?: boolean; roughness?: number }

function opts(seed: number, p: Paint) {
  return {
    seed,
    roughness: p.roughness ?? 1,
    bowing: 1,
    stroke: p.stroke,
    strokeWidth: p.width,
    // Excalidraw's choice too: solid fills read better than hachure, and the dark board makes hachure busy.
    ...(p.fill ? { fill: p.fill, fillStyle: 'solid' } : {}),
    ...(p.dash ? { strokeLineDash: [p.width * 3.5, p.width * 3], disableMultiStroke: true } : {}),
    preserveVertices: true,
  }
}

function toSvg(d: ReturnType<typeof gen.rectangle>): string {
  let s = ''
  for (const p of gen.toPaths(d)) {
    const fill = p.fill && p.fill !== 'none' ? p.fill : 'none'
    const isFill = fill !== 'none' && (p.stroke === 'none' || !p.stroke)
    s += isFill
      ? `<path d="${p.d}" fill="${fill}" stroke="none"/>`
      : `<path d="${p.d}" fill="none" stroke="${p.stroke}" stroke-width="${n(p.strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"${d.options.strokeLineDash ? ` stroke-dasharray="${d.options.strokeLineDash.join(' ')}"` : ''}/>`
  }
  return s
}

// Arrows are redrawn whenever what they are bound to moves; a small cache keeps a drag cheap.
const cache = new Map<string, string>()
function cached(key: string, make: () => string): string {
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const v = make()
  if (cache.size > 800) cache.delete(cache.keys().next().value!)
  cache.set(key, v)
  return v
}

/** A rectangle with softly rounded corners, the way Excalidraw draws them by default. */
export function sketchRect(id: string, b: { x: number; y: number; w: number; h: number }, p: Paint): string {
  const r = Math.min(8, b.w / 4, b.h / 4)
  const { x, y, w, h } = b
  const d = `M${x + r} ${y}L${x + w - r} ${y}Q${x + w} ${y} ${x + w} ${y + r}L${x + w} ${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}L${x + r} ${y + h}Q${x} ${y + h} ${x} ${y + h - r}L${x} ${y + r}Q${x} ${y} ${x + r} ${y}Z`
  return toSvg(gen.path(d, opts(seedOf(id), p)))
}

export function sketchEllipse(id: string, b: { x: number; y: number; w: number; h: number }, p: Paint): string {
  return toSvg(gen.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, opts(seedOf(id), p)))
}

/** An open or closed polyline of straight segments: table rules, a roof, a diamond. */
export function sketchPolyline(id: string, pts: Point[], p: Paint, closed = false): string {
  const arr = pts.map((q) => [q.x, q.y] as [number, number])
  return toSvg(closed ? gen.polygon(arr, opts(seedOf(id), p)) : gen.linearPath(arr, opts(seedOf(id), p)))
}

export function sketchArrow(id: string, pts: Point[], head: string | null, p: Paint): string {
  const key = `${id}|${pts.map((q) => `${n(q.x)},${n(q.y)}`).join(' ')}|${head ?? ''}|${p.stroke}|${p.width}|${p.dash ? 1 : 0}`
  return cached(key, () => {
    const arr = pts.map((q) => [q.x, q.y] as [number, number])
    const seed = seedOf(id)
    // A long shaft bows more than a short one in roughjs; arrows read better nearly straight.
    let s = toSvg(gen.linearPath(arr, { ...opts(seed, p), bowing: 0.5 }))
    if (head) s += toSvg(gen.path(head, { ...opts(seed + 1, { ...p, dash: false }), roughness: 0.6 }))
    return s
  })
}

/**
 * The corners of a mark made of a few straight segments (a table rule, a roof, an axis), or null
 * for a sampled curve or a hand-drawn line. Points on a straight run are dropped, so a polyline
 * whose corners were pinned with extra points still counts.
 */
export function straightCorners(pts: Point[]): Point[] | null {
  if (pts.length < 2) return null
  const out: Point[] = [pts[0]!]
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]!, b = pts[i]!, c = pts[i + 1]!
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy)
    if (lu < 1e-6) continue
    if (lv < 1e-6) continue
    if (Math.abs(ux * vy - uy * vx) / (lu * lv) < 0.035 && ux * vx + uy * vy > 0) continue
    out.push(b)
  }
  out.push(pts[pts.length - 1]!)
  return out.length <= 10 ? out : null
}

/** SVG path for a perfect-freehand outline: quadratic curves through the outline's midpoints. */
export function outlinePath(outline: number[][]): string {
  const len = outline.length
  if (len < 4) return ''
  let a = outline[0]!, b = outline[1]!
  const c = outline[2]!
  let d = `M${n(a[0]!)},${n(a[1]!)} Q${n(b[0]!)},${n(b[1]!)} ${n((b[0]! + c[0]!) / 2)},${n((b[1]! + c[1]!) / 2)} T`
  for (let i = 2; i < len - 1; i++) {
    a = outline[i]!
    b = outline[i + 1]!
    d += `${n((a[0]! + b[0]!) / 2)},${n((a[1]! + b[1]!) / 2)} `
  }
  return d + 'Z'
}

/** The person's pen as a marker: width swells and thins with speed, ends taper. */
export function freehandPath(pts: Point[], width: number, done = true): string {
  const outline = getStroke(pts.map((q) => [q.x, q.y]), {
    size: width * 2,
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.4,
    simulatePressure: true,
    start: { taper: 0, cap: true },
    end: { taper: 0, cap: true },
    last: done,
  })
  return outlinePath(outline)
}
