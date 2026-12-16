/**
 * Deterministic Demo provider (brief §14.1, §16). It cannot see pixels: it works only from
 * the structured scene, and it says so when the input is outside the Q/V walkthrough.
 */
import {
  BoardError,
  type AskRequest,
  type Block,
  type BoardProvider,
  type ErrorCode,
  type Link,
  type Proposal,
  type Rect,
  type SceneItem,
} from '../../shared/contracts.ts'

/** Test hook: e2e and unit tests inject delay, failures and malformed output here. */
export const fixtureControl: { sleepMs: number; failCode: ErrorCode | null; malformed: boolean } = {
  sleepMs: 0,
  failCode: null,
  malformed: false,
}

export function resetFixtureControl(): void {
  fixtureControl.sleepMs = 0
  fixtureControl.failCode = null
  fixtureControl.malformed = false
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['RATE_LIMIT', 'TIMEOUT', 'PROVIDER', 'INVALID_PROPOSAL', 'BUSY'])

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new BoardError('CANCELLED'))
    const onAbort = () => {
      clearTimeout(timer)
      reject(new BoardError('CANCELLED'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Lowercase, punctuation to spaces, single spaces. */
export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const VALUES_RE = /Values are \[\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/
const WEIGHTS_RE = /0\.75|weights/i
const WEIGHT_STEP_RE = /0\.75|weights|weighted|\\ln\s*3|ln 3/i

type Scene = 'A' | 'B' | 'C' | 'D'

function isHumanText(o: SceneItem): boolean {
  return o.kind === 'text' && o.createdBy === 'human' && o.contentBy === 'human' && !!o.source?.trim()
}

function classify(source: string): Scene | null {
  const raw = source.trim()
  const t = normalizeText(raw)
  if (/\bq is the information returned\b/.test(t)) return 'D'
  if (/\bsame weights\b/.test(t)) return 'C'
  if (/\bwhy these weights\b/.test(t) || t === 'why' || /^\?+$/.test(raw)) return 'B'
  const words = new Set(t.split(' '))
  if (words.has('q') && words.has('v') && /\b(separate|attention)\b/.test(t)) return 'A'
  return null
}

function byNewest(a: SceneItem, b: SceneItem): number {
  return b.modifiedRev - a.modifiedRev
}

function centre(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
}

function distance(a: Rect, b: Rect): number {
  const p = centre(a)
  const q = centre(b)
  return Math.hypot(p.x - q.x, p.y - q.y)
}

/** Trim float noise: 9, 9.5, 10.125. */
function fmt(n: number): string {
  return String(Math.round(n * 10_000) / 10_000)
}

const text = (key: string, role: Block['role'], content: string, row: number, col = 0): Block => ({
  key,
  role,
  visual: 'text',
  content,
  row,
  col,
})
const math = (key: string, role: Block['role'], content: string, row: number, col = 0): Block => ({
  key,
  role,
  visual: 'math',
  content,
  row,
  col,
})

function needsLiveModel(anchorId: string): Proposal {
  return {
    protocol: 1,
    intent: 'explain',
    anchorId,
    side: 'below',
    blocks: [
      text(
        'b1',
        'uncertainty',
        'This example needs a live model. Demo only knows the Q/V attention walkthrough.',
        0,
      ),
    ],
    links: [],
  }
}

function sceneA(anchorId: string): Proposal {
  return {
    protocol: 1,
    intent: 'explain',
    anchorId,
    side: 'below',
    blocks: [
      text('b1', 'answer', 'Q helps decide how much to read from each token. V supplies what gets mixed.', 0),
      text(
        'b2',
        'assumption',
        'One attention head, two eligible keys, no dropout. Scalar values keep the arithmetic small.',
        1,
      ),
      text('b3', 'step', 'Scaled query–key scores are [ln 3, 0].', 2),
      text('b4', 'step', 'Softmax gives weights [0.75, 0.25].', 3),
      text('b5', 'step', 'Values are [8, 4].', 4),
      math('b6', 'step', '0.75 \\times 8 + 0.25 \\times 4 = 7', 5),
      text(
        'b7',
        'assumption',
        'Tying projections is possible with compatible dimensions. It restricts which matching and content features can be learned independently.',
        6,
      ),
    ],
    links: [],
  }
}

function sceneB(anchorId: string): Proposal {
  return {
    protocol: 1,
    intent: 'explain',
    anchorId,
    side: 'right',
    blocks: [
      text('b1', 'answer', 'The first score gives three times the weight of the second.', 0),
      text('b2', 'assumption', 'Two unmasked keys. These are the scores after scaling.', 1),
      math('b3', 'step', 'e^{\\ln 3} = 3,\\quad e^{0} = 1', 2),
      math('b4', 'step', '\\frac{3}{3+1} = 0.75,\\quad \\frac{1}{3+1} = 0.25', 3),
    ],
    links: [{ from: 'new:b4', to: `item:${anchorId}`, label: 'weights used here', style: 'leader' }],
  }
}

function sceneC(req: AskRequest, question: SceneItem): Proposal {
  const holder = req.objects
    .filter((o) => o.id !== question.id && o.source !== undefined && VALUES_RE.test(o.source))
    .sort(byNewest)[0]
  const m = holder?.source ? VALUES_RE.exec(holder.source) : null
  const a = m ? Number(m[1]) : NaN
  const b = m ? Number(m[2]) : NaN
  if (!holder || !Number.isFinite(a) || !Number.isFinite(b)) {
    return {
      protocol: 1,
      intent: 'explain',
      anchorId: question.id,
      side: 'below',
      blocks: [
        text(
          'b1',
          'uncertainty',
          'Demo can only recompute from a line that reads “Values are [a, b].” It is not in view. This needs a live model.',
          0,
        ),
      ],
      links: [],
    }
  }
  const out = 0.75 * a + 0.25 * b
  const blocks: Block[] = [
    text(
      'b1',
      'answer',
      `Yes, if Q and K stay fixed. The updated output is 0.75 × ${fmt(a)} + 0.25 × ${fmt(b)} = ${fmt(out)}.`,
      0,
    ),
  ]
  const links: Link[] = []
  if (out !== 7) {
    const prev = holder.previousSource ? VALUES_RE.exec(holder.previousSource) : null
    const earlier = prev ? `[${prev[1]}, ${prev[2]}]` : '[8, 4]'
    blocks.push(
      text('b2', 'correction', `The 7 above applied to the earlier values ${earlier}. It no longer matches the board.`, 1),
    )
    const oldOutput = req.objects
      .filter((o) => o.id !== question.id && o.source !== undefined && /=\s*7\b/.test(o.source))
      .sort(byNewest)[0]
    if (oldOutput) {
      links.push({ from: 'new:b2', to: `item:${oldOutput.id}`, label: 'used the earlier values', style: 'leader' })
    }
  }
  blocks.push(
    text(
      `b${blocks.length + 1}`,
      'assumption',
      'This changes V directly. Changing an upstream token representation instead could also change Q or K, and then the weights.',
      blocks.length,
    ),
  )
  return { protocol: 1, intent: 'explain', anchorId: question.id, side: 'below', blocks, links }
}

function sceneD(anchorId: string): Proposal {
  return {
    protocol: 1,
    intent: 'compare',
    anchorId,
    side: 'below',
    blocks: [
      text('b1', 'answer', 'Not quite. Q influences the weights. V supplies the content that is returned.', 0, 0),
      text('b2', 'assumption', 'Hold the values fixed at [8, 12]. These weights are illustrative.', 0, 1),
      text('b3', 'label', 'Weights [0.75, 0.25]', 1, 0),
      text('b4', 'label', 'Weights [0.25, 0.75]', 1, 1),
      math('b5', 'step', '0.75 \\times 8 + 0.25 \\times 12 = 9', 2, 0),
      math('b6', 'step', '0.25 \\times 8 + 0.75 \\times 12 = 11', 2, 1),
      text(
        'b7',
        'step',
        'Only the weights changed, so the output moved from 9 to 11. The values stayed the same.',
        3,
        0,
      ),
    ],
    links: [],
  }
}

/** Pure scene → proposal mapping. Exported for tests. */
export function fixturePropose(req: AskRequest): Proposal {
  const byId = new Map(req.objects.map((o) => [o.id, o]))
  const pick = (ids: readonly string[]): SceneItem[] =>
    ids.map((id) => byId.get(id)).filter((o): o is SceneItem => o !== undefined)
  const primary = pick(req.focus.primaryIds)
  const recent = pick(req.focus.recentIds)
  const fallbackAnchor = (primary[0] ?? recent[0] ?? req.objects[0])!.id

  // What the person is asking with: their own focal text, else focal ink, else their newest edit.
  let questions = primary.filter(isHumanText).sort(byNewest)
  let ink = primary.filter((o) => o.kind === 'ink')
  if (primary.length === 0) {
    const newest = recent.filter((o) => o.createdBy === 'human').sort(byNewest)[0]
    if (newest && isHumanText(newest)) questions = [newest]
    else if (newest?.kind === 'ink') ink = [newest]
  }

  let scene: Scene | null = null
  let question: SceneItem | undefined
  for (const q of questions) {
    const s = classify(q.source ?? '')
    if (s) {
      scene = s
      question = q
      break
    }
  }
  if (!scene && questions.length > 0) return needsLiveModel(questions[0]!.id)

  if (scene === 'A' && question) return sceneA(question.id)
  if (scene === 'C' && question) return sceneC(req, question)
  if (scene === 'D' && question) return sceneD(question.id)

  // Scene B: an explicit "why these weights?" / "?" or a bare loop next to the weights.
  const questionIds = new Set(questions.map((q) => q.id))
  const targets = req.objects.filter(
    (o) => o.kind !== 'ink' && !questionIds.has(o.id) && !(isHumanText(o) && classify(o.source ?? '')),
  )
  const pointedAt = primary.filter((o) => targets.includes(o))
  if (scene === 'B' || ink.length > 0 || pointedAt.some((o) => WEIGHT_STEP_RE.test(o.source ?? ''))) {
    const explicit = scene === 'B' ? pointedAt[0] : pointedAt.find((o) => WEIGHT_STEP_RE.test(o.source ?? ''))
    let anchor = explicit
    if (!anchor) {
      const from = question?.bounds ?? ink[0]?.bounds ?? req.focus.focusBounds
      anchor = targets
        .filter((o) => WEIGHTS_RE.test(o.source ?? ''))
        .sort((x, y) => distance(x.bounds, from) - distance(y.bounds, from))[0]
    }
    if (anchor) return sceneB(anchor.id)
  }
  return needsLiveModel(question?.id ?? fallbackAnchor)
}

export class FixtureProvider implements BoardProvider {
  readonly label = 'Demo'
  readonly name = 'Fixture (no model)'

  async propose(input: AskRequest, signal: AbortSignal): Promise<Proposal> {
    if (signal.aborted) throw new BoardError('CANCELLED')
    if (fixtureControl.sleepMs > 0) await abortableSleep(fixtureControl.sleepMs, signal)
    if (fixtureControl.failCode) {
      throw new BoardError(fixtureControl.failCode, RETRYABLE.has(fixtureControl.failCode))
    }
    if (fixtureControl.malformed) {
      return { protocol: 1, intent: 'explain', blocks: 'not-a-list', html: '<b>x</b>' } as unknown as Proposal
    }
    return fixturePropose(input)
  }
}
