import { describe, expect, it, vi } from 'vitest'
import { AskRequestSchema, BoardError, LIMITS, type SceneItem } from '../../../shared/contracts.ts'
import { move, setArrowLabel, setText } from '../../../src/board/commands.ts'
import { boundsOf } from '../../../src/board/geometry.ts'
import type { Board, Id } from '../../../src/board/types.ts'
import { resolveFocus, type Focus } from '../../../src/agent/focus.ts'
import { buildRequest, buildScene, type CropFn } from '../../../src/agent/snapshot.ts'
import { M, Session, agentStyle, arrow, bound, box, circle, ink, onArrow, pt, text } from '../helpers.ts'

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const VIEW = { x: -2000, y: -2000, w: 4000, h: 4000 }

/** A focus over exactly these ids (first `primary` of them primary). */
function scope(board: Board, objectIds: Id[], primary = 1): Focus {
  const rects = objectIds.map((id) => boundsOf(board.items[id]!, board, M))
  const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y))
  const x1 = Math.max(...rects.map((r) => r.x + r.w)), y1 = Math.max(...rects.map((r) => r.y + r.h))
  const bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  return { mode: 'selection', primaryIds: objectIds.slice(0, primary), recentIds: [], objectIds, focusBounds: bounds, regions: [{ ids: objectIds.slice(0, primary), bounds, crop: { x: x0 - 64, y: y0 - 64, w: bounds.w + 128, h: bounds.h + 128 } }], omittedSupportCount: 0 }
}
const sceneOf = (board: Board, ids: Id[], primary = 1, prev?: Map<Id, string>) => new Map(buildScene(board, scope(board, ids, primary), M, prev).map((o) => [o.id, o] as [Id, SceneItem]))
function fakeCrop(bytesFor: (scaleCap: number) => number = () => 68) {
  const calls: Array<{ ids: Id[]; world: { x: number; y: number; w: number; h: number }; scaleCap: number | undefined }> = []
  const fn: CropFn = async (_board, ids, world, opts) => {
    calls.push({ ids, world, scaleCap: opts.scaleCap })
    return { worldBounds: world, width: 1, height: 1, pngBase64: PNG_1X1, bytes: bytesFor(opts.scaleCap ?? 2) }
  }
  return { fn, calls }
}
async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof BoardError ? e.code : `unexpected: ${String(e)}`
  }
}

function sample(): Session {
  const s = new Session('bsnap')
  s.add([
    text('q', -400.26, -300.74, 'why **these** weights?\n  second line  '),
    text('m', 0, 0, 'e^{\\ln 3}=3,\\quad e^0=1', { format: 'math' }),
    box('a', 0, 200, 100, 60, { groupId: 'g1' }),
    text('acap', 20, 215, 'A', { groupId: 'g1' }),
    box('b', 600, 200, 100, 60),
    ink('scribble', circle(300, 500, 40)),
  ])
  s.add([arrow('ab', bound('a'), bound('b'), { label: 'scaled by 1/√d' }), arrow('free', pt(-10.04, -20.06), pt(33.333, 44.444))])
  s.agent([text('ans', 900, 0, 'Because the scores are exponentiated.', { style: agentStyle(), role: 'answer', relatesTo: ['q', 'm', 'b'] }), arrow('rider', bound('ans'), onArrow('ab', 0.25), { style: agentStyle() })], 'run1', 'Demo')
  return s
}

describe('buildScene', () => {
  it('text and math sources are exact, with their format', () => {
    const s = sample()
    const sc = sceneOf(s.board, ['q', 'm'])
    expect(sc.get('q')).toMatchObject({ kind: 'text', format: 'rich', source: 'why **these** weights?\n  second line  ' })
    expect(sc.get('m')).toMatchObject({ kind: 'text', format: 'math', source: 'e^{\\ln 3}=3,\\quad e^0=1' })
    expect(sc.get('q')!.truncated).toBeUndefined()
    expect(sc.get('q')!.previousSource).toBeUndefined()
  })
  it('an arrow label is its source; an unlabelled arrow has none', () => {
    const s = sample()
    const sc = sceneOf(s.board, ['ab', 'a', 'b', 'free'])
    expect(sc.get('ab')!.source).toBe('scaled by 1/√d')
    expect(sc.get('ab')!.format).toBeUndefined()
    expect('source' in sc.get('free')!).toBe(false)
  })
  it('in-scope bindings are kept; free points are rounded', () => {
    const s = sample()
    const sc = sceneOf(s.board, ['ab', 'a', 'b', 'free', 'rider', 'ans'])
    expect(sc.get('ab')!.endpoints).toEqual([bound('a'), bound('b')])
    expect(sc.get('rider')!.endpoints).toEqual([bound('ans'), onArrow('ab', 0.25)])
    expect(sc.get('free')!.endpoints).toEqual([pt(-10, -20.1), pt(33.3, 44.4)])
    expect(sc.get('a')!.endpoints).toBeUndefined()
  })
  it('off-scope bindings become free points at the resolved position, so no out-of-scope id leaks', () => {
    const s = sample()
    const sc = sceneOf(s.board, ['ab', 'a', 'rider'])
    expect(sc.get('ab')!.endpoints).toEqual([bound('a'), pt(600, 230)])
    // rider: its text end is out of scope, its base arrow is in scope
    const [from, to] = sc.get('rider')!.endpoints!
    expect(from.type).toBe('point')
    expect(to).toEqual(onArrow('ab', 0.25))
    const alone = sceneOf(s.board, ['rider'])
    const ends = alone.get('rider')!.endpoints!
    expect(ends.map((e) => e.type)).toEqual(['point', 'point'])
    expect(ends[1]).toEqual(pt(225, 230)) // a quarter of the way along a -> b
    expect(JSON.stringify([...alone.values()])).not.toMatch(/"(ab|ans|a|b)"/)
  })
  it('out-of-scope relatesTo hints are pruned', () => {
    const s = sample()
    expect(sceneOf(s.board, ['ans', 'q', 'm', 'b']).get('ans')!.relatesTo).toEqual(['q', 'm', 'b'])
    expect(sceneOf(s.board, ['ans', 'm']).get('ans')!.relatesTo).toEqual(['m'])
    expect('relatesTo' in sceneOf(s.board, ['ans']).get('ans')!).toBe(false)
  })
  it('ink carries bounds only: no source and no raw points', () => {
    const s = sample()
    const o = sceneOf(s.board, ['scribble']).get('scribble')!
    expect(o.kind).toBe('ink')
    expect(o.bounds).toEqual({ x: 260, y: 460, w: 80, h: 80 })
    expect('source' in o).toBe(false)
    expect('points' in o).toBe(false)
    expect(Object.keys(o).sort()).toEqual(['bounds', 'contentBy', 'createdBy', 'geometryBy', 'id', 'kind', 'lastActionKind', 'lastEditedBy', 'modifiedRev'])
    expect(JSON.stringify(o).length).toBeLessThan(250)
  })
  it('roles, groups and rounded bounds come through; shapes have no source', () => {
    const s = sample()
    const sc = sceneOf(s.board, ['a', 'acap', 'ans', 'q'])
    expect(sc.get('a')).toMatchObject({ kind: 'rect', groupId: 'g1', bounds: { x: 0, y: 200, w: 100, h: 60 } })
    expect('source' in sc.get('a')!).toBe(false)
    expect(sc.get('acap')!.groupId).toBe('g1')
    expect(sc.get('ans')!.role).toBe('answer')
    expect(sc.get('q')!.role).toBeUndefined()
    expect(sc.get('q')!.bounds.x).toBe(-400.3)
    expect(sc.get('q')!.bounds.y).toBe(-300.7)
  })
  it('contentBy / geometryBy / lastActionKind distinguish a moved answer from a rewritten one', () => {
    const s = sample()
    let o = sceneOf(s.board, ['ans', 'q']).get('ans')!
    expect(o).toMatchObject({ createdBy: 'agent', lastEditedBy: 'agent', contentBy: 'agent', geometryBy: 'agent', lastActionKind: 'create', modifiedRev: 3 })
    expect(sceneOf(s.board, ['q']).get('q')).toMatchObject({ createdBy: 'human', contentBy: 'human', geometryBy: 'human', lastActionKind: 'create', modifiedRev: 1 })
    s.edit(move(s.board, ['ans'], 10, 10))
    o = sceneOf(s.board, ['ans']).get('ans')!
    expect(o).toMatchObject({ createdBy: 'agent', lastEditedBy: 'human', contentBy: 'agent', geometryBy: 'human', lastActionKind: 'move', modifiedRev: 4 })
    s.edit(setText(s.board, 'ans', 'Because I say so.'))
    o = sceneOf(s.board, ['ans']).get('ans')!
    expect(o).toMatchObject({ createdBy: 'agent', lastEditedBy: 'human', contentBy: 'human', geometryBy: 'human', lastActionKind: 'editContent', source: 'Because I say so.' })
    s.edit(setArrowLabel(s.board, 'rider', 'see'))
    expect(sceneOf(s.board, ['rider']).get('rider')).toMatchObject({ createdBy: 'agent', contentBy: 'human', geometryBy: 'agent', lastActionKind: 'editContent', source: 'see' })
  })
  it('previous wording is sent only for a human-edited text that is in scope', () => {
    const s = sample()
    s.edit(setText(s.board, 'ans', 'Because I say so.'))
    const prev = new Map([['ans', 'Because the scores are exponentiated.'], ['q', 'never edited'], ['gone', 'deleted text']])
    const sc = sceneOf(s.board, ['ans'], 1, prev)
    expect(sc.get('ans')!.previousSource).toBe('Because the scores are exponentiated.')
    const both = sceneOf(s.board, ['q', 'ans'], 1, new Map([['ans', 'Because I say so.']]))
    expect(both.get('ans')!.previousSource).toBeUndefined() // unchanged wording is not "previous"
    expect(JSON.stringify([...sceneOf(s.board, ['q'], 1, prev).values()])).not.toContain('deleted text')
  })
  it('keeps the focus order, primary first, and skips ids that no longer exist', () => {
    const s = sample()
    const f = scope(s.board, ['m', 'q', 'a'])
    f.objectIds = ['m', 'ghost', 'q', 'a']
    expect(buildScene(s.board, f, M).map((o) => o.id)).toEqual(['m', 'q', 'a'])
  })

  describe('text budget', () => {
    const long = (ch: string, n: number) => ch.repeat(n)
    it('supporting text is truncated at the 16,000 character budget and flagged', () => {
      const s = new Session()
      s.add([text('p', 0, 0, long('p', 8000)), text('s1', 0, 5000, long('a', 7000)), text('s2', 0, 9000, long('b', 3000)), text('s3', 0, 12000, 'tail'), box('shape', 0, 13000, 10, 10)])
      const out = buildScene(s.board, scope(s.board, ['p', 's1', 's2', 's3', 'shape']), M)
      const by = new Map(out.map((o) => [o.id, o]))
      expect(LIMITS.sceneChars).toBe(16_000)
      expect(by.get('p')!.source).toBe(long('p', 8000))
      expect(by.get('p')!.truncated).toBeUndefined()
      expect(by.get('s1')!.source).toHaveLength(7000)
      expect(by.get('s1')!.truncated).toBeUndefined()
      expect(by.get('s2')!.source).toBe(long('b', 1000))
      expect(by.get('s2')!.truncated).toBe(true)
      expect(by.get('s3')).toMatchObject({ source: '', truncated: true })
      expect(by.get('shape')!.truncated).toBeUndefined()
      expect(out.reduce((n, o) => n + (o.source?.length ?? 0) + (o.previousSource?.length ?? 0), 0)).toBe(16_000)
    })
    it('text that exactly fills the budget is not flagged', () => {
      const s = new Session()
      s.add([text('p', 0, 0, long('p', 8000)), text('s1', 0, 5000, long('a', 8000))])
      const out = buildScene(s.board, scope(s.board, ['p', 's1']), M)
      expect(out.map((o) => o.truncated)).toEqual([undefined, undefined])
    })
    it('oversized primary text is never silently truncated: CONTEXT_TOO_LARGE', () => {
      const s = new Session()
      s.add([text('p1', 0, 0, long('p', 8000)), text('p2', 0, 5000, long('q', 8000)), text('p3', 0, 9000, 'x')])
      const run = () => buildScene(s.board, scope(s.board, ['p1', 'p2', 'p3'], 3), M)
      expect(run).toThrow(BoardError)
      try { run() } catch (e) { expect((e as BoardError).code).toBe('CONTEXT_TOO_LARGE') }
      // the same three as support are trimmed instead
      expect(buildScene(s.board, scope(s.board, ['p1', 'p2', 'p3'], 2), M)[2]).toMatchObject({ source: '', truncated: true })
    })
    it('previous wording never pushes the scene over budget', () => {
      const s = new Session()
      s.add([text('p', 0, 0, long('p', 8000)), text('e', 0, 5000, 'old')])
      s.edit(setText(s.board, 'e', long('n', 7500)))
      const out = buildScene(s.board, scope(s.board, ['p', 'e']), M, new Map([['e', long('o', 1500)]]))
      expect(out[1]!.source).toHaveLength(7500)
      expect(out[1]!.previousSource).toBeUndefined()
      const fits = buildScene(s.board, scope(s.board, ['p', 'e']), M, new Map([['e', long('o', 500)]]))
      expect(fits[1]!.previousSource).toHaveLength(500)
    })
  })
})

describe('buildRequest', () => {
  const base = (s: Session, focus: Focus, crop: CropFn) => ({ runId: 'run_42', board: s.board, focus, measurer: M, renderCrop: crop })

  it('builds a request that parses with AskRequestSchema and mirrors the focus', async () => {
    const s = sample()
    s.add([text('why', 300, 260, 'why?')])
    const fr = resolveFocus(s.board, { selection: [], deliberate: false, activeTextId: 'why', viewport: VIEW, zoom: 1 }, M)
    if (!fr.ok) throw new Error(fr.code)
    const crop = fakeCrop()
    const req = await buildRequest({ ...base(s, fr.focus, crop.fn), startingPoint: '  I know softmax but not why we scale.  ' })
    const parsed = AskRequestSchema.safeParse(JSON.parse(JSON.stringify(req)))
    expect(parsed.success).toBe(true)
    expect(req).toMatchObject({ protocol: 1, runId: 'run_42', boardId: 'bsnap', capturedRev: s.board.revision, omittedSupportCount: 0, startingPoint: 'I know softmax but not why we scale.' })
    expect(req.focus.mode).toBe('text')
    expect(req.focus.primaryIds).toEqual(['why'])
    expect(req.focus.recentIds).toEqual(fr.focus.recentIds)
    expect(req.objects.map((o) => o.id)).toEqual(fr.focus.objectIds)
    expect(req.objects.map((o) => o.id)).toEqual(expect.arrayContaining(['why', 'ab', 'a', 'b']))
    expect(req.crops).toEqual([{ worldBounds: crop.calls[0]!.world, width: 1, height: 1, pngBase64: PNG_1X1 }])
    expect('bytes' in req.crops[0]!).toBe(false)
    // the crop was asked to draw exactly the objects in the scene, at full scale first
    expect(crop.calls).toHaveLength(1)
    expect(crop.calls[0]!.ids).toEqual(fr.focus.objectIds)
    expect(crop.calls[0]!.scaleCap).toBe(2)
  })
  it('nothing outside the scope leaks into the request', async () => {
    const s = sample()
    s.add([text('secret', 5000, 5000, 'UNRELATED-MARKER-7731', { relatesTo: ['q'] })])
    const req = await buildRequest(base(s, scope(s.board, ['q', 'ans', 'rider']), fakeCrop().fn))
    const wire = JSON.stringify(req)
    expect(wire).not.toContain('UNRELATED-MARKER-7731')
    for (const id of ['secret', 'scribble', 'acap', 'free']) expect(wire).not.toContain(`"${id}"`)
    expect(wire).not.toMatch(/"(m|a|b|ab)"/)
    expect(wire).not.toContain('recentChanges')
    expect(wire).not.toContain('lastApplied')
    expect(wire).not.toContain('providerLabel')
    expect(req.startingPoint).toBeUndefined()
  })
  it('the private note is trimmed, capped at 600 characters and omitted when blank', async () => {
    const s = sample()
    const f = scope(s.board, ['q'])
    expect((await buildRequest({ ...base(s, f, fakeCrop().fn), startingPoint: '   \n ' })).startingPoint).toBeUndefined()
    expect('startingPoint' in (await buildRequest({ ...base(s, f, fakeCrop().fn), startingPoint: '' }))).toBe(false)
    const long = await buildRequest({ ...base(s, f, fakeCrop().fn), startingPoint: 'n'.repeat(900) })
    expect(long.startingPoint).toHaveLength(LIMITS.startingPointChars)
  })
  it('negative world coordinates are fine', async () => {
    const s = new Session('bneg')
    s.add([text('t', -5000.55, -7000.45, 'far up-left'), box('r', -5200, -7100, 100, 60), arrow('ar', bound('r'), pt(-4000, -6000))])
    const fr = resolveFocus(s.board, { selection: ['t'], deliberate: true, viewport: { x: -5600, y: -7400, w: 1280, h: 720 }, zoom: 1 }, M)
    if (!fr.ok) throw new Error(fr.code)
    const crop = fakeCrop()
    const req = await buildRequest(base(s, fr.focus, crop.fn))
    expect(AskRequestSchema.safeParse(req).success).toBe(true)
    expect(req.focus.focusBounds.x).toBeLessThan(0)
    expect(req.focus.focusBounds.y).toBeLessThan(0)
    expect(req.crops[0]!.worldBounds.x).toBeLessThan(-5000)
    expect(req.crops[0]!.worldBounds.w).toBeGreaterThan(0)
    expect(req.objects.find((o) => o.id === 't')!.bounds).toMatchObject({ x: -5000.5, y: -7000.4 })
    expect(req.objects.map((o) => o.id).sort()).toEqual(['ar', 'r', 't'])
  })
  it('two far-apart regions produce two crops over the same object list', async () => {
    const s = new Session('btwo')
    s.add([text('l', 0, 0, 'option A'), text('r', 6000, 0, 'option B')])
    const fr = resolveFocus(s.board, { selection: ['l', 'r'], deliberate: true, viewport: VIEW, zoom: 1 }, M)
    if (!fr.ok) throw new Error(fr.code)
    const crop = fakeCrop()
    const req = await buildRequest(base(s, fr.focus, crop.fn))
    expect(req.crops).toHaveLength(2)
    expect(crop.calls.map((c) => c.ids)).toEqual([['l', 'r'], ['l', 'r']])
    expect(req.crops[0]!.worldBounds.x).toBeLessThan(100)
    expect(req.crops[1]!.worldBounds.x).toBeGreaterThan(5000)
    expect(AskRequestSchema.safeParse(req).success).toBe(true)
  })

  it('over the PNG byte budget: one retry at lower scale, then success', async () => {
    const s = sample()
    const crop = fakeCrop((cap) => (cap >= 2 ? LIMITS.pngBytes + 1 : 1000))
    const req = await buildRequest(base(s, scope(s.board, ['q']), crop.fn))
    expect(crop.calls.map((c) => c.scaleCap)).toEqual([2, 1])
    expect(req.crops).toHaveLength(1)
  })
  it('still over budget after the single retry: CONTEXT_TOO_LARGE, with no third attempt', async () => {
    const s = sample()
    const crop = fakeCrop(() => LIMITS.pngBytes + 1)
    expect(await codeOf(buildRequest(base(s, scope(s.board, ['q']), crop.fn)))).toBe('CONTEXT_TOO_LARGE')
    expect(crop.calls.map((c) => c.scaleCap)).toEqual([2, 1])
  })
  it('the byte budget is for both crops combined; exactly at the limit passes', async () => {
    const s = new Session('btwo')
    s.add([text('l', 0, 0, 'option A'), text('r', 6000, 0, 'option B')])
    const fr = resolveFocus(s.board, { selection: ['l', 'r'], deliberate: true, viewport: VIEW, zoom: 1 }, M)
    if (!fr.ok) throw new Error(fr.code)
    const half = fakeCrop(() => LIMITS.pngBytes / 2)
    await buildRequest(base(s, fr.focus, half.fn))
    expect(half.calls).toHaveLength(2)
    const over = fakeCrop((cap) => (cap >= 2 ? LIMITS.pngBytes / 2 + 1 : 10))
    await buildRequest(base(s, fr.focus, over.fn))
    expect(over.calls.map((c) => c.scaleCap)).toEqual([2, 2, 1, 1])
  })
  it('a raster failure is CROP_FAILED and logs no board content', async () => {
    const s = sample()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const boom: CropFn = async () => { throw new Error('canvas tainted') }
    expect(await codeOf(buildRequest(base(s, scope(s.board, ['q']), boom)))).toBe('CROP_FAILED')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('weights')
    warn.mockRestore()
    const typed: CropFn = async () => { throw new BoardError('CONTEXT_TOO_LARGE') }
    expect(await codeOf(buildRequest(base(s, scope(s.board, ['q']), typed)))).toBe('CONTEXT_TOO_LARGE')
  })
  it('an aborted signal stops before rasterising', async () => {
    const s = sample()
    const crop = fakeCrop()
    const ac = new AbortController()
    ac.abort()
    expect(await codeOf(buildRequest({ ...base(s, scope(s.board, ['q']), crop.fn), signal: ac.signal }))).toBe('CANCELLED')
    expect(crop.calls).toHaveLength(0)
  })
  it('oversized primary text and an empty scope are refused before any crop is rendered', async () => {
    const s = new Session()
    s.add([text('p1', 0, 0, 'p'.repeat(8000)), text('p2', 0, 5000, 'q'.repeat(8000)), text('p3', 0, 9000, 'x')])
    const crop = fakeCrop()
    expect(await codeOf(buildRequest(base(s, scope(s.board, ['p1', 'p2', 'p3'], 3), crop.fn)))).toBe('CONTEXT_TOO_LARGE')
    const empty = scope(s.board, ['p3'])
    empty.objectIds = ['ghost']
    expect(await codeOf(buildRequest(base(s, empty, crop.fn)))).toBe('EMPTY_FOCUS')
    expect(crop.calls).toHaveLength(0)
  })
  it('does not mutate the board or the focus', async () => {
    const s = sample()
    const f = scope(s.board, ['q', 'ab', 'rider'])
    const snapB = structuredClone(s.board), snapF = structuredClone(f)
    await buildRequest(base(s, f, fakeCrop().fn))
    expect(s.board).toEqual(snapB)
    expect(f).toEqual(snapF)
  })
})
