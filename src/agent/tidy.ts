/**
 * Tidy: a code-side cleanup of what the collaborator just drew, run once when its turn ends.
 * Models place things by eye in numbers, so a row of boxes is a few units off, sizes differ
 * for no reason, an arrow stops just short of its box and a label sits on a line. Each fix
 * here is small, only touches the turn's own marks, and is skipped when it would make a new
 * overlap. Order matters: bind loose arrow ends first, so arrows follow when boxes move.
 */
import type { Change } from '../board/commands.ts'
import { translateItem } from '../board/commands.ts'
import { arrowLabelBox, arrowPoints, centre, intersects, pad, polylineHitsRect, projectOnPolyline, segmentsIntersect, solidBounds, type Measurer } from '../board/geometry.ts'
import type { ArrowItem, Board, Id, Item, Point, Rect } from '../board/types.ts'
import { labelOf } from './liveOps.ts'

/** Centres this close share a row or column. */
const ALIGN_TOL = 14
/** Sizes within this ratio are meant to be equal. */
const SIZE_RATIO = 1.3
/** Gaps within this ratio are meant to be even. */
const GAP_RATIO = 1.25
/** A loose arrow end this close to a box is meant to touch it. */
const BIND_DIST = 20
/** A stroke end this close to another stroke is meant to meet it. */
const JOIN_DIST = 14
/** The least room between neighbours in a row. */
const MIN_GAP = 16

type Node = { shape: Id; members: Id[] }
type Work = { board: Board; touched: Map<Id, Change['action']>; m: Measurer; mine: Set<Id> }

const isShape = (it: Item | undefined): it is Extract<Item, { kind: 'rect' | 'ellipse' }> => it?.kind === 'rect' || it?.kind === 'ellipse'

function put(w: Work, it: Item, action: Change['action']): void {
  w.board = { ...w.board, items: { ...w.board.items, [it.id]: it } }
  if (!w.touched.has(it.id)) w.touched.set(it.id, action)
}

function boundsOfIds(w: Work, ids: Id[]): Rect {
  const rs = ids.map((id) => w.board.items[id]).filter((it): it is Exclude<Item, ArrowItem> => !!it && it.kind !== 'arrow').map((it) => solidBounds(it, w.m))
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }
}

/** Solid items (not arrows) other than `skip`, that a moved node must not land on. */
function solids(w: Work, skip: Set<Id>): Rect[] {
  const out: Rect[] = []
  for (const id of w.board.order) {
    const it = w.board.items[id]
    if (!it || it.kind === 'arrow' || skip.has(id)) continue
    out.push(solidBounds(it, w.m))
  }
  return out
}

const inside = (o: Rect, i: Rect) => i.x >= o.x - 0.5 && i.y >= o.y - 0.5 && i.x + i.w <= o.x + o.w + 0.5 && i.y + i.h <= o.y + o.h + 0.5

/** The boxes on the board that hold `r` (a phone frame, a card), apart from `skip`. */
function holders(w: Work, r: Rect, skip: Set<Id>): Rect[] {
  const out: Rect[] = []
  for (const id of w.board.order) {
    const it = w.board.items[id]
    if (isShape(it) && !skip.has(id) && inside(it.box, r) && (it.box.w > r.w || it.box.h > r.h)) out.push(it.box)
  }
  return out
}

/** A change is fine when it lands on nothing it was clear of and leaves no box it was in. */
function fits(w: Work, skip: Set<Id>, was: Rect, now: Rect): boolean {
  if (solids(w, skip).some((r) => intersects(pad(now, 4), r) && !intersects(pad(was, 4), r))) return false
  return holders(w, was, skip).every((h) => inside(h, now))
}

/** Moves a node, unless that puts it on something it was clear of or out of the box it sits in. */
function moveNode(w: Work, n: Node, dx: number, dy: number): boolean {
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return false
  const was = boundsOfIds(w, n.members)
  if (!fits(w, new Set(n.members), was, { ...was, x: was.x + dx, y: was.y + dy })) return false
  for (const id of n.members) put(w, translateItem(w.board.items[id]!, dx, dy), 'move')
  return true
}

/** Groups values that sit within `tol` of their cluster's running mean. */
function clusters<T>(xs: T[], key: (t: T) => number, tol: number): T[][] {
  const sorted = [...xs].sort((a, b) => key(a) - key(b))
  const out: T[][] = []
  for (const x of sorted) {
    const last = out[out.length - 1]
    const mean = last ? last.reduce((s, t) => s + key(t), 0) / last.length : 0
    if (last && Math.abs(key(x) - mean) <= tol) last.push(x)
    else out.push([x])
  }
  return out.filter((c) => c.length > 1)
}

const shapeBox = (w: Work, n: Node) => (w.board.items[n.shape] as Extract<Item, { kind: 'rect' | 'ellipse' }>).box

/** 1. Loose arrow ends that stop at (or just inside) a box are bound to it. */
function bindLooseEnds(w: Work): void {
  const shapes = w.board.order.map((id) => w.board.items[id]).filter(isShape)
  for (const id of w.mine) {
    const a = w.board.items[id]
    if (a?.kind !== 'arrow') continue
    let next: ArrowItem = a
    for (const end of ['from', 'to'] as const) {
      const ep = next[end]
      if (ep.type !== 'point') continue
      const other = next[end === 'from' ? 'to' : 'from']
      let best: { id: Id; d: number } | null = null
      for (const s of shapes) {
        if (other.type === 'bound' && other.itemId === s.id) continue
        const b = s.box
        const dx = Math.max(b.x - ep.p.x, 0, ep.p.x - (b.x + b.w)), dy = Math.max(b.y - ep.p.y, 0, ep.p.y - (b.y + b.h))
        const outside = Math.hypot(dx, dy)
        const inside = dx === 0 && dy === 0 ? Math.min(ep.p.x - b.x, b.x + b.w - ep.p.x, ep.p.y - b.y, b.y + b.h - ep.p.y) : 0
        const d = outside || inside
        // Deep inside a box is a choice (an arrow pointing into a region), not a near miss.
        if (d <= BIND_DIST && (!best || d < best.d)) best = { id: s.id, d }
      }
      if (best) next = { ...next, [end]: { type: 'bound', itemId: best.id, side: 'auto' } }
    }
    if (next !== a && !(next.from.type === 'bound' && next.to.type === 'bound' && next.from.itemId === next.to.itemId)) put(w, next, 'bind')
  }
}

/** The turn's boxes, each with its label. */
function nodes(w: Work): Node[][] {
  const contains = (o: Rect, i: Rect) => i.x >= o.x - 1 && i.y >= o.y - 1 && i.x + i.w <= o.x + o.w + 1 && i.y + i.h <= o.y + o.h + 1 && (i.w < o.w || i.h < o.h)
  const shapes = [...w.mine].map((id) => w.board.items[id]).filter(isShape)
  const parts = new Map<Id | null, Node[]>()
  for (const it of shapes) {
    // A box in a group with other drawing (a sketch, a table) moves with it, not on its own.
    if (it.groupId && w.board.order.some((o) => o !== it.id && w.board.items[o]!.groupId === it.groupId && w.board.items[o]!.kind !== 'text')) continue
    // A frame around other marks (a phone, a region) is a container, not one of a row.
    if ([...w.mine].some((o) => { const x = w.board.items[o]; return o !== it.id && !!x && x.kind !== 'arrow' && x.groupId !== it.groupId && contains(it.box, solidBounds(x, w.m)) })) continue
    // Siblings are boxes inside the same container.
    const parent = shapes.filter((p) => p.id !== it.id && contains(p.box, it.box)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0]?.id ?? null
    const label = labelOf(w.board, it)
    const list = parts.get(parent) ?? []
    list.push({ shape: it.id, members: label ? [it.id, label] : [it.id] })
    parts.set(parent, list)
  }
  return [...parts.values()].filter((l) => l.length > 1)
}

/** 2. Boxes whose centres nearly line up are put on one line. */
function align(w: Work, ns: Node[], axis: 'x' | 'y'): void {
  const len = axis === 'x' ? 'w' : 'h'
  const anchors = [(n: Node) => shapeBox(w, n)[axis], (n: Node) => centre(shapeBox(w, n))[axis], (n: Node) => shapeBox(w, n)[axis] + shapeBox(w, n)[len]]
  for (const group of clusters(ns, anchors[1]!, ALIGN_TOL * 2)) {
    // Line up on whichever edge they nearly share already: bars stand on one baseline, a row of cards shares a centre.
    const spread = (f: (n: Node) => number) => { const v = group.map(f); return Math.max(...v) - Math.min(...v) }
    const best = anchors.reduce((a, b) => (spread(b) < spread(a) ? b : a))
    const s = spread(best)
    if (s < 0.5 || s > ALIGN_TOL) continue
    const vs = group.map(best).sort((a, b) => a - b)
    const target = vs[Math.floor(vs.length / 2)]!
    for (const n of group) moveNode(w, n, axis === 'x' ? target - best(n) : 0, axis === 'y' ? target - best(n) : 0)
  }
}

/** 3. Boxes of one kind in a row share a height (and in a column a width), grown about their centre. */
function equalise(w: Work, ns: Node[], axis: 'x' | 'y'): void {
  const along = axis === 'y' ? 'h' : 'w'
  // Only labelled boxes (cards, buttons): an unlabelled box's size can be the point, like a bar in a chart.
  // A box in a row is sized with its row; matching it to a column as well would undo that (a child under a wider parent).
  const inRow = new Set(axis === 'x' ? lines(w, ns, 'y').flat().map((n) => n.shape) : [])
  const labelled = ns.filter((n) => n.members.length > 1 && !inRow.has(n.shape))
  const done = new Set<Id>()
  // Grown about the edge (or centre) they already share, so the row stays lined up.
  for (const keep of [0, 0.5, 1]) {
    const at = (n: Node) => shapeBox(w, n)[axis] + shapeBox(w, n)[along] * keep
    for (const group of clusters(labelled.filter((n) => !done.has(n.shape)), at, 1)) {
      for (const kind of ['rect', 'ellipse'] as const) {
        const same = group.filter((n) => w.board.items[n.shape]!.kind === kind)
        if (same.length < 2) continue
        const sizes = same.map((n) => shapeBox(w, n)[along])
        const max = Math.max(...sizes)
        if (max / Math.min(...sizes) > SIZE_RATIO) continue
        for (const n of same) {
          done.add(n.shape)
          const s = w.board.items[n.shape] as Extract<Item, { kind: 'rect' | 'ellipse' }>
          const grow = max - s.box[along]
          if (grow < 1) continue
          const box = { ...s.box, [axis]: s.box[axis] - grow * keep, [along]: max }
          if (!fits(w, new Set(n.members), s.box, box)) continue
          put(w, { ...s, box }, 'resize')
          // The label stays centred in its box.
          const shift = grow * (0.5 - keep)
          if (Math.abs(shift) < 0.01) continue
          for (const m of n.members.slice(1)) put(w, translateItem(w.board.items[m]!, axis === 'x' ? shift : 0, axis === 'y' ? shift : 0), 'move')
        }
      }
    }
  }
}

/** Rows (cross = 'y') or columns (cross = 'x'): boxes that share a top, centre or bottom edge exactly. */
function lines(w: Work, ns: Node[], cross: 'x' | 'y'): Node[][] {
  const len = cross === 'x' ? 'w' : 'h'
  const taken = new Set<Id>()
  const out: Node[][] = []
  for (const k of [0.5, 0, 1]) {
    for (const g of clusters(ns.filter((n) => !taken.has(n.shape)), (n) => shapeBox(w, n)[cross] + shapeBox(w, n)[len] * k, 1)) {
      for (const n of g) taken.add(n.shape)
      out.push(g)
    }
  }
  return out
}

/** The gap two neighbours need: room to breathe, and room for the label of an arrow between them. */
function needed(w: Work, a: Id, b: Id, axis: 'x' | 'y'): number {
  let need = MIN_GAP
  for (const id of w.board.order) {
    const it = w.board.items[id]!
    if (it.kind !== 'arrow' || !it.label || it.from.type !== 'bound' || it.to.type !== 'bound') continue
    const ends = [it.from.itemId, it.to.itemId]
    if (!(ends.includes(a) && ends.includes(b))) continue
    const lb = w.m.label(it.label)
    need = Math.max(need, (axis === 'x' ? lb.w : lb.h) + 36)
  }
  return need
}

/** Moves everything of the turn's that starts at or past `from` along the axis (boxes overlapping a row, labels squeezed between boxes). */
function shiftFrom(w: Work, axis: 'x' | 'y', from: number, by: number, scope: Rect | null): boolean {
  const moves: Item[] = []
  for (const id of w.mine) {
    const it = w.board.items[id]
    if (!it) continue
    const next = translateItem(it, axis === 'x' ? by : 0, axis === 'y' ? by : 0)
    if (it.kind === 'arrow') {
      const pts = [it.from, it.to].flatMap((e) => (e.type === 'point' ? [e.p] : [])).concat(it.bends)
      if (pts.length && pts.every((p) => p[axis] >= from - 1)) moves.push(next)
      continue
    }
    const r = solidBounds(it, w.m)
    if (r[axis] < from - 1 || (scope && !inside(scope, r))) continue
    // Inside a box, everything must still fit in it; otherwise leave the row as drawn.
    if (scope && !inside(scope, solidBounds(next as Exclude<Item, ArrowItem>, w.m))) return false
    moves.push(next)
  }
  for (const it of moves) put(w, it, 'move')
  return true
}

/** 4. Neighbours in a row (or column) that overlap, or are too close for the label between them, are pushed apart, and everything beyond moves with them. */
function pushApart(w: Work, ns: Node[], axis: 'x' | 'y'): void {
  const cross = axis === 'x' ? 'y' : 'x', len = axis === 'x' ? 'w' : 'h'
  for (const group of lines(w, ns, cross)) {
    const row = [...group].sort((a, b) => shapeBox(w, a)[axis] - shapeBox(w, b)[axis])
    for (let i = 1; i < row.length; i++) {
      const a = shapeBox(w, row[i - 1]!), b = shapeBox(w, row[i]!)
      const gap = b[axis] - (a[axis] + a[len])
      const need = needed(w, row[i - 1]!.shape, row[i]!.shape, axis)
      const deficit = need - gap
      // Only fix what is broken: an overlap, or a label with no room. A tight gap someone chose (stacked bars) stays.
      if (deficit < 6 || (gap >= -1 && need === MIN_GAP)) continue
      // The box's whole column moves with it, so columns stay columns.
      const from = Math.min(...ns.filter((n) => Math.abs(centre(shapeBox(w, n))[axis] - centre(b)[axis]) <= 1).map((n) => shapeBox(w, n)[axis]))
      // Inside a frame, only what is in that frame moves, and only if it still fits.
      const scope = holders(w, b, new Set([row[i]!.shape])).sort((p, q) => p.w * p.h - q.w * q.h)[0] ?? null
      shiftFrom(w, axis, from, deficit, scope)
    }
  }
}

/** 5. Three or more boxes in a row (or column) with nearly even gaps get exactly even gaps. */
function space(w: Work, ns: Node[], axis: 'x' | 'y'): void {
  const cross = axis === 'x' ? 'y' : 'x'
  const lo = axis, len = axis === 'x' ? 'w' : 'h'
  for (const group of lines(w, ns, cross)) {
    if (group.length < 3) continue
    // Moving a box along breaks any line it shares the other way (a tree level, a grid row): leave those.
    const others = new Set(lines(w, ns, axis).filter((g) => g.some((n) => !group.includes(n))).flat().map((n) => n.shape))
    if (group.some((n) => others.has(n.shape))) continue
    const row = [...group].sort((a, b) => shapeBox(w, a)[lo] - shapeBox(w, b)[lo])
    const gaps = row.slice(1).map((n, i) => shapeBox(w, n)[lo] - (shapeBox(w, row[i]!)[lo] + shapeBox(w, row[i]!)[len]))
    if (gaps.some((g) => g <= 8)) continue
    const max = Math.max(...gaps), min = Math.min(...gaps)
    if (max - min < 3 || max / min > GAP_RATIO) continue
    // Even out to the widest gap: never squeeze a gap something was drawn into.
    const even = max
    let at = shapeBox(w, row[0]!)[lo] + shapeBox(w, row[0]!)[len]
    for (const n of row.slice(1)) {
      const d = at + even - shapeBox(w, n)[lo]
      moveNode(w, n, axis === 'x' ? d : 0, axis === 'y' ? d : 0)
      at = shapeBox(w, n)[lo] + shapeBox(w, n)[len]
    }
  }
}

/** Unit direction of a stroke at one end, pointing out of the stroke, from its last few units. */
function endDir(pts: Point[], atStart: boolean): Point {
  const seq = atStart ? pts : [...pts].reverse()
  const tip = seq[0]!
  let back = seq[1]!
  for (const p of seq.slice(1)) { back = p; if (Math.hypot(p.x - tip.x, p.y - tip.y) >= 10) break }
  const dx = tip.x - back.x, dy = tip.y - back.y, l = Math.hypot(dx, dy) || 1
  return { x: dx / l, y: dy / l }
}
const parallel = (a: Point, b: Point) => Math.abs(a.x * b.x + a.y * b.y) > 0.9

function onOutline(w: Work, p: Point): boolean {
  for (const id of w.board.order) {
    const it = w.board.items[id]
    if (!isShape(it)) continue
    const b = it.box
    if (it.kind === 'ellipse') {
      const rx = b.w / 2, ry = b.h / 2
      const k = Math.hypot((p.x - b.x - rx) / rx, (p.y - b.y - ry) / ry)
      if (Math.abs(k - 1) * Math.min(rx, ry) <= 3) return true
      continue
    }
    const nearX = Math.abs(p.x - b.x) <= 3 || Math.abs(p.x - b.x - b.w) <= 3
    const nearY = Math.abs(p.y - b.y) <= 3 || Math.abs(p.y - b.y - b.h) <= 3
    const inX = p.x >= b.x - 3 && p.x <= b.x + b.w + 3, inY = p.y >= b.y - 3 && p.y <= b.y + b.h + 3
    if ((nearX && inY) || (nearY && inX)) return true
  }
  return false
}

/** 6. An open stroke that ends just short of (or just past) another stroke is made to meet it. Dashes stay dashes. */
function joinStrokes(w: Work): void {
  const len = (pts: Point[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y), 0)
  const strokes = [...w.mine].map((id) => w.board.items[id]).filter((it): it is Extract<Item, { kind: 'ink' }> => it?.kind === 'ink' && it.points.length > 1 && len(it.points) > JOIN_DIST * 2.5)
  for (const s of strokes) {
    const cur = w.board.items[s.id] as Extract<Item, { kind: 'ink' }>
    const pts = [...cur.points]
    const first = pts[0]!, last = pts[pts.length - 1]!
    if (Math.hypot(first.x - last.x, first.y - last.y) < 2) continue // closed
    let changed = false
    for (const i of [0, pts.length - 1]) {
      const p = pts[i]!
      // An end already on a box's outline (the X in an image placeholder) is attached; leave it.
      if (onOutline(w, p)) continue
      const dir = endDir(pts, i === 0)
      let best: { point: Point; d: number } | null = null
      for (const o of strokes) {
        if (o.id === s.id) continue
        const op = (w.board.items[o.id] as Extract<Item, { kind: 'ink' }>).points
        // Meeting the other stroke's end reads as one line, unless the two run on in line (a dashed line).
        for (const [k, e] of [[0, op[0]!], [op.length - 1, op[op.length - 1]!]] as const) {
          const d = Math.hypot(e.x - p.x, e.y - p.y)
          if (d <= 0.5 || d > JOIN_DIST || parallel(dir, endDir(op, k === 0))) continue
          if (!best || d < best.d - 2) best = { point: e, d }
        }
        const pr = projectOnPolyline(p, op)
        if (pr.d <= 0.5 || pr.d > JOIN_DIST) continue
        // A stroke running alongside another is a parallel line, not a near miss.
        const near = op.reduce((acc, q, k) => (k && Math.hypot(q.x - pr.point.x, q.y - pr.point.y) < acc.d ? { d: Math.hypot(q.x - pr.point.x, q.y - pr.point.y), k } : acc), { d: Infinity, k: 1 })
        const a = op[near.k - 1]!, b = op[near.k]!
        const sl = Math.hypot(b.x - a.x, b.y - a.y) || 1
        if (parallel(dir, { x: (b.x - a.x) / sl, y: (b.y - a.y) / sl })) continue
        if (!best || pr.d < best.d - 2) best = { point: pr.point, d: pr.d }
      }
      if (best) { pts[i] = best.point; changed = true }
    }
    if (changed) put(w, { ...cur, points: pts }, 'editContent')
  }
}

/** What a free label must keep off: lines, arrows, other text, and the outlines of boxes. */
function hits(w: Work, id: Id, r: Rect): boolean {
  for (const oid of w.board.order) {
    if (oid === id) continue
    const o = w.board.items[oid]!
    if (o.kind === 'arrow') {
      const pts = arrowPoints(o, w.board, w.m)
      if (polylineHitsRect(pts, r)) return true
      const lb = arrowLabelBox(o, pts, w.m)
      if (lb && intersects(lb, r)) return true
    } else if (o.kind === 'ink') {
      if (o.points.length > 1 && polylineHitsRect(o.points, r)) return true
    } else if (o.kind === 'text') {
      if (intersects(solidBounds(o, w.m), r)) return true
    } else {
      // Inside a box is fine (a note in a region); across its outline is not.
      const b = o.box
      const inside = r.x >= b.x && r.y >= b.y && r.x + r.w <= b.x + b.w && r.y + r.h <= b.y + b.h
      if (intersects(b, r) && !inside) return true
    }
  }
  return false
}

/** 7. A free label sitting on a line, an arrow or other text is nudged to the nearest clear spot. */
function unstickLabels(w: Work): void {
  for (const id of w.mine) {
    const it = w.board.items[id]
    if (it?.kind !== 'text') continue
    // Box labels and table cells are laid out with their group.
    if (it.groupId && w.board.order.some((o) => o !== id && w.board.items[o]!.groupId === it.groupId)) continue
    const r = pad(solidBounds(it, w.m), 2)
    if (!hits(w, id, r)) continue
    const c = centre(r)
    const lines = w.board.order.flatMap((oid) => {
      const o = w.board.items[oid]!
      return oid === id ? [] : o.kind === 'ink' ? [o.points] : o.kind === 'arrow' ? [arrowPoints(o, w.board, w.m)] : []
    })
    // Crossing a line to get clear would put a label in the next region (out of the heart it names).
    const crosses = (to: Point) => lines.some((pts) => pts.slice(1).some((p, k) => segmentsIntersect(c, to, pts[k]!, p)))
    let found: Point | null = null
    let fallback: Point | null = null
    search: for (let d = 6; d <= 72; d += 6) {
      for (const [ux, uy] of [[0, -1], [0, 1], [1, 0], [-1, 0], [0.7, -0.7], [-0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]] as const) {
        const dx = ux * d, dy = uy * d
        // Land with a little air around it, not grazing the next line.
        if (hits(w, id, pad({ ...r, x: r.x + dx, y: r.y + dy }, 5))) continue
        if (!crosses({ x: c.x + dx, y: c.y + dy })) { found = { x: dx, y: dy }; break search }
        fallback ??= { x: dx, y: dy }
      }
    }
    found ??= fallback
    if (found) put(w, translateItem(it, found.x, found.y), 'move')
  }
}

/** The changes that tidy what `ids` (one turn's marks) drew. Empty when it is already tidy. */
export function tidy(board: Board, ids: Iterable<Id>, m: Measurer): Change[] {
  const mine = new Set([...ids].filter((id) => board.items[id]))
  if (!mine.size) return []
  const w: Work = { board, touched: new Map(), m, mine }
  bindLooseEnds(w)
  for (const ns of nodes(w)) {
    align(w, ns, 'y')
    align(w, ns, 'x')
  }
  for (const ns of nodes(w)) {
    pushApart(w, ns, 'x')
    pushApart(w, ns, 'y')
  }
  for (const ns of nodes(w)) {
    equalise(w, ns, 'y')
    equalise(w, ns, 'x')
    space(w, ns, 'x')
    space(w, ns, 'y')
  }
  joinStrokes(w)
  unstickLabels(w)
  return [...w.touched].map(([id, action]) => ({ id, after: w.board.items[id]!, action }))
}
