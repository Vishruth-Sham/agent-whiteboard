/**
 * Wire contracts shared by the browser and the local bridge.
 * Runtime validators are the single source of truth; types are inferred.
 */
import { z } from 'zod'
import { parseExpr } from './mathexpr.ts'

export const PROTOCOL = 1 as const

/** Tuning knobs from brief §10.3 and §11.2. */
export const LIMITS = {
  focusObjects: 50,
  totalObjects: 100,
  sceneChars: 16_000,
  maxCrops: 2,
  cropLongEdge: 1600,
  pngBytes: 4 * 1024 * 1024,
  httpBytes: 7 * 1024 * 1024,
  startingPointChars: 600,
  blocks: 12,
  links: 16,
  blockChars: 360,
  labelChars: 56,
  outputChars: 2400,
  rows: 12,
  cols: 2,
} as const

const finite = z.number().finite()
export const PointSchema = z.strictObject({ x: finite, y: finite })
export const RectSchema = z.strictObject({ x: finite, y: finite, w: finite.min(0), h: finite.min(0) })
export type Point = z.infer<typeof PointSchema>
export type Rect = z.infer<typeof RectSchema>

/** IDs are short tokens. Reserved object keys are rejected. */
const RESERVED = new Set(['__proto__', 'prototype', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'])
export const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .refine((s) => !RESERVED.has(s), 'reserved id')

export const OriginSchema = z.enum(['human', 'agent'])
export type Origin = z.infer<typeof OriginSchema>

export const RoleSchema = z.enum([
  'answer',
  'step',
  'assumption',
  'example',
  'correction',
  'question',
  'label',
  'uncertainty',
])
export type Role = z.infer<typeof RoleSchema>

export const SideSchema = z.enum(['n', 'e', 's', 'w', 'auto'])
export const EndpointSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('point'), p: PointSchema }),
  z.strictObject({ type: z.literal('bound'), itemId: IdSchema, side: SideSchema }),
  z.strictObject({ type: z.literal('onArrow'), itemId: IdSchema, t: finite.min(0).max(1) }),
])
export type Endpoint = z.infer<typeof EndpointSchema>

export const ItemKindSchema = z.enum(['ink', 'rect', 'ellipse', 'text', 'arrow'])
export const TextFormatSchema = z.enum(['plain', 'rich', 'math'])
export const ActionKindSchema = z.enum([
  'create',
  'editContent',
  'move',
  'resize',
  'restyle',
  'bind',
  'group',
  'delete',
  'duplicate',
  'undo',
  'redo',
])
export type ActionKind = z.infer<typeof ActionKindSchema>

export const SceneItemSchema = z.strictObject({
  id: IdSchema,
  kind: ItemKindSchema,
  bounds: RectSchema,
  source: z.string().max(LIMITS.sceneChars).optional(),
  /** Text of a directly edited expression before the human's latest edit, when known locally. */
  previousSource: z.string().max(2000).optional(),
  truncated: z.boolean().optional(),
  format: TextFormatSchema.optional(),
  createdBy: OriginSchema,
  lastEditedBy: OriginSchema,
  /** Who wrote the current words / placed the current geometry. A move is not agreement. */
  contentBy: OriginSchema,
  geometryBy: OriginSchema,
  lastActionKind: ActionKindSchema,
  modifiedRev: z.number().int().min(0),
  role: RoleSchema.optional(),
  endpoints: z.tuple([EndpointSchema, EndpointSchema]).optional(),
  relatesTo: z.array(IdSchema).max(32).optional(),
  groupId: IdSchema.optional(),
})
export type SceneItem = z.infer<typeof SceneItemSchema>

export const CropSchema = z.strictObject({
  worldBounds: RectSchema,
  width: z.number().int().min(1).max(LIMITS.cropLongEdge),
  height: z.number().int().min(1).max(LIMITS.cropLongEdge),
  pngBase64: z.string().regex(/^[A-Za-z0-9+/]+=*$/),
})
export type Crop = z.infer<typeof CropSchema>

export const AskRequestSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  runId: IdSchema,
  boardId: IdSchema,
  capturedRev: z.number().int().min(0),
  focus: z.strictObject({
    mode: z.enum(['text', 'selection', 'recent', 'viewport']),
    primaryIds: z.array(IdSchema).max(LIMITS.focusObjects),
    recentIds: z.array(IdSchema).max(LIMITS.totalObjects),
    focusBounds: RectSchema,
  }),
  objects: z.array(SceneItemSchema).min(1).max(LIMITS.totalObjects),
  crops: z.array(CropSchema).min(1).max(LIMITS.maxCrops),
  startingPoint: z.string().max(LIMITS.startingPointChars).optional(),
  omittedSupportCount: z.number().int().min(0),
  /** Empty areas of the visible board, nearest the focus first: where an answer fits without overlap. */
  freeSpace: z.array(RectSchema).max(8).optional(),
  /** Set by the server on a retry: why the previous answer's program failed. */
  repair: z.string().max(5000).optional(),
  /** The part of the board the person can currently see. */
  view: RectSchema.optional(),
  /** Earlier questions on this board and what was answered, oldest first. */
  conversation: z
    .array(z.strictObject({ asked: z.string().max(1000), answered: z.string().max(2000), ids: z.array(IdSchema).max(LIMITS.totalObjects) }))
    .max(6)
    .optional(),
})
export type AskRequest = z.infer<typeof AskRequestSchema>

const KeySchema = z.string().regex(/^[A-Za-z0-9]{1,12}$/)
const RefSchema = z.string().regex(/^(new:[A-Za-z0-9]{1,12}|item:[A-Za-z0-9_-]{1,64})$/)

export const BlockSchema = z.strictObject({
  key: KeySchema,
  role: RoleSchema,
  visual: z.enum(['text', 'math', 'box', 'ellipse']),
  content: z.string().min(1).max(LIMITS.blockChars),
  row: z.number().int().min(0).max(LIMITS.rows - 1),
  col: z.number().int().min(0).max(LIMITS.cols - 1),
})
export type Block = z.infer<typeof BlockSchema>

export const LinkSchema = z.strictObject({
  from: RefSchema,
  to: RefSchema,
  label: z.string().max(LIMITS.labelChars),
  style: z.enum(['arrow', 'leader', 'dashed']),
})
export type Link = z.infer<typeof LinkSchema>

// ---- freeform drawing ------------------------------------------------------------
export const DRAW_COLORS = ['blue', 'red', 'green', 'orange', 'purple', 'gray', 'black'] as const
const ColorSchema = z.enum(DRAW_COLORS)
const coord = z.number().finite().min(-20_000).max(20_000)
const size = z.number().finite().gt(0).max(4000)
const XY = z.strictObject({ x: coord, y: coord })
export const ShapeSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('path'),
    /** Flat list x1,y1,x2,y2,... */
    points: z.array(coord).min(4).max(2000),
    smooth: z.boolean().optional(),
    closed: z.boolean().optional(),
    dashed: z.boolean().optional(),
    width: z.number().finite().min(0.5).max(12).optional(),
    color: ColorSchema.optional(),
    fill: ColorSchema.optional(),
  }),
  z.strictObject({ type: z.literal('rect'), x: coord, y: coord, w: size, h: size, color: ColorSchema.optional(), fill: ColorSchema.optional(), width: z.number().finite().min(0.5).max(12).optional() }),
  z.strictObject({ type: z.literal('ellipse'), x: coord, y: coord, w: size, h: size, color: ColorSchema.optional(), fill: ColorSchema.optional(), width: z.number().finite().min(0.5).max(12).optional() }),
  z.strictObject({
    type: z.literal('arrow'),
    from: XY,
    to: XY,
    /** Optional: attach an end to an existing object in SCENE (world-space drawings only). */
    fromId: IdSchema.optional(),
    toId: IdSchema.optional(),
    head: z.enum(['arrow', 'none']).optional(),
    dashed: z.boolean().optional(),
    label: z.string().max(LIMITS.labelChars).optional(),
    color: ColorSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('text'),
    x: coord,
    y: coord,
    content: z.string().min(1).max(LIMITS.blockChars),
    math: z.boolean().optional(),
    size: z.enum(['small', 'normal', 'large']).optional(),
    color: ColorSchema.optional(),
    /** Wrap width; default 280. */
    width: z.number().finite().min(40).max(1200).optional(),
    /** Centre the text inside its width (x is then the left edge of that width). */
    center: z.boolean().optional(),
    /** Exact font size; overrides size. Used for drawings made by programs. */
    fontSize: z.number().finite().min(8).max(96).optional(),
  }),
  z.strictObject({
    type: z.literal('plot'),
    x: coord,
    y: coord,
    w: size,
    h: size,
    /** f(x) in plain math: numbers, x, + - * / ^, sin cos tan exp log ln sqrt abs sigmoid relu, pi, e. */
    fn: z.string().min(1).max(200),
    xMin: z.number().finite(),
    xMax: z.number().finite(),
    yMin: z.number().finite().optional(),
    yMax: z.number().finite().optional(),
    xLabel: z.string().max(LIMITS.labelChars).optional(),
    yLabel: z.string().max(LIMITS.labelChars).optional(),
    color: ColorSchema.optional(),
  }),
])
export type Shape = z.infer<typeof ShapeSchema>
export const DrawingSchema = z.strictObject({
  /** local: coordinates on the drawing's own canvas, placed by the board in free space (see "at"). world: exact board coordinates, for marking up existing objects. */
  space: z.enum(['local', 'world']),
  shapes: z.array(ShapeSchema).min(1).max(400),
})
export type Drawing = z.infer<typeof DrawingSchema>

/** A change to something already on the board, by its scene ID. One ⌘Z undoes the whole answer. */
export const EditSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('delete'), id: IdSchema }),
  z.strictObject({ op: z.literal('update'), id: IdSchema, content: z.string().min(1).max(LIMITS.blockChars) }),
  z.strictObject({ op: z.literal('move'), id: IdSchema, dx: z.number().finite().min(-4000).max(4000), dy: z.number().finite().min(-4000).max(4000) }),
])
export type Edit = z.infer<typeof EditSchema>

export const ProposalSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  intent: z.enum(['explain', 'review', 'compare', 'clarify', 'illustrate']),
  anchorId: IdSchema,
  side: z.enum(['right', 'below', 'left', 'above', 'auto']),
  blocks: z.array(BlockSchema).max(LIMITS.blocks),
  links: z.array(LinkSchema).max(LIMITS.links),
  /** Changes to existing objects: used for follow-ups like "remove the residual connections". */
  edits: z.array(EditSchema).max(40).optional(),
  /** Freeform drawing: sketches, curves, plots, shapes and free text, instead of a block layout. */
  drawing: DrawingSchema.optional(),
  /** A program in Ink's drawing language. The server runs it and replaces it with "drawing"; the board never sees it. */
  program: z.string().max(20_000).optional(),
  /** Optional world position for the top-left of the answer. The board keeps it if the space is free, else moves it to the nearest free spot. */
  at: PointSchema.optional(),
})
export type Proposal = z.infer<typeof ProposalSchema>

export const AskResponseSchema = z.strictObject({
  runId: IdSchema,
  boardId: IdSchema,
  capturedRev: z.number().int().min(0),
  proposal: ProposalSchema,
})
export type AskResponse = z.infer<typeof AskResponseSchema>

export const ErrorCodeSchema = z.enum([
  'EMPTY_FOCUS',
  'CONTEXT_TOO_LARGE',
  'CROP_FAILED',
  'NOT_CONFIGURED',
  'AUTH',
  'BUSY',
  'RATE_LIMIT',
  'TIMEOUT',
  'INVALID_PROPOSAL',
  'STALE',
  'CANCELLED',
  'SAVE_FAILED',
  'BAD_REQUEST',
  'PROVIDER',
])
export type ErrorCode = z.infer<typeof ErrorCodeSchema>

export const ApiErrorSchema = z.strictObject({
  error: z.strictObject({
    code: ErrorCodeSchema,
    message: z.string().max(200),
    retryable: z.boolean(),
  }),
})
export type ApiError = z.infer<typeof ApiErrorSchema>

export const StatusSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  mode: z.enum(['demo', 'live', 'unavailable']),
  /** Short label stamped on contributions and shown on the agent cursor. */
  providerLabel: z.string().max(24),
  providerName: z.string().max(64),
  configured: z.boolean(),
  detail: z.string().max(200).optional(),
  /** The bridge can stream drawing operations live (/api/live) instead of one answer at the end. */
  realtime: z.boolean().optional(),
})
export type Status = z.infer<typeof StatusSchema>

/** Safe user-facing copy per failure code (brief §14.4). */
export const ERROR_COPY: Record<ErrorCode, string> = {
  EMPTY_FOCUS: 'Draw or write something first.',
  CONTEXT_TOO_LARGE: 'Select a smaller area and ask again.',
  CROP_FAILED: "Couldn't capture that drawing. Try a smaller selection.",
  NOT_CONFIGURED: "Live AI isn't configured. Open setup.",
  AUTH: "Check the server's provider credentials.",
  BUSY: 'An answer is already in progress.',
  RATE_LIMIT: 'Provider limit reached. Try again later.',
  TIMEOUT: 'The request timed out. Your board is unchanged.',
  INVALID_PROPOSAL: "The answer couldn't be placed safely. Retry.",
  STALE: 'The drawing changed while I was working. Ask again.',
  CANCELLED: '',
  SAVE_FAILED: "Changes aren't saved. Export a copy.",
  BAD_REQUEST: "That request couldn't be sent. Try a smaller selection.",
  PROVIDER: 'The provider returned an error. Your board is unchanged.',
}

export class BoardError extends Error {
  constructor(
    public code: ErrorCode,
    public retryable = false,
  ) {
    super(ERROR_COPY[code] || code)
    this.name = 'BoardError'
  }
}

// Defence in depth only: content is always escaped and KaTeX runs with trust disabled.
// Tag names must follow "<" directly so ordinary maths such as "0 < a < 1" is not rejected.
const UNSAFE_MARKUP = /<\s*\/?\s*(script|iframe|object|embed|style)\b|<\/?(link|img|svg|a\s+href)\b|javascript:|\\(href|url|htmlClass|htmlId|htmlStyle|htmlData|includegraphics|input|def|gdef|newcommand|renewcommand)\b/i

export type ProposalCheck = { ok: true; proposal: Proposal } | { ok: false; reason: string }

/**
 * Structural + semantic validation of a model proposal against the captured context.
 * Used identically by the bridge (before replying) and the browser (before placing).
 * Never repairs, with one exception: an edit naming an unknown object is dropped. Any other
 * problem rejects the whole proposal.
 */
export function checkProposal(raw: unknown, contextIds: ReadonlySet<string>): ProposalCheck {
  const parsed = ProposalSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'schema' }
  const p = parsed.data
  if (!contextIds.has(p.anchorId)) return { ok: false, reason: 'anchor' }
  // An edit naming an object outside the context is dropped, not fatal: the rest of the change still stands.
  const asked = p.edits?.length ?? 0
  const edits = (p.edits ?? []).filter((e) => contextIds.has(e.id))
  if (p.edits) p.edits = edits
  if (p.program) return { ok: false, reason: 'program not run' }
  if (!p.blocks.length && !edits.length && !p.drawing) return { ok: false, reason: asked ? 'unresolved edit' : 'empty' }
  if (p.drawing) {
    let points = 0
    let drawChars = 0
    for (const sh of p.drawing.shapes) {
      if (sh.type === 'path') {
        if (sh.points.length % 2) return { ok: false, reason: 'odd path' }
        points += sh.points.length / 2
      }
      if (sh.type === 'text') {
        if (UNSAFE_MARKUP.test(sh.content)) return { ok: false, reason: 'unsafe markup' }
        drawChars += sh.content.length
      }
      if ((sh.type === 'arrow' || sh.type === 'plot') && [sh.type === 'arrow' ? sh.label : sh.xLabel, sh.type === 'plot' ? sh.yLabel : ''].some((t) => t && UNSAFE_MARKUP.test(t))) return { ok: false, reason: 'unsafe markup' }
      if (sh.type === 'arrow') {
        for (const id of [sh.fromId, sh.toId]) if (id && (p.drawing.space !== 'world' || !contextIds.has(id))) return { ok: false, reason: 'unresolved item' }
      }
      if (sh.type === 'plot') {
        if (!(sh.xMax > sh.xMin) || (sh.yMin !== undefined && sh.yMax !== undefined && !(sh.yMax > sh.yMin))) return { ok: false, reason: 'plot range' }
        try {
          parseExpr(sh.fn)
        } catch {
          return { ok: false, reason: 'plot fn' }
        }
      }
    }
    if (points > 12_000) return { ok: false, reason: 'too many points' }
    if (drawChars > LIMITS.outputChars) return { ok: false, reason: 'too long' }
  }
  const edited = new Set<string>()
  for (const e of edits) {
    if (edited.has(e.id)) return { ok: false, reason: 'duplicate edit' }
    edited.add(e.id)
    if (e.op === 'update' && UNSAFE_MARKUP.test(e.content)) return { ok: false, reason: 'unsafe markup' }
  }
  const deleted = new Set(edits.filter((e) => e.op === 'delete').map((e) => e.id))
  if (deleted.has(p.anchorId) && p.blocks.length) return { ok: false, reason: 'anchor deleted' }
  const keys = new Set<string>()
  const cells = new Set<string>()
  let chars = 0
  for (const b of p.blocks) {
    if (keys.has(b.key)) return { ok: false, reason: 'duplicate key' }
    keys.add(b.key)
    const cell = `${b.row}:${b.col}`
    if (cells.has(cell)) return { ok: false, reason: 'duplicate cell' }
    cells.add(cell)
    if (!b.content.trim()) return { ok: false, reason: 'empty block' }
    if (UNSAFE_MARKUP.test(b.content)) return { ok: false, reason: 'unsafe markup' }
    chars += b.content.length
  }
  const seenLinks = new Set<string>()
  for (const l of p.links) {
    if (l.from === l.to) return { ok: false, reason: 'self link' }
    if (UNSAFE_MARKUP.test(l.label)) return { ok: false, reason: 'unsafe markup' }
    let newEnds = 0
    for (const ref of [l.from, l.to]) {
      if (ref.startsWith('new:')) {
        if (!keys.has(ref.slice(4))) return { ok: false, reason: 'unresolved block' }
        newEnds++
      } else if (!contextIds.has(ref.slice(5)) || deleted.has(ref.slice(5))) return { ok: false, reason: 'unresolved item' }
    }
    // Rewiring existing objects is only part of an edit ("remove the residual, connect A to B").
    if (newEnds === 0 && !edits.length) return { ok: false, reason: 'link between existing items' }
    const k = `${l.from}>${l.to}`
    if (seenLinks.has(k)) return { ok: false, reason: 'duplicate link' }
    seenLinks.add(k)
    chars += l.label.length
  }
  if (chars > LIMITS.outputChars) return { ok: false, reason: 'too long' }
  if (p.intent === 'clarify' && (p.blocks.length !== 1 || p.links.length > 2))
    return { ok: false, reason: 'clarify shape' }
  return { ok: true, proposal: p }
}

/** The provider interface both adapters implement (brief §14.1). */
/** Developer-mode trace: what the provider is doing, shown in the dev panel. Loopback only. */
export type TraceKind = 'ask' | 'thinking' | 'answer' | 'tool' | 'error' | 'info'
export type TraceEvent = { seq: number; t: number; runId: string | null; kind: TraceKind; text: string }
export type Trace = (kind: TraceKind, text: string) => void

export interface BoardProvider {
  readonly label: string
  readonly name: string
  propose(input: AskRequest, signal: AbortSignal, trace?: Trace): Promise<Proposal>
}
