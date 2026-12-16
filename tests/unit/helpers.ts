/** Shared builders for the browser-side unit tests. Everything goes through applyEdit so stamps are real. */
import { applyEdit, draft, userStyle, agentStyle, type Change, type EditMeta, type ItemDraft, type Tx } from '../../src/board/commands.ts'
import { emptyHistory, record, type History } from '../../src/board/history.ts'
import { AGENT, HUMAN, emptyBoard, type ActorId, type Board, type Endpoint, type Id, type Point } from '../../src/board/types.ts'
import { fakeMeasurer } from '../../src/render/measure.ts'

export const M = fakeMeasurer

type Extra = Record<string, unknown>
export const text = (id: Id, x: number, y: number, source: string, extra: Extra = {}): ItemDraft =>
  ({ id, kind: 'text', at: { x, y }, width: 380, source, format: 'rich', fontSize: 20, style: userStyle(), ...extra }) as ItemDraft
export const box = (id: Id, x: number, y: number, w: number, h: number, extra: Extra = {}): ItemDraft =>
  ({ id, kind: 'rect', box: { x, y, w, h }, style: userStyle(), ...extra }) as ItemDraft
export const ellipse = (id: Id, x: number, y: number, w: number, h: number, extra: Extra = {}): ItemDraft =>
  ({ id, kind: 'ellipse', box: { x, y, w, h }, style: userStyle(), ...extra }) as ItemDraft
export const ink = (id: Id, points: Point[], extra: Extra = {}): ItemDraft =>
  ({ id, kind: 'ink', points, style: userStyle(), ...extra }) as ItemDraft
export const arrow = (id: Id, from: Endpoint, to: Endpoint, extra: Extra = {}): ItemDraft =>
  ({ id, kind: 'arrow', from, to, bends: [], style: userStyle(), ...extra }) as ItemDraft
export const pt = (x: number, y: number): Endpoint => ({ type: 'point', p: { x, y } })
export const bound = (itemId: Id, side: 'n' | 'e' | 's' | 'w' | 'auto' = 'auto'): Endpoint => ({ type: 'bound', itemId, side })
export const onArrow = (itemId: Id, t = 0.5): Endpoint => ({ type: 'onArrow', itemId, t })
export const filled = { style: { ...userStyle(), fill: '#FFEEAA' } }
export { agentStyle, userStyle }

export function circle(cx: number, cy: number, rx: number, ry = rx, n = 40, turns = 1): Point[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2 * turns
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }
  })
}
export const line = (x0: number, y0: number, x1: number, y1: number, n = 10): Point[] =>
  Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }))

/** A tiny editing session: board + history advanced through the same code the app uses. */
export class Session {
  board: Board
  history: History = emptyHistory()
  constructor(id = 'btest') {
    this.board = emptyBoard(id)
  }
  edit(changes: Change[], meta: Partial<EditMeta> = {}): Tx {
    const r = applyEdit(this.board, changes, { actorId: HUMAN, label: 'test', ...meta })
    if (!r) throw new Error('edit produced no transaction')
    this.board = r.board
    this.history = record(this.history, r.tx)
    return r.tx
  }
  add(drafts: ItemDraft[], actorId: ActorId = HUMAN, meta: Partial<EditMeta> = {}): Tx {
    return this.edit(drafts.map((d) => ({ id: d.id, after: stub(d), action: 'create' as const })), { actorId, ...meta })
  }
  /** One transaction per draft, so each gets its own revision (as separate gestures would). */
  each(drafts: ItemDraft[], actorId: ActorId = HUMAN, meta: Partial<EditMeta> = {}): void {
    for (const d of drafts) this.add([d], actorId, meta)
  }
  agent(drafts: ItemDraft[], runId = 'run1', providerLabel = 'Demo'): Tx {
    return this.add(drafts, AGENT, { runId, providerLabel, lastApplied: { runId, capturedRev: this.board.revision, addedIds: drafts.map((d) => d.id) } })
  }
}
const stub = (d: ItemDraft) => draft(d)

export function boardOf(drafts: ItemDraft[], id = 'btest'): Board {
  const s = new Session(id)
  if (drafts.length) s.add(drafts)
  return s.board
}

/** mulberry32: small seeded PRNG so randomized geometry is reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
