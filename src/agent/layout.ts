/**
 * Local composition and placement (brief §12). The model picks content and a
 * coarse grid; this module measures real text, finds a free region near the
 * anchor, routes connectors and returns ordinary board items. It never moves
 * or resizes anything that already exists.
 */
import type { Block, Link, Proposal } from '../../shared/contracts.ts'
import { AGENT_INK, agentStyle, type ItemDraft } from '../board/commands.ts'
import {
  arrowLabelBox,
  arrowPoints,
  boundsOf,
  centre,
  intersects,
  itemTouchesRect,
  pad,
  polylineLength,
  projectOnPolyline,
  rectDistance,
  segmentHitsRect,
  translate,
  union,
  type Measurer,
} from '../board/geometry.ts'
import { newId, type ArrowItem, type Board, type Endpoint, type Id, type Item, type Point, type Rect, type TextItem } from '../board/types.ts'
import { draft } from '../board/commands.ts'
import { ASSUME_FILL, ASSUME_INK } from '../render/styles.ts'

export const GAP = 48
const STEP = 48
const MAX_STEPS = 10
const CLEARANCE = 14
const SHAPE_PAD = 16

type Side = 'right' | 'below' | 'left' | 'above'
export type Composition = {
  /** Items in local coordinates; the union's top-left is (0,0). */
  items: ItemDraft[]
  size: { w: number; h: number }
  /** Block key -> id of the item connectors bind to, and its local rect. */
  blocks: Map<string, { bindId: Id; textId: Id; rect: Rect }>
  internal: Array<{ link: Link; id: Id }>
  external: Link[]
  stacked: boolean
}

const fontFor = (b: Block) => (b.role === 'answer' ? 22 : b.role === 'label' ? 14 : 17)

function blockText(b: Block, wrap: number, groupId: Id | undefined, m: Measurer): { item: Extract<ItemDraft, { kind: 'text' }>; size: { w: number; h: number } } {
  const assumption = b.role === 'assumption'
  const base = {
    id: newId('i'),
    kind: 'text' as const,
    at: { x: 0, y: 0 },
    source: b.content,
    fontSize: fontFor(b),
    role: b.role,
    style: assumption ? { ink: ASSUME_INK, fill: ASSUME_FILL, strokeWidth: 1.8 } : agentStyle(),
    ...(groupId ? { groupId } : {}),
  }
  if (b.visual === 'math') {
    // Formulas never wrap or clip: measure the natural width and store it.
    const probe = { ...base, format: 'math' as const, width: 2400 }
    const s = m.text(probe)
    return { item: { ...probe, width: Math.min(2400, Math.ceil(s.w) + 2) }, size: s }
  }
  const probe = { ...base, format: 'rich' as const, width: wrap }
  const s = m.text(probe)
  // Keep the full wrap width so a later human edit can grow the line; rendering shrinks to content.
  return { item: probe, size: s }
}

/** Measure blocks and lay them out on the compacted grid. Pure given a Measurer. */
export function compose(p: Proposal, m: Measurer, opts: { stack?: boolean } = {}): Composition {
  const rows = [...new Set(p.blocks.map((b) => b.row))].sort((a, b) => a - b)
  const cols = [...new Set(p.blocks.map((b) => b.col))].sort((a, b) => a - b)
  const stacked = !!opts.stack && cols.length > 1
  // Stable row-major order when stacking two columns on a narrow view.
  const ordered = [...p.blocks].sort((a, b) => a.row - b.row || a.col - b.col)
  const cellOf = (b: Block) =>
    stacked ? { r: ordered.indexOf(b), c: 0 } : { r: rows.indexOf(b.row), c: cols.indexOf(b.col) }
  const nRows = stacked ? ordered.length : rows.length
  const nCols = stacked ? 1 : cols.length
  const wrap = nCols > 1 ? 300 : 330

  type Cell = { b: Block; r: number; c: number; text: Extract<ItemDraft, { kind: 'text' }>; shape?: ItemDraft; outer: { w: number; h: number }; inner: { w: number; h: number } }
  const cells: Cell[] = p.blocks.map((b) => {
    const { r, c } = cellOf(b)
    const boxed = b.visual === 'box' || b.visual === 'ellipse'
    const groupId = boxed ? newId('g') : undefined
    const { item, size } = blockText(b, boxed ? Math.min(wrap, 240) : wrap, groupId, m)
    if (!boxed) return { b, r, c, text: item, outer: size, inner: size }
    const ell = b.visual === 'ellipse'
    const w = ell ? size.w * 1.42 + SHAPE_PAD : size.w + SHAPE_PAD * 2
    const h = ell ? size.h * 1.42 + SHAPE_PAD : size.h + SHAPE_PAD * 2
    const shape: ItemDraft = {
      id: newId('i'),
      kind: ell ? 'ellipse' : 'rect',
      box: { x: 0, y: 0, w, h },
      style: agentStyle(),
      role: b.role,
      groupId: groupId!,
    }
    return { b, r, c, text: { ...item, align: 'center' as const }, shape, outer: { w, h }, inner: size }
  })

  const colW = Array.from({ length: nCols }, (_, c) => Math.max(0, ...cells.filter((x) => x.c === c).map((x) => x.outer.w)))
  const rowH = Array.from({ length: nRows }, (_, r) => Math.max(0, ...cells.filter((x) => x.r === r).map((x) => x.outer.h)))
  const byKey = new Map(cells.map((x) => [x.b.key, x]))
  const internal = p.links.filter((l) => l.from.startsWith('new:') && l.to.startsWith('new:'))
  const external = p.links.filter((l) => !(l.from.startsWith('new:') && l.to.startsWith('new:')))

  // Gutters grow where a connector (and its label) has to fit between cells.
  const rowGap = Array.from({ length: Math.max(0, nRows - 1) }, () => 14)
  const colGap = Array.from({ length: Math.max(0, nCols - 1) }, () => 48)
  for (const l of internal) {
    const a = byKey.get(l.from.slice(4))!, b = byKey.get(l.to.slice(4))!
    const lab = l.label ? m.label(l.label) : { w: 0, h: 0 }
    if (a.r !== b.r) {
      const lo = Math.min(a.r, b.r), hi = Math.max(a.r, b.r)
      for (let r = lo; r < hi; r++) rowGap[r] = Math.max(rowGap[r]!, l.label ? lab.h + 36 : 36)
    }
    if (a.c !== b.c) {
      const lo = Math.min(a.c, b.c), hi = Math.max(a.c, b.c)
      for (let c = lo; c < hi; c++) colGap[c] = Math.max(colGap[c]!, l.label ? lab.w + 40 : 56)
    }
  }
  const colX: number[] = []
  const rowY: number[] = []
  for (let c = 0, x = 0; c < nCols; c++) { colX.push(x); x += colW[c]! + (colGap[c] ?? 0) }
  for (let r = 0, y = 0; r < nRows; r++) { rowY.push(y); y += rowH[r]! + (rowGap[r] ?? 0) }

  const items: ItemDraft[] = []
  const blocks: Composition['blocks'] = new Map()
  for (const cell of cells) {
    const x = colX[cell.c]!, y = rowY[cell.r]!
    if (cell.shape && (cell.shape.kind === 'rect' || cell.shape.kind === 'ellipse')) {
      cell.shape.box = { ...cell.shape.box, x, y }
      items.push(cell.shape)
      // Centre the separately editable label inside its shape.
      cell.text.at = { x: x + (cell.outer.w - cell.text.width) / 2, y: y + (cell.outer.h - cell.inner.h) / 2 }
      items.push(cell.text)
      blocks.set(cell.b.key, { bindId: cell.shape.id, textId: cell.text.id, rect: { x, y, w: cell.outer.w, h: cell.outer.h } })
    } else {
      cell.text.at = { x, y }
      items.push(cell.text)
      blocks.set(cell.b.key, { bindId: cell.text.id, textId: cell.text.id, rect: { x, y, w: cell.outer.w, h: cell.outer.h } })
    }
  }
  const made: Composition['internal'] = []
  const local: Board = { schemaVersion: 1, id: 'compose', title: '', revision: 0, items: {}, order: [], recentChanges: [] }
  for (const d of items) { local.items[d.id] = draft(d); local.order.push(d.id) }
  const allRects = [...blocks.values()].map((v) => v.rect)
  const edgeL = Math.min(...allRects.map((r) => r.x)), edgeR = Math.max(...allRects.map((r) => r.x + r.w))
  for (const l of internal) {
    const a = blocks.get(l.from.slice(4))!, b = blocks.get(l.to.slice(4))!
    const ca = centre(a.rect), cb = centre(b.rect)
    const lab = l.label ? m.label(l.label) : { w: 0, h: 0 }
    // A link that skips over a block goes round it: through the column gutter, or outside its own column.
    const col = byKey.get(l.from.slice(4))!.c, sameCol = col === byKey.get(l.to.slice(4))!.c
    const mid = !sameCol ? (colX[1] ?? 0) - (colGap[0] ?? 0) / 2 : nCols > 1 && col === 0 ? edgeL - 24 - lab.w : edgeR + 24 + lab.w
    const routes: Point[][] = [[], [{ x: mid, y: ca.y }, { x: mid, y: cb.y }]]
    let pick: { arrow: Extract<ItemDraft, { kind: 'arrow' }>; hits: number } | null = null
    for (const bends of routes) {
      const arrow = linkArrow(l, { type: 'bound', itemId: a.bindId, side: 'auto' }, { type: 'bound', itemId: b.bindId, side: 'auto' }, bends)
      const full = draft(arrow) as ArrowItem
      const pts = arrowPoints(full, local, m)
      const lb = arrowLabelBox(full, pts, m)
      let hits = 0
      for (const v of blocks.values()) {
        const r = pad(v.rect, -1)
        let hit = !!lb && intersects(lb, r)
        if (v !== a && v !== b) for (let i = 1; i < pts.length && !hit; i++) hit = segmentHitsRect(pts[i - 1]!, pts[i]!, r)
        if (hit) hits++
      }
      if (!pick || hits < pick.hits) pick = { arrow, hits }
      if (!hits) break
    }
    items.push(pick!.arrow)
    local.items[pick!.arrow.id] = draft(pick!.arrow)
    local.order.push(pick!.arrow.id)
    made.push({ link: l, id: pick!.arrow.id })
  }
  // The union includes local arrows and their labels (§12.1.4); re-base so its top-left stays (0,0).
  const u = union(local.order.map((id) => boundsOf(local.items[id]!, local, m)))!
  if (u.x !== 0 || u.y !== 0) {
    for (let i = 0; i < items.length; i++) items[i] = shiftDraft(items[i]!, -u.x, -u.y)
    for (const v of blocks.values()) v.rect = translate(v.rect, -u.x, -u.y)
  }
  return { items, size: { w: u.w, h: u.h }, blocks, internal: made, external, stacked }
}

export function linkArrow(l: Link, from: Endpoint, to: Endpoint, bends: Point[] = []): Extract<ItemDraft, { kind: 'arrow' }> {
  const a: Extract<ItemDraft, { kind: 'arrow' }> = {
    id: newId('i'),
    kind: 'arrow',
    from,
    to,
    bends,
    style: { ink: AGENT_INK, strokeWidth: l.style === 'leader' ? 1.3 : 1.8 },
  }
  if (l.label) a.label = l.label
  if (l.style === 'dashed') a.dash = true
  return a
}

export function shiftDraft<T extends ItemDraft>(d: T, dx: number, dy: number): T {
  switch (d.kind) {
    case 'text': return { ...d, at: { x: d.at.x + dx, y: d.at.y + dy } }
    case 'rect':
    case 'ellipse': return { ...d, box: { ...d.box, x: d.box.x + dx, y: d.box.y + dy } }
    case 'ink': return { ...d, points: d.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
    case 'arrow': return { ...d, bends: d.bends.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
  }
  return d
}

export type PlaceInput = {
  board: Board
  anchorId: Id
  side: Proposal['side']
  viewport: Rect
  measurer: Measurer
  /** Extra occupied rects, e.g. a text box the user is typing into right now. */
  reserved?: Rect[]
}
export type Placement = { origin: Point; side: Side; fallback: boolean; cost: number }

function offscreenFraction(r: Rect, view: Rect): number {
  const ix = Math.max(0, Math.min(r.x + r.w, view.x + view.w) - Math.max(r.x, view.x))
  const iy = Math.max(0, Math.min(r.y + r.h, view.y + view.h) - Math.max(r.y, view.y))
  const a = r.w * r.h
  return a <= 0 ? 0 : 1 - (ix * iy) / a
}

/** Is the padded rect free of existing marks? Hollow outlines block only along their stroke. */
export function isFree(r: Rect, board: Board, m: Measurer, reserved: Rect[] = [], bounds?: Map<Id, Rect>): boolean {
  const probe = pad(r, CLEARANCE)
  for (const res of reserved) if (intersects(probe, res)) return false
  for (const id of board.order) {
    const it = board.items[id]!
    const b = bounds?.get(id) ?? boundsOf(it, board, m)
    if (!intersects(b, probe)) continue
    if (itemTouchesRect(it, probe, board, m)) return false
  }
  return true
}

/** Deterministic candidate search around the anchor, ranked by the brief's cost heuristic. */
export function findPlacement(size: { w: number; h: number }, input: PlaceInput, externalTargets: Id[] = []): Placement {
  const { board, measurer: m, viewport } = input
  const anchorItem = board.items[input.anchorId]
  const bounds = new Map<Id, Rect>()
  for (const id of board.order) bounds.set(id, boundsOf(board.items[id]!, board, m))
  const anchor = anchorItem ? bounds.get(input.anchorId)! : { x: viewport.x + viewport.w / 2, y: viewport.y + viewport.h / 2, w: 0, h: 0 }
  const all: Side[] = ['right', 'below', 'left', 'above']
  const room: Record<Side, number> = {
    right: viewport.x + viewport.w - (anchor.x + anchor.w),
    below: viewport.y + viewport.h - (anchor.y + anchor.h),
    left: anchor.x - viewport.x,
    above: anchor.y - viewport.y,
  }
  const mostVisible = [...all].sort((a, b) => room[b] - room[a])[0]!
  const preferred: Side = input.side === 'auto' ? (size.h > size.w * 1.2 && room.right > size.w ? 'right' : mostVisible === 'left' || mostVisible === 'above' ? mostVisible : 'below') : input.side
  const sides = [...new Set<Side>([preferred, mostVisible, 'below', 'right', 'left', 'above'])]
  const targets = externalTargets.flatMap((id) => (bounds.has(id) ? [{ id, r: bounds.get(id)! }] : []))

  let best: Placement | null = null
  let index = 0
  for (const side of sides) {
    for (let step = 0; step <= MAX_STEPS; step++) {
      const gap = GAP + step * STEP
      const horizontal = side === 'right' || side === 'left'
      const aligns = horizontal
        ? [anchor.y, anchor.y + anchor.h / 2 - size.h / 2, anchor.y + anchor.h - size.h]
        : [anchor.x, anchor.x + anchor.w / 2 - size.w / 2, anchor.x + anchor.w - size.w]
      for (const al of aligns) {
        index++
        const origin: Point =
          side === 'right' ? { x: anchor.x + anchor.w + gap, y: al }
          : side === 'left' ? { x: anchor.x - gap - size.w, y: al }
          : side === 'below' ? { x: al, y: anchor.y + anchor.h + gap }
          : { x: al, y: anchor.y - gap - size.h }
        const r = { x: origin.x, y: origin.y, w: size.w, h: size.h }
        if (!isFree(r, board, m, input.reserved, bounds)) continue
        // Crossings: existing marks a straight leader from the answer to each target would cut through.
        let crossings = 0
        const c = centre(r)
        for (const t of targets) {
          const tc = centre(t.r)
          for (const id of board.order) {
            if (id === t.id || id === input.anchorId) continue
            const it = board.items[id]!
            if (it.kind === 'arrow') continue
            if (segmentHitsRect(c, tc, bounds.get(id)!) && itemTouchesRect(it, pad(bounds.get(id)!, -1), board, m)) crossings++
          }
        }
        const cost = rectDistance(anchor, r) / 500 + 2 * offscreenFraction(r, viewport) + 1.5 * crossings + (side === preferred ? 0 : 0.35) + index * 1e-6
        if (!best || cost < best.cost) best = { origin, side, fallback: false, cost }
      }
    }
  }
  if (best) return best
  // Nothing local fits: go beyond the nearest outer edge of everything. Offscreen beats overlap.
  const content = union([...bounds.values(), ...(input.reserved ?? [])]) ?? anchor
  const right = { x: content.x + content.w + GAP + 8, y: anchor.y }
  const below = { x: anchor.x, y: content.y + content.h + GAP + 8 }
  const dRight = right.x - (anchor.x + anchor.w), dBelow = below.y - (anchor.y + anchor.h)
  return dRight <= dBelow ? { origin: right, side: 'right', fallback: true, cost: Infinity } : { origin: below, side: 'below', fallback: true, cost: Infinity }
}

/**
 * Empty rectangles inside `area`, nearest `focus` first: greedy largest-empty-rectangle over a
 * coarse occupancy grid. Told to the model so it can choose where its answer goes.
 */
export function freeRegions(board: Board, m: Measurer, area: Rect, focus: Rect, opts: { cell?: number; max?: number; minW?: number; minH?: number; reserved?: Rect[] } = {}): Rect[] {
  const cell = opts.cell ?? 24
  const cols = Math.max(1, Math.floor(area.w / cell)), rows = Math.max(1, Math.floor(area.h / cell))
  if (cols * rows > 40_000) return []
  const busy: boolean[] = new Array(cols * rows).fill(false)
  const blocks = [...board.order.map((id) => pad(boundsOf(board.items[id]!, board, m), CLEARANCE)), ...(opts.reserved ?? []).map((r) => pad(r, CLEARANCE))]
  for (const b of blocks) {
    const c0 = Math.max(0, Math.floor((b.x - area.x) / cell)), c1 = Math.min(cols - 1, Math.floor((b.x + b.w - area.x) / cell))
    const r0 = Math.max(0, Math.floor((b.y - area.y) / cell)), r1 = Math.min(rows - 1, Math.floor((b.y + b.h - area.y) / cell))
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) busy[r * cols + c] = true
  }
  const out: Rect[] = []
  const minW = Math.ceil((opts.minW ?? 200) / cell), minH = Math.ceil((opts.minH ?? 96) / cell)
  for (let k = 0; k < (opts.max ?? 6); k++) {
    // Largest rectangle of free cells (histogram method).
    const h = new Array(cols).fill(0)
    let best = { a: 0, c: 0, r: 0, w: 0, hh: 0 }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) h[c] = busy[r * cols + c] ? 0 : h[c] + 1
      const stack: number[] = []
      for (let c = 0; c <= cols; c++) {
        const cur = c === cols ? 0 : h[c]
        while (stack.length && h[stack[stack.length - 1]!] >= cur) {
          const top = stack.pop()!
          const height = h[top]
          const left = stack.length ? stack[stack.length - 1]! + 1 : 0
          const width = c - left
          if (width >= minW && height >= minH && width * height > best.a) best = { a: width * height, c: left, r: r - height + 1, w: width, hh: height }
        }
        stack.push(c)
      }
    }
    if (!best.a) break
    out.push({ x: area.x + best.c * cell, y: area.y + best.r * cell, w: best.w * cell, h: best.hh * cell })
    for (let r = best.r; r < best.r + best.hh; r++) for (let c = best.c; c < best.c + best.w; c++) busy[r * cols + c] = true
  }
  return out.sort((a, b) => rectDistance(focus, a) - rectDistance(focus, b))
}

/** The model's chosen spot, kept if free, else the nearest free spot within reach. */
export function placeAt(size: { w: number; h: number }, at: Point, input: PlaceInput): Placement | null {
  const bounds = new Map<Id, Rect>()
  for (const id of input.board.order) bounds.set(id, boundsOf(input.board.items[id]!, input.board, input.measurer))
  // The model's spot must also be on screen when the answer fits on screen at all.
  const v = input.viewport
  const fitsView = size.w <= v.w - 32 && size.h <= v.h - 32
  const onScreen = (x: number, y: number) => !fitsView || (x >= v.x + 16 && y >= v.y + 16 && x + size.w <= v.x + v.w - 16 && y + size.h <= v.y + v.h - 16)
  const tryAt = (x: number, y: number) => onScreen(x, y) && isFree({ x, y, w: size.w, h: size.h }, input.board, input.measurer, input.reserved, bounds)
  if (tryAt(at.x, at.y)) return { origin: at, side: 'right', fallback: false, cost: 0 }
  for (let ring = 1; ring <= 12; ring++) {
    const d = ring * 24
    let best: Point | null = null
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i * 24, -d], [i * 24, d], [-d, i * 24], [d, i * 24]] as const) {
        const p = { x: at.x + dx, y: at.y + dy }
        if (tryAt(p.x, p.y) && (!best || Math.hypot(p.x - at.x, p.y - at.y) < Math.hypot(best.x - at.x, best.y - at.y))) best = p
      }
    }
    if (best) return { origin: best, side: 'right', fallback: false, cost: ring }
  }
  return null
}

export type Laid = { items: ItemDraft[]; firstId: Id; bounds: Rect; omittedLinks: number; placement: Placement }

/** Compose, place and route. Returns world-space drafts ready for one atomic insert. */
export function layoutProposal(p: Proposal, input: PlaceInput): Laid {
  const m = input.measurer
  let comp = compose(p, m)
  // Narrow view: stack two columns at creation time. Past work is never reflowed.
  if (comp.blocks.size > 1 && comp.size.w > Math.max(360, input.viewport.w - 96) && new Set(p.blocks.map((b) => b.col)).size > 1) comp = compose(p, m, { stack: true })
  const externalTargets = comp.external.flatMap((l) => [l.from, l.to]).filter((r) => r.startsWith('item:')).map((r) => r.slice(5))
  const placement = (p.at ? placeAt(comp.size, p.at, input) : null) ?? findPlacement(comp.size, input, externalTargets)
  const { x: dx, y: dy } = placement.origin
  const placed = comp.items.map((d) => shiftDraft(d, dx, dy))
  const blockRects = new Map([...comp.blocks].map(([k, v]) => [k, { ...v, rect: translate(v.rect, dx, dy) }]))

  // Hints: every block remembers the anchor and any existing item it is linked to.
  const related = new Map<string, Set<Id>>()
  for (const k of blockRects.keys()) related.set(k, new Set(input.board.items[input.anchorId] ? [input.anchorId] : []))
  for (const l of comp.external) {
    const nk = l.from.startsWith('new:') ? l.from.slice(4) : l.to.slice(4)
    const ex = l.from.startsWith('item:') ? l.from.slice(5) : l.to.slice(5)
    related.get(nk)?.add(ex)
  }
  const keyOfItem = new Map<Id, string>()
  for (const [k, v] of blockRects) { keyOfItem.set(v.bindId, k); keyOfItem.set(v.textId, k) }
  for (const d of placed) {
    const k = keyOfItem.get(d.id)
    if (k) d.relatesTo = [...related.get(k)!]
  }

  // Route external leaders against the board as it will be once the blocks exist.
  const temp: Board = { ...input.board, items: { ...input.board.items }, order: [...input.board.order] }
  for (const d of placed) { temp.items[d.id] = draft(d); temp.order.push(d.id) }
  const textRects: Array<{ id: Id; r: Rect }> = []
  for (const id of temp.order) {
    const it = temp.items[id]!
    if (it.kind === 'text') textRects.push({ id, r: boundsOf(it, temp, m) })
  }
  let omittedLinks = 0
  for (const l of comp.external) {
    const newIsFrom = l.from.startsWith('new:')
    const block = blockRects.get((newIsFrom ? l.from : l.to).slice(4))!
    const targetId = (newIsFrom ? l.to : l.from).slice(5)
    const target = temp.items[targetId]
    if (!target) { omittedLinks++; continue }
    const blockEnd: Endpoint = { type: 'bound', itemId: block.bindId, side: 'auto' }
    const bc = centre(block.rect)
    let targetEnd: Endpoint
    let tc: Point
    if (target.kind === 'arrow') {
      const pts = arrowPoints(target, temp, m)
      const pr = projectOnPolyline(bc, pts)
      tc = pr.point
      // Riding on an arrow is only allowed one level deep; otherwise pin a point and keep the hint.
      targetEnd = target.from.type === 'onArrow' || target.to.type === 'onArrow' ? { type: 'point', p: pr.point } : { type: 'onArrow', itemId: targetId, t: Math.min(0.9, Math.max(0.1, pr.t)) }
    } else {
      targetEnd = { type: 'bound', itemId: targetId, side: 'auto' }
      tc = centre(boundsOf(target, temp, m))
    }
    const routes: Point[][] = [[], [{ x: tc.x, y: bc.y }], [{ x: bc.x, y: tc.y }], [{ x: (bc.x + tc.x) / 2, y: bc.y }, { x: (bc.x + tc.x) / 2, y: tc.y }], [{ x: bc.x, y: (bc.y + tc.y) / 2 }, { x: tc.x, y: (bc.y + tc.y) / 2 }]]
    // Gutter routes: leave the answer sideways (or up/down), travel in the clear strip beside it, then enter the target.
    const cb = { x: dx, y: dy, w: comp.size.w, h: comp.size.h }
    for (const gx of [cb.x - GAP / 2, cb.x + cb.w + GAP / 2]) routes.push([{ x: gx, y: bc.y }, { x: gx, y: tc.y }])
    for (const gy of [cb.y - GAP / 2, cb.y + cb.h + GAP / 2]) routes.push([{ x: bc.x, y: gy }, { x: tc.x, y: gy }])
    let bestRoute: { arrow: Extract<ItemDraft, { kind: 'arrow' }>; score: [number, number, number] } | null = null
    for (const bends of routes) {
      const arrow = linkArrow(l, newIsFrom ? blockEnd : targetEnd, newIsFrom ? targetEnd : blockEnd, newIsFrom ? bends : [...bends].reverse())
      const full = draft(arrow) as ArrowItem
      const pts = arrowPoints(full, temp, m)
      if (polylineLength(pts) < 4) continue
      const lb = arrowLabelBox(full, pts, m)
      let hits = 0
      for (const t of textRects) {
        if (t.id === block.textId || t.id === targetId) continue
        const shrunk = pad(t.r, -2)
        let hit = !!lb && intersects(lb, t.r)
        for (let i = 1; i < pts.length && !hit; i++) hit = segmentHitsRect(pts[i - 1]!, pts[i]!, shrunk)
        if (hit) hits++
      }
      // A bend inside either end's own box reads as a kink; skip those variants.
      const ownBox = pad(block.rect, 2)
      if (bends.some((b) => b.x > ownBox.x && b.x < ownBox.x + ownBox.w && b.y > ownBox.y && b.y < ownBox.y + ownBox.h)) continue
      const score: [number, number, number] = [hits, bends.length, polylineLength(pts)]
      if (!bestRoute || score[0] < bestRoute.score[0] || (score[0] === bestRoute.score[0] && (score[1] < bestRoute.score[1] || (score[1] === bestRoute.score[1] && score[2] < bestRoute.score[2])))) bestRoute = { arrow, score }
    }
    // Never run a leader through text. The relatesTo hint still records the association.
    if (!bestRoute || bestRoute.score[0] > 0) { omittedLinks++; continue }
    placed.push(bestRoute.arrow)
    temp.items[bestRoute.arrow.id] = draft(bestRoute.arrow)
    temp.order.push(bestRoute.arrow.id)
  }
  const firstBlock = [...p.blocks].sort((a, b) => a.row - b.row || a.col - b.col)[0]!
  const firstId = blockRects.get(firstBlock.key)!.textId
  const bounds = union(placed.map((d) => boundsOf(temp.items[d.id] as Item, temp, m)))!
  return { items: placed, firstId, bounds, omittedLinks, placement }
}

export type { TextItem }
