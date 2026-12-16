/**
 * Persisted document schema (brief §8). Validators are the source of truth.
 * Selection, camera, previews, credentials, notes and model output never live here.
 */
import { z } from 'zod'
import {
  ActionKindSchema,
  EndpointSchema,
  IdSchema,
  OriginSchema,
  PointSchema,
  RoleSchema,
  TextFormatSchema,
  type Endpoint,
  type Origin,
  type Point,
  type Rect,
  type Role,
  type ActionKind,
} from '../../shared/contracts.ts'

export type { Endpoint, Origin, Point, Rect, Role, ActionKind }
export type Id = string

export const SCHEMA_VERSION = 1 as const
export const HUMAN = 'human:local' as const
export const AGENT = 'agent:board' as const
export const ActorIdSchema = z.enum([HUMAN, AGENT])
export type ActorId = z.infer<typeof ActorIdSchema>
export const originOf = (a: ActorId): Origin => (a === AGENT ? 'agent' : 'human')

const rev = z.number().int().min(0)
export const StampSchema = z.strictObject({
  actorId: ActorIdSchema,
  revision: rev,
  action: ActionKindSchema,
  runId: IdSchema.optional(),
  providerLabel: z.string().max(24).optional(),
})
export type Stamp = z.infer<typeof StampSchema>

export const AttributionSchema = z.strictObject({
  origin: StampSchema,
  lastAction: StampSchema,
  content: StampSchema,
  geometry: StampSchema,
  style: StampSchema,
  copiedFrom: IdSchema.optional(),
})
export type Attribution = z.infer<typeof AttributionSchema>

const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/)
export const StyleSchema = z.strictObject({
  ink: color,
  fill: color.optional(),
  strokeWidth: z.number().finite().min(0.25).max(24),
})
export type Style = z.infer<typeof StyleSchema>

const base = {
  id: IdSchema,
  createdBy: OriginSchema,
  lastEditedBy: OriginSchema,
  createdRev: rev,
  modifiedRev: rev,
  groupId: IdSchema.optional(),
  runId: IdSchema.optional(),
  role: RoleSchema.optional(),
  relatesTo: z.array(IdSchema).max(32).optional(),
  style: StyleSchema,
  attribution: AttributionSchema,
}

const positive = z.number().finite().gt(0)
const BoxSchema = z.strictObject({ x: z.number().finite(), y: z.number().finite(), w: positive, h: positive })

export const InkSchema = z.strictObject({
  ...base,
  kind: z.literal('ink'),
  points: z.array(PointSchema).min(1).max(20_000),
})
export const RectItemSchema = z.strictObject({ ...base, kind: z.literal('rect'), box: BoxSchema })
export const EllipseItemSchema = z.strictObject({ ...base, kind: z.literal('ellipse'), box: BoxSchema })
export const TextItemSchema = z.strictObject({
  ...base,
  kind: z.literal('text'),
  at: PointSchema,
  /** Wrap width in world units. Rendered width is min(natural width, width). */
  width: z.number().finite().min(24).max(2400),
  source: z.string().max(8000),
  format: TextFormatSchema,
  fontSize: z.number().finite().min(8).max(96),
  align: z.enum(['left', 'center']).optional(),
})
export const ArrowItemSchema = z.strictObject({
  ...base,
  kind: z.literal('arrow'),
  from: EndpointSchema,
  to: EndpointSchema,
  bends: z.array(PointSchema).max(8),
  label: z.string().max(120).optional(),
  dash: z.boolean().optional(),
  head: z.enum(['arrow', 'none']).optional(),
})

export const ItemSchema = z.discriminatedUnion('kind', [
  InkSchema,
  RectItemSchema,
  EllipseItemSchema,
  TextItemSchema,
  ArrowItemSchema,
])
export type Item = z.infer<typeof ItemSchema>
export type InkItem = z.infer<typeof InkSchema>
export type ShapeItem = z.infer<typeof RectItemSchema> | z.infer<typeof EllipseItemSchema>
export type TextItem = z.infer<typeof TextItemSchema>
export type ArrowItem = z.infer<typeof ArrowItemSchema>

export const ChangeRecordSchema = z.strictObject({
  txId: IdSchema,
  revision: rev,
  actorId: ActorIdSchema,
  runId: IdSchema.optional(),
  reversesTxId: IdSchema.optional(),
  changes: z.array(z.strictObject({ itemId: IdSchema, action: ActionKindSchema })).max(2000),
})
export type ChangeRecord = z.infer<typeof ChangeRecordSchema>

export const LastAppliedSchema = z.strictObject({
  runId: IdSchema,
  capturedRev: rev,
  addedIds: z.array(IdSchema),
})
export type LastApplied = z.infer<typeof LastAppliedSchema>

export const MAX_RECENT_CHANGES = 200

export const BoardSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: IdSchema,
  title: z.string().max(200),
  revision: rev,
  items: z.record(IdSchema, ItemSchema),
  order: z.array(IdSchema).max(20_000),
  lastApplied: LastAppliedSchema.optional(),
  recentChanges: z.array(ChangeRecordSchema).max(MAX_RECENT_CHANGES),
})
export type Board = z.infer<typeof BoardSchema>

export function newId(prefix = 'i'): Id {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += (b % 36).toString(36)
  return prefix + s
}

export function emptyBoard(id = newId('b')): Board {
  return { schemaVersion: SCHEMA_VERSION, id, title: 'Untitled board', revision: 0, items: {}, order: [], recentChanges: [] }
}

export class InvariantError extends Error {}

/** Reference checks that zod cannot express. `ids` limits the scan to changed items. */
export function checkInvariants(board: Board, ids?: Iterable<Id>): void {
  const fail = (m: string): never => {
    throw new InvariantError(m)
  }
  if (!ids) {
    if (board.order.length !== Object.keys(board.items).length) fail('order/items size mismatch')
    const seen = new Set<Id>()
    for (const id of board.order) {
      if (seen.has(id)) fail('duplicate id in order')
      if (!Object.hasOwn(board.items, id)) fail('order references missing item')
      seen.add(id)
    }
  }
  for (const id of ids ?? board.order) {
    const it = board.items[id]
    if (!it) continue
    if (it.id !== id) fail('item key mismatch')
    if (it.kind !== 'arrow') continue
    for (const ep of [it.from, it.to]) {
      if (ep.type === 'point') continue
      const target = Object.hasOwn(board.items, ep.itemId) ? board.items[ep.itemId] : undefined
      if (!target) fail('endpoint references missing item')
      else if (ep.type === 'bound' && target.kind === 'arrow') fail('bound endpoint targets an arrow')
      else if (ep.type === 'onArrow') {
        if (target.kind !== 'arrow' || target.id === id) fail('onArrow endpoint must target another arrow')
        else if (target.from.type === 'onArrow' || target.to.type === 'onArrow') fail('onArrow chain')
      }
    }
  }
}

export type ParseResult = { ok: true; board: Board } | { ok: false; reason: string }

/** Migrations keyed by source version. V1 is the first release, so there are none yet. */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {}

/** Validate untrusted JSON (import or storage) without touching current state. */
export function parseBoard(raw: unknown): ParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'Not a board file.' }
  let doc = raw as Record<string, unknown>
  const v = doc.schemaVersion
  if (typeof v !== 'number') return { ok: false, reason: 'Not a board file.' }
  if (v > SCHEMA_VERSION) return { ok: false, reason: 'This file was made by a newer version.' }
  for (let from = v; from < SCHEMA_VERSION; from++) {
    const m = MIGRATIONS[from]
    if (!m) return { ok: false, reason: 'Unsupported board version.' }
    doc = m(doc)
  }
  const parsed = BoardSchema.safeParse(doc)
  if (!parsed.success) return { ok: false, reason: 'The file is damaged or not a valid board.' }
  const board = parsed.data
  try {
    checkInvariants(board)
    for (const it of Object.values(board.items)) {
      const a = it.attribution
      for (const s of [a.origin, a.lastAction, a.content, a.geometry, a.style])
        if (s.revision > board.revision) throw new InvariantError('stamp from the future')
      if (it.createdBy !== originOf(a.origin.actorId)) throw new InvariantError('origin mismatch')
      if (it.modifiedRev > board.revision || it.createdRev > it.modifiedRev) throw new InvariantError('bad revisions')
      // Dangling hints are dropped rather than rejected: they are navigation aids, not content.
      if (it.relatesTo) it.relatesTo = it.relatesTo.filter((r) => Object.hasOwn(board.items, r) && r !== it.id)
    }
  } catch (e) {
    return { ok: false, reason: e instanceof InvariantError ? 'The file has broken references.' : 'Invalid board.' }
  }
  return { ok: true, board }
}
