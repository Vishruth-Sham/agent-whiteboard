/**
 * Pointer state machine (brief §6.2). The active tool is separate from the
 * current gesture; one gesture owns the pointer until release or cancel.
 * Gestures only ever write a preview; the document changes once, on commit.
 */
import * as cmd from '../board/commands.ts'
import { arrowPoints, boundsOf, dist, hitTest, intersects, normRect, pad, projectOnPolyline, simplify, toWorld, zoomAt } from '../board/geometry.ts'
import { newId, type Board, type Endpoint, type Id, type Point, type Rect } from '../board/types.ts'
import { commit, commitEditing, env, select, startEditItem, startTextAt } from './actions.ts'
import { recognize } from './recognize.ts'
import { getState, setState, type Preview } from './store.ts'

type Gesture =
  | { kind: 'pending'; start: Point; startWorld: Point; hit: Id | null; shift: boolean; handle: Handle | null }
  | { kind: 'panning'; last: Point }
  | { kind: 'inking'; points: Point[] }
  | { kind: 'shaping'; shape: 'rect' | 'ellipse'; startWorld: Point }
  | { kind: 'connecting'; from: Endpoint; fromWorld: Point }
  | { kind: 'moving'; startWorld: Point; ids: Id[] }
  | { kind: 'resizing'; id: Id; handle: Handle; startBox: Rect; startWorld: Point }
  | { kind: 'marquee'; startWorld: Point; base: Id[] }
  | { kind: 'pinch'; d: number; mid: Point }

export type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'e'
export const HANDLE_PX = 7
const DRAG_PX = 3
const HIT_PX = 6

let gesture: Gesture | null = null
let pointerId: number | null = null
let lastPen = 0
let lastClick = { t: 0, p: { x: 0, y: 0 } }
const touches = new Map<number, Point>()
let frame = 0
let queued: Preview | null | undefined

function setPreview(p: Preview | null): void {
  queued = p
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (queued !== undefined && gesture) setState({ preview: queued })
    queued = undefined
  })
}
function end(): void {
  gesture = null
  pointerId = null
  queued = undefined
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  setState({ preview: null, gestureActive: false })
}
/** Discard the active gesture without committing anything. */
export function cancelGesture(): boolean {
  if (!gesture) return false
  end()
  return true
}
export const hasGesture = () => !!gesture

const local = (e: { clientX: number; clientY: number }, el: Element): Point => {
  const r = el.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top }
}

/** Resize handles for a single selected shape (corners) or text (wrap width). */
export function handlesFor(board: Board, selection: Id[]): { id: Id; box: Rect; handles: Array<{ h: Handle; p: Point }> } | null {
  if (selection.length !== 1) return null
  const it = board.items[selection[0]!]
  if (!it) return null
  const b = boundsOf(it, board, env.measurer)
  if (it.kind === 'rect' || it.kind === 'ellipse')
    return { id: it.id, box: b, handles: [{ h: 'nw', p: { x: b.x, y: b.y } }, { h: 'ne', p: { x: b.x + b.w, y: b.y } }, { h: 'sw', p: { x: b.x, y: b.y + b.h } }, { h: 'se', p: { x: b.x + b.w, y: b.y + b.h } }] }
  if (it.kind === 'text' && it.format !== 'math') return { id: it.id, box: b, handles: [{ h: 'e', p: { x: b.x + b.w, y: b.y + b.h / 2 } }] }
  return null
}

function snapEndpoint(board: Board, world: Point, tol: number, exclude?: Id): { ep: Endpoint; id: Id | null } {
  const id = hitTest(board, world, tol * 1.6, env.measurer)
  const target = id && id !== exclude ? board.items[id] : null
  if (!target) {
    // Inside a hollow shape still counts as pointing at it.
    for (let i = board.order.length - 1; i >= 0; i--) {
      const it = board.items[board.order[i]!]!
      if ((it.kind === 'rect' || it.kind === 'ellipse') && it.id !== exclude) {
        const b = it.box
        if (world.x > b.x && world.x < b.x + b.w && world.y > b.y && world.y < b.y + b.h) return { ep: { type: 'bound', itemId: it.id, side: 'auto' }, id: it.id }
      }
    }
    return { ep: { type: 'point', p: world }, id: null }
  }
  if (target.kind === 'arrow') {
    if (target.from.type === 'onArrow' || target.to.type === 'onArrow') return { ep: { type: 'point', p: world }, id: null }
    const pr = projectOnPolyline(world, arrowPoints(target, board, env.measurer))
    return { ep: { type: 'onArrow', itemId: target.id, t: pr.t }, id: target.id }
  }
  if (target.kind === 'ink') return { ep: { type: 'point', p: world }, id: null }
  return { ep: { type: 'bound', itemId: target.id, side: 'auto' }, id: target.id }
}

/**
 * The shape pen: commit the clean shape a rough stroke was meant to be. Boxes and ellipses become
 * real shapes, so arrows (drawn or recognized) bind to them; an arrow's ends attach to whatever
 * they were drawn on. Returns false when the stroke is not a shape, so it stays ink.
 */
function commitShape(board: Board, points: Point[], zoom: number, tol: number): boolean {
  const r = recognize(points, zoom)
  const id = newId('i')
  const style = cmd.userStyle()
  switch (r.type) {
    case 'rect':
    case 'ellipse':
      return !!commit(cmd.create([{ id, kind: r.type, box: r.box, style }]), { label: r.type === 'rect' ? 'Add rectangle' : 'Add ellipse' })
    case 'diamond': {
      const { x, y, w, h } = r.box
      const pts = [{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 }, { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }, { x: x + w / 2, y }]
      return !!commit(cmd.create([{ id, kind: 'ink', points: pts, style }]), { label: 'Add diamond' })
    }
    case 'line':
      return !!commit(cmd.create([{ id, kind: 'ink', points: [r.from, r.to], style }]), { label: 'Add line' })
    case 'arrow': {
      const from = snapEndpoint(board, r.from, tol)
      const to = snapEndpoint(board, r.to, tol, from.id ?? undefined)
      if (from.id && from.id === to.id) return false
      return !!commit(cmd.create([{ id, kind: 'arrow', from: from.ep, to: to.ep, bends: [], style }]), { label: 'Add arrow' })
    }
    default:
      return false
  }
}

function resizeBox(start: Rect, h: Handle, dx: number, dy: number, keepAspect: boolean): Rect {
  let { x, y, w, h: hh } = start
  if (h === 'e') return { x, y, w: Math.max(40, w + dx), h: hh }
  if (h.includes('e')) w += dx
  if (h.includes('w')) { x += dx; w -= dx }
  if (h.includes('s')) hh += dy
  if (h.includes('n')) { y += dy; hh -= dy }
  if (keepAspect && start.w > 0 && start.h > 0) {
    const k = Math.max(Math.abs(w) / start.w, Math.abs(hh) / start.h)
    const nw = start.w * k * Math.sign(w || 1), nh = start.h * k * Math.sign(hh || 1)
    if (h.includes('w')) x = start.x + start.w - nw
    if (h.includes('n')) y = start.y + start.h - nh
    w = nw; hh = nh
  }
  // Dragging through the opposite edge flips rather than producing a negative size.
  if (w < 0) { x += w; w = -w }
  if (hh < 0) { y += hh; hh = -hh }
  return { x, y, w: Math.max(w, 4), h: Math.max(hh, 4) }
}

function shapeBox(start: Point, world: Point, square: boolean): Rect {
  const box = normRect(start, world)
  if (!square) return box
  const side = Math.max(box.w, box.h)
  return { x: world.x < start.x ? start.x - side : start.x, y: world.y < start.y ? start.y - side : start.y, w: side, h: side }
}

export function onPointerDown(e: PointerEvent, el: HTMLElement): void {
  if (e.pointerType === 'pen') lastPen = e.timeStamp
  // Palm rejection: ignore touch contacts while a pen is in use.
  if (e.pointerType === 'touch' && (e.timeStamp - lastPen < 1200 || (gesture && pointerId !== null && !touches.has(pointerId)))) return
  const p = local(e, el)
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, p)
    if (touches.size === 2) {
      // Two fingers: drop any uncommitted one-finger preview, then pinch.
      end()
      const [a, b] = [...touches.values()] as [Point, Point]
      gesture = { kind: 'pinch', d: dist(a, b), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
      setState({ gestureActive: true })
      return
    }
  }
  if (gesture) return
  if (e.button !== 0 && e.button !== 1) return
  if (getState().editing) commitEditing()
  const s = getState()
  el.setPointerCapture?.(e.pointerId)
  pointerId = e.pointerId
  const world = toWorld(s.camera, p)
  const tol = HIT_PX / s.camera.zoom
  const begin = (g: Gesture) => { gesture = g; setState({ gestureActive: true }) }

  if (e.button === 1 || s.spaceHeld || (e.pointerType === 'touch' && s.tool === 'select')) return begin({ kind: 'panning', last: p })
  switch (s.tool) {
    case 'pen':
    case 'shape':
      begin({ kind: 'inking', points: [world] })
      return setPreview({ kind: 'ink', points: [world] })
    case 'rect':
    case 'ellipse':
      return begin({ kind: 'shaping', shape: s.tool, startWorld: world })
    case 'arrow': {
      const snap = snapEndpoint(s.board, world, tol)
      return begin({ kind: 'connecting', from: snap.ep, fromWorld: world })
    }
    case 'text':
      pointerId = null
      startTextAt(world)
      return
    case 'select': {
      const hs = handlesFor(s.board, s.selection)
      const grab = (HANDLE_PX + 3) / s.camera.zoom
      const handle = hs?.handles.find((h) => Math.abs(h.p.x - world.x) <= grab && Math.abs(h.p.y - world.y) <= grab)?.h ?? null
      const hit = handle ? null : hitTest(s.board, world, tol, env.measurer)
      return begin({ kind: 'pending', start: p, startWorld: world, hit, shift: e.shiftKey, handle })
    }
  }
}

export function onPointerMove(e: PointerEvent, el: HTMLElement): void {
  const p = local(e, el)
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, p)
  if (!gesture) return
  const s = getState()
  if (gesture.kind === 'pinch') {
    if (touches.size < 2) return
    const [a, b] = [...touches.values()] as [Point, Point]
    const d = dist(a, b), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const cam = zoomAt(s.camera, mid, d / Math.max(gesture.d, 1))
    setState({ camera: { zoom: cam.zoom, pan: { x: cam.pan.x + mid.x - gesture.mid.x, y: cam.pan.y + mid.y - gesture.mid.y } } })
    gesture.d = d
    gesture.mid = mid
    return
  }
  if (e.pointerId !== pointerId) return
  const world = toWorld(s.camera, p)
  const tol = HIT_PX / s.camera.zoom
  switch (gesture.kind) {
    case 'pending': {
      if (dist(p, gesture.start) < DRAG_PX) return
      const g = gesture
      if (g.handle) {
        const hs = handlesFor(s.board, s.selection)
        if (!hs) return end()
        gesture = { kind: 'resizing', id: hs.id, handle: g.handle, startBox: hs.box, startWorld: g.startWorld }
      } else if (g.hit) {
        let ids = s.selection
        if (!ids.includes(g.hit)) {
          ids = g.shift ? [...ids, g.hit] : [g.hit]
          select(ids, true)
        }
        gesture = { kind: 'moving', startWorld: g.startWorld, ids: cmd.withGroups(s.board, ids) }
      } else {
        gesture = { kind: 'marquee', startWorld: g.startWorld, base: g.shift ? s.selection : [] }
      }
      return onPointerMove(e, el)
    }
    case 'panning': {
      setState({ camera: { zoom: s.camera.zoom, pan: { x: s.camera.pan.x + p.x - gesture.last.x, y: s.camera.pan.y + p.y - gesture.last.y } } })
      gesture.last = p
      return
    }
    case 'inking': {
      const events = e.getCoalescedEvents?.() ?? []
      for (const ce of events.length ? events : [e]) {
        const w = toWorld(s.camera, local(ce, el))
        const last = gesture.points[gesture.points.length - 1]!
        if (dist(w, last) * s.camera.zoom >= 0.7) gesture.points.push(w)
      }
      return setPreview({ kind: 'ink', points: gesture.points })
    }
    case 'shaping':
      return setPreview({ kind: 'shape', shape: gesture.shape, box: shapeBox(gesture.startWorld, world, e.shiftKey) })
    case 'connecting': {
      const exclude = gesture.from.type !== 'point' ? gesture.from.itemId : undefined
      const snap = snapEndpoint(s.board, world, tol, exclude)
      return setPreview({ kind: 'arrow', from: gesture.from, to: snap.ep, snapId: snap.id })
    }
    case 'moving':
      return setPreview({ kind: 'move', ids: gesture.ids, dx: world.x - gesture.startWorld.x, dy: world.y - gesture.startWorld.y })
    case 'resizing':
      return setPreview({ kind: 'resize', id: gesture.id, box: resizeBox(gesture.startBox, gesture.handle, world.x - gesture.startWorld.x, world.y - gesture.startWorld.y, e.shiftKey) })
    case 'marquee': {
      const box = normRect(gesture.startWorld, world)
      const ids = s.board.order.filter((id) => intersects(boundsOf(s.board.items[id]!, s.board, env.measurer), box))
      return setPreview({ kind: 'marquee', box, ids: [...new Set([...gesture.base, ...ids])] })
    }
  }
}

export function onPointerUp(e: PointerEvent, el: HTMLElement): void {
  if (e.pointerType === 'touch') {
    touches.delete(e.pointerId)
    if (gesture?.kind === 'pinch') {
      if (touches.size < 2) end()
      return
    }
  }
  if (!gesture || e.pointerId !== pointerId) return
  el.releasePointerCapture?.(e.pointerId)
  const s = getState()
  const p = local(e, el)
  const world = toWorld(s.camera, p)
  const g = gesture
  const tol = HIT_PX / s.camera.zoom
  end()
  switch (g.kind) {
    case 'pending': {
      // A click. Two quick clicks in one spot are a double-click.
      const dbl = e.timeStamp - lastClick.t < 400 && dist(p, lastClick.p) < 6
      lastClick = dbl ? { t: 0, p } : { t: e.timeStamp, p }
      if (dbl) {
        const it = g.hit ? s.board.items[g.hit] : null
        if (!it) return startTextAt(world)
        if (it.kind === 'text') return startEditItem(it.id)
        if (it.kind === 'arrow') return startEditItem(it.id, world)
        return
      }
      if (g.handle) return
      if (!g.hit) return g.shift ? undefined : select([], false)
      if (g.shift) return select(s.selection.includes(g.hit) ? s.selection.filter((i) => i !== g.hit) : [...s.selection, g.hit], true)
      return select(cmd.withGroups(s.board, [g.hit]), true)
    }
    case 'inking': {
      if (s.tool === 'shape' && commitShape(s.board, g.points, s.camera.zoom, tol)) return
      const pts = simplify(g.points, 0.75 / s.camera.zoom)
      commit(cmd.create([{ id: newId('i'), kind: 'ink', points: pts, style: cmd.userStyle() }]), { label: 'Draw' })
      return
    }
    case 'shaping': {
      const box = shapeBox(g.startWorld, world, e.shiftKey)
      if (box.w < 4 / s.camera.zoom || box.h < 4 / s.camera.zoom) return setState({ tool: 'select' })
      const id = newId('i')
      if (commit(cmd.create([{ id, kind: g.shape, box, style: cmd.userStyle() }]), { label: g.shape === 'rect' ? 'Add rectangle' : 'Add ellipse' })) select([id], false)
      return setState({ tool: 'select' })
    }
    case 'connecting': {
      if (dist(world, g.fromWorld) * s.camera.zoom < 8) return setState({ tool: 'select' })
      const exclude = g.from.type !== 'point' ? g.from.itemId : undefined
      const to = snapEndpoint(s.board, world, tol, exclude).ep
      const id = newId('i')
      if (commit(cmd.create([{ id, kind: 'arrow', from: g.from, to, bends: [], style: cmd.userStyle() }]), { label: 'Add arrow' })) select([id], false)
      return setState({ tool: 'select' })
    }
    case 'moving': {
      const dx = world.x - g.startWorld.x, dy = world.y - g.startWorld.y
      commit(cmd.move(s.board, g.ids, dx, dy), { label: 'Move' })
      return
    }
    case 'resizing': {
      commit(cmd.resize(s.board, g.id, resizeBox(g.startBox, g.handle, world.x - g.startWorld.x, world.y - g.startWorld.y, e.shiftKey)), { label: 'Resize' })
      return
    }
    case 'marquee': {
      const box = normRect(g.startWorld, world)
      const ids = s.board.order.filter((id) => intersects(boundsOf(s.board.items[id]!, s.board, env.measurer), box))
      return select([...new Set([...g.base, ...ids])], true)
    }
    default:
      return
  }
}

export function onPointerCancel(e: PointerEvent): void {
  touches.delete(e.pointerId)
  if (gesture && (e.pointerId === pointerId || gesture.kind === 'pinch')) end()
}

export function onWheel(e: WheelEvent, el: HTMLElement): void {
  e.preventDefault()
  const s = getState()
  const p = local(e, el)
  if (e.ctrlKey || e.metaKey) {
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022))
    setState({ camera: zoomAt(s.camera, p, factor) })
  } else {
    const k = e.deltaMode === 1 ? 32 : 1
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY
    setState({ camera: { zoom: s.camera.zoom, pan: { x: s.camera.pan.x - dx * k, y: s.camera.pan.y - dy * k } } })
  }
}

/** Selection outline padding helper for chrome. */
export const outlineOf = (r: Rect, zoom: number): Rect => pad(r, 4 / zoom)
