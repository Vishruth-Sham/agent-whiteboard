/**
 * Ink drawing programs (github.com/Vishruth-Sham/Ink). The model may answer with a short JavaScript
 * program in Ink's drawing language instead of a list of shapes. It runs in Ink's QuickJS sandbox
 * (no DOM, Node, network or timers; 1.2 s and 32 MB limits) on a throwaway in-memory Ink board,
 * and the resulting marks are flattened into an ordinary local "drawing" the board already knows
 * how to validate, place and undo. Nothing from Ink is persisted.
 */
import svgpath from 'svgpath'
import { DRAW_COLORS, type Drawing, type Shape } from '../shared/contracts.ts'

type InkNode = {
  id: string
  type: string
  matrix: [number, number, number, number, number, number]
  style: { fill?: string; stroke?: string; width?: number; dash?: number[]; opacity?: number }
  geometry: Record<string, unknown> & { d?: string }
  bounds: { x: number; y: number; width: number; height: number }
  children?: string[]
}
type InkBoard = { execute(src: string): unknown; inspect(): { objects: InkNode[] }; close(): void }

let BoardCtor: (new (file: string) => InkBoard) | null | undefined
async function loadInk(): Promise<new (file: string) => InkBoard> {
  if (BoardCtor === undefined) {
    try {
      const mod = (await import('ink-board/src/board.js' as string)) as { Board: new (file: string) => InkBoard }
      BoardCtor = mod.Board
    } catch {
      BoardCtor = null
    }
  }
  if (!BoardCtor) throw new InkError('Ink is not installed (npm install)')
  return BoardCtor
}

export class InkError extends Error {}

/** Run an Ink program on a fresh in-memory board and return its marks as a local drawing. */
export async function runInkProgram(source: string): Promise<Drawing> {
  const Board = await loadInk()
  const board = new Board(':memory:')
  try {
    try {
      board.execute(source)
    } catch (e) {
      throw new InkError(e instanceof Error ? e.message.split('\n')[0]!.slice(0, 300) : String(e))
    }
    const nodes = board.inspect().objects
    const drawing = inkToDrawing(nodes)
    if (!drawing.shapes.length) throw new InkError('The program drew nothing')
    return drawing
  } finally {
    board.close()
  }
}

// ---- colours: Ink takes any CSS colour, the board a small palette ------------------------
const PALETTE: Record<(typeof DRAW_COLORS)[number], [number, number, number]> = {
  blue: [35, 77, 134], red: [192, 57, 43], green: [46, 125, 79], orange: [194, 106, 18],
  purple: [106, 63, 181], gray: [107, 112, 120], black: [35, 40, 45],
}
const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00', blue: '#0000ff',
  navy: '#000080', teal: '#008080', cyan: '#00ffff', aqua: '#00ffff', orange: '#ffa500', yellow: '#ffd700', gold: '#ffd700',
  purple: '#800080', violet: '#8a2be2', magenta: '#ff00ff', pink: '#ff69b4', brown: '#8b4513', gray: '#808080',
  grey: '#808080', silver: '#c0c0c0', darkgray: '#a9a9a9', lightgray: '#d3d3d3', crimson: '#dc143c', tomato: '#ff6347',
  coral: '#ff7f50', salmon: '#fa8072', maroon: '#800000', olive: '#808000', indigo: '#4b0082', skyblue: '#87ceeb',
  steelblue: '#4682b4', royalblue: '#4169e1', darkblue: '#00008b', darkgreen: '#006400', forestgreen: '#228b22',
  darkred: '#8b0000', darkorange: '#ff8c00', slategray: '#708090', dimgray: '#696969', tan: '#d2b48c', beige: '#f5f5dc',
}
const INK_DEFAULT = '#202634'

function rgb(c: string): [number, number, number] | null {
  let h = c.trim().toLowerCase()
  if (NAMED[h]) h = NAMED[h]!
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(h)
  if (!m) return null
  let hex = m[1]!
  if (hex.length <= 4) hex = [...hex.slice(0, 3)].map((x) => x + x).join('')
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)]
}
/** Nearest palette colour. Ink's default ink maps to the agent's blue; white and near-white to none. */
export function paletteOf(c: string | undefined): (typeof DRAW_COLORS)[number] | undefined {
  if (!c || c === 'none' || c === 'transparent') return undefined
  if (c.toLowerCase() === INK_DEFAULT) return 'blue'
  const v = rgb(c)
  if (!v) return 'blue'
  if (Math.min(...v) > 235) return undefined
  let best: (typeof DRAW_COLORS)[number] = 'blue'
  let bd = Infinity
  // Compare hue-ish direction, not only distance, so light tints still pick their family.
  const norm = (a: number[]) => { const m = Math.max(1, ...a); return a.map((x) => x / m) }
  const nv = norm(v)
  for (const [name, p] of Object.entries(PALETTE) as Array<[(typeof DRAW_COLORS)[number], [number, number, number]]>) {
    const np = norm(p)
    const d = np.reduce((s, x, i) => s + (x - nv[i]!) ** 2, 0) + 0.15 * p.reduce((s, x, i) => s + ((x - v[i]!) / 255) ** 2, 0)
    if (d < bd) { bd = d; best = name }
  }
  return best
}

// ---- geometry -------------------------------------------------------------------------
type P = { x: number; y: number }
const apply = ([a, b, c, d, e, f]: InkNode['matrix'], p: P): P => ({ x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f })
const r1 = (v: number) => Math.round(v * 10) / 10

/** Sample SVG path data into polylines (one per subpath), in local units. */
export function samplePath(d: string, steps = 12): Array<{ pts: P[]; closed: boolean }> {
  const out: Array<{ pts: P[]; closed: boolean }> = []
  let cur: P[] = []
  let at: P = { x: 0, y: 0 }
  let start: P = at
  const flush = (closed: boolean) => { if (cur.length > 1) out.push({ pts: cur, closed }); cur = [] }
  svgpath(d).abs().unarc().unshort().iterate((seg) => {
    const [cmd, ...a] = seg as [string, ...number[]]
    switch (cmd) {
      case 'M': flush(false); at = start = { x: a[0]!, y: a[1]! }; cur = [at]; break
      case 'L': at = { x: a[0]!, y: a[1]! }; cur.push(at); break
      case 'H': at = { x: a[0]!, y: at.y }; cur.push(at); break
      case 'V': at = { x: at.x, y: a[0]! }; cur.push(at); break
      case 'Q': {
        const p0 = at, c = { x: a[0]!, y: a[1]! }, p1 = { x: a[2]!, y: a[3]! }
        for (let i = 1; i <= steps; i++) { const t = i / steps, u = 1 - t; cur.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p1.y }) }
        at = p1
        break
      }
      case 'C': {
        const p0 = at, c1 = { x: a[0]!, y: a[1]! }, c2 = { x: a[2]!, y: a[3]! }, p1 = { x: a[4]!, y: a[5]! }
        for (let i = 1; i <= steps; i++) {
          const t = i / steps, u = 1 - t
          cur.push({ x: u ** 3 * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * p1.x, y: u ** 3 * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * p1.y })
        }
        at = p1
        break
      }
      case 'Z': if (cur.length) cur.push(start); at = start; flush(true); cur = []; break
    }
  })
  flush(false)
  return out
}

function ellipsePts(rx: number, ry: number, n = 48): P[] {
  return Array.from({ length: n + 1 }, (_, i) => ({ x: rx * Math.cos((2 * Math.PI * i) / n), y: ry * Math.sin((2 * Math.PI * i) / n) }))
}

/** Flatten Ink nodes into board drawing shapes, normalised so the drawing starts near (0, 0). */
export function inkToDrawing(nodes: InkNode[]): Drawing {
  const shapes: Shape[] = []
  for (const n of nodes) {
    if (n.children) continue
    const m = n.matrix
    const axisAligned = Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9
    const color = paletteOf(n.style.stroke)
    const fill = paletteOf(n.style.fill)
    const width = Math.min(12, Math.max(0.5, (n.style.width ?? 2) * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) * 0.9))
    const dashed = !!n.style.dash?.length
    const g = n.geometry
    const poly = (pts: P[], closed: boolean) => {
      const w = pts.map((p) => apply(m, p))
      // Board paths are limited in size: thin very long polylines evenly.
      const k = Math.ceil(w.length / 900)
      const thin = k > 1 ? w.filter((_, i) => i % k === 0 || i === w.length - 1) : w
      if (thin.length < 2) return
      shapes.push({
        type: 'path', points: thin.flatMap((p) => [r1(p.x), r1(p.y)]),
        ...(closed ? { closed: true } : {}), ...(dashed ? { dashed: true } : {}),
        ...(color ? { color } : {}), ...(closed && fill ? { fill } : {}), width,
      })
    }
    switch (n.type) {
      case 'text': {
        const b = n.bounds
        const size = Number(g.size ?? 18) * Math.sqrt(Math.abs(m[0] * m[3]))
        const ink = paletteOf(n.style.fill) ?? 'blue'
        shapes.push({
          type: 'text', x: r1(b.x), y: r1(b.y - 2), content: String(g.text ?? '').slice(0, 360) || ' ',
          size: size <= 15 ? 'small' : size <= 22 ? 'normal' : 'large', color: ink,
          width: Math.min(1200, Math.max(40, Math.ceil(b.width * 1.25 + 16))),
        })
        break
      }
      case 'point':
      case 'circle':
      case 'ellipse': {
        const rx = Number(g.rx ?? g.r), ry = Number(g.ry ?? g.r)
        if (axisAligned) {
          const c = apply(m, { x: 0, y: 0 })
          const w = Math.abs(rx * m[0]) * 2, h = Math.abs(ry * m[3]) * 2
          const solid = n.type === 'point' ? (fill ?? color ?? 'blue') : fill
          shapes.push({ type: 'ellipse', x: r1(c.x - w / 2), y: r1(c.y - h / 2), w: Math.max(0.5, r1(w)), h: Math.max(0.5, r1(h)), ...(color ? { color } : solid ? { color: solid } : {}), ...(solid ? { fill: solid } : {}), width })
        } else poly(ellipsePts(rx, ry), true)
        break
      }
      case 'rect': {
        const w0 = Number(g.width), h0 = Number(g.height)
        if (axisAligned) {
          const c = apply(m, { x: 0, y: 0 })
          const w = Math.abs(w0 * m[0]), h = Math.abs(h0 * m[3])
          shapes.push({ type: 'rect', x: r1(c.x - w / 2), y: r1(c.y - h / 2), w: Math.max(0.5, r1(w)), h: Math.max(0.5, r1(h)), ...(color ? { color } : {}), ...(fill ? { fill } : {}), width })
        } else poly([{ x: -w0 / 2, y: -h0 / 2 }, { x: w0 / 2, y: -h0 / 2 }, { x: w0 / 2, y: h0 / 2 }, { x: -w0 / 2, y: h0 / 2 }, { x: -w0 / 2, y: -h0 / 2 }], true)
        break
      }
      default:
        if (typeof g.d === 'string') for (const sp of samplePath(g.d)) poly(sp.pts, sp.closed || n.type === 'polygon')
    }
  }
  // Local drawings are placed by their bounds, but keep coordinates small and positive anyway.
  let minX = Infinity, minY = Infinity
  for (const s of shapes) {
    if (s.type === 'path') for (let i = 0; i < s.points.length; i += 2) { minX = Math.min(minX, s.points[i]!); minY = Math.min(minY, s.points[i + 1]!) }
    else if (s.type !== 'arrow') { minX = Math.min(minX, s.x); minY = Math.min(minY, s.y) }
  }
  const dx = Number.isFinite(minX) ? -minX : 0, dy = Number.isFinite(minY) ? -minY : 0
  const moved = shapes.map((s): Shape => {
    if (s.type === 'path') return { ...s, points: s.points.map((v, i) => r1(v + (i % 2 ? dy : dx))) }
    if (s.type === 'arrow') return s
    return { ...s, x: r1(s.x + dx), y: r1(s.y + dy) }
  })
  return { space: 'local', shapes: moved }
}
