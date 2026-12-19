/**
 * Invocation lifecycle (brief §13): one run at a time, an immutable snapshot,
 * identity checks after every await, conservative stale rejection and a single
 * synchronous transaction for the whole contribution. A cancelled, failed or
 * stale run never touches the board.
 */
import { AskResponseSchema, ApiErrorSchema, BoardError, ERROR_COPY, checkProposal, type AskRequest, type Edit, type Proposal, type ErrorCode, type Status, StatusSchema } from '../../shared/contracts.ts'
import { create, draft, move, remove, setArrowLabel, setText, type Change, type ItemDraft } from '../board/commands.ts'
import { boundsOf, intersects, pad, union } from '../board/geometry.ts'
import { AGENT, newId, type Board, type Id, type Rect } from '../board/types.ts'
import { commit, commitEditing, editingRect, env, fitIds, hooks, previousSource } from '../editor/actions.ts'
import { parseCommand, runCommand } from '../editor/commands.ts'
import { getState, notify, setState, subscribe, viewportWorld, type NoticeAction } from '../editor/store.ts'
import { renderCrop } from '../render/crop.ts'
import { drawingDrafts, draftsBounds, shiftDraft } from './drawing.ts'
import { findPlacement, freeRegions, isFree, layoutProposal, linkArrow, placeAt } from './layout.ts'
import { resolveFocus, type Focus } from './focus.ts'
import { cancelLive, liveAsk, liveRunning } from './live.ts'
import { buildRequest } from './snapshot.ts'

type Active = { runId: Id; abort: AbortController; boardId: Id }
let active: Active | null = null
let presenceTimers: ReturnType<typeof setTimeout>[] = []
const completed: Id[] = []
const CONSENT_KEY = 'wb.liveConsent'

export const isRunning = () => !!active || liveRunning()

function clearPresenceTimers(): void {
  for (const t of presenceTimers) clearTimeout(t)
  presenceTimers = []
}
const current = (runId: Id) => active?.runId === runId && !active.abort.signal.aborted

function finish(runId: Id, phase: 'done' | 'stopped' | 'idle'): void {
  if (active?.runId !== runId) return
  active = null
  setState({ run: { phase, runId: null, focusRects: [] } })
  if (phase !== 'idle') setTimeout(() => { if (!active && getState().run.phase === phase) setState({ run: { phase: 'idle', runId: null, focusRects: [] } }) }, 1400)
}

/** Stop the active run. The provider call is aborted and nothing is committed. */
export function cancelRun(reason = 'user'): void {
  if (liveRunning()) cancelLive(reason)
  if (!active) return
  const { runId, abort } = active
  abort.abort()
  clearPresenceTimers()
  setState({ presence: null, announce: reason === 'user' ? 'Stopped. Your board is unchanged.' : getState().announce })
  finish(runId, reason === 'user' ? 'stopped' : 'idle')
}
hooks.cancelRun = cancelRun

export async function refreshStatus(): Promise<Status | null> {
  try {
    const res = await fetch('/api/status', { headers: { Accept: 'application/json' } })
    const parsed = StatusSchema.safeParse(await res.json())
    const status = parsed.success ? parsed.data : null
    setState({ status })
    return status
  } catch {
    setState({ status: null })
    return null
  }
}

// ---- conversation memory: the last few turns per board, sent as context ---------
type Turn = { asked: string; answered: string; ids: Id[] }
const turns = new Map<Id, Turn[]>()
export const conversationFor = (boardId: Id): Turn[] => turns.get(boardId) ?? []
function remember(boardId: Id, t: Turn): void {
  const list = [...conversationFor(boardId), t].slice(-6)
  turns.set(boardId, list)
}

/** View, free space and earlier turns: what the model needs to place things and follow up. */
function extrasFor(board: Board, focus: Focus): NonNullable<Parameters<typeof buildRequest>[0]['extras']> {
  const s = getState()
  const view = viewportWorld(s)
  const typing = editingRect()
  return {
    view,
    freeSpace: freeRegions(board, env.measurer, view, focus.focusBounds, { reserved: typing ? [typing] : [] }),
    conversation: conversationFor(board.id).map((t) => ({ ...t, ids: t.ids.filter((id) => board.items[id]).slice(0, 60) })),
  }
}

/**
 * A world drawing lands where it was drawn. A local one is placed as a unit: at the model's chosen
 * spot when it is free (and no blocks claimed that spot), else in free space next to the anchor.
 */
function placeDrawing(p: Proposal, board: Board, blocks: ItemDraft[], view: Rect, typing: Rect | null): ItemDraft[] {
  if (!p.drawing) return []
  const raw = drawingDrafts(p.drawing)
  if (p.drawing.space === 'world') return raw
  const b = draftsBounds(raw, env.measurer)
  if (!b) return []
  const withBlocks: Board = { ...board, items: { ...board.items }, order: [...board.order] }
  for (const d of blocks) { withBlocks.items[d.id] = draft(d); withBlocks.order.push(d.id) }
  const input = { board: withBlocks, anchorId: board.items[p.anchorId] ? p.anchorId : (blocks[0]?.id ?? p.anchorId), side: p.side, viewport: view, measurer: env.measurer, ...(typing ? { reserved: [typing] } : {}) }
  const size = { w: b.w, h: b.h }
  const spot = (p.at && !p.blocks.length ? placeAt(size, p.at, input) : null) ?? findPlacement(size, input)
  return raw.map((d) => shiftDraft(d, spot.origin.x - b.x, spot.origin.y - b.y))
}

/** Turn the model's edits into board changes, applied in order on a working copy. */
function applyEdits(board: Board, edits: Edit[]): { changes: Change[]; board: Board; touched: Id[] } {
  let work = board
  const changes: Change[] = []
  const touched: Id[] = []
  const step = (cs: Change[]) => {
    if (!cs.length) return
    const items = { ...work.items }
    for (const c of cs) {
      if (c.after) items[c.id] = c.after
      else delete items[c.id]
    }
    work = { ...work, items, order: work.order.filter((id) => items[id]) }
    changes.push(...cs)
  }
  for (const e of edits) {
    const it = work.items[e.id]
    if (!it) continue
    if (e.op === 'delete') {
      // Removing a box takes the arrows attached to it too, as a person would expect in a diagram.
      const attached = work.order.filter((id) => {
        const a = work.items[id]!
        return a.kind === 'arrow' && [a.from, a.to].some((ep) => ep.type !== 'point' && ep.itemId === e.id)
      })
      step(remove(work, [e.id, ...attached], env.measurer))
    }
    else if (e.op === 'move') { step(move(work, [e.id], e.dx, e.dy)); touched.push(e.id) }
    else if (it.kind === 'text') { step(setText(work, e.id, e.content)); touched.push(e.id) }
    else if (it.kind === 'arrow') { step(setArrowLabel(work, e.id, e.content.replace(/\n/g, ' ').slice(0, 120))); touched.push(e.id) }
  }
  return { changes, board: work, touched }
}

function focusInput() {
  const s = getState()
  return { selection: s.selection, deliberate: s.selectionDeliberate, viewport: viewportWorld(s), zoom: s.camera.zoom }
}

/** The exact request an invocation would send right now. Sends nothing. */
export async function previewRequest(): Promise<{ ok: true; request: AskRequest; focus: Focus } | { ok: false; code: ErrorCode }> {
  const s = getState()
  const fr = resolveFocus(s.board, focusInput(), env.measurer)
  if (!fr.ok) return fr
  try {
    const request = await buildRequest({ runId: newId('r'), board: s.board, focus: fr.focus, measurer: env.measurer, renderCrop, startingPoint: s.note, previousSource, extras: extrasFor(s.board, fr.focus) })
    return { ok: true, request, focus: fr.focus }
  } catch (e) {
    return { ok: false, code: e instanceof BoardError ? e.code : 'CROP_FAILED' }
  }
}

/** Free corner near the primary mark where the agent pointer can sit without covering it. */
function focusCorner(board: Board, r: Rect, zoom: number) {
  const o = 8 / zoom, sz = 26 / zoom
  const corners = [
    { x: r.x + r.w + o, y: r.y + r.h + o }, { x: r.x + r.w + o, y: r.y - o - sz },
    { x: r.x - o - sz, y: r.y + r.h + o }, { x: r.x - o - sz, y: r.y - o - sz },
  ]
  for (const c of corners) if (isFree({ x: c.x, y: c.y, w: sz, h: sz }, board, env.measurer)) return c
  return corners[0]!
}

function fail(code: ErrorCode, opts: { retryable?: boolean; text?: string } = {}): void {
  if (code === 'CANCELLED') return
  const actions: NoticeAction[] =
    code === 'NOT_CONFIGURED' || code === 'AUTH' ? ['settings', 'dismiss']
    : code === 'EMPTY_FOCUS' || code === 'BUSY' || code === 'CONTEXT_TOO_LARGE' ? ['dismiss']
    : code === 'RATE_LIMIT' && !opts.retryable ? ['dismiss']
    : ['retry', 'dismiss']
  notify({ tone: code === 'EMPTY_FOCUS' || code === 'BUSY' ? 'info' : 'error', text: opts.text ?? ERROR_COPY[code], actions, code })
}

function waitForIdleGesture(runId: Id): Promise<void> {
  if (!getState().gestureActive) return Promise.resolve()
  return new Promise((resolve) => {
    const un = subscribe(() => {
      if (!getState().gestureActive || !current(runId)) {
        un()
        resolve()
      }
    })
  })
}

async function post(req: AskRequest, signal: AbortSignal): Promise<unknown> {
  let res: Response
  try {
    res = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req), signal })
  } catch {
    if (signal.aborted) throw new BoardError('CANCELLED')
    throw new BoardError('PROVIDER', true)
  }
  let body: unknown
  try {
    body = await res.json()
  } catch {
    if (signal.aborted) throw new BoardError('CANCELLED')
    throw new BoardError(res.ok ? 'INVALID_PROPOSAL' : 'PROVIDER', true)
  }
  if (!res.ok) {
    const err = ApiErrorSchema.safeParse(body)
    if (err.success) throw new BoardError(err.data.error.code, err.data.error.retryable)
    throw new BoardError('PROVIDER', true)
  }
  return body
}

/** Did anything the answer depends on change since capture? Camera and selection are ignored. */
export function isStale(captured: Board, live: Board, req: AskRequest, depends: Id[], focusRects: Rect[]): boolean {
  if (live.id !== captured.id) return true
  const strict = new Set([...req.focus.primaryIds, ...depends])
  for (const o of req.objects) {
    const was = captured.items[o.id], now = live.items[o.id]
    if (!was || !now) return true
    if (now === was || now.modifiedRev === was.modifiedRev) continue
    if (strict.has(o.id)) return true
    // Supporting context may be moved, but not rewritten or rebound.
    if (now.attribution.content.revision !== was.attribution.content.revision) return true
    if (now.kind === 'arrow' && was.kind === 'arrow' && JSON.stringify([now.from, now.to]) !== JSON.stringify([was.from, was.to])) return true
  }
  // New human marks inside the focus may change the question; elsewhere they simply stay "recent".
  for (const id of live.order) {
    const it = live.items[id]!
    if (it.createdRev <= captured.revision || captured.items[id]) continue
    const b = boundsOf(it, live, env.measurer)
    if (focusRects.some((r) => intersects(b, r))) return true
  }
  return false
}

export async function invoke(opts: { confirmed?: boolean } = {}): Promise<void> {
  // The live collaborator can be talked over: a new ask takes over from the one in progress.
  if (active && !liveRunning()) {
    setState({ announce: 'An answer is already in progress. Press Escape to stop.' })
    return
  }
  if (getState().gestureActive) return
  const before = getState()
  const priorSelection = before.editing?.priorSelection ?? []
  const activeTextId = before.editing ? commitEditing() : null
  // Plain-words board commands ("clear the screen", "new note called X") run here, not on the model.
  const typed = activeTextId ? getState().board.items[activeTextId] : undefined
  const command = typed?.kind === 'text' ? parseCommand(typed.source) : null
  if (command) return runCommand(command, activeTextId)
  const s = getState()
  if (!s.board.order.length) return fail('EMPTY_FOCUS', s.status?.realtime ? { text: 'Type what you want drawn, or hold M and say it.' } : {})
  const status = s.status ?? (await refreshStatus())
  if (status?.realtime && (status.mode !== 'live' || opts.confirmed || localStorage.getItem(CONSENT_KEY) === '1')) {
    return liveAsk({ said: typed?.kind === 'text' ? typed.source : '', saidItemId: typed?.kind === 'text' ? activeTextId : null })
  }
  if (active) return
  if (!status) return fail('PROVIDER', { text: "Can't reach the local bridge. Start it with npm run dev, then retry." })
  if (status.mode === 'unavailable') return fail('NOT_CONFIGURED')
  if (status.mode === 'live' && !opts.confirmed && localStorage.getItem(CONSENT_KEY) !== '1') {
    setState({ dialog: 'consent' })
    return
  }

  // ---- capture: everything below works from this frozen snapshot -------------
  const board = getState().board
  const input = { ...focusInput(), activeTextId }
  if (activeTextId && priorSelection.length) { input.selection = priorSelection; input.deliberate = true }
  const fr = resolveFocus(board, input, env.measurer)
  if (!fr.ok) return fail(fr.code)
  const focus = fr.focus
  const runId = newId('r')
  const abort = new AbortController()
  active = { runId, abort, boardId: board.id }
  clearPresenceTimers()
  const focusRects = focus.regions.map((r) => pad(r.bounds, 10))
  const label = status.providerLabel
  const first = focus.regions[0]!
  notify(null)
  setState({
    run: { phase: 'preparing', runId, focusRects },
    presence: { actorId: AGENT, worldPoint: focusCorner(board, first.bounds, s.camera.zoom), phase: 'focus', runId, label: `${label} · Focus`, ...(first.ids[0] ? { targetId: first.ids[0] } : {}) },
    highlightIds: [],
    resultIds: [],
    announce: 'Preparing',
  })

  try {
    const req = await buildRequest({ runId, board, focus, measurer: env.measurer, renderCrop, startingPoint: getState().note, previousSource, signal: abort.signal, extras: extrasFor(board, focus) })
    if (!current(runId) || getState().board.id !== board.id) throw new BoardError('CANCELLED')

    setState({ run: { phase: 'requesting', runId, focusRects }, presence: { ...getState().presence!, phase: 'waiting' }, announce: `Asking ${label}` })
    const body = await post(req, abort.signal)
    if (!current(runId)) throw new BoardError('CANCELLED')

    setState({ run: { phase: 'validating', runId, focusRects } })
    const env1 = AskResponseSchema.safeParse(body)
    if (!env1.success || env1.data.runId !== runId || env1.data.boardId !== board.id || env1.data.capturedRev !== board.revision) throw new BoardError('INVALID_PROPOSAL', true)
    if (completed.includes(runId)) throw new BoardError('CANCELLED')
    const check = checkProposal(env1.data.proposal, new Set(req.objects.map((o) => o.id)))
    if (!check.ok) throw new BoardError('INVALID_PROPOSAL', true)
    const proposal = check.proposal
    const depends = [proposal.anchorId, ...(proposal.edits ?? []).map((e) => e.id), ...(proposal.drawing?.shapes ?? []).flatMap((sh) => (sh.type === 'arrow' ? [sh.fromId, sh.toId].filter((x): x is string => !!x) : [])), ...proposal.links.flatMap((l) => [l.from, l.to]).filter((r) => r.startsWith('item:')).map((r) => r.slice(5))]

    // Never apply over an active gesture; wait, then re-check everything.
    await waitForIdleGesture(runId)
    if (!current(runId)) throw new BoardError('CANCELLED')
    if (document.fonts?.ready) await document.fonts.ready
    if (!current(runId)) throw new BoardError('CANCELLED')
    await waitForIdleGesture(runId)
    if (!current(runId)) throw new BoardError('CANCELLED')

    // ---- from here to commit is synchronous -----------------------------------
    setState({ run: { phase: 'placing', runId, focusRects } })
    const live = getState()
    const editing = live.editing
    if (editing && !editing.isNew && (req.focus.primaryIds.includes(editing.id) || depends.includes(editing.id))) throw new BoardError('STALE', true)
    if (isStale(board, live.board, req, depends, focusRects)) throw new BoardError('STALE', true)
    const typing = editingRect()
    // Edits to existing objects first, so new blocks are placed around the board as it will be.
    const { changes: editChanges, board: edited, touched } = applyEdits(live.board, proposal.edits ?? [])
    // Links between two existing objects (rewiring after an edit) are drawn directly, not composed.
    const isBridge = (l: (typeof proposal.links)[number]) => l.from.startsWith('item:') && l.to.startsWith('item:')
    const bridges = proposal.links.filter((l) => isBridge(l) && edited.items[l.from.slice(5)] && edited.items[l.to.slice(5)])
      .map((l) => linkArrow(l, { type: 'bound', itemId: l.from.slice(5), side: 'auto' }, { type: 'bound', itemId: l.to.slice(5), side: 'auto' }))
    const laid = proposal.blocks.length
      ? layoutProposal({ ...proposal, links: proposal.links.filter((l) => !isBridge(l)) }, { board: edited, anchorId: proposal.anchorId, side: proposal.side, viewport: viewportWorld(live), measurer: env.measurer, ...(typing ? { reserved: [typing] } : {}) })
      : null
    const drawn = placeDrawing(proposal, edited, laid?.items ?? [], viewportWorld(live), typing)
    const newIds = [...(laid?.items.map((d) => d.id) ?? []), ...bridges.map((d) => d.id), ...drawn.map((d) => d.id)]
    // A follow-up that only edits keeps pointing at the surviving part of the earlier answer.
    const prev = live.board.lastApplied?.addedIds ?? []
    const addedIds = newIds.length ? newIds : [...new Set([...touched, ...prev])].filter((id) => edited.items[id])
    const tx = commit([...editChanges, ...create([...(laid?.items ?? []), ...bridges, ...drawn])], { actorId: AGENT, label: `${label} answer`, runId, providerLabel: label, lastApplied: { runId, capturedRev: board.revision, addedIds } })
    if (!tx) throw new BoardError('INVALID_PROPOSAL', true)
    const asked = req.objects.filter((o) => req.focus.primaryIds.includes(o.id)).map((o) => o.source ?? `(${o.kind})`).join(' | ')
    const answered = [...proposal.blocks.map((b) => b.content), ...(proposal.drawing?.shapes ?? []).flatMap((sh) => (sh.type === 'text' ? [sh.content] : sh.type === 'plot' ? [`plot of ${sh.fn}`] : [])), ...(proposal.drawing ? [`(drawing of ${proposal.drawing.shapes.length} shapes)`] : []), ...(proposal.edits ?? []).map((e) => (e.op === 'update' ? `changed ${e.id} to "${e.content}"` : `${e.op === 'delete' ? 'deleted' : 'moved'} ${e.id}`))].join(' / ')
    remember(board.id, { asked: asked.slice(0, 1000), answered: answered.slice(0, 2000), ids: addedIds.slice(0, 60) })
    completed.push(runId)
    if (completed.length > 50) completed.shift()

    const after = getState()
    const shown = addedIds.filter((id) => after.board.items[id])
    const resultBounds = union(shown.map((id) => boundsOf(after.board.items[id]!, after.board, env.measurer))) ?? viewportWorld(after)
    const firstId = laid?.firstId ?? shown[0]
    const firstBounds = firstId && after.board.items[firstId] ? boundsOf(after.board.items[firstId]!, after.board, env.measurer) : resultBounds
    const offscreen = shown.length > 0 && !intersects(pad(resultBounds, -Math.min(resultBounds.w, resultBounds.h) * 0.3), viewportWorld(after))
    const summary = proposal.blocks.slice().sort((a, b) => a.row - b.row || a.col - b.col)[0]?.content ?? ''
    const nEdits = proposal.edits?.length ?? 0
    const what = [proposal.blocks.length ? (proposal.blocks.length === 1 ? 'added a note' : `added ${proposal.blocks.length} notes`) : '', drawn.length ? 'drew on the board' : '', nEdits ? `changed ${nEdits} object${nEdits === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')
    setState({
      presence: { actorId: AGENT, worldPoint: { x: firstBounds.x - 8 / after.camera.zoom, y: firstBounds.y + 6 / after.camera.zoom }, phase: 'placing', runId, ...(firstId ? { targetId: firstId } : {}), label },
      highlightIds: shown,
      resultIds: shown,
      announce: `${label} ${what}${summary ? `: ${summary.slice(0, 140)}` : ''}`,
    })
    if (offscreen) notify({ tone: 'info', text: 'The answer was placed off screen to avoid covering your work.', actions: ['show', 'dismiss'] })
    presenceTimers.push(
      setTimeout(() => { if (getState().presence?.runId === runId) setState({ presence: { ...getState().presence!, fading: true }, highlightIds: [] }) }, 1500),
      setTimeout(() => { if (getState().presence?.runId === runId) setState({ presence: null }) }, 1900),
    )
    finish(runId, 'done')
  } catch (e) {
    const code: ErrorCode = e instanceof BoardError ? e.code : 'INVALID_PROPOSAL'
    const mine = active?.runId === runId
    if (mine) {
      clearPresenceTimers()
      setState({ presence: null })
      finish(runId, code === 'CANCELLED' ? 'stopped' : 'idle')
      if (code !== 'CANCELLED') fail(code, { retryable: e instanceof BoardError ? e.retryable : true })
    }
  }
}

export function grantLiveConsent(): void {
  try { localStorage.setItem(CONSENT_KEY, '1') } catch { /* storage may be unavailable */ }
  setState({ dialog: null })
  void invoke({ confirmed: true })
}

export function showResult(): void {
  const s = getState()
  const ids = s.resultIds.filter((id) => s.board.items[id])
  if (ids.length) fitIds(ids, 1)
  if (s.notice?.actions.includes('show')) notify(null)
}
