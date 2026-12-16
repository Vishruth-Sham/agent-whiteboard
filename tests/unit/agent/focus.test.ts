import { describe, expect, it } from 'vitest'
import { move, remove, setText } from '../../../src/board/commands.ts'
import { boundsOf, intersects } from '../../../src/board/geometry.ts'
import { redo, undo } from '../../../src/board/history.ts'
import { emptyBoard, type Board, type Id } from '../../../src/board/types.ts'
import { neighbourhood, recentHumanEdits, resolveFocus, type Focus, type FocusInput } from '../../../src/agent/focus.ts'
import { LIMITS } from '../../../shared/contracts.ts'
import { M, Session, agentStyle, arrow, bound, box, circle, ink, line, pt, text } from '../helpers.ts'

const VIEW = { x: 0, y: 0, w: 1280, h: 720 }
const input = (over: Partial<FocusInput> = {}): FocusInput => ({ selection: [], deliberate: false, viewport: VIEW, zoom: 1, ...over })
function focusOf(board: Board, over: Partial<FocusInput> = {}): Focus {
  const r = resolveFocus(board, input(over), M)
  if (!r.ok) throw new Error(`expected a focus, got ${r.code}`)
  return r.focus
}
const codeOf = (board: Board, over: Partial<FocusInput> = {}) => {
  const r = resolveFocus(board, input(over), M)
  return r.ok ? 'ok' : r.code
}
const agentText = (id: Id, x: number, y: number, source: string) => text(id, x, y, source, { style: agentStyle(), role: 'answer' })
/** 30 human items in a tight cluster 5000 units away. */
const remote = (dx = 5000, dy = 5000) => Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? text(`far${i}`, dx + (i % 6) * 90, dy + Math.floor(i / 6) * 60, `remote note ${i}`) : box(`far${i}`, dx + (i % 6) * 90, dy + Math.floor(i / 6) * 60, 60, 40)))
const isFar = (id: Id) => id.startsWith('far')
function expectNoRemote(board: Board, f: Focus) {
  expect(f.objectIds.filter(isFar)).toEqual([])
  expect(f.primaryIds.filter(isFar)).toEqual([])
  expect(f.recentIds.filter(isFar)).toEqual([])
  for (const id of board.order.filter(isFar)) {
    const b = boundsOf(board.items[id]!, board, M)
    for (const r of f.regions) expect(intersects(r.crop, b), `crop reaches ${id}`).toBe(false)
    expect(intersects(f.focusBounds, b)).toBe(false)
  }
}

describe('resolveFocus', () => {
  it('empty board -> EMPTY_FOCUS', () => {
    expect(resolveFocus(emptyBoard('b'), input(), M)).toEqual({ ok: false, code: 'EMPTY_FOCUS' })
    expect(codeOf(emptyBoard('b'), { selection: ['ghost'], deliberate: true, activeTextId: 'ghost' })).toBe('EMPTY_FOCUS')
  })

  it('a deliberate selection beats recent edits', () => {
    const s = new Session()
    s.each([text('old', 100, 100, 'softmax(z)'), text('newer', 900, 500, 'unrelated scribble')])
    const f = focusOf(s.board, { selection: ['old'], deliberate: true })
    expect(f.mode).toBe('selection')
    expect(f.primaryIds).toEqual(['old'])
    expect(f.objectIds).toEqual(['old'])
    expect(f.regions).toHaveLength(1)
    expect(f.regions[0]!.ids).toEqual(['old'])
    expect(f.focusBounds).toEqual(boundsOf(s.board.items.old!, s.board, M))
  })
  it('an incidental selection (left behind by creating or duplicating) is ignored', () => {
    const s = new Session()
    s.each([text('old', 100, 100, 'softmax(z)'), text('newer', 900, 500, 'what about this?')])
    const f = focusOf(s.board, { selection: ['old'], deliberate: false })
    expect(f.mode).toBe('recent')
    expect(f.primaryIds).toEqual(['newer'])
    expect(f.objectIds).not.toContain('old')
  })
  it('a selection expands to its whole group', () => {
    const s = new Session()
    s.add([box('shape', 0, 0, 200, 80, { groupId: 'g1' }), text('cap', 20, 20, 'node', { groupId: 'g1' }), text('else', 800, 600, 'x')])
    expect(focusOf(s.board, { selection: ['cap'], deliberate: true }).primaryIds).toEqual(['shape', 'cap'])
  })
  it('a recent note written beside the selection is included as support', () => {
    const s = new Session()
    s.each([text('eq', 100, 100, 'w = (0.75, 0.25)'), text('note', 100, 150, 'why?')])
    const f = focusOf(s.board, { selection: ['eq'], deliberate: true })
    expect(f.primaryIds).toEqual(['eq'])
    expect(f.objectIds).toEqual(['eq', 'note'])
    expect(f.recentIds).toContain('note')
  })
  it('selected ids that no longer exist are dropped, falling back to recency', () => {
    const s = new Session()
    s.add([text('t', 100, 100, 'hello')])
    const f = focusOf(s.board, { selection: ['ghost'], deliberate: true })
    expect(f.mode).toBe('recent')
    expect(f.primaryIds).toEqual(['t'])
  })

  it('"why?" typed next to an arrow brings in the arrow and both of its endpoints', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 100, 100), box('b', 900, 0, 100, 100), arrow('ab', bound('a'), bound('b'), { label: 'scaled by' })])
    s.agent([agentText('prev', 0, 500, 'an earlier answer')])
    s.add([text('why', 480, 80, 'why?')])
    // the boxes themselves are well outside the 120-unit neighbourhood of the note
    expect(neighbourhood(1)).toBe(120)
    const f = focusOf(s.board, { activeTextId: 'why' })
    expect(f.mode).toBe('text')
    expect(f.primaryIds).toEqual(['why'])
    expect(f.objectIds[0]).toBe('why')
    // The previous answer is still on screen, so a typed follow-up carries it as context.
    expect([...f.objectIds].sort()).toEqual(['a', 'ab', 'b', 'prev', 'why'])
    expect(f.recentIds).toEqual(['why'])
    expect(f.omittedSupportCount).toBe(0)
    // the crop shows the note and the connector it sits beside
    const crop = f.regions[0]!.crop
    expect(intersects(crop, boundsOf(s.board.items.ab!, s.board, M))).toBe(true)
  })
  it('the same works by recency alone, without an active text id', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 100, 100), box('b', 900, 0, 100, 100), arrow('ab', bound('a'), bound('b'))])
    s.agent([agentText('prev', 0, 500, 'an earlier answer')])
    s.add([text('why', 480, 80, 'why?')])
    const f = focusOf(s.board)
    expect(f.mode).toBe('recent')
    expect(f.primaryIds).toEqual(['why'])
    // The previous answer is still on screen, so a typed follow-up carries it as context.
    expect([...f.objectIds].sort()).toEqual(['a', 'ab', 'b', 'prev', 'why'])
  })
  it('selecting a connector brings both endpoints; selecting an endpoint brings its connector and the far end', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 100, 100), box('b', 900, 0, 100, 100), arrow('ab', bound('a'), bound('b')), box('c', 0, 2000, 50, 50)])
    expect([...focusOf(s.board, { selection: ['ab'], deliberate: true }).objectIds].sort()).toEqual(['a', 'ab', 'b'])
    const f = focusOf(s.board, { selection: ['a'], deliberate: true })
    expect(f.primaryIds).toEqual(['a'])
    expect([...f.objectIds].sort()).toEqual(['a', 'ab', 'b'])
  })
  it('an active text keeps an older deliberate target as primary too', () => {
    const s = new Session()
    s.each([text('target', 100, 100, 'E = mc^2'), text('q', 700, 500, 'is this right?')])
    const f = focusOf(s.board, { activeTextId: 'q', selection: ['target'], deliberate: true })
    expect(f.mode).toBe('text')
    expect(f.primaryIds).toEqual(['target', 'q'])
  })
  it('a bare question with nothing within reach still gets the nearest thing to be about', () => {
    const s = new Session()
    s.agent([agentText('ans', 0, 0, 'the answer')])
    s.add([text('q', 0, 400, 'why?')])
    const f = focusOf(s.board, { activeTextId: 'q' })
    expect(f.primaryIds).toEqual(['q'])
    expect(f.objectIds).toEqual(['q', 'ans'])
  })

  it('a bare question prefers the nearest real item to an enclosing frame', () => {
    const far = new Session()
    far.agent([box('frame', -3000, -3000, 8000, 8000, { style: agentStyle() }), agentText('ans', 100, 500, 'the answer')])
    far.add([text('q', 100, 100, 'why?')])
    // Frame and text are one previous answer and part of it is on screen: the follow-up carries all of it.
    expect(focusOf(far.board, { activeTextId: 'q' }).objectIds).toEqual(['q', 'frame', 'ans'])
    const close = new Session()
    close.agent([box('frame', -300, -300, 1000, 1200, { style: agentStyle() }), agentText('ans', 100, 500, 'the answer')])
    close.add([text('q', 100, 100, 'why?')])
    // Both are the previous, visible answer: carried as follow-up context.
    expect(focusOf(close.board, { activeTextId: 'q' }).objectIds).toEqual(['q', 'frame', 'ans'])
    // with nothing else around, a frame whose stroke is within reach is still better than nothing
    const only = new Session()
    only.agent([box('frame', -300, -300, 1000, 1200, { style: agentStyle() })])
    only.add([text('q', 100, 100, 'why?')])
    expect(focusOf(only.board, { activeTextId: 'q' }).objectIds).toEqual(['q', 'frame'])
    // and a board-sized one is not
    const lone = new Session()
    lone.agent([box('frame', -3000, -3000, 8000, 8000, { style: agentStyle() })])
    lone.add([text('q', 100, 100, 'why?')])
    expect(focusOf(lone.board, { activeTextId: 'q' }).objectIds).toEqual(['q'])
  })

  it('ink-only input works', () => {
    const s = new Session()
    s.each([ink('s1', line(100, 100, 300, 120)), ink('s2', line(120, 140, 280, 200)), ink('dot', [{ x: 200, y: 230 }])])
    const f = focusOf(s.board)
    expect(f.mode).toBe('recent')
    expect(f.primaryIds).toEqual(['s1', 's2', 'dot'])
    expect(f.objectIds).toEqual(['s1', 's2', 'dot'])
    expect(f.regions).toHaveLength(1)
    expect(f.focusBounds).toEqual({ x: 100, y: 100, w: 200, h: 130 })
    for (const v of Object.values(f.regions[0]!.crop)) expect(Number.isFinite(v)).toBe(true)
  })
  it('a fresh loop makes the item it encloses primary, but not its neighbours', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'explain softmax')])
    s.agent([agentText('eq', 300, 300, 'x = 1'), agentText('beside', 470, 300, 'y = 2'), agentText('away', 300, 650, 'z = 3')])
    s.add([ink('loop', circle(325, 313, 60))])
    const f = focusOf(s.board)
    expect(f.mode).toBe('recent')
    expect(f.primaryIds).toEqual(['eq', 'loop'])
    expect(f.objectIds).toContain('beside') // nearby context, not the target
    expect(f.objectIds).not.toContain('away')
    expect(f.recentIds).toEqual(['loop'])
  })
  it('a stale loop (drawn before the last answer) no longer points at anything', () => {
    const s = new Session()
    s.add([text('eq', 300, 300, 'x = 1'), ink('loop', circle(325, 313, 60))])
    s.agent([agentText('ans', 300, 500, 'because')])
    s.add([text('q', 900, 100, 'and this?')])
    const f = focusOf(s.board)
    expect(f.primaryIds).toEqual(['q'])
  })
  it('a plain stroke that is not a loop does not capture what its bounding box covers', () => {
    const s = new Session()
    s.agent([agentText('eq', 300, 300, 'x = 1')])
    s.add([ink('slash', line(260, 250, 400, 380))])
    const f = focusOf(s.board)
    expect(f.primaryIds).toEqual(['slash'])
    expect(f.objectIds).toEqual(['slash', 'eq'])
  })

  it('walks recent nearby edits backwards and stops at a spatial jump', () => {
    const s = new Session()
    s.each([text('far1', 100, 2000, 'old far note'), text('n1', 100, 100, 'first'), text('n2', 100, 160, 'second'), text('n3', 100, 220, 'third')])
    const f = focusOf(s.board)
    expect(f.primaryIds).toEqual(['n1', 'n2', 'n3'])
    expect(f.objectIds).not.toContain('far1')
  })
  it('stops walking after 12 edits so proximity cannot chain across the board', () => {
    const s = new Session()
    s.each(Array.from({ length: 30 }, (_, i) => text(`n${i}`, i * 100, 100, `n${i}`)))
    const f = focusOf(s.board, { viewport: { x: 0, y: 0, w: 4000, h: 720 } })
    expect(f.primaryIds).toHaveLength(13)
    expect(f.primaryIds[0]).toBe('n17')
    expect(f.primaryIds.at(-1)).toBe('n29')
  })

  it('an unrelated remote cluster of 30 items is excluded from the scene and from every crop', () => {
    const s = new Session()
    s.each([text('near1', 100, 100, 'softmax(z)')])
    s.each(remote())
    s.each([text('near2', 100, 150, 'why?')])
    // by recency
    const recent = focusOf(s.board)
    expect(recent.primaryIds).toEqual(['near2'])
    expect(recent.objectIds).toEqual(['near2', 'near1'])
    expectNoRemote(s.board, recent)
    // from the editor
    expectNoRemote(s.board, focusOf(s.board, { activeTextId: 'near2' }))
    // by selection
    const sel = focusOf(s.board, { selection: ['near1'], deliberate: true })
    expect(sel.objectIds).toEqual(['near1', 'near2'])
    expectNoRemote(s.board, sel)
    // zoomed far out the neighbourhood is clamped, so it still cannot reach
    expect(neighbourhood(0.1)).toBe(280)
    expectNoRemote(s.board, focusOf(s.board, { zoom: 0.1, viewport: { x: -2000, y: -2000, w: 12800, h: 7200 } }))
    // and at negative coordinates
    const neg = new Session()
    neg.each([text('near1', -3000, -3000, 'softmax(z)')])
    neg.each(remote(-9000, 2000))
    neg.each([text('near2', -3000, -2950, 'why?')])
    const nf = focusOf(neg.board, { viewport: { x: -3640, y: -3360, w: 1280, h: 720 } })
    expect(nf.objectIds).toEqual(['near2', 'near1'])
    expectNoRemote(neg.board, nf)
  })
  it('a giant hollow frame around everything is not dragged in, but a nearby one touching the focus is', () => {
    const s = new Session()
    s.add([box('frame', -2000, -2000, 6000, 6000), text('eq', 300, 300, 'x = 1')])
    s.agent([agentText('old', 300, 1500, 'an earlier answer')])
    s.add([text('q', 300, 350, 'why?')])
    expect(focusOf(s.board).objectIds).toEqual(['q', 'eq'])
    // the same when the frame itself was drawn recently: it must not swallow the question into a board-sized focus
    const r = new Session()
    r.each([ink('lasso', circle(1000, 1000, 3000, 3000, 200)), box('frame', -2000, -2000, 6000, 6000), text('eq', 300, 300, 'x = 1'), arrow('diag', pt(-1000, 4000), pt(4000, -1000)), text('q', 300, 350, 'why?')])
    const f = focusOf(r.board)
    expect(f.primaryIds).toEqual(['eq', 'q'])
    expect(f.objectIds).toEqual(['eq', 'q'])
    expect(Math.max(f.regions[0]!.crop.w, f.regions[0]!.crop.h)).toBeLessThan(800)
    const t = new Session()
    t.add([box('card', 250, 250, 300, 200), text('eq', 300, 300, 'x = 1')])
    t.agent([agentText('old', 300, 1500, 'an earlier answer')])
    t.add([text('q', 300, 350, 'why?')])
    expect(focusOf(t.board).objectIds).toEqual(['q', 'card', 'eq'])
  })

  it('two selected clusters that are far apart yield two regions over the same object list', () => {
    const s = new Session()
    s.add([text('l1', 0, 0, 'option A'), text('l2', 0, 50, 'cost 3'), text('mid', 2500, 0, 'unrelated centre content'), text('r1', 5000, 0, 'option B'), text('r2', 5000, 50, 'cost 5')])
    const f = focusOf(s.board, { selection: ['l1', 'l2', 'r1', 'r2'], deliberate: true })
    expect(f.mode).toBe('selection')
    expect(f.regions).toHaveLength(2)
    expect(f.regions.map((r) => [...r.ids].sort())).toEqual([['l1', 'l2'], ['r1', 'r2']])
    expect(f.primaryIds).toEqual(['l1', 'l2', 'r1', 'r2'])
    expect(f.objectIds).not.toContain('mid')
    const mid = boundsOf(s.board.items.mid!, s.board, M)
    for (const r of f.regions) {
      expect(intersects(r.crop, mid)).toBe(false)
      expect(Math.max(r.crop.w, r.crop.h)).toBeLessThan(1000)
    }
    expect(intersects(f.regions[0]!.crop, f.regions[1]!.crop)).toBe(false)
    // vertical separation splits too
    const v = new Session()
    v.add([text('t', 0, 0, 'top'), text('b', 0, 4000, 'bottom')])
    expect(focusOf(v.board, { selection: ['t', 'b'], deliberate: true }).regions).toHaveLength(2)
  })
  it('selected clusters that are close stay one region', () => {
    const s = new Session()
    s.add([text('l', 0, 0, 'option A'), text('r', 500, 0, 'option B')])
    const f = focusOf(s.board, { selection: ['l', 'r'], deliberate: true })
    expect(f.regions).toHaveLength(1)
    expect(f.regions[0]!.ids).toEqual(['l', 'r'])
  })

  it('falls back to the viewport when nothing is recent', () => {
    const s = new Session()
    s.add([text('q', 100, 100, 'why?'), text('off', 9000, 9000, 'elsewhere')])
    s.agent([agentText('ans', 100, 300, 'because')])
    expect(recentHumanEdits(s.board).substantive).toEqual([])
    const f = focusOf(s.board)
    expect(f.mode).toBe('viewport')
    expect([...f.primaryIds].sort()).toEqual(['ans', 'q'])
    expect(f.objectIds).not.toContain('off')
    expect(f.recentIds).toEqual([])
    // looking elsewhere picks what is on screen there
    expect(focusOf(s.board, { viewport: { x: 8500, y: 8700, w: 1280, h: 720 } }).primaryIds).toEqual(['off'])
    // looking at nothing is an empty focus, not a random far item
    expect(codeOf(s.board, { viewport: { x: -5000, y: -5000, w: 1280, h: 720 } })).toBe('EMPTY_FOCUS')
  })
  it('prefers the visible region when the recent edits are all off screen', () => {
    const s = new Session()
    s.agent([agentText('here', 100, 100, 'visible content')])
    s.add([text('there', 9000, 9000, 'recent but off screen')])
    const f = focusOf(s.board)
    expect(f.mode).toBe('viewport')
    expect(f.primaryIds).toEqual(['here'])
    // with an empty viewport the recent edit is still the best guess
    const g = focusOf(s.board, { viewport: { x: -5000, y: -5000, w: 1280, h: 720 } })
    expect(g.mode).toBe('recent')
    expect(g.primaryIds).toEqual(['there'])
  })

  it('more than 50 primary objects -> CONTEXT_TOO_LARGE, exactly 50 is fine', () => {
    const s = new Session()
    s.add(Array.from({ length: 51 }, (_, i) => box(`b${i}`, (i % 10) * 30, Math.floor(i / 10) * 30, 20, 20)))
    expect(LIMITS.focusObjects).toBe(50)
    expect(codeOf(s.board, { selection: s.board.order, deliberate: true })).toBe('CONTEXT_TOO_LARGE')
    const f = focusOf(s.board, { selection: s.board.order.slice(0, 50), deliberate: true })
    expect(f.primaryIds).toHaveLength(50)
    expect(f.objectIds).toHaveLength(51)
  })
  it('a selection too wide for any crop asks for a smaller area instead of sending a thumbnail', () => {
    const s = new Session()
    s.add(Array.from({ length: 12 }, (_, i) => text(`t${i}`, i * 600, 0, `note ${i}`)))
    expect(codeOf(s.board, { selection: s.board.order, deliberate: true })).toBe('CONTEXT_TOO_LARGE')
  })
  it('more than 100 objects in total drops the farthest support and counts what was omitted', () => {
    const s = new Session()
    s.agent(Array.from({ length: 150 }, (_, i) => {
      const ring = 1 + Math.floor(i / 30), a = ((i % 30) / 30) * Math.PI * 2
      return box(`s${i}`, 500 + Math.cos(a) * ring * 22 - 2, 400 + Math.sin(a) * ring * 22 - 2, 4, 4, { style: agentStyle() })
    }))
    s.add([text('q', 480, 386, 'why?')])
    const f = focusOf(s.board, { selection: ['q'], deliberate: true })
    expect(LIMITS.totalObjects).toBe(100)
    expect(f.primaryIds).toEqual(['q'])
    expect(f.objectIds).toHaveLength(100)
    expect(f.objectIds[0]).toBe('q')
    expect(new Set(f.objectIds).size).toBe(100)
    expect(f.omittedSupportCount).toBe(51)
    // the survivors are the nearest ones
    const qb = boundsOf(s.board.items.q!, s.board, M)
    const d = (id: Id) => {
      const b = boundsOf(s.board.items[id]!, s.board, M)
      return Math.hypot(Math.max(0, qb.x - (b.x + b.w), b.x - (qb.x + qb.w)), Math.max(0, qb.y - (b.y + b.h), b.y - (qb.y + qb.h)))
    }
    const kept = f.objectIds.slice(1), dropped = s.board.order.filter((id) => !f.objectIds.includes(id))
    expect(dropped).toHaveLength(51)
    expect(Math.max(...kept.map(d))).toBeLessThanOrEqual(Math.min(...dropped.map(d)) + 1e-9)
  })
  it('primary items are never dropped to make room for support', () => {
    const s = new Session()
    s.add(Array.from({ length: 50 }, (_, i) => box(`p${i}`, (i % 10) * 30, Math.floor(i / 10) * 30, 20, 20)))
    s.add(Array.from({ length: 80 }, (_, i) => box(`x${i}`, (i % 10) * 30 + 5, 160 + Math.floor(i / 10) * 12, 4, 4)))
    const f = focusOf(s.board, { selection: s.board.order.slice(0, 50), deliberate: true })
    expect(f.primaryIds).toHaveLength(50)
    expect(f.objectIds.slice(0, 50)).toEqual(f.primaryIds)
    expect(f.objectIds).toHaveLength(100)
    expect(f.omittedSupportCount).toBe(30)
  })

  describe('recency', () => {
    it('edits made before the last applied answer was captured are not recent; later ones are', () => {
      const s = new Session()
      s.add([text('q1', 0, 0, 'first question')])
      const captured = s.board.revision
      s.add([text('during', 0, 100, 'drawn while the model was working')])
      s.add([text('ans', 400, 0, 'answer', { style: agentStyle() })], 'agent:board', { runId: 'r1', providerLabel: 'Demo', lastApplied: { runId: 'r1', capturedRev: captured, addedIds: ['ans'] } })
      s.add([text('after', 0, 200, 'next question')])
      const r = recentHumanEdits(s.board)
      expect(r.substantive.map((i) => i.id)).toEqual(['after', 'during'])
      expect(r.housekeeping).toEqual([])
    })
    it('a human move of an agent item is housekeeping; rewriting it is substantive', () => {
      const s = new Session()
      s.add([text('q', 0, 0, 'why?')])
      s.agent([agentText('ans', 400, 0, 'because'), agentText('ans2', 400, 100, 'also')])
      s.edit(move(s.board, ['ans'], 30, 30))
      let r = recentHumanEdits(s.board)
      expect(r.substantive).toEqual([])
      expect(r.housekeeping.map((i) => i.id)).toEqual(['ans'])
      // a drag alone does not start a new question about the dragged item
      const f = focusOf(s.board)
      expect(f.mode).toBe('viewport')
      expect(f.recentIds).toEqual(['ans'])
      s.edit(setText(s.board, 'ans2', 'because of scaling'))
      r = recentHumanEdits(s.board)
      expect(r.substantive.map((i) => i.id)).toEqual(['ans2'])
      expect(r.housekeeping.map((i) => i.id)).toEqual(['ans'])
      const g = focusOf(s.board)
      expect(g.mode).toBe('recent')
      expect(g.primaryIds).toEqual(['ans2'])
      expect(g.recentIds.slice(0, 1)).toEqual(['ans2']) // substantive first
    })
    it('a substantive edit wins over a later housekeeping move elsewhere', () => {
      const s = new Session()
      s.agent([agentText('ans', 100, 500, 'because')])
      s.add([text('q', 100, 100, 'but why?')])
      s.edit(move(s.board, ['ans'], 600, 0))
      expect(focusOf(s.board).primaryIds).toEqual(['q'])
    })
    it('moving your own old text after an answer is housekeeping, not a new question', () => {
      const s = new Session()
      s.add([text('q', 0, 0, 'why?')])
      s.agent([agentText('ans', 400, 0, 'because')])
      s.edit(move(s.board, ['q'], 0, 20))
      const r = recentHumanEdits(s.board)
      expect(r.substantive).toEqual([])
      expect(r.housekeeping.map((i) => i.id)).toEqual(['q'])
    })
    it('undoing an agent answer does not make its items recent, and neither does redoing it', () => {
      const s = new Session()
      s.add([text('q', 100, 100, 'why?')])
      s.agent([agentText('a1', 400, 100, 'first answer')], 'run1')
      s.add([text('q2', 100, 300, 'and then?')])
      s.agent([agentText('a2', 400, 300, 'second answer')], 'run2')
      expect(recentHumanEdits(s.board).substantive).toEqual([])

      const u = undo(s.board, s.history)!
      const afterUndo = recentHumanEdits(u.board)
      // q2 is unanswered again, so it is the pending question; nothing of the agent's is "recent"
      expect(afterUndo.substantive.map((i) => i.id)).toEqual(['q2'])
      expect(afterUndo.housekeeping).toEqual([])
      const f = focusOf(u.board)
      expect(f.primaryIds).toEqual(['q2'])
      expect(f.recentIds).toEqual(['q2'])
      expect(f.objectIds).not.toContain('a2')

      const r = redo(u.board, u.history)!
      expect(r.board.items.a2!.modifiedRev).toBe(r.board.revision)
      const afterRedo = recentHumanEdits(r.board)
      expect(afterRedo.substantive).toEqual([])
      expect(afterRedo.housekeeping).toEqual([])
      expect(focusOf(r.board).mode).toBe('viewport')
    })
    it('undoing a human delete of agent content restores it without making it recent', () => {
      const s = new Session()
      s.add([text('q', 100, 100, 'why?')])
      s.agent([agentText('a1', 400, 100, 'first answer')])
      s.edit(remove(s.board, ['a1'], M))
      const u = undo(s.board, s.history)!
      expect(u.board.items.a1).toBeDefined()
      expect(recentHumanEdits(u.board)).toEqual({ substantive: [], housekeeping: [] })
    })
  })

  it('is deterministic and does not mutate the board', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 100, 100), box('b', 900, 0, 100, 100), arrow('ab', bound('a'), bound('b'))])
    s.add([text('why', 480, 80, 'why?')])
    const snap = structuredClone(s.board)
    const one = focusOf(s.board, { activeTextId: 'why' }), two = focusOf(s.board, { activeTextId: 'why' })
    expect(one).toEqual(two)
    expect(s.board).toEqual(snap)
  })
})
