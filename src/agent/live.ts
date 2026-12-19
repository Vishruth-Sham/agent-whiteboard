/**
 * The live collaborator. The person says or types something; the model's reply arrives as a
 * stream of drawing operations and each one lands on the board the moment it is read, with the
 * collaborator's cursor moving to it and the mark drawing itself in. Nothing waits for the end
 * of the answer, the person can keep working meanwhile, and saying something new simply takes
 * over from whatever the collaborator was doing.
 *
 * One turn is one undo step, even though it is committed mark by mark.
 */
import { ApiErrorSchema, ERROR_COPY, type ErrorCode } from '../../shared/contracts.ts'
import { COLLABORATORS, LIVE_LIMITS, LiveOpSchema, LiveRequestSchema, type Collaborator, type LiveEvent, type LiveItem, type LiveOp, type LiveRequest, type PartialStroke } from '../../shared/live.ts'
import { partialPolylines } from '../../shared/svgPoints.ts'
import { INK } from './drawing.ts'
import { translateItem, type Change, type Tx } from '../board/commands.ts'
import { boundsOf, fitRect, intersects, pad, rectDistance, simplify, toWorld, union, type Camera } from '../board/geometry.ts'
import { expandGraph } from './graph.ts'
import { AGENT, newId, type Board, type Id, type Point, type Rect } from '../board/types.ts'
import { commit, editingRect, env } from '../editor/actions.ts'
import { tidy } from './tidy.ts'
import { getState, notify, setState, subscribe, viewportWorld } from '../editor/store.ts'
import { renderCrop } from '../render/crop.ts'
import { recentHumanEdits } from './focus.ts'
import { findPlacement, freeRegions, isFree, placeAt } from './layout.ts'
import { applyOp, boxOf, type LiveCtx } from './liveOps.ts'

/** A graph is expanded into box and arrow operations, then the frame from before it comes back. */
type QueueOp = LiveOp | { op: 'restore'; origin: Point | null }

type Run = {
  runId: Id
  boardId: Id
  abort: AbortController
  label: string
  voice: boolean
  capturedRev: number
  ctx: LiveCtx
  anchorId: Id | null
  queue: QueueOp[]
  /** The camera as the turn last left it. Once the person moves it, the turn stops steering the view. */
  cam: Camera | null
  deferred: Extract<LiveOp, { op: 'arrow' }>[]
  pumping: boolean
  streamEnded: boolean
  lastTx: Tx | null
  added: Id[]
  touched: Id[]
  ops: number
  startedAt: number
  firstAt: number | null
  /** The stroke now on screen as a growing ghost was already watched being drawn. */
  ghostShown: boolean
}

/** Which model holds the marker. Remembered in this browser. */
export function getCollaborator(): Collaborator {
  try {
    const c = localStorage.getItem('wb.collaborator')
    return (COLLABORATORS as readonly string[]).includes(c ?? '') ? (c as Collaborator) : 'codex'
  } catch { return 'codex' }
}
export function setCollaborator(c: Collaborator): void {
  try { localStorage.setItem('wb.collaborator', c) } catch { /* private mode */ }
  window.dispatchEvent(new Event('wb-collaborator'))
}
/** Who takes over when the collaborator fails or hits its limit before drawing. 'none' turns it off. */
export function getFallback(): Collaborator | 'none' {
  try {
    const c = localStorage.getItem('wb.fallback')
    if (c === 'none') return 'none'
    if ((COLLABORATORS as readonly string[]).includes(c ?? '')) return c as Collaborator
  } catch { /* private mode */ }
  return getCollaborator() === 'codex' ? 'sonnet' : 'codex'
}
export function setFallback(c: Collaborator | 'none'): void {
  try { localStorage.setItem('wb.fallback', c) } catch { /* private mode */ }
}
export const COLLABORATOR_LABEL: Record<Collaborator, string> = { codex: 'Codex', sonnet: 'Sonnet' }

let run: Run | null = null
/** Names the collaborator gave its marks, per board, so "make box a red" works turns later. */
const namesByBoard = new Map<Id, Map<string, Id>>()
let timers: ReturnType<typeof setTimeout>[] = []
let sayTimer: ReturnType<typeof setTimeout> | undefined
let pointer: { x: number; y: number } | null = null

if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => { pointer = { x: e.clientX, y: e.clientY } }, { passive: true })
}

export const liveRunning = () => !!run
const mine = (r: Run) => run === r && !r.abort.signal.aborted
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const round = (v: number) => Math.round(v)
const roundRect = (r: Rect): Rect => ({ x: round(r.x), y: round(r.y), w: Math.max(0, round(r.w)), h: Math.max(0, round(r.h)) })

/** The pointer in world coordinates, when it is over the board. */
export function pointerWorld(): Point | null {
  const el = typeof document !== 'undefined' ? document.querySelector('.board') : null
  if (!pointer || !el) return null
  const r = el.getBoundingClientRect()
  if (pointer.x < r.left || pointer.x > r.right || pointer.y < r.top || pointer.y > r.bottom) return null
  return toWorld(getState().camera, { x: pointer.x - r.left, y: pointer.y - r.top })
}

/** Everything the collaborator is told about the board for one turn. Small on purpose. */
export function describeBoard(board: Board, view: Rect, selection: Id[]): Pick<LiveRequest, 'items' | 'omitted' | 'recent' | 'selection'> & { inView: Id[]; humanInk: boolean } {
  const m = env.measurer
  const near = pad(view, 160)
  const all = board.order.map((id) => ({ id, it: board.items[id]!, b: boundsOf(board.items[id]!, board, m) }))
  const seen = all.filter((x) => intersects(x.b, near))
  const rest = all.filter((x) => !intersects(x.b, near)).sort((a, b) => rectDistance(a.b, view) - rectDistance(b.b, view))
  const take = [...seen, ...rest].slice(0, LIVE_LIMITS.items)
  const kept = new Set(take.map((x) => x.id))
  const end = (ep: { type: string; itemId?: Id; p?: Point }): LiveItem['from'] => (ep.type === 'point' ? [round(ep.p!.x), round(ep.p!.y)] : kept.has(ep.itemId!) ? ep.itemId! : undefined)
  const items: LiveItem[] = take.map(({ id, it, b }) => {
    const o: LiveItem = { id, kind: it.kind, b: [round(b.x), round(b.y), Math.max(0, round(b.w)), Math.max(0, round(b.h))], by: it.createdBy === 'agent' ? 'me' : 'you' }
    if (it.kind === 'text') {
      o.text = it.source.slice(0, LIVE_LIMITS.itemText)
      const box = boxOf(board, it)
      if (box && kept.has(box)) o.in = box
    } else if (it.kind === 'arrow') {
      if (it.label) o.text = it.label.slice(0, LIVE_LIMITS.itemText)
      const from = end(it.from), to = end(it.to)
      if (from !== undefined) o.from = from
      if (to !== undefined) o.to = to
    } else if (it.kind === 'ink' && it.createdBy !== 'agent') {
      // Corners of the person's stroke, so a label or an addition can sit exactly on it.
      let tol = Math.max(4, Math.max(b.w, b.h) / 14)
      let pts = simplify(it.points, tol)
      while (pts.length > 16) pts = simplify(it.points, (tol *= 1.6))
      if (pts.length > 1) o.pts = pts.flatMap((p) => [round(p.x), round(p.y)])
    }
    return o
  })
  return {
    items,
    omitted: all.length - take.length,
    recent: recentHumanEdits(board).substantive.map((it) => it.id).filter((id) => kept.has(id)).slice(0, 20),
    selection: selection.filter((id) => kept.has(id)).slice(0, 60),
    inView: seen.map((x) => x.id),
    humanInk: seen.some((x) => x.it.kind === 'ink' && x.it.createdBy === 'human'),
  }
}

async function buildRequest(r: Run, said: string, saidItemId: Id | null, at: Point | null): Promise<LiveRequest> {
  const s = getState()
  const board = s.board
  const view = viewportWorld(s)
  const d = describeBoard(board, view, s.selection)
  const focusIds = [...(saidItemId ? [saidItemId] : []), ...d.selection, ...d.recent.slice(0, 3)].filter((id) => board.items[id])
  const focus = union(focusIds.map((id) => boundsOf(board.items[id]!, board, env.measurer))) ?? (at ? { x: at.x, y: at.y, w: 1, h: 1 } : { x: view.x + view.w / 2, y: view.y + view.h / 2, w: 1, h: 1 })
  r.anchorId = focusIds[0] ?? null
  const typing = editingRect()
  const req: LiveRequest = {
    protocol: 1,
    runId: r.runId,
    boardId: board.id,
    said: said.slice(0, LIVE_LIMITS.saidChars),
    ...(r.voice ? { spoken: true } : {}),
    ...(saidItemId ? { saidItemId } : {}),
    view: roundRect(view),
    ...(at ? { pointer: { x: round(at.x), y: round(at.y) } } : {}),
    selection: d.selection,
    recent: d.recent,
    items: d.items,
    omitted: d.omitted,
    free: freeRegions(board, env.measurer, view, focus, { reserved: typing ? [typing] : [] }).slice(0, 6).map(roundRect),
    ...(getCollaborator() === 'sonnet' ? { collaborator: 'sonnet' as const } : {}),
    ...(getFallback() !== 'none' && getFallback() !== getCollaborator() ? { fallback: getFallback() as Collaborator } : {}),
  }
  // Handwriting and sketches only exist as pixels. Typed boards skip the image: it is the slow part.
  if (d.humanInk) {
    try {
      const crop = await renderCrop(board, d.inView, roundRect(view), { scaleCap: 1 })
      if (crop.bytes <= LIVE_LIMITS.pngBytes) req.image = { worldBounds: crop.worldBounds, width: crop.width, height: crop.height, pngBase64: crop.pngBase64 }
    } catch { /* the scene text still goes */ }
  }
  return LiveRequestSchema.parse(req)
}

// ---- applying operations --------------------------------------------------------------
function waitForIdleGesture(r: Run): Promise<void> {
  if (!getState().gestureActive) return Promise.resolve()
  return new Promise((resolve) => {
    const un = subscribe(() => {
      if (!getState().gestureActive || !mine(r)) {
        un()
        resolve()
      }
    })
  })
}

/** Fold this turn's commits into one undo step, as long as the person did nothing in between. */
function mergeUndo(r: Run, tx: Tx): void {
  const prev = r.lastTx
  const h = getState().history
  const n = h.undo.length
  if (prev && h.undo[n - 1]?.id === tx.id && h.undo[n - 2]?.id === prev.id) {
    const merged: Tx = {
      ...prev,
      patches: [...prev.patches, ...tx.patches],
      orderBefore: prev.orderBefore ?? tx.orderBefore,
      orderAfter: tx.orderAfter ?? prev.orderAfter,
      lastAppliedAfter: tx.lastAppliedAfter,
      bytes: prev.bytes + tx.bytes,
    }
    setState({ history: { undo: [...h.undo.slice(0, n - 2), merged], redo: [] } })
    r.lastTx = merged
  } else r.lastTx = tx
}

function markFresh(ids: Id[]): void {
  if (!ids.length) return
  setState((s) => ({ drawIds: [...s.drawIds, ...ids] }))
  timers.push(setTimeout(() => setState((s) => ({ drawIds: s.drawIds.filter((id) => !ids.includes(id)) })), 700))
}

function say(r: Run, text: string): void {
  clearTimeout(sayTimer)
  setState({ say: text, announce: `${r.label}: ${text}` })
  sayTimer = setTimeout(() => setState({ say: null }), Math.min(9000, 2500 + text.length * 55))
  if (r.voice && typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
    try {
      speechSynthesis.cancel()
      const u = new SpeechSynthesisUtterance(text)
      u.rate = 1.12
      speechSynthesis.speak(u)
    } catch { /* speech is a nicety */ }
  }
}

function placeFrame(r: Run, op: Extract<LiveOp, { op: 'frame' }>): void {
  const s = getState()
  const view = viewportWorld(s)
  const typing = editingRect()
  const size = { w: op.w, h: op.h }
  const anchorId = r.anchorId && s.board.items[r.anchorId] ? r.anchorId : ''
  const input = { board: s.board, anchorId, side: 'auto' as const, viewport: view, measurer: env.measurer, ...(typing ? { reserved: [typing] } : {}) }
  // The model's own spot first; with nothing to sit next to, the middle of the view; else beside the focus.
  const wish = op.x !== undefined && op.y !== undefined ? { x: op.x, y: op.y } : anchorId ? null : { x: view.x + (view.w - op.w) / 2, y: view.y + (view.h - op.h) / 2 }
  const spot = (wish ? placeAt(size, wish, input) : null) ?? findPlacement(size, input)
  r.ctx.origin = { x: round(spot.origin.x), y: round(spot.origin.y) }
  follow(r, { x: r.ctx.origin.x, y: r.ctx.origin.y, w: op.w, h: op.h })
}

let glide = 0
/**
 * Bring a rectangle into view the way a person steps back from the board: a short glide, never
 * zooming in, and only while the person has not moved the view themselves during this turn.
 */
function follow(r: Run, rect: Rect): void {
  const s = getState()
  if (r.cam !== s.camera) return
  const view = viewportWorld(s)
  const inside = rect.x >= view.x && rect.y >= view.y && rect.x + rect.w <= view.x + view.w && rect.y + rect.h <= view.y + view.h
  if (inside) return
  const target = fitRect(union([pad(view, -Math.min(view.w, view.h) * 0.05), rect])!, s.viewport, 48, s.camera.zoom)
  if (target.zoom < 0.35) return
  const from = s.camera
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const t0 = performance.now()
  const id = ++glide
  const step = () => {
    if (id !== glide || r.cam !== getState().camera || !mine(r)) return
    const k = reduce ? 1 : Math.min(1, (performance.now() - t0) / 420)
    const e = 1 - (1 - k) ** 3
    const cam = { zoom: from.zoom + (target.zoom - from.zoom) * e, pan: { x: from.pan.x + (target.pan.x - from.pan.x) * e, y: from.pan.y + (target.pan.y - from.pan.y) * e } }
    setState({ camera: cam })
    r.cam = getState().camera
    if (k < 1) requestAnimationFrame(step)
  }
  step()
}

/** A graph: lay it out, give it a frame of its own, and queue its boxes and arrows to be drawn in order. */
function startGraph(r: Run, op: Extract<LiveOp, { op: 'graph' }>): void {
  const before = r.ctx.origin
  const { size, ops } = expandGraph(op, env.measurer)
  const ox = before?.x ?? 0, oy = before?.y ?? 0
  placeFrame(r, { op: 'frame', w: size.w, h: size.h, ...(op.x !== undefined && op.y !== undefined ? { x: op.x + ox, y: op.y + oy } : {}) })
  r.queue.unshift(...ops, { op: 'restore', origin: before })
}

/**
 * Text and boxes written straight onto the board (no frame) must not land on top of what is
 * already there: slide them to the nearest free spot. Strokes and arrows are left alone, because
 * circling or underlining something means overlapping it.
 */
function clearOf(r: Run, op: LiveOp, changes: Change[], board: Board): Change[] {
  if (r.ctx.origin || (op.op !== 'text' && op.op !== 'box')) return changes
  const made = changes.flatMap((c) => (c.action === 'create' && c.after ? [c.after] : []))
  const first = made[0]
  if (!first || first.kind === 'arrow') return changes
  const temp: Board = { ...board, items: { ...board.items, [first.id]: first } }
  const b = boundsOf(first, temp, env.measurer)
  const typing = editingRect()
  const reserved = typing ? [typing] : []
  if (isFree(b, board, env.measurer, reserved)) return changes
  const spot = placeAt({ w: b.w, h: b.h }, { x: b.x, y: b.y }, { board, anchorId: '', side: 'auto', viewport: viewportWorld(getState()), measurer: env.measurer, reserved })
  if (!spot) return changes
  const dx = spot.origin.x - b.x, dy = spot.origin.y - b.y
  return changes.map((c) => (c.after && made.includes(c.after) ? { ...c, after: translateItem(c.after, dx, dy) } : c))
}

/** Show the stroke that is still being written. Only when caught up, so it lands in the right frame. */
function showPartial(r: Run, p: PartialStroke): void {
  if (r.queue.length || r.pumping || getState().board.id !== r.boardId) return
  const ox = r.ctx.origin?.x ?? 0, oy = r.ctx.origin?.y ?? 0
  const lines = partialPolylines(p.d, { scale: p.scale, dx: ox + p.x, dy: oy + p.y }).map((sp) => sp.points)
  const last = lines.at(-1)?.at(-1)
  if (!last) return
  if (r.firstAt === null) {
    r.firstAt = performance.now() - r.startedAt
    setState({ run: { phase: 'placing', runId: r.runId, focusRects: [] } })
  }
  r.ghostShown = true
  setState({
    liveGhost: { lines, ink: INK[(p.color as keyof typeof INK) ?? 'blue'] ?? INK.blue, width: p.width ?? 1.8 },
    presence: { actorId: AGENT, worldPoint: last, phase: 'drawing', runId: r.runId, label: r.label },
  })
}

/** Returns true when the mark was already watched being drawn, so no pause is needed after it. */
function apply(r: Run, op: QueueOp, final = false): boolean {
  const watched = r.ghostShown && op.op === 'svg'
  if (r.ghostShown) {
    r.ghostShown = false
    setState({ liveGhost: null })
  }
  if (op.op === 'say') { say(r, op.text); return false }
  if (op.op === 'frame') { placeFrame(r, op); return true }
  if (op.op === 'restore') { r.ctx.origin = op.origin; return true }
  if (op.op === 'graph') { startGraph(r, op); return true }
  if (op.op === 'look') {
    const ox = r.ctx.origin?.x ?? 0, oy = r.ctx.origin?.y ?? 0
    follow(r, { x: op.x + ox, y: op.y + oy, w: op.w, h: op.h })
    return true
  }
  // Small text is unreadable on a zoomed-out view (Excalidraw's MCP has the same rule).
  if (op.op === 'text' && op.size === 'small' && getState().camera.zoom < 0.75) op = { ...op, size: 'normal' }
  const before = getState().board
  const res = applyOp(op, before, r.ctx, env.measurer)
  if (res.kind === 'defer') {
    if (!final && op.op === 'arrow') r.deferred.push(op)
    return true
  }
  if (res.kind === 'skip') return true
  const added = [...r.added, ...res.created]
  const tx = commit(clearOf(r, op, res.changes, before), { actorId: AGENT, label: `${r.label} drawing`, runId: r.runId, providerLabel: r.label, lastApplied: { runId: r.runId, capturedRev: r.capturedRev, addedIds: added } })
  if (!tx) return true
  r.added = added
  r.touched.push(...res.touched)
  mergeUndo(r, tx)
  const after = getState()
  const shown = [...res.created, ...res.touched].filter((id) => after.board.items[id])
  if (!watched) markFresh(res.created)
  const b = union(shown.map((id) => boundsOf(after.board.items[id]!, after.board, env.measurer)))
  if (b && !r.ctx.origin) follow(r, pad(b, 24))
  if (b) setState({ presence: { actorId: AGENT, worldPoint: { x: b.x + b.w + 4 / after.camera.zoom, y: b.y + b.h + 2 / after.camera.zoom }, phase: 'drawing', runId: r.runId, label: r.label, ...(shown[0] ? { targetId: shown[0] } : {}) } })
  return watched
}

async function pump(r: Run): Promise<void> {
  if (r.pumping) return
  r.pumping = true
  try {
    while (mine(r)) {
      const op = r.queue.shift()
      if (!op) break
      await waitForIdleGesture(r)
      if (!mine(r) || getState().board.id !== r.boardId) break
      if (r.firstAt === null) {
        r.firstAt = performance.now() - r.startedAt
        setState({ run: { phase: 'placing', runId: r.runId, focusRects: [] } })
      }
      r.ops++
      const noPause = apply(r, op)
      // Arrows that were waiting for their ends.
      if (r.deferred.length && op.op !== 'say' && op.op !== 'frame') {
        const waiting = r.deferred
        r.deferred = []
        for (const a of waiting) apply(r, a)
      }
      // Keep a drawing rhythm, but never fall behind the stream.
      if (!noPause) await sleep(r.queue.length > 5 ? 25 : r.queue.length > 1 ? 70 : 130)
    }
  } finally {
    r.pumping = false
  }
  if (mine(r) && r.streamEnded && !r.queue.length) finish(r, 'done')
}

function clearTimers(): void {
  for (const t of timers) clearTimeout(t)
  timers = []
}

/** Whether the turn's drawing is tidied in code when it ends. On unless turned off in this browser. */
export const tidyOn = (): boolean => { try { return localStorage.getItem('wb.tidy') !== '0' } catch { return true } }

/** Tidies everything the collaborator drew that the person hasn't touched (for evals: before vs after). */
export function tidyBoard(): number {
  const b = getState().board
  const ids = b.order.filter((id) => b.items[id]!.createdBy === 'agent' && b.items[id]!.lastEditedBy === 'agent')
  const changes = tidy(b, ids, env.measurer)
  if (changes.length) commit(changes, { actorId: AGENT, label: 'Tidy' })
  return changes.length
}

/** Straightens what the turn drew (rows, sizes, gaps, loose ends, labels on lines), as part of its one undo. */
function tidyTurn(r: Run): void {
  if (!tidyOn() || !r.added.length) return
  const b = getState().board
  // Only marks still exactly as the collaborator left them: never what the person has since touched.
  const ids = r.added.filter((id) => b.items[id]?.lastEditedBy === 'agent')
  const changes = tidy(b, ids, env.measurer)
  if (!changes.length) return
  const tx = commit(changes, { actorId: AGENT, label: `${r.label} drawing`, runId: r.runId, providerLabel: r.label })
  if (tx) mergeUndo(r, tx)
}

function finish(r: Run, how: 'done' | 'stopped' | 'failed'): void {
  if (run !== r) return
  if (how === 'done') for (const a of r.deferred) apply(r, a, true)
  if (how === 'done') tidyTurn(r)
  run = null
  if (getState().liveGhost) setState({ liveGhost: null })
  const s = getState()
  const shown = [...new Set([...r.added, ...r.touched])].filter((id) => s.board.items[id])
  setState({
    run: { phase: how === 'done' ? 'done' : how === 'stopped' ? 'stopped' : 'idle', runId: null, focusRects: [] },
    resultIds: shown.length ? shown : s.resultIds,
    presence: s.presence?.runId === r.runId ? { ...s.presence, fading: true } : s.presence,
    ...(how === 'done' && r.ops ? { announce: `${r.label} drew on the board.` } : {}),
  })
  setTimeout(() => {
    const now = getState()
    if (now.presence?.runId === r.runId) setState({ presence: null })
    if (!run && (now.run.phase === 'done' || now.run.phase === 'stopped')) setState({ run: { phase: 'idle', runId: null, focusRects: [] } })
  }, 900)
  if (how === 'done' && !r.ops) notify({ tone: 'info', text: `${r.label} had nothing to add. Say what you want drawn.`, actions: ['dismiss'] })
}

/** Stop the collaborator. What it has already drawn stays; one undo removes it. */
export function cancelLive(reason = 'user'): void {
  const r = run
  if (!r) return
  r.abort.abort()
  r.queue = []
  clearTimeout(sayTimer)
  if (typeof speechSynthesis !== 'undefined') { try { speechSynthesis.cancel() } catch { /* ignore */ } }
  setState({ say: null, ...(reason === 'user' ? { announce: 'Stopped.' } : {}) })
  finish(r, reason === 'replace' ? 'failed' : 'stopped')
}

function fail(code: ErrorCode): void {
  if (code === 'CANCELLED') return
  notify({ tone: 'error', text: code === 'PROVIDER' ? "The live collaborator didn't answer. Try again." : ERROR_COPY[code], actions: code === 'NOT_CONFIGURED' || code === 'AUTH' ? ['settings', 'dismiss'] : ['dismiss'], code })
}

/**
 * Hand the collaborator the marker. `said` is what the person said or typed; empty means
 * "your turn". A turn already in progress is taken over, keeping what it drew.
 */
export async function liveAsk(opts: { said: string; saidItemId?: Id | null; voice?: boolean }): Promise<void> {
  if (run) cancelLive('replace')
  const s = getState()
  const label = getCollaborator() === 'sonnet' ? 'Sonnet' : (s.status?.providerLabel ?? 'AI')
  let names = namesByBoard.get(s.board.id)
  if (!names) namesByBoard.set(s.board.id, (names = new Map()))
  const r: Run = {
    runId: newId('r'), boardId: s.board.id, abort: new AbortController(), label, voice: !!opts.voice, capturedRev: s.board.revision,
    ctx: { names, origin: null }, anchorId: null, queue: [], cam: s.camera, deferred: [], pumping: false, streamEnded: false, lastTx: null, added: [], touched: [], ops: 0,
    startedAt: performance.now(), firstAt: null, ghostShown: false,
  }
  run = r
  clearTimers()
  notify(null)
  const at = pointerWorld()
  const view = viewportWorld(s)
  const said = opts.said.trim()
  const saidItem = opts.saidItemId ? s.board.items[opts.saidItemId] : undefined
  const sb = saidItem ? boundsOf(saidItem, s.board, env.measurer) : null
  setState({
    run: { phase: 'requesting', runId: r.runId, focusRects: [] },
    presence: { actorId: AGENT, worldPoint: sb ? { x: sb.x + sb.w + 8, y: sb.y + sb.h } : at ?? { x: view.x + view.w / 2, y: view.y + view.h / 2 }, phase: 'waiting', runId: r.runId, label },
    highlightIds: [],
    announce: `${label} is on it`,
    ...(opts.voice && said ? { say: null, heard: said } : {}),
  })
  if (opts.voice && said) timers.push(setTimeout(() => setState({ heard: null }), 4000))

  try {
    const req = await buildRequest(r, said, opts.saidItemId ?? null, at)
    if (!mine(r)) return
    let res: Response
    try {
      res = await fetch('/api/live', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req), signal: r.abort.signal })
    } catch {
      if (mine(r)) { finish(r, 'failed'); fail('PROVIDER') }
      return
    }
    if (!res.ok || !res.body) {
      const err = ApiErrorSchema.safeParse(await res.json().catch(() => null))
      if (mine(r)) { finish(r, 'failed'); fail(err.success ? err.data.error.code : 'PROVIDER') }
      return
    }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let failed: ErrorCode | null = null
    const line = (l: string) => {
      if (!l.trim()) return
      let ev: LiveEvent
      try { ev = JSON.parse(l) as LiveEvent } catch { return }
      if (ev.t === 'op') {
        // Checked again here with the bridge's own validator: nothing unvalidated reaches the board.
        const op = LiveOpSchema.safeParse(ev.op)
        if (op.success) { r.queue.push(op.data); void pump(r) }
      }
      else if (ev.t === 'part') showPartial(r, ev.stroke)
      else if (ev.t === 'error') failed = ev.code as ErrorCode
      else if (ev.t === 'fallback') {
        r.label = COLLABORATOR_LABEL[ev.to]
        notify({ tone: 'info', text: `${COLLABORATOR_LABEL[ev.from]} ${ev.code === 'RATE_LIMIT' ? 'is at its usage limit' : "didn't answer"}, so ${r.label} is drawing instead.`, actions: ['dismiss'] })
      }
    }
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true as const, value: undefined }))
      if (value) {
        buf += dec.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) { line(buf.slice(0, nl)); buf = buf.slice(nl + 1) }
      }
      if (done) break
    }
    line(buf)
    if (!mine(r)) return
    r.streamEnded = true
    if (failed && !r.ops && !r.queue.length) { finish(r, 'failed'); fail(failed); return }
    if (failed) fail(failed)
    void pump(r)
  } catch {
    if (mine(r)) { finish(r, 'failed'); fail('BAD_REQUEST') }
  }
}

/** Test hook: forget conversation names (a new board starts clean anyway). */
export function resetLive(): void {
  if (run) cancelLive('reset')
  namesByBoard.clear()
}
