/**
 * Scene serialisation and request construction (brief §10.3–10.4).
 * The same builder feeds both the real invocation and "Preview what is sent".
 */
import { AskRequestSchema, BoardError, LIMITS, type AskRequest, type Endpoint, type SceneItem } from '../../shared/contracts.ts'
import { arrowPoints, boundsOf, type Measurer } from '../board/geometry.ts'
import { originOf, type Board, type Id, type Rect } from '../board/types.ts'
import type { Focus } from './focus.ts'

const round = (v: number) => Math.round(v * 10) / 10
const roundRect = (r: Rect): Rect => ({ x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) })

export function buildScene(board: Board, focus: Focus, m: Measurer, previousSource?: ReadonlyMap<Id, string>): SceneItem[] {
  const inScope = new Set(focus.objectIds)
  const primary = new Set(focus.primaryIds)
  let budget = LIMITS.sceneChars
  const out: SceneItem[] = []
  for (const id of focus.objectIds) {
    const it = board.items[id]
    if (!it) continue
    const a = it.attribution
    const s: SceneItem = {
      id,
      kind: it.kind,
      bounds: roundRect(boundsOf(it, board, m)),
      createdBy: it.createdBy,
      lastEditedBy: it.lastEditedBy,
      contentBy: originOf(a.content.actorId),
      geometryBy: originOf(a.geometry.actorId),
      lastActionKind: a.lastAction.action,
      modifiedRev: it.modifiedRev,
    }
    let source: string | undefined
    if (it.kind === 'text') {
      source = it.source
      s.format = it.format
    } else if (it.kind === 'arrow') {
      if (it.label) source = it.label
      // Off-scope bindings become free points so no out-of-scope id leaks.
      const pts = arrowPoints(it, board, m)
      const ep = (e: Endpoint, p: { x: number; y: number }): Endpoint =>
        e.type !== 'point' && inScope.has(e.itemId) ? e : { type: 'point', p: { x: round(p.x), y: round(p.y) } }
      s.endpoints = [ep(it.from, pts[0]!), ep(it.to, pts[pts.length - 1]!)]
    }
    // Ink is described by bounds only; its meaning lives in the pixels.
    if (source !== undefined) {
      if (source.length > budget) {
        if (primary.has(id)) throw new BoardError('CONTEXT_TOO_LARGE')
        source = source.slice(0, Math.max(0, budget))
        s.truncated = true
      }
      budget -= source.length
      s.source = source
      const prev = previousSource?.get(id)
      if (prev !== undefined && it.kind === 'text' && prev !== it.source && a.content.actorId === 'human:local' && prev.length <= 2000 && prev.length <= budget) {
        s.previousSource = prev
        budget -= prev.length
      }
    }
    if (it.role) s.role = it.role
    if (it.groupId) s.groupId = it.groupId
    const rel = it.relatesTo?.filter((r) => inScope.has(r))
    if (rel?.length) s.relatesTo = rel
    out.push(s)
  }
  return out
}

export type CropFn = (board: Board, ids: Id[], world: Rect, opts: { scaleCap?: number; outline?: Rect[] }) => Promise<AskRequest['crops'][number] & { bytes: number }>

export type BuildInput = {
  runId: Id
  board: Board
  focus: Focus
  measurer: Measurer
  renderCrop: CropFn
  startingPoint?: string
  previousSource?: ReadonlyMap<Id, string>
  signal?: AbortSignal
  /** Spatial and conversational context: visible area, free space, earlier turns. */
  extras?: Pick<AskRequest, 'view' | 'freeSpace' | 'conversation'>
}

/** Build the exact request that would be sent. Throws BoardError on budget or raster problems. */
export async function buildRequest(input: BuildInput): Promise<AskRequest> {
  const { board, focus, measurer } = input
  const objects = buildScene(board, focus, measurer, input.previousSource)
  if (!objects.length) throw new BoardError('EMPTY_FOCUS')
  const render = async (scaleCap: number) => {
    const crops = []
    for (const region of focus.regions) {
      if (input.signal?.aborted) throw new BoardError('CANCELLED')
      try {
        crops.push(await input.renderCrop(board, focus.objectIds, roundRect(region.crop), { scaleCap }))
      } catch (e) {
        if (e instanceof BoardError) throw e
        console.warn('[board] crop failed:', e instanceof Error ? e.message : 'unknown')
        throw new BoardError('CROP_FAILED', true)
      }
    }
    return crops
  }
  let crops = await render(2)
  if (crops.reduce((n, c) => n + c.bytes, 0) > LIMITS.pngBytes) {
    crops = await render(1)
    if (crops.reduce((n, c) => n + c.bytes, 0) > LIMITS.pngBytes) throw new BoardError('CONTEXT_TOO_LARGE')
  }
  const req: AskRequest = {
    protocol: 1,
    runId: input.runId,
    boardId: board.id,
    capturedRev: board.revision,
    focus: { mode: focus.mode, primaryIds: focus.primaryIds, recentIds: focus.recentIds, focusBounds: roundRect(focus.focusBounds) },
    objects,
    crops: crops.map(({ worldBounds, width, height, pngBase64 }) => ({ worldBounds, width, height, pngBase64 })),
    omittedSupportCount: focus.omittedSupportCount,
  }
  const note = input.startingPoint?.trim().slice(0, LIMITS.startingPointChars)
  if (note) req.startingPoint = note
  if (input.extras?.view) req.view = roundRect(input.extras.view)
  if (input.extras?.freeSpace?.length) req.freeSpace = input.extras.freeSpace.map(roundRect)
  if (input.extras?.conversation?.length) req.conversation = input.extras.conversation
  const checked = AskRequestSchema.safeParse(req)
  if (!checked.success) throw new BoardError('BAD_REQUEST')
  return checked.data
}
