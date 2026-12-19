/**
 * Turns SVG path data into polylines the board can store as ink. Curves and arcs are sampled
 * densely enough to read as smooth at board scale. Pure, so the browser and tests share it.
 */
import svgpath from 'svgpath'

export type Pt = { x: number; y: number }
export type SubPath = { points: Pt[]; closed: boolean }

const MAX_POINTS = 6000

/**
 * Board ink renders as a smoothed stroke, which would melt a rectangle into a lens and an
 * L-shaped axis into a swoop. Wherever the line turns sharply, a point just before and just
 * after the turn pins it, so straight edges stay straight and corners stay corners.
 */
export function pinCorners(pts: Pt[], minTurnDeg = 28, reach = 1.2): Pt[] {
  if (pts.length < 3) return pts
  const out: Pt[] = [pts[0]!]
  const cos = Math.cos((minTurnDeg * Math.PI) / 180)
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!, b = pts[i]!, c = pts[i + 1]!
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y)
    if (l1 < 0.01 || l2 < 0.01) { out.push(b); continue }
    const dot = ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (l1 * l2)
    if (dot >= cos) { out.push(b); continue }
    const u = Math.min(0.5, reach / l1), v = Math.min(0.5, reach / l2)
    out.push({ x: b.x - (b.x - a.x) * u, y: b.y - (b.y - a.y) * u }, b, { x: b.x + (c.x - b.x) * v, y: b.y + (c.y - b.y) * v })
  }
  out.push(pts[pts.length - 1]!)
  return out
}

/** Throws on path data that cannot be parsed. Sub-paths with fewer than two points are dropped. */
export function svgToPolylines(d: string, opts: { scale?: number; dx?: number; dy?: number } = {}): SubPath[] {
  const k = opts.scale ?? 1, dx = opts.dx ?? 0, dy = opts.dy ?? 0
  const out: SubPath[] = []
  let cur: Pt[] = []
  let total = 0
  let start: Pt = { x: 0, y: 0 }
  const P = (x: number, y: number): Pt => ({ x: Math.round((x * k + dx) * 10) / 10, y: Math.round((y * k + dy) * 10) / 10 })
  const flush = (closed: boolean) => {
    if (cur.length > 1) out.push({ points: pinCorners(closed ? [...cur, cur[0]!] : cur), closed })
    cur = []
  }
  const add = (p: Pt) => {
    if (total++ < MAX_POINTS) cur.push(p)
  }
  /** Sample count from the control polygon's length, so small curves stay cheap and big ones smooth. */
  const steps = (len: number) => Math.max(4, Math.min(48, Math.ceil((len * k) / 6)))
  const parsed = svgpath(d)
  const err = (parsed as unknown as { err?: string }).err
  if (err) throw new Error(err)
  parsed.abs().unarc().unshort().iterate((seg, _i, x0, y0) => {
    const c = seg[0]
    if (c === 'M') {
      flush(false)
      start = { x: seg[1]!, y: seg[2]! }
      add(P(start.x, start.y))
    } else if (c === 'L') add(P(seg[1]!, seg[2]!))
    else if (c === 'H') add(P(seg[1]!, y0))
    else if (c === 'V') add(P(x0, seg[1]!))
    else if (c === 'C') {
      const [, x1, y1, x2, y2, x, y] = seg as [string, number, number, number, number, number, number]
      const n = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2))
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t
        add(P(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y))
      }
    } else if (c === 'Q') {
      const [, x1, y1, x, y] = seg as [string, number, number, number, number]
      const n = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x - x1, y - y1))
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t
        add(P(u * u * x0 + 2 * u * t * x1 + t * t * x, u * u * y0 + 2 * u * t * y1 + t * t * y))
      }
    } else if (c === 'Z' || c === 'z') {
      flush(true)
      // A path may continue after Z from the sub-path's start.
      add(P(start.x, start.y))
    }
  })
  flush(false)
  return out
}

/** Polylines for path data that is still arriving: the unfinished tail is cut back to the last whole command. */
export function partialPolylines(d: string, opts: { scale?: number; dx?: number; dy?: number } = {}): SubPath[] {
  let s = d.replace(/[\s,]*[-+.\deE]*$/, '')
  for (let i = 0; i < 4 && s.length > 3; i++) {
    try {
      return svgToPolylines(s, opts)
    } catch {
      const cut = s.search(/[A-Za-z][^A-Za-z]*$/)
      if (cut <= 0) break
      s = s.slice(0, cut)
    }
  }
  return []
}
