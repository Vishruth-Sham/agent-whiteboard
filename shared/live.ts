/**
 * Live collaboration wire format. Instead of one validated Proposal at the end, the model
 * streams small drawing operations, one JSON object per line, and the board applies each one
 * the moment it arrives. Validation is per operation: a bad line is skipped, never the turn.
 */
import { z } from 'zod'
import { DRAW_COLORS, IdSchema, PROTOCOL, RectSchema } from './contracts.ts'

export const LIVE_LIMITS = {
  saidChars: 2000,
  items: 140,
  itemText: 400,
  textChars: 600,
  ops: 400,
  pngBytes: 3 * 1024 * 1024,
} as const

/** Numbers from the model are clamped into range rather than rejected: a slightly-off size should not cost the mark. */
const within = (lo: number, hi: number) => z.number().finite().transform((v) => Math.min(hi, Math.max(lo, v)))
const short = (max: number) => z.string().transform((t) => t.slice(0, max))
const coord = within(-50_000, 50_000)
const size = within(4, 6000)
const stroke = within(0.5, 12)
const Color = z.enum(DRAW_COLORS).optional().catch(undefined)
/** A name the model gives a new object, or the ID of one already on the board. */
const Ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const End = z.union([Ref, z.tuple([coord, coord])])

/** Objects are non-strict on purpose: an unknown extra key from the model is dropped, not fatal. */
export const LiveOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('say'), text: short(400).pipe(z.string().min(1)) }),
  z.object({ op: z.literal('frame'), w: size, h: size, x: coord.optional(), y: coord.optional() }),
  z.object({ op: z.literal('box'), id: Ref.optional(), x: coord, y: coord, w: size, h: size, text: short(LIVE_LIMITS.textChars).optional(), shape: z.enum(['rect', 'ellipse']).optional().catch(undefined), color: Color, fill: Color }),
  z.object({ op: z.literal('text'), id: Ref.optional(), x: coord, y: coord, text: short(LIVE_LIMITS.textChars).pipe(z.string().min(1)), size: z.enum(['small', 'normal', 'large']).optional().catch(undefined), color: Color, math: z.boolean().optional(), w: within(24, 1600).optional(), align: z.enum(['left', 'center', 'right']).optional().catch(undefined) }),
  z.object({ op: z.literal('table'), id: Ref.optional(), x: coord, y: coord, cols: z.array(short(80)).min(1).max(8), rows: z.array(z.array(short(200)).max(8)).min(1).max(16), w: within(120, 3000).optional(), size: z.enum(['small', 'normal']).optional().catch(undefined), color: Color }),
  z.object({ op: z.literal('arrow'), id: Ref.optional(), from: End, to: End, label: short(56).optional(), dashed: z.boolean().optional(), head: z.enum(['arrow', 'none']).optional().catch(undefined), color: Color, via: z.array(z.tuple([coord, coord])).max(8).optional() }),
  z.object({ op: z.literal('path'), id: Ref.optional(), points: z.array(coord).min(4).max(1200), smooth: z.boolean().optional(), closed: z.boolean().optional(), dashed: z.boolean().optional(), width: stroke.optional(), color: Color, fill: Color }),
  z.object({ op: z.literal('svg'), id: Ref.optional(), d: z.string().min(3).max(8000), x: coord.optional(), y: coord.optional(), scale: within(0.01, 50).optional(), dashed: z.boolean().optional(), width: stroke.optional(), color: Color, fill: Color }),
  z.object({ op: z.literal('plot'), x: coord, y: coord, w: size, h: size, fn: z.string().min(1).max(200), xMin: z.number().finite(), xMax: z.number().finite(), yMin: z.number().finite().optional(), yMax: z.number().finite().optional(), xLabel: short(56).optional(), yLabel: short(56).optional(), color: Color }),
  z.object({
    op: z.literal('graph'), x: coord.optional(), y: coord.optional(), dir: z.enum(['down', 'right']).optional().catch(undefined),
    nodes: z.array(z.object({ id: Ref, text: short(120), shape: z.enum(['rect', 'ellipse']).optional().catch(undefined), color: Color, fill: Color })).min(1).max(40),
    edges: z.array(z.object({ from: Ref, to: Ref, label: short(40).optional(), dashed: z.boolean().optional() })).max(80).optional(),
    color: Color,
  }),
  z.object({ op: z.literal('look'), x: coord, y: coord, w: size, h: size }),
  z.object({ op: z.literal('edit'), id: Ref, text: short(LIVE_LIMITS.textChars).pipe(z.string().min(1)) }),
  z.object({ op: z.literal('move'), id: Ref, dx: coord, dy: coord }),
  z.object({ op: z.literal('style'), id: Ref, color: Color, fill: Color }),
  z.object({ op: z.literal('delete'), id: Ref }),
])
export type LiveOp = z.infer<typeof LiveOpSchema>

/** Which model holds the marker: Codex (the default) or Sonnet through the Claude Code login. */
export const COLLABORATORS = ['codex', 'sonnet'] as const
export type Collaborator = (typeof COLLABORATORS)[number]

const LiveItemSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['ink', 'rect', 'ellipse', 'text', 'arrow']),
  /** x, y, w, h in world units, rounded. */
  b: z.tuple([coord, coord, z.number().finite().min(0), z.number().finite().min(0)]),
  text: z.string().max(LIVE_LIMITS.itemText).optional(),
  by: z.enum(['you', 'me']),
  /** Arrow ends: an object ID or a point. */
  from: End.optional(),
  to: End.optional(),
  /** ID of the box this text sits in, or of the group it belongs to. */
  in: IdSchema.optional(),
  /** The person's freehand stroke, reduced to its corners: x1,y1,x2,y2,... so marks can be put exactly on it. */
  pts: z.array(coord).max(32).optional(),
})
export type LiveItem = z.infer<typeof LiveItemSchema>

export const LiveRequestSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  runId: IdSchema,
  boardId: IdSchema,
  /** What the person said or typed. Empty when they only nudged ("your turn"). */
  said: z.string().max(LIVE_LIMITS.saidChars),
  /** The board text that holds a typed instruction, when there is one. */
  saidItemId: IdSchema.optional(),
  /** True when the person spoke rather than typed, so a short answer can be spoken back. */
  spoken: z.boolean().optional(),
  view: RectSchema,
  pointer: z.strictObject({ x: coord, y: coord }).optional(),
  selection: z.array(IdSchema).max(60),
  /** What the person added or changed since the collaborator last drew, newest first. */
  recent: z.array(IdSchema).max(60),
  items: z.array(LiveItemSchema).max(LIVE_LIMITS.items),
  omitted: z.number().int().min(0),
  free: z.array(RectSchema).max(8),
  /** Which model draws this turn. Omitted means Codex. */
  collaborator: z.enum(COLLABORATORS).optional(),
  /** Who takes over when the first one fails before drawing anything (limit, sign-in, error, timeout). */
  fallback: z.enum(COLLABORATORS).optional(),
  /** A render of the visible board, sent only when freehand ink needs to be seen. */
  image: z.strictObject({ worldBounds: RectSchema, width: z.number().int().min(1).max(1600), height: z.number().int().min(1).max(1600), pngBase64: z.string().regex(/^[A-Za-z0-9+/]+=*$/) }).optional(),
})
export type LiveRequest = z.infer<typeof LiveRequestSchema>

/** One line of the /api/live response stream. */
export type LiveEvent =
  | { t: 'op'; op: LiveOp }
  /** A stroke still being written: what there is of it so far, so it can be drawn as it grows. */
  | { t: 'part'; stroke: PartialStroke }
  | { t: 'done'; ms: number; firstMs: number | null; ops: number; skipped?: number; tokens?: LiveUsage }
  | { t: 'error'; code: string; message: string }
  /** The chosen model failed before drawing anything; `to` is answering instead. */
  | { t: 'fallback'; from: Collaborator; to: Collaborator; code: string }

/** What the turn cost, as the provider counted it. `cached` is the part of `input` served from its prompt cache. */
export type LiveUsage = { input: number; cached: number; output: number }

export type PartialStroke = { d: string; x: number; y: number; scale: number; color?: string; width?: number }

/**
 * Splits streamed model text into operations. Tolerates code fences, blank lines, a JSON array
 * wrapper and trailing commas: whatever is not a valid operation is reported to `onSkip`.
 */
export class OpParser {
  private buf = ''
  count = 0
  constructor(
    private readonly onOp: (op: LiveOp) => void,
    private readonly onSkip: (line: string, why: string) => void = () => {},
  ) {}
  push(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl)
      this.buf = this.buf.slice(nl + 1)
      this.line(line)
    }
  }
  /** The svg stroke on the line still being received, if that is what it is. */
  partial(): PartialStroke | null {
    const b = this.buf
    if (!/^\s*\[?\s*\{\s*"op"\s*:\s*"svg"/.test(b)) return null
    const at = b.search(/"d"\s*:\s*"/)
    if (at < 0) return null
    const d = b.slice(b.indexOf('"', b.indexOf(':', at)) + 1).replace(/".*$/s, '')
    if (d.length < 8) return null
    const num = (key: string) => {
      const m = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(b)
      return m ? Number(m[1]) : undefined
    }
    const color = /"color"\s*:\s*"([a-z]+)"/.exec(b)?.[1]
    const width = num('width')
    return { d, x: num('x') ?? 0, y: num('y') ?? 0, scale: num('scale') ?? 1, ...(color ? { color } : {}), ...(width ? { width } : {}) }
  }
  end(): void {
    const rest = this.buf
    this.buf = ''
    this.line(rest)
  }
  private line(raw: string): void {
    let s = raw.trim()
    if (!s || s.startsWith('```') || s === '[' || s === ']') return
    if (s.startsWith('[')) s = s.slice(1).trim()
    s = s.replace(/,\s*$/, '')
    if (!s.startsWith('{')) return this.onSkip(raw, 'not an object')
    let json: unknown
    try {
      json = JSON.parse(s)
    } catch {
      try {
        json = JSON.parse(s.replace(/\]\s*$/, ''))
      } catch {
        return this.onSkip(raw, 'bad JSON')
      }
    }
    if (this.count >= LIVE_LIMITS.ops) return this.onSkip(raw, 'too many operations')
    const parsed = LiveOpSchema.safeParse(json)
    if (!parsed.success) return this.onSkip(raw, parsed.error.issues[0]?.message ?? 'invalid operation')
    this.count++
    this.onOp(parsed.data)
  }
}
