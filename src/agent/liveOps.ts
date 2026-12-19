/**
 * Turns one live operation from the collaborator into board changes. Pure given a Measurer, so
 * the same code is exercised by unit tests and by the streaming runtime in live.ts.
 */
import type { Shape } from '../../shared/contracts.ts'
import type { LiveOp } from '../../shared/live.ts'
import { svgToPolylines } from '../../shared/svgPoints.ts'
import { create, move, remove, restyle, setArrowLabel, setText, withGroups, type Change, type ItemDraft } from '../board/commands.ts'
import type { Measurer } from '../board/geometry.ts'
import { newId, type Board, type Endpoint, type Id, type Item, type Point } from '../board/types.ts'
import { FILL, INK, drawingDrafts } from './drawing.ts'

export type LiveCtx = {
  /** Names the collaborator gave to things it drew, mapped to board IDs. Lives as long as the conversation. */
  names: Map<string, Id>
  /** Top-left of the current frame in world units; null means operations use world coordinates. */
  origin: Point | null
}

export type OpResult =
  | { kind: 'changes'; changes: Change[]; created: Id[]; touched: Id[] }
  /** An arrow whose end does not exist yet: try again after later operations. */
  | { kind: 'defer' }
  | { kind: 'skip'; why: string }

const FONT = { small: 14, normal: 18, large: 26 } as const
const BOX_PAD = 10
/** Text given without a width is meant as one line: it only wraps when it is very long. */
const NO_WRAP = 760

export function resolveRef(ref: string, board: Board, ctx: LiveCtx): Id | null {
  if (Object.hasOwn(board.items, ref)) return ref
  const id = ctx.names.get(ref)
  return id && Object.hasOwn(board.items, id) ? id : null
}

/** The rectangle or ellipse a text sits in (same group), if any. */
export function boxOf(board: Board, it: Item): Id | null {
  if (it.kind !== 'text' || !it.groupId) return null
  let found: Id | null = null
  let shapes = 0
  for (const id of board.order) {
    const o = board.items[id]!
    if (o.groupId !== it.groupId || (o.kind !== 'rect' && o.kind !== 'ellipse')) continue
    shapes++
    found = id
  }
  return shapes === 1 ? found : null
}

/** The label of a box: the one text grouped with exactly this shape. */
export function labelOf(board: Board, shape: Item): Id | null {
  if ((shape.kind !== 'rect' && shape.kind !== 'ellipse') || !shape.groupId) return null
  for (const id of board.order) {
    const o = board.items[id]!
    if (o.kind === 'text' && o.groupId === shape.groupId && boxOf(board, o) === shape.id) return id
  }
  return null
}

function centredLabel(box: { x: number; y: number; w: number; h: number }, text: string, ink: string, groupId: Id, m: Measurer): { draft: Extract<ItemDraft, { kind: 'text' }>; height: number } {
  const probe = { id: newId('i'), kind: 'text' as const, at: { x: 0, y: 0 }, source: text, format: 'rich' as const, fontSize: FONT.normal, width: Math.max(40, box.w - BOX_PAD * 2), align: 'center' as const, style: { ink, strokeWidth: 1 }, groupId }
  const size = m.text(probe)
  const height = Math.max(box.h, size.h + BOX_PAD * 2)
  return { draft: { ...probe, at: { x: box.x + (box.w - probe.width) / 2, y: box.y + (height - size.h) / 2 } }, height }
}

const CELL_PAD_X = 14
const CELL_PAD_Y = 9
const RULE = '#6B7280'

/**
 * A ruled table the way a person draws one: a header row, a line under it, lines between the
 * columns, and every cell starting at its column's left edge. Column widths come from the
 * measured text, so nothing is aligned by counting characters.
 */
function tableDrafts(op: Extract<LiveOp, { op: 'table' }>, ox: number, oy: number, m: Measurer): ItemDraft[] {
  const n = op.cols.length
  const fontSize = FONT[op.size ?? 'normal']
  const ink = INK[op.color ?? 'blue']
  const groupId = newId('g')
  const grid = [op.cols, ...op.rows.map((r) => Array.from({ length: n }, (_, c) => r[c] ?? ''))]
  const cell = (source: string, width: number) => ({ id: newId('i'), kind: 'text' as const, at: { x: 0, y: 0 }, source, format: 'rich' as const, fontSize, width, style: { ink, strokeWidth: 1 }, groupId })
  const maxCol = op.w ? Math.max(60, op.w / n) * 1.6 : 300
  // Natural width of each column, then squeezed in proportion when a total width was asked for.
  let widths = Array.from({ length: n }, (_, c) => Math.max(40, ...grid.map((r) => (r[c]!.trim() ? Math.min(maxCol, m.text(cell(r[c]!, 2400)).w) : 0))) + CELL_PAD_X * 2)
  const total = widths.reduce((a, b) => a + b, 0)
  if (op.w && total > op.w) widths = widths.map((w) => Math.max(60, (w * op.w!) / total))
  else if (op.w) widths = widths.map((w) => w + (op.w! - total) / n)
  const drafts: ItemDraft[] = []
  const x0 = op.x + ox
  let y = op.y + oy
  const line = (a: Point, b: Point, strokeWidth: number): ItemDraft => ({ id: newId('i'), kind: 'ink', points: [a, b], style: { ink: RULE, strokeWidth }, groupId })
  const right = x0 + widths.reduce((a, b) => a + b, 0)
  grid.forEach((row, r) => {
    let x = x0
    let h = 0
    const placed: Extract<ItemDraft, { kind: 'text' }>[] = []
    row.forEach((source, c) => {
      if (source.trim()) {
        const d = cell(source.trim(), widths[c]! - CELL_PAD_X * 2)
        h = Math.max(h, m.text(d).h)
        placed.push({ ...d, at: { x: x + (c === 0 ? 0 : CELL_PAD_X), y: y + CELL_PAD_Y } })
      }
      x += widths[c]!
    })
    h = Math.max(h, fontSize * 1.4)
    drafts.push(...placed)
    y += h + CELL_PAD_Y * 2
    if (r === 0) drafts.push(line({ x: x0, y }, { x: right, y }, 1.8))
  })
  let x = x0
  for (let c = 0; c < n - 1; c++) {
    x += widths[c]!
    drafts.push(line({ x, y: op.y + oy }, { x, y }, 1.2))
  }
  return drafts
}

export function applyOp(op: Exclude<LiveOp, { op: 'say' | 'frame' | 'graph' | 'look' }>, board: Board, ctx: LiveCtx, m: Measurer): OpResult {
  const ox = ctx.origin?.x ?? 0, oy = ctx.origin?.y ?? 0
  const made = (drafts: ItemDraft[], name?: string): OpResult => {
    if (!drafts.length) return { kind: 'skip', why: 'nothing to draw' }
    if (name) ctx.names.set(name, drafts[0]!.id)
    return { kind: 'changes', changes: create(drafts), created: drafts.map((d) => d.id), touched: [] }
  }
  const changed = (changes: Change[], touched: Id[], created: Id[] = []): OpResult =>
    changes.length ? { kind: 'changes', changes, created, touched } : { kind: 'skip', why: 'no change' }

  switch (op.op) {
    case 'box': {
      const ink = INK[op.color ?? 'blue']
      const groupId = newId('g')
      const box = { x: op.x + ox, y: op.y + oy, w: op.w, h: op.h }
      const label = op.text?.trim() ? centredLabel(box, op.text.trim(), ink, groupId, m) : null
      if (label) box.h = label.height
      const shape: ItemDraft = { id: newId('i'), kind: op.shape === 'ellipse' ? 'ellipse' : 'rect', box, style: { ink, strokeWidth: 1.8, ...(op.fill ? { fill: FILL[op.fill] } : {}) }, groupId }
      return made(label ? [shape, label.draft] : [shape], op.id)
    }
    case 'text': {
      const draft: Extract<ItemDraft, { kind: 'text' }> = {
        id: newId('i'), kind: 'text', at: { x: op.x + ox, y: op.y + oy }, width: op.math ? 2400 : op.w ?? NO_WRAP, source: op.text,
        format: op.math ? 'math' : 'rich', fontSize: FONT[op.size ?? 'normal'], style: { ink: INK[op.color ?? 'blue'], strokeWidth: 1 },
      }
      // With "align", x and w describe the slot the text sits in.
      if (op.w !== undefined && !op.math && op.align === 'center') draft.align = 'center'
      else if (op.w !== undefined && !op.math && op.align === 'right') draft.at = { x: draft.at.x + Math.max(0, op.w - m.text(draft).w), y: draft.at.y }
      return made([draft], op.id)
    }
    case 'table':
      return made(tableDrafts(op, ox, oy, m), op.id)
    case 'arrow': {
      const end = (e: (typeof op)['from']): Endpoint | null | 'later' => {
        if (typeof e !== 'string') return { type: 'point', p: { x: e[0] + ox, y: e[1] + oy } }
        const id = resolveRef(e, board, ctx)
        if (!id) return 'later'
        const it = board.items[id]!
        if (it.kind === 'arrow') return null
        return { type: 'bound', itemId: boxOf(board, it) ?? id, side: 'auto' }
      }
      const from = end(op.from), to = end(op.to)
      if (from === 'later' || to === 'later') return { kind: 'defer' }
      if (!from || !to) return { kind: 'skip', why: 'an arrow cannot attach to an arrow' }
      if (from.type === 'bound' && to.type === 'bound' && from.itemId === to.itemId) return { kind: 'skip', why: 'arrow from an object to itself' }
      return made([{
        id: newId('i'), kind: 'arrow', from, to, bends: (op.via ?? []).map(([x, y]) => ({ x: x + ox, y: y + oy })), style: { ink: INK[op.color ?? 'blue'], strokeWidth: 1.8 },
        ...(op.head === 'none' ? { head: 'none' as const } : {}), ...(op.dashed ? { dash: true } : {}), ...(op.label?.trim() ? { label: op.label.trim() } : {}),
      }], op.id)
    }
    case 'path': {
      const points = op.points.length % 2 ? op.points.slice(0, -1) : op.points
      const { op: _o, id: _i, ...rest } = op
      void _o
      void _i
      return made(drawingDrafts({ space: 'world', shapes: [{ type: 'path', ...rest, points } as Shape] }, ox, oy), op.id)
    }
    case 'svg': {
      let subs: ReturnType<typeof svgToPolylines>
      try {
        subs = svgToPolylines(op.d, { scale: op.scale ?? 1, dx: ox + (op.x ?? 0), dy: oy + (op.y ?? 0) })
      } catch {
        return { kind: 'skip', why: 'unreadable path data' }
      }
      const groupId = subs.length > 1 ? newId('g') : undefined
      const drafts: ItemDraft[] = []
      for (const sp of subs) {
        if (op.dashed) {
          drafts.push(...drawingDrafts({ space: 'world', shapes: [{ type: 'path', points: sp.points.flatMap((p) => [p.x, p.y]).slice(0, 2000), dashed: true, ...(op.color ? { color: op.color } : {}), ...(op.width ? { width: op.width } : {}) }] }))
          continue
        }
        drafts.push({ id: newId('i'), kind: 'ink', points: sp.points, style: { ink: INK[op.color ?? 'blue'], strokeWidth: op.width ?? 1.8, ...(op.fill && sp.closed ? { fill: FILL[op.fill] } : {}) }, ...(groupId ? { groupId } : {}) })
      }
      return made(drafts, op.id)
    }
    case 'plot': {
      if (!(op.xMax > op.xMin) || (op.yMin !== undefined && op.yMax !== undefined && !(op.yMax > op.yMin))) return { kind: 'skip', why: 'plot range' }
      const { op: _o, ...rest } = op
      void _o
      try {
        return made(drawingDrafts({ space: 'world', shapes: [{ type: 'plot', ...rest } as Shape] }, ox, oy))
      } catch {
        return { kind: 'skip', why: 'plot function' }
      }
    }
    case 'edit': {
      const id = resolveRef(op.id, board, ctx)
      const it = id ? board.items[id] : undefined
      if (!id || !it) return { kind: 'skip', why: `no object ${op.id}` }
      if (it.kind === 'text') return changed(setText(board, id, op.text), [id])
      if (it.kind === 'arrow') return changed(setArrowLabel(board, id, op.text.replace(/\n/g, ' ').slice(0, 120)), [id])
      if (it.kind === 'rect' || it.kind === 'ellipse') {
        const label = labelOf(board, it)
        if (label) return changed(setText(board, label, op.text), [label])
        // A bare shape gets a label, grouped with it so they move together from now on.
        const groupId = it.groupId ?? newId('g')
        const { draft: d } = centredLabel(it.box, op.text, it.style.ink, groupId, m)
        return changed([...(it.groupId ? [] : [{ id, after: { ...it, groupId }, action: 'group' as const }]), ...create([d])], [id], [d.id])
      }
      return { kind: 'skip', why: 'ink has no text' }
    }
    case 'move': {
      const id = resolveRef(op.id, board, ctx)
      if (!id) return { kind: 'skip', why: `no object ${op.id}` }
      const ids = withGroups(board, [id]).filter((x) => board.items[x]!.kind !== 'arrow' || x === id)
      return changed(move(board, ids, op.dx, op.dy), ids)
    }
    case 'style': {
      const id = resolveRef(op.id, board, ctx)
      const it = id ? board.items[id] : undefined
      if (!id || !it) return { kind: 'skip', why: `no object ${op.id}` }
      const label = labelOf(board, it)
      const changes = [
        ...restyle(board, [id], { ...(op.color ? { ink: INK[op.color] } : {}), ...(op.fill && it.kind !== 'arrow' && it.kind !== 'text' ? { fill: FILL[op.fill] } : {}) }),
        ...(label && op.color ? restyle(board, [label], { ink: INK[op.color] }) : []),
      ]
      return op.color || op.fill ? changed(changes, [id]) : { kind: 'skip', why: 'no style given' }
    }
    case 'delete': {
      const id = resolveRef(op.id, board, ctx)
      const it = id ? board.items[id] : undefined
      if (!id || !it) return { kind: 'skip', why: `no object ${op.id}` }
      const label = labelOf(board, it)
      // Removing a box takes its label and the arrows attached to it, as a person would expect.
      const attached = it.kind === 'arrow' ? [] : board.order.filter((a) => {
        const x = board.items[a]!
        return x.kind === 'arrow' && [x.from, x.to].some((ep) => ep.type !== 'point' && ep.itemId === id)
      })
      return changed(remove(board, [id, ...(label ? [label] : []), ...attached], m), [])
    }
  }
}
