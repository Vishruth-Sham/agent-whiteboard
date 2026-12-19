/**
 * Focus resolution (brief §4.3, §10.2): decide what "this" means using only
 * selection, recency and simple geometry. No OCR, no gesture grammar.
 */
import { LIMITS, type ErrorCode } from '../../shared/contracts.ts'
import { withGroups } from '../board/commands.ts'
import {
  area,
  boundsOf,
  centre,
  clamp,
  contains,
  intersects,
  isLoop,
  itemTouchesRect,
  pad,
  rectDistance,
  union,
  type Measurer,
} from '../board/geometry.ts'
import { HUMAN, type Board, type Id, type Item, type Rect } from '../board/types.ts'

export type FocusMode = 'text' | 'selection' | 'recent' | 'viewport'
export type Focus = {
  mode: FocusMode
  primaryIds: Id[]
  recentIds: Id[]
  /** Every object sent, primary first. */
  objectIds: Id[]
  focusBounds: Rect
  /** One rect per crop / on-screen focus outline (two when targets are far apart). */
  regions: Array<{ ids: Id[]; bounds: Rect; crop: Rect }>
  omittedSupportCount: number
}
export type FocusInput = {
  selection: Id[]
  /** False for selection left behind by creating a shape, duplicating, etc. */
  deliberate: boolean
  /** The text just committed from the editor when invoking with Cmd/Ctrl+Enter. */
  activeTextId?: Id | null
  viewport: Rect
  zoom: number
}
export type FocusResult = { ok: true; focus: Focus } | { ok: false; code: ErrorCode }

const MAX_WALK = 12
const CROP_PAD = 64
const MAX_CROP_EDGE = 3600

/** Was this item substantively written/drawn by the human after the last applied answer? */
export function recentHumanEdits(board: Board): { substantive: Item[]; housekeeping: Item[] } {
  const since = board.lastApplied?.capturedRev ?? -1
  const substantive: Array<[number, Item]> = []
  const housekeeping: Array<[number, Item]> = []
  for (const id of board.order) {
    const it = board.items[id]!
    const a = it.attribution
    const contentRev = a.content.actorId === HUMAN ? a.content.revision : -1
    const originRev = a.origin.actorId === HUMAN ? a.origin.revision : -1
    const sub = Math.max(contentRev, originRev)
    if (sub > since) substantive.push([sub, it])
    else if (a.lastAction.actorId === HUMAN && a.lastAction.revision > since) housekeeping.push([a.lastAction.revision, it])
  }
  const byRev = (x: [number, Item], y: [number, Item]) => y[0] - x[0]
  return { substantive: substantive.sort(byRev).map((x) => x[1]), housekeeping: housekeeping.sort(byRev).map((x) => x[1]) }
}

export const neighbourhood = (zoom: number) => clamp(120 / zoom, 48, 280)

/** Split ids into two far-apart clusters when a single crop would be unreadable. */
function splitClusters(ids: Id[], rects: Map<Id, Rect>): Id[][] {
  if (ids.length < 2) return [ids]
  let best: { gap: number; groups: Id[][] } | null = null
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'w' : 'h'
    const sorted = [...ids].sort((a, b) => rects.get(a)![axis] - rects.get(b)![axis])
    let reach = -Infinity
    for (let i = 0; i < sorted.length - 1; i++) {
      const r = rects.get(sorted[i]!)!
      reach = Math.max(reach, r[axis] + r[size])
      const gap = rects.get(sorted[i + 1]!)![axis] - reach
      if (!best || gap > best.gap) best = { gap, groups: [sorted.slice(0, i + 1), sorted.slice(i + 1)] }
    }
  }
  if (!best) return [ids]
  const extent = Math.max(...best.groups.map((g) => {
    const u = union(g.map((id) => rects.get(id)!))!
    return Math.max(u.w, u.h)
  }))
  return best.gap > Math.max(640, extent * 1.5) ? best.groups : [ids]
}

export function resolveFocus(board: Board, input: FocusInput, m: Measurer): FocusResult {
  if (!board.order.length) return { ok: false, code: 'EMPTY_FOCUS' }
  const rects = new Map<Id, Rect>()
  for (const id of board.order) rects.set(id, boundsOf(board.items[id]!, board, m))
  const nb = neighbourhood(input.zoom)
  const { substantive, housekeeping } = recentHumanEdits(board)
  const recentSet = new Set(substantive.map((i) => i.id))

  let mode: FocusMode
  const primary = new Set<Id>()
  const selection = input.deliberate ? withGroups(board, input.selection) : []

  /** Grow a cluster backwards through recent edits until a spatial jump. */
  const walk = (seed: Id[]) => {
    for (const id of seed) primary.add(id)
    let box = union(seed.map((id) => rects.get(id)!))
    if (!box) return
    let steps = 0
    for (const it of substantive) {
      if (primary.has(it.id)) continue
      if (steps++ >= MAX_WALK) break
      const r = rects.get(it.id)!
      // Recent human edits chain a little further than passive context: a "large spatial jump" ends the walk.
      if (rectDistance(box, r) > nb * 2.5) break
      // A big recent frame, loop or long arrow whose bounds merely enclose the cluster is not "nearby": only its mark counts.
      if (!itemTouchesRect(it, pad(box, nb * 2.5), board, m)) continue
      primary.add(it.id)
      box = union([box, r])!
    }
  }
  /** A fresh loop points at what it encloses. */
  const addEnclosed = () => {
    for (const id of [...primary]) {
      const it = board.items[id]!
      if (it.kind !== 'ink' || !recentSet.has(id) || !isLoop(it.points)) continue
      const loop = rects.get(id)!
      for (const other of board.order) {
        if (primary.has(other)) continue
        const o = board.items[other]!
        const r = rects.get(other)!
        if (o.kind === 'ink' && area(r) > area(loop)) continue
        const c = centre(r)
        const inside = contains(pad(loop, 6), r) || (c.x > loop.x && c.x < loop.x + loop.w && c.y > loop.y && c.y < loop.y + loop.h && area(r) < area(loop) * 1.5)
        if (inside) primary.add(other)
      }
    }
  }

  const activeText = input.activeTextId && board.items[input.activeTextId] ? input.activeTextId : null
  if (activeText) {
    mode = 'text'
    walk([activeText])
    for (const id of selection) primary.add(id) // an older deliberate target is never silently dropped
    addEnclosed()
  } else if (selection.length) {
    mode = 'selection'
    for (const id of selection) primary.add(id)
  } else if (substantive.length) {
    mode = 'recent'
    walk([substantive[0]!.id])
    addEnclosed()
    const box = union([...primary].map((id) => rects.get(id)!))!
    const visibleContent = board.order.some((id) => intersects(rects.get(id)!, input.viewport))
    if (!intersects(box, input.viewport) && visibleContent) {
      primary.clear()
      mode = 'viewport'
    }
  } else {
    mode = 'viewport'
  }
  if (mode === 'viewport') {
    const c = centre(input.viewport)
    const visible = board.order.filter((id) => intersects(rects.get(id)!, input.viewport))
    visible.sort((a, b) => rectDistance(rects.get(a)!, { x: c.x, y: c.y, w: 0, h: 0 }) - rectDistance(rects.get(b)!, { x: c.x, y: c.y, w: 0, h: 0 }))
    for (const id of visible.slice(0, LIMITS.focusObjects)) primary.add(id)
    if (!primary.size) return { ok: false, code: 'EMPTY_FOCUS' }
  }
  if (primary.size > LIMITS.focusObjects) return { ok: false, code: 'CONTEXT_TOO_LARGE' }

  const primaryIds = board.order.filter((id) => primary.has(id))
  const groups = splitClusters(primaryIds, rects).slice(0, LIMITS.maxCrops)

  // ---- supporting context ---------------------------------------------------
  const support = new Map<Id, number>() // id -> distance, for trimming
  const add = (id: Id, d: number) => {
    if (primary.has(id) || !board.items[id]) return
    support.set(id, Math.min(support.get(id) ?? Infinity, d))
  }
  const groupBoxes = groups.map((g) => union(g.map((id) => rects.get(id)!))!)
  for (const box of groupBoxes) {
    const reach = pad(box, nb)
    for (const id of board.order) {
      if (primary.has(id)) continue
      const it = board.items[id]!
      // Hollow frames only count along their stroke, so a giant enclosing outline is not dragged in.
      if (itemTouchesRect(it, reach, board, m)) add(id, rectDistance(box, rects.get(id)!))
    }
  }
  // Recent annotations near an explicit selection ("why?" written beside the selected thing).
  if (mode === 'selection')
    for (const it of substantive) for (const box of groupBoxes) if (rectDistance(box, rects.get(it.id)!) <= nb * 1.5) add(it.id, 0)
  // A bare question with nothing in reach still needs something to be about.
  if (!support.size && primaryIds.every((id) => recentSet.has(id)) && mode !== 'selection') {
    const box = union(groupBoxes)!
    let best: { id: Id; d: number } | null = null
    for (const id of board.order) {
      if (primary.has(id)) continue
      // Nothing solid is within nb here, so a smaller bounds distance means an outline that merely encloses the
      // question: it ranks behind any real neighbour, and is ignored when its stroke is out of reach.
      if (!itemTouchesRect(board.items[id]!, pad(box, 640), board, m)) continue
      const rd = rectDistance(box, rects.get(id)!), d = rd < nb ? 639 : rd
      if (d < 640 && (!best || d < best.d)) best = { id, d }
    }
    if (best) add(best.id, best.d)
  }
  // The previous answer is the likely subject of a short follow-up ("remove the residual connections").
  // Only when it is still on screen: something the person is looking at, not distant history.
  // And only for a typed or spoken follow-up, not for a loop or selection that points at something specific.
  const followUp = primaryIds.every((id) => board.items[id]!.kind === 'text' && board.items[id]!.attribution.content.actorId === HUMAN)
  const last = (board.lastApplied?.addedIds ?? []).filter((id) => board.items[id])
  // The whole answer, even the parts scrolled out of view, so it can be edited as one diagram.
  if (followUp && last.some((id) => itemTouchesRect(board.items[id]!, input.viewport, board, m))) for (const id of last) add(id, nb * 1.5)
  // One hop along connectors: arrows touching the focus bring both ends; ends bring their arrows.
  const hop = (id: Id) => {
    const it = board.items[id]!
    if (it.kind === 'arrow') {
      for (const ep of [it.from, it.to]) if (ep.type !== 'point') add(ep.itemId, 0)
    }
    for (const r of it.relatesTo ?? []) add(r, nb)
  }
  for (const id of primaryIds) hop(id)
  for (const id of board.order) {
    const it = board.items[id]!
    if (it.kind !== 'arrow' || primary.has(id)) continue
    const ends = [it.from, it.to].flatMap((e) => (e.type === 'point' ? [] : [e.itemId]))
    if (ends.some((e) => primary.has(e))) {
      add(id, 0)
      for (const e of ends) add(e, nb)
    }
  }
  for (const id of [...support.keys()]) if (board.items[id]!.kind === 'arrow') hop(id)

  let supportIds = [...support.entries()].sort((a, b) => a[1] - b[1]).map((e) => e[0])
  const room = LIMITS.totalObjects - primaryIds.length
  const omittedSupportCount = Math.max(0, supportIds.length - room)
  supportIds = supportIds.slice(0, Math.max(0, room))
  const included = new Set([...primaryIds, ...supportIds])
  const objectIds = [...primaryIds, ...board.order.filter((id) => support.has(id) && included.has(id))]

  // ---- crops ----------------------------------------------------------------
  const regions = groups.map((ids, i) => {
    const bounds = groupBoxes[i]!
    const near = objectIds.filter((id) => !primary.has(id) && rectDistance(bounds, rects.get(id)!) <= nb * 2)
    const crop = pad(union([bounds, ...near.map((id) => rects.get(id)!)])!, CROP_PAD)
    return { ids, bounds, crop }
  })
  for (const r of regions) {
    if (Math.max(r.crop.w, r.crop.h) > MAX_CROP_EDGE) {
      // Supporting context made it huge: fall back to the focus itself before giving up.
      r.crop = pad(r.bounds, CROP_PAD + nb)
      if (Math.max(r.crop.w, r.crop.h) > MAX_CROP_EDGE) return { ok: false, code: 'CONTEXT_TOO_LARGE' }
    }
  }
  const recentIds = [...substantive, ...housekeeping].map((i) => i.id).filter((id) => included.has(id))
  return {
    ok: true,
    focus: { mode, primaryIds, recentIds, objectIds, focusBounds: union(groupBoxes)!, regions, omittedSupportCount },
  }
}
