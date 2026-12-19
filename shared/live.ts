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

const coord = z.number().finite().min(-50_000).max(50_000)
const size = z.number().finite().gt(0).max(6000)
const Color = z.enum(DRAW_COLORS)
/** A name the model gives a new object, or the ID of one already on the board. */
const Ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const End = z.union([Ref, z.tuple([coord, coord])])

/** Objects are non-strict on purpose: an unknown extra key from the model is dropped, not fatal. */
export const LiveOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('say'), text: z.string().min(1).max(400) }),
  z.object({ op: z.literal('frame'), w: size, h: size, x: coord.optional(), y: coord.optional() }),
  z.object({ op: z.literal('box'), id: Ref.optional(), x: coord, y: coord, w: size, h: size, text: z.string().max(LIVE_LIMITS.textChars).optional(), shape: z.enum(['rect', 'ellipse']).optional(), color: Color.optional(), fill: Color.optional() }),
  z.object({ op: z.literal('text'), id: Ref.optional(), x: coord, y: coord, text: z.string().min(1).max(LIVE_LIMITS.textChars), size: z.enum(['small', 'normal', 'large']).optional(), color: Color.optional(), math: z.boolean().optional(), w: z.number().finite().min(40).max(1600).optional() }),
  z.object({ op: z.literal('arrow'), id: Ref.optional(), from: End, to: End, label: z.string().max(56).optional(), dashed: z.boolean().optional(), head: z.enum(['arrow', 'none']).optional(), color: Color.optional() }),
  z.object({ op: z.literal('path'), id: Ref.optional(), points: z.array(coord).min(4).max(1200), smooth: z.boolean().optional(), closed: z.boolean().optional(), dashed: z.boolean().optional(), width: z.number().finite().min(0.5).max(12).optional(), color: Color.optional(), fill: Color.optional() }),
  z.object({ op: z.literal('plot'), x: coord, y: coord, w: size, h: size, fn: z.string().min(1).max(200), xMin: z.number().finite(), xMax: z.number().finite(), yMin: z.number().finite().optional(), yMax: z.number().finite().optional(), xLabel: z.string().max(56).optional(), yLabel: z.string().max(56).optional(), color: Color.optional() }),
  z.object({ op: z.literal('edit'), id: Ref, text: z.string().min(1).max(LIVE_LIMITS.textChars) }),
  z.object({ op: z.literal('move'), id: Ref, dx: coord, dy: coord }),
  z.object({ op: z.literal('style'), id: Ref, color: Color.optional(), fill: Color.optional() }),
  z.object({ op: z.literal('delete'), id: Ref }),
])
export type LiveOp = z.infer<typeof LiveOpSchema>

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
  view: RectSchema,
  pointer: z.strictObject({ x: coord, y: coord }).optional(),
  selection: z.array(IdSchema).max(60),
  /** What the person added or changed since the collaborator last drew, newest first. */
  recent: z.array(IdSchema).max(60),
  items: z.array(LiveItemSchema).max(LIVE_LIMITS.items),
  omitted: z.number().int().min(0),
  free: z.array(RectSchema).max(8),
  /** A render of the visible board, sent only when freehand ink needs to be seen. */
  image: z.strictObject({ worldBounds: RectSchema, width: z.number().int().min(1).max(1600), height: z.number().int().min(1).max(1600), pngBase64: z.string().regex(/^[A-Za-z0-9+/]+=*$/) }).optional(),
})
export type LiveRequest = z.infer<typeof LiveRequestSchema>

/** One line of the /api/live response stream. */
export type LiveEvent =
  | { t: 'op'; op: LiveOp }
  | { t: 'done'; ms: number; firstMs: number | null; ops: number }
  | { t: 'error'; code: string; message: string }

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
