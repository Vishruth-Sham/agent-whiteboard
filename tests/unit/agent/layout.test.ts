import { describe, expect, it } from 'vitest'
import type { Proposal } from '../../../shared/contracts.ts'
import { checkProposal } from '../../../shared/contracts.ts'
import { GAP, compose, findPlacement, isFree, layoutProposal, type Laid } from '../../../src/agent/layout.ts'
import { applyEdit, create, type ItemDraft } from '../../../src/board/commands.ts'
import { arrowLabelBox, arrowPoints, boundsOf, contains, intersects, itemTouchesRect, pad, segmentHitsRect } from '../../../src/board/geometry.ts'
import { AGENT, parseBoard, type ArrowItem, type Board, type Id, type Item, type Rect, type TextItem } from '../../../src/board/types.ts'
import { M, Session, arrow, bound, box, circle, ellipse, filled, ink, line, onArrow, pt, rng, text } from '../helpers.ts'

const VIEW: Rect = { x: -640, y: -360, w: 1280, h: 720 }
const blk = (key: string, row: number, col: number, content: string, visual: 'text' | 'math' | 'box' | 'ellipse' = 'text', role = 'step') => ({ key, role, visual, content, row, col })
const prop = (anchorId: Id, blocks: unknown[], links: unknown[] = [], side: Proposal['side'] = 'right', intent = 'explain') => ({ protocol: 1, intent, anchorId, side, blocks, links }) as Proposal
const link = (from: string, to: string, label = '', style = 'arrow') => ({ from, to, label, style })

/** The brief §11.3 example. */
const EXAMPLE = (anchor: Id) => prop(anchor, [
  blk('b1', 0, 0, 'The first score gives three times the weight of the second.', 'text', 'answer'),
  blk('b2', 1, 0, 'Two unmasked keys. These are the scores after scaling.', 'text', 'assumption'),
  blk('b3', 2, 0, 'e^{\\ln 3}=3,\\quad e^0=1', 'math'),
  blk('b4', 3, 0, 'w=(3/4,1/4)=(0.75,0.25)', 'math'),
], [link('new:b4', `item:${anchor}`, 'weights used here', 'leader')])
/** Two columns, shapes, labelled internal links, one of which skips a row. */
const COMPARE = (anchor: Id) => prop(anchor, [
  blk('l0', 0, 0, 'With scaling', 'box', 'label'),
  blk('r0', 0, 1, 'Without scaling', 'ellipse', 'label'),
  blk('l1', 1, 0, 'Scores stay near unit variance, so softmax keeps useful gradients.'),
  blk('r1', 1, 1, 'Scores grow with the dimension and softmax saturates.'),
  blk('l2', 2, 0, '\\mathrm{Var}(q\\cdot k / \\sqrt{d}) = 1', 'math'),
  blk('r2', 2, 1, '\\mathrm{Var}(q\\cdot k) = d', 'math'),
], [link('new:l0', 'new:l1', 'so'), link('new:r0', 'new:r1', 'so'), link('new:l0', 'new:l2', 'which gives this variance'), link('new:l2', 'new:r2', 'compare', 'dashed'), link('new:l0', 'new:r2', 'vs')], 'auto', 'compare')

type Placed = { laid: Laid; after: Board; gen: Item[] }
function place(board: Board, p: Proposal, opts: { viewport?: Rect; reserved?: Rect[] } = {}): Placed {
  const laid = layoutProposal(p, { board, anchorId: p.anchorId, side: p.side, viewport: opts.viewport ?? VIEW, measurer: M, ...(opts.reserved ? { reserved: opts.reserved } : {}) })
  const res = applyEdit(board, create(laid.items), { actorId: AGENT, label: 'answer', runId: 'run1', providerLabel: 'Demo' })
  if (!res) throw new Error('nothing to place')
  return { laid, after: res.board, gen: laid.items.map((d) => res.board.items[d.id]!) }
}
const blockKey = (it: Item) => it.groupId ?? it.id
const finiteRect = (r: Rect) => [r.x, r.y, r.w, r.h].every(Number.isFinite)

/** The layout contract, checked on real post-commit geometry. `tag` goes into every message (seeds). */
function audit(before: Board, snapshot: Board, p: Proposal, placed: Placed, tag = ''): void {
  const { laid, after, gen } = placed
  // 1. layout is pure with respect to the board, and committing only appends
  expect(before, `${tag} layout mutated the board`).toEqual(snapshot)
  for (const id of before.order) expect(after.items[id] === before.items[id], `${tag} existing item ${id} changed`).toBe(true)
  expect(after.order.slice(0, before.order.length), `${tag} order`).toEqual(before.order)
  expect(parseBoard(JSON.parse(JSON.stringify(after))).ok, `${tag} result board invalid`).toBe(true)
  // 2. finite geometry everywhere
  const rects = new Map<Id, Rect>(gen.map((g) => [g.id, boundsOf(g, after, M)]))
  for (const [id, r] of rects) {
    expect(finiteRect(r), `${tag} non-finite rect for ${id}: ${JSON.stringify(r)}`).toBe(true)
    expect(r.w >= 0 && r.h >= 0, `${tag} negative size ${id}`).toBe(true)
  }
  expect(finiteRect(laid.bounds), `${tag} bounds`).toBe(true)
  expect(Number.isFinite(laid.placement.origin.x) && Number.isFinite(laid.placement.origin.y), `${tag} origin`).toBe(true)
  const solids = gen.filter((g) => g.kind !== 'arrow')
  const arrows = gen.filter((g): g is ArrowItem => g.kind === 'arrow')
  // 3. no generated block touches any existing mark
  for (const g of solids)
    for (const id of before.order) expect(itemTouchesRect(before.items[id]!, rects.get(g.id)!, before, M), `${tag} generated ${g.kind} ${g.id} ${JSON.stringify(rects.get(g.id))} overlaps existing ${id}`).toBe(false)
  // 4. no generated block overlaps another generated block
  for (let i = 0; i < solids.length; i++)
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i]!, b = solids[j]!
      if (blockKey(a) === blockKey(b)) continue
      expect(intersects(rects.get(a.id)!, rects.get(b.id)!), `${tag} blocks overlap: ${JSON.stringify(rects.get(a.id))} / ${JSON.stringify(rects.get(b.id))}`).toBe(false)
    }
  // 5. connectors and their labels
  const genIds = new Set(gen.map((g) => g.id))
  const texts = after.order.map((id) => after.items[id]!).filter((it): it is TextItem => it.kind === 'text')
  for (const a of arrows) {
    const pts = arrowPoints(a, after, M)
    for (const q of pts) expect(Number.isFinite(q.x) && Number.isFinite(q.y), `${tag} arrow point`).toBe(true)
    const ends = [a.from, a.to].flatMap((e) => (e.type === 'point' ? [] : [e.itemId]))
    const internal = ends.length === 2 && ends.every((e) => genIds.has(e))
    const own = new Set<Id>()
    for (const e of ends) {
      own.add(e)
      const target = after.items[e]
      if (target?.groupId) for (const t of texts) if (t.groupId === target.groupId) own.add(t.id)
    }
    const lb = arrowLabelBox(a, pts, M)
    for (const t of texts) {
      const tr = boundsOf(t, after, M)
      if (lb) expect(intersects(lb, tr) && !(own.has(t.id) && !internal), `${tag} label "${a.label}" ${JSON.stringify(lb)} covers text ${t.id} ${JSON.stringify(tr)}`).toBe(false)
      if (own.has(t.id)) continue
      const shrunk = pad(tr, -2)
      for (let i = 1; i < pts.length; i++) expect(segmentHitsRect(pts[i - 1]!, pts[i]!, shrunk), `${tag} connector runs through text ${t.id}`).toBe(false)
    }
    if (internal) {
      // local arrows and labels are part of the composition: they must stay clear of existing marks too
      const ab = boundsOf(a, after, M)
      for (const id of before.order) {
        if (lb) expect(itemTouchesRect(before.items[id]!, lb, before, M), `${tag} internal label "${a.label}" overlaps existing ${id}`).toBe(false)
        if (before.items[id]!.kind === 'text') expect(intersects(ab, boundsOf(before.items[id]!, before, M)), `${tag} internal arrow overlaps existing text ${id}`).toBe(false)
      }
      for (const g of solids) if (lb && !own.has(g.id) && blockKey(g) !== blockKey(after.items[ends[0]!]!) && blockKey(g) !== blockKey(after.items[ends[1]!]!)) expect(intersects(lb, rects.get(g.id)!), `${tag} internal label over another block`).toBe(false)
    }
  }
  // 6. bookkeeping
  expect(genIds.has(laid.firstId), `${tag} firstId`).toBe(true)
  expect(laid.omittedLinks + arrows.length, `${tag} every link is drawn or counted as omitted`).toBe(p.links.length)
  for (const g of gen) {
    expect(g.createdBy).toBe('agent')
    expect(g.attribution.origin.providerLabel).toBe('Demo')
  }
}
const geometry = (pl: Placed) => pl.gen.map((g) => ({ kind: g.kind, bounds: boundsOf(g, pl.after, M), source: g.kind === 'text' ? g.source : g.kind === 'arrow' ? (g.label ?? '') : '', pts: g.kind === 'arrow' ? arrowPoints(g, pl.after, M) : null }))

describe('compose', () => {
  it('a text or math block makes exactly one text item; the union starts at the origin', () => {
    const c = compose(prop('x', [blk('a', 0, 0, 'Short answer.', 'text', 'answer'), blk('b', 1, 0, 'x^2', 'math')]), M)
    expect(c.items).toHaveLength(2)
    expect(c.items.map((i) => i.kind)).toEqual(['text', 'text'])
    expect(c.items.map((i) => (i as { format: string }).format)).toEqual(['rich', 'math'])
    expect(c.blocks.get('a')!.rect).toMatchObject({ x: 0, y: 0 })
    expect(c.blocks.get('a')!.bindId).toBe(c.blocks.get('a')!.textId)
    expect(c.blocks.get('b')!.rect.y).toBeGreaterThanOrEqual(c.blocks.get('a')!.rect.h)
    expect(c.size.w).toBeCloseTo(Math.max(c.blocks.get('a')!.rect.w, c.blocks.get('b')!.rect.w), 6)
    expect(c.size.h).toBeCloseTo(c.blocks.get('b')!.rect.y + c.blocks.get('b')!.rect.h, 6)
    expect(c.stacked).toBe(false)
  })
  it('a single short answer occupies only the space it needs', () => {
    const c = compose(prop('x', [blk('a', 0, 0, 'Yes.', 'text', 'answer')]), M)
    expect(c.size).toEqual(M.text({ source: 'Yes.', format: 'rich', fontSize: 22, width: 330, role: 'answer', style: { ink: '#234D86', strokeWidth: 1.8 } }))
    expect(c.size.w).toBeLessThan(60)
  })
  it('compacts empty rows and columns while preserving order', () => {
    const sparse = compose(prop('x', [blk('a', 2, 1, 'first'), blk('b', 7, 1, 'second'), blk('c', 11, 1, 'third')]), M)
    const dense = compose(prop('x', [blk('a', 0, 0, 'first'), blk('b', 1, 0, 'second'), blk('c', 2, 0, 'third')]), M)
    expect([...sparse.blocks.values()].map((b) => b.rect)).toEqual([...dense.blocks.values()].map((b) => b.rect))
    expect(sparse.size).toEqual(dense.size)
    const ys = ['a', 'b', 'c'].map((k) => sparse.blocks.get(k)!.rect.y)
    expect(ys[0]).toBe(0)
    expect(ys[1]!).toBeGreaterThan(ys[0]!)
    expect(ys[2]!).toBeGreaterThan(ys[1]!)
  })
  it('a long formula gets its own measured width instead of being wrapped or clipped', () => {
    const tex = 'a_{1}+'.repeat(40) + 'z' // 241 chars
    const c = compose(prop('x', [blk('t', 0, 0, 'A sentence that is long enough to wrap at the body width, which is around three hundred and thirty units wide.'), blk('f', 1, 0, tex, 'math')]), M)
    const f = c.items.find((i) => i.kind === 'text' && i.source === tex) as Extract<ItemDraft, { kind: 'text' }>
    const natural = M.text({ ...f, width: 2400 })
    expect(natural.w).toBeGreaterThan(1500)
    expect(c.blocks.get('f')!.rect.w).toBe(natural.w)
    expect(f.width).toBeGreaterThanOrEqual(natural.w)
    expect(c.blocks.get('f')!.rect.h).toBe(natural.h) // one line: not wrapped
    expect(c.size.w).toBeGreaterThanOrEqual(natural.w)
    // body text still wraps at the body width
    expect(c.blocks.get('t')!.rect.w).toBeLessThanOrEqual(330)
    expect(c.blocks.get('t')!.rect.h).toBeGreaterThan(40)
  })
  it('a wide formula widens its column rather than overlapping the next one', () => {
    const tex = 'x+'.repeat(60) + 'y'
    const c = compose(prop('x', [blk('f', 0, 0, tex, 'math'), blk('r', 0, 1, 'right column')]), M)
    const f = c.blocks.get('f')!.rect, r = c.blocks.get('r')!.rect
    expect(r.x).toBeGreaterThanOrEqual(f.x + f.w + 40)
  })
  it('box and ellipse blocks make a shape plus a centred text in the same group', () => {
    const c = compose(prop('x', [blk('b', 0, 0, 'Query', 'box'), blk('e', 1, 0, 'A longer label inside an ellipse', 'ellipse')], [link('new:b', 'new:e', 'feeds')]), M)
    expect(c.items.map((i) => i.kind)).toEqual(['rect', 'text', 'ellipse', 'text', 'arrow'])
    const board = new Session()
    board.add(c.items)
    for (const key of ['b', 'e']) {
      const { bindId, textId, rect } = c.blocks.get(key)!
      const shape = board.board.items[bindId]!, label = board.board.items[textId]! as TextItem
      expect(shape.kind).toBe(key === 'b' ? 'rect' : 'ellipse')
      expect(label.kind).toBe('text')
      expect(shape.groupId).toBeDefined()
      expect(label.groupId).toBe(shape.groupId)
      const sb = boundsOf(shape, board.board, M), tb = boundsOf(label, board.board, M)
      expect(sb).toEqual(rect)
      expect(contains(sb, tb)).toBe(true)
      expect(tb.x + tb.w / 2).toBeCloseTo(sb.x + sb.w / 2, 6)
      expect(tb.y + tb.h / 2).toBeCloseTo(sb.y + sb.h / 2, 6)
      expect(label.align).toBe('center')
      if (key === 'e') {
        // adequate padding: every corner of the text is inside the ellipse
        const cx = sb.x + sb.w / 2, cy = sb.y + sb.h / 2
        for (const [x, y] of [[tb.x, tb.y], [tb.x + tb.w, tb.y], [tb.x, tb.y + tb.h], [tb.x + tb.w, tb.y + tb.h]] as const)
          expect(((x - cx) / (sb.w / 2)) ** 2 + ((y - cy) / (sb.h / 2)) ** 2).toBeLessThan(1)
      } else expect(Math.min(tb.x - sb.x, tb.y - sb.y)).toBeGreaterThanOrEqual(8)
    }
    // the two blocks have different groups, and the arrow binds shape to shape
    expect(board.board.items[c.blocks.get('b')!.bindId]!.groupId).not.toBe(board.board.items[c.blocks.get('e')!.bindId]!.groupId)
    const a = c.items[4] as Extract<ItemDraft, { kind: 'arrow' }>
    expect(a.from).toEqual(bound(c.blocks.get('b')!.bindId))
    expect(a.to).toEqual(bound(c.blocks.get('e')!.bindId))
    expect(a.label).toBe('feeds')
    expect(a.groupId).toBeUndefined()
  })
  it('link styles map to arrow styling; an empty label stays absent', () => {
    const c = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B'), blk('c', 2, 0, 'C')], [link('new:a', 'new:b', '', 'dashed'), link('new:b', 'new:c', '', 'leader')]), M)
    const [d, l] = c.items.filter((i) => i.kind === 'arrow') as Array<Extract<ItemDraft, { kind: 'arrow' }>>
    expect(d!.dash).toBe(true)
    expect('label' in d!).toBe(false)
    expect(l!.dash).toBeUndefined()
    expect(l!.style.strokeWidth).toBeLessThan(d!.style.strokeWidth)
    expect(c.internal.map((x) => x.id)).toEqual([d!.id, l!.id])
    expect(c.external).toEqual([])
  })
  it('gutters grow to hold a labelled connector between rows and between columns', () => {
    const plain = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B')]), M)
    const linked = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B')], [link('new:a', 'new:b', 'because')]), M)
    const gap = (c: typeof plain) => c.blocks.get('b')!.rect.y - (c.blocks.get('a')!.rect.y + c.blocks.get('a')!.rect.h)
    expect(gap(linked)).toBeGreaterThanOrEqual(M.label('because').h + 30)
    expect(gap(linked)).toBeGreaterThan(gap(plain))
    const cols = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 0, 1, 'B')], [link('new:a', 'new:b', 'a fairly long connector label')]), M)
    const hgap = cols.blocks.get('b')!.rect.x - (cols.blocks.get('a')!.rect.x + cols.blocks.get('a')!.rect.w)
    expect(hgap).toBeGreaterThanOrEqual(M.label('a fairly long connector label').w + 30)
  })
  it('the union includes local arrows and their labels', () => {
    const label = 'a label much wider than the two tiny blocks it joins'
    const c = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B')], [link('new:a', 'new:b', label)]), M)
    const s = new Session()
    s.add(c.items)
    const all = s.board.order.map((id) => boundsOf(s.board.items[id]!, s.board, M))
    const whole = { x: 0, y: 0, w: c.size.w, h: c.size.h }
    for (const r of all) expect(contains(pad(whole, 1e-6), r)).toBe(true)
    expect(c.size.w).toBeGreaterThanOrEqual(M.label(label).w)
    expect(Math.min(...all.map((r) => r.x))).toBeCloseTo(0, 6)
    expect(Math.min(...all.map((r) => r.y))).toBeCloseTo(0, 6)
    // block rects moved with their items
    const a = s.board.items[c.blocks.get('a')!.textId]!
    expect(boundsOf(a, s.board, M)).toEqual(c.blocks.get('a')!.rect)
  })
  it('an internal link that skips a row goes round the block in between, label included', () => {
    const c = compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B is the block in the middle'), blk('c', 2, 0, 'C')], [link('new:a', 'new:c', 'skips over B')]), M)
    const s = new Session()
    s.add(c.items)
    const ar = s.board.items[c.internal[0]!.id] as ArrowItem
    const pts = arrowPoints(ar, s.board, M)
    const mid = c.blocks.get('b')!.rect
    for (let i = 1; i < pts.length; i++) expect(segmentHitsRect(pts[i - 1]!, pts[i]!, pad(mid, -1))).toBe(false)
    const lb = arrowLabelBox(ar, pts, M)!
    for (const k of ['a', 'b', 'c']) expect(intersects(lb, c.blocks.get(k)!.rect), `label over ${k}`).toBe(false)
    expect(ar.from).toEqual(bound(c.blocks.get('a')!.bindId))
    expect(ar.to).toEqual(bound(c.blocks.get('c')!.bindId))
  })
  it('two columns stack in stable row-major order when asked', () => {
    const p = COMPARE('x')
    const wide = compose(p, M), tall = compose(p, M, { stack: true })
    expect(wide.stacked).toBe(false)
    expect(tall.stacked).toBe(true)
    expect(new Set([...wide.blocks.values()].map((b) => Math.round(b.rect.x))).size).toBe(2)
    const order = [...tall.blocks.entries()].sort((a, b) => a[1].rect.y - b[1].rect.y).map(([k]) => k)
    expect(order).toEqual(['l0', 'r0', 'l1', 'r1', 'l2', 'r2'])
    const rects = [...tall.blocks.values()].map((b) => b.rect)
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(intersects(rects[i]!, rects[j]!)).toBe(false)
    expect(tall.size.h).toBeGreaterThan(wide.size.h)
    // a single column has nothing to stack
    expect(compose(prop('x', [blk('a', 0, 0, 'A'), blk('b', 1, 0, 'B')]), M, { stack: true }).stacked).toBe(false)
  })
  it('caps a two-column body near 720 units for ordinary prose', () => {
    const para = 'word '.repeat(60).trim()
    const c = compose(prop('x', [blk('a', 0, 0, para), blk('b', 0, 1, para)]), M)
    expect(c.size.w).toBeLessThanOrEqual(720)
    expect(c.blocks.get('a')!.rect.w).toBeLessThanOrEqual(300)
  })
  it('is deterministic apart from ids', () => {
    const shape = (c: ReturnType<typeof compose>) => ({ size: c.size, rects: [...c.blocks.entries()].map(([k, v]) => [k, v.rect]), kinds: c.items.map((i) => i.kind) })
    expect(shape(compose(COMPARE('x'), M))).toEqual(shape(compose(COMPARE('x'), M)))
    const a = compose(COMPARE('x'), M), b = compose(COMPARE('x'), M)
    expect(a.items.map((i) => i.id)).not.toEqual(b.items.map((i) => i.id))
  })
})

describe('isFree', () => {
  const s = new Session()
  s.add([text('t', 0, 0, 'hello world'), box('frame', 1000, 0, 800, 800), box('solid', 3000, 0, 200, 200, filled), ellipse('ring', 5000, 0, 800, 800), ink('stroke', line(0, 1000, 500, 1500)), arrow('long', pt(0, 3000), pt(2000, 5000), { label: 'far' })])
  it('text and filled shapes are occupied, with clearance', () => {
    expect(isFree({ x: 20, y: 5, w: 30, h: 10 }, s.board, M)).toBe(false)
    expect(isFree({ x: 120, y: 0, w: 30, h: 10 }, s.board, M)).toBe(false) // 10 units from the text: inside the clearance
    expect(isFree({ x: 130, y: 0, w: 30, h: 10 }, s.board, M)).toBe(true)
    expect(isFree({ x: 3050, y: 50, w: 20, h: 20 }, s.board, M)).toBe(false)
    expect(isFree({ x: 3250, y: 50, w: 20, h: 20 }, s.board, M)).toBe(true)
  })
  it('a hollow outline blocks its stroke but not its empty interior', () => {
    expect(isFree({ x: 1300, y: 300, w: 200, h: 200 }, s.board, M)).toBe(true)
    expect(isFree({ x: 990, y: 300, w: 200, h: 200 }, s.board, M)).toBe(false)
    expect(isFree({ x: 1700, y: 700, w: 200, h: 200 }, s.board, M)).toBe(false)
    expect(isFree({ x: 5300, y: 300, w: 200, h: 200 }, s.board, M)).toBe(true)
    expect(isFree({ x: 4990, y: 350, w: 100, h: 100 }, s.board, M)).toBe(false)
    expect(isFree({ x: 5010, y: 10, w: 40, h: 40 }, s.board, M)).toBe(true) // outside the ellipse, inside its bounding box
  })
  it('long lines are checked by segment, and arrow labels are occupied', () => {
    expect(isFree({ x: 300, y: 1000, w: 100, h: 100 }, s.board, M)).toBe(true) // inside the stroke's bounding box, off the stroke
    expect(isFree({ x: 200, y: 1200, w: 100, h: 100 }, s.board, M)).toBe(false)
    expect(isFree({ x: 1500, y: 3100, w: 100, h: 100 }, s.board, M)).toBe(true)
    expect(isFree({ x: 1000, y: 4000, w: 20, h: 20 }, s.board, M)).toBe(false) // the label at the midpoint
    expect(isFree({ x: 400, y: 3420, w: 50, h: 50 }, s.board, M)).toBe(false) // on the line
  })
  it('reserved rects are occupied', () => {
    const r = { x: 8000, y: 8000, w: 100, h: 100 }
    expect(isFree(r, s.board, M)).toBe(true)
    expect(isFree(r, s.board, M, [{ x: 8050, y: 8050, w: 300, h: 40 }])).toBe(false)
    expect(isFree(r, s.board, M, [{ x: 8200, y: 8050, w: 300, h: 40 }])).toBe(true)
  })
})

describe('findPlacement', () => {
  const size = { w: 200, h: 120 }
  const s = new Session()
  s.add([box('anchor', 0, 0, 100, 60, filled)])
  const at = (side: Proposal['side'], board = s.board, viewport = { x: -2000, y: -2000, w: 4000, h: 4000 }, reserved?: Rect[]) =>
    findPlacement(size, { board, anchorId: 'anchor', side, viewport, measurer: M, ...(reserved ? { reserved } : {}) })
  it('uses the requested side at one gap from the anchor when it is free', () => {
    expect(GAP).toBe(48)
    expect(at('right')).toMatchObject({ origin: { x: 148, y: 0 }, side: 'right', fallback: false })
    expect(at('below')).toMatchObject({ origin: { x: 0, y: 108 }, side: 'below', fallback: false })
    expect(at('left')).toMatchObject({ origin: { x: -248, y: 0 }, side: 'left', fallback: false })
    expect(at('above')).toMatchObject({ origin: { x: 0, y: -168 }, side: 'above', fallback: false })
    expect(at('auto').fallback).toBe(false)
  })
  it('the same inputs give the same placement (stable tie-break)', () => {
    for (const side of ['right', 'below', 'left', 'above', 'auto'] as const) expect(at(side)).toEqual(at(side))
  })
  it('steps past an occupied right edge in 48-unit steps or switches side, never overlapping', () => {
    const t = new Session()
    t.add([box('anchor', 0, 0, 100, 60, filled), box('wall', 140, -400, 60, 900, filled)])
    const p = at('right', t.board)
    expect(p.fallback).toBe(false)
    const r = { ...p.origin, ...size }
    expect(isFree(r, t.board, M)).toBe(true)
    if (p.side === 'right') {
      expect(p.origin.x).toBeGreaterThanOrEqual(200 + 14)
      expect((p.origin.x - 100 - GAP) % 48).toBe(0)
    }
  })
  it('prefers a visible side to the requested one when the requested side is off screen', () => {
    const p = at('right', s.board, { x: -1100, y: -300, w: 1210, h: 720 })
    expect(p.side).not.toBe('right')
    expect(p.fallback).toBe(false)
    const r = { ...p.origin, ...size }
    expect(contains({ x: -1100, y: -300, w: 1210, h: 720 }, r)).toBe(true)
  })
  it('avoids a reserved rect such as an open text editor', () => {
    const typing = { x: 150, y: -10, w: 300, h: 60 }
    const p = at('right', s.board, undefined, [typing])
    expect(intersects(pad({ ...p.origin, ...size }, 14), typing)).toBe(false)
    expect(p.origin).not.toEqual({ x: 148, y: 0 })
  })
  it('a missing anchor falls back to the middle of the viewport', () => {
    const p = findPlacement(size, { board: s.board, anchorId: 'ghost', side: 'right', viewport: { x: 5000, y: 5000, w: 1000, h: 800 }, measurer: M })
    expect(p.origin).toEqual({ x: 5548, y: 5400 })
  })
  it('a dense board falls back beyond the outer edge with fallback: true', () => {
    const t = new Session()
    const cells: ItemDraft[] = []
    for (let i = -12; i <= 12; i++) for (let j = -12; j <= 12; j++) cells.push(i === 0 && j === 0 ? box('anchor', 0, 0, 100, 100, filled) : box(`c${i + 12}x${j + 12}`, i * 120, j * 120, 100, 100, filled))
    t.add(cells)
    const p = at('right', t.board)
    expect(p.fallback).toBe(true)
    const r = { ...p.origin, ...size }
    expect(isFree(r, t.board, M)).toBe(true)
    const content = { x: -1440, y: -1440, w: 2980, h: 2980 }
    expect(intersects(r, content)).toBe(false)
    expect(p.origin.x >= content.x + content.w + GAP || p.origin.y >= content.y + content.h + GAP).toBe(true)
    // nearer of the two outer edges: the anchor is centred, so right wins the tie and stays level with the anchor
    expect(p).toMatchObject({ side: 'right', origin: { y: 0 } })
    expect(at('right', t.board)).toEqual(p)
  })
})

describe('layoutProposal', () => {
  const scenarios: Array<[string, () => { s: Session; viewport: Rect }]> = [
    ['an empty board (anchor only)', () => {
      const s = new Session()
      s.add([text('q', 0, 0, 'softmax([ln 3, 0]) = ?')])
      return { s, viewport: VIEW }
    }],
    ['beside an occupied right edge', () => {
      const s = new Session()
      s.add([text('q', 0, 0, 'softmax([ln 3, 0]) = ?'), box('wall', 260, -500, 400, 1200, filled), text('note', 280, 0, 'do not cover me'), ink('doodle', circle(120, 200, 50))])
      return { s, viewport: VIEW }
    }],
    ['between dense clusters', () => {
      const s = new Session()
      const items: ItemDraft[] = [text('q', 0, 0, 'softmax([ln 3, 0]) = ?')]
      for (let i = 0; i < 6; i++) for (let j = 0; j < 8; j++) {
        items.push(text(`L${i}_${j}`, -900 + i * 110, -400 + j * 90, `left ${i}${j}`))
        items.push(i % 2 ? box(`R${i}_${j}`, 520 + i * 110, -400 + j * 90, 90, 60, filled) : text(`R${i}_${j}`, 520 + i * 110, -400 + j * 90, `right ${i}${j}`))
      }
      for (let i = 0; i < 12; i++) items.push(text(`T${i}`, -200 + i * 60, -260, 'top row'), box(`B${i}`, -200 + i * 60, 420, 50, 40))
      items.push(box('frame', -1000, -500, 2300, 1100)) // a hollow frame around everything
      s.add(items)
      return { s, viewport: { x: -1000, y: -500, w: 2300, h: 1100 } }
    }],
    ['negative coordinates', () => {
      const s = new Session()
      s.add([text('q', -8000, -6000, 'softmax([ln 3, 0]) = ?'), box('r', -7700, -6200, 300, 500, filled), arrow('ar', bound('q'), bound('r'), { label: 'feeds' }), text('n', -8000, -5900, 'another note below')])
      return { s, viewport: { x: -8500, y: -6400, w: 1280, h: 720 } }
    }],
  ]
  for (const [name, make] of scenarios)
    for (const [pname, build] of [['the brief example', EXAMPLE], ['a two-column comparison', COMPARE]] as const)
      it(`places ${pname} on ${name} without touching existing work`, () => {
        const { s, viewport } = make()
        const p = build('q')
        expect(checkProposal(p, new Set(s.board.order)).ok).toBe(true)
        const snapshot = structuredClone(s.board)
        const placed = place(s.board, p, { viewport })
        audit(s.board, snapshot, p, placed, `[${name} / ${pname}]`)
        expect(placed.gen.filter((g) => g.kind === 'text')).toHaveLength(p.blocks.length)
        // deterministic: same inputs, same geometry (ids differ)
        const again = place(s.board, p, { viewport })
        expect(again.laid.placement).toEqual(placed.laid.placement)
        expect(again.laid.bounds).toEqual(placed.laid.bounds)
        expect(geometry(again)).toEqual(geometry(placed))
        expect(again.gen.map((g) => g.id)).not.toEqual(placed.gen.map((g) => g.id))
      })

  it('the same proposal keeps its internal arrangement wherever it lands', () => {
    const rel = scenarios.map(([, make]) => {
      const { s, viewport } = make()
      const pl = place(s.board, EXAMPLE('q'), { viewport })
      const o = pl.laid.placement.origin
      return pl.gen.filter((g) => g.kind === 'text').map((g) => { const b = boundsOf(g, pl.after, M); return [+(b.x - o.x).toFixed(6), +(b.y - o.y).toFixed(6), b.w, b.h] })
    })
    for (const r of rel.slice(1)) expect(r).toEqual(rel[0])
  })
  it('on an empty area the answer sits one gap to the requested side of the anchor', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'softmax([ln 3, 0]) = ?')])
    const qb = boundsOf(s.board.items.q!, s.board, M)
    const pl = place(s.board, prop('q', [blk('a', 0, 0, 'Because.', 'text', 'answer')]))
    expect(pl.laid.placement).toMatchObject({ side: 'right', fallback: false, origin: { x: qb.x + qb.w + GAP, y: 0 } })
    expect(pl.laid.firstId).toBe(pl.gen[0]!.id)
    expect(boundsOf(pl.gen[0]!, pl.after, M)).toEqual(pl.laid.bounds)
  })
  it('every block records the anchor in relatesTo, plus explicitly linked existing items', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'softmax([ln 3, 0]) = ?'), text('k', 0, 300, 'key vector')])
    const p = prop('q', [blk('a', 0, 0, 'First.', 'text', 'answer'), blk('b', 1, 0, 'Boxed', 'box')], [link('new:b', 'item:k', '', 'leader')])
    const pl = place(s.board, p)
    const texts = pl.gen.filter((g) => g.kind === 'text') as TextItem[]
    expect(texts.find((t) => t.source === 'First.')!.relatesTo).toEqual(['q'])
    const boxed = pl.gen.filter((g) => g.groupId)
    expect(boxed).toHaveLength(2)
    for (const g of boxed) expect(g.relatesTo).toEqual(['q', 'k'])
    for (const g of pl.gen.filter((x) => x.kind === 'arrow')) expect(g.relatesTo).toBeUndefined()
  })
  it('an external leader binds the new block to the existing item at both ends', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'softmax([ln 3, 0]) = ?')])
    const out = place(s.board, prop('q', [blk('a', 0, 0, 'Boxed answer', 'box')], [link('new:a', 'item:q', 'about this')]))
    const a = out.gen.find((g) => g.kind === 'arrow') as ArrowItem
    const shape = out.gen.find((g) => g.kind === 'rect')!
    expect(a.from).toEqual(bound(shape.id)) // arrows attach to the shape, not its label
    expect(a.to).toEqual(bound('q'))
    expect(a.label).toBe('about this')
    expect(out.laid.omittedLinks).toBe(0)
    const back = place(s.board, prop('q', [blk('a', 0, 0, 'Plain answer')], [link('item:q', 'new:a', '', 'dashed')]))
    const b = back.gen.find((g) => g.kind === 'arrow') as ArrowItem
    expect(b.from).toEqual(bound('q'))
    expect(b.to).toEqual(bound(back.gen[0]!.id))
    expect(b.dash).toBe(true)
  })
  it('a link to an existing arrow rides on it with t in [0.1, 0.9]', () => {
    for (const [ax, ay] of [[0, 0], [-3000, 2000]] as const) {
      const s = new Session()
      s.add([box('n1', ax, ay, 100, 60), box('n2', ax + 600, ay, 100, 60), arrow('edge', bound('n1'), bound('n2'))])
      const snapshot = structuredClone(s.board)
      for (const side of ['below', 'above', 'right', 'left'] as const) {
        const p = prop('n1', [blk('a', 0, 0, 'This edge scales the scores.')], [link('new:a', 'item:edge', '', 'leader')], side)
        const pl = place(s.board, p, { viewport: { x: ax - 800, y: ay - 600, w: 2000, h: 1300 } })
        audit(s.board, snapshot, p, pl, `[onArrow ${side}]`)
        const a = pl.gen.find((g) => g.kind === 'arrow') as ArrowItem
        expect(a, side).toBeDefined()
        expect(a.from).toEqual(bound(pl.gen[0]!.id))
        expect(a.to.type).toBe('onArrow')
        if (a.to.type !== 'onArrow') continue
        expect(a.to.itemId).toBe('edge')
        expect(a.to.t).toBeGreaterThanOrEqual(0.1)
        expect(a.to.t).toBeLessThanOrEqual(0.9)
        // the leader really ends on the edge
        const end = arrowPoints(a, pl.after, M).at(-1)!
        expect(end.y).toBeCloseTo(ay + 30, 6)
        expect(end.x).toBeGreaterThan(ax + 100)
        expect(end.x).toBeLessThan(ax + 600)
      }
    }
  })
  it('a link to an arrow that already rides on another arrow pins a point instead of chaining', () => {
    const s = new Session()
    s.add([box('n1', 0, 0, 100, 60), box('n2', 600, 0, 100, 60), arrow('edge', bound('n1'), bound('n2')), text('why', 300, 300, 'why?'), arrow('rider', bound('why'), onArrow('edge', 0.5))])
    const p = prop('why', [blk('a', 0, 0, 'About that pointer.')], [link('new:a', 'item:rider', '', 'leader')], 'right')
    const pl = place(s.board, p)
    const a = pl.gen.find((g) => g.kind === 'arrow') as ArrowItem | undefined
    if (a) expect(a.to.type).toBe('point')
    else expect(pl.laid.omittedLinks).toBe(1)
    expect((pl.gen[0] as TextItem).relatesTo).toEqual(['why', 'rider'])
  })
  it('a leader that would have to cross text is omitted, and relatesTo still records the target', () => {
    const s = new Session()
    const bar = 'x'.repeat(36), post = Array.from({ length: 8 }, () => 'x').join('\n')
    // the target sits inside a closed ring of text
    s.add([box('tgt', 80, 20, 40, 20, filled), text('top', -100, -60, bar), text('bottom', -100, 130, bar), text('left', -100, -60, post), text('right', 250, -60, post), text('anchor', 900, 0, 'what about that box?')])
    const ring = ['top', 'bottom', 'left', 'right'].map((id) => boundsOf(s.board.items[id]!, s.board, M))
    expect(ring[0]!.w).toBe(360)
    expect(ring[2]!.h).toBeGreaterThan(210)
    const snapshot = structuredClone(s.board)
    const p = prop('anchor', [blk('a', 0, 0, 'It is the pivot.', 'text', 'answer')], [link('new:a', 'item:tgt', 'this one', 'leader')])
    const pl = place(s.board, p, { viewport: { x: -300, y: -400, w: 1800, h: 900 } })
    audit(s.board, snapshot, p, pl, '[ring]')
    expect(pl.laid.omittedLinks).toBe(1)
    expect(pl.gen.filter((g) => g.kind === 'arrow')).toEqual([])
    expect(pl.gen).toHaveLength(1)
    expect(pl.gen[0]!.relatesTo).toEqual(['anchor', 'tgt'])
  })
  it('a leader with a clear path is drawn and routed around text in the way', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'softmax'), text('tgt', 0, 400, 'target'), text('blocker', -40, 200, 'this text lies between the two')])
    const snapshot = structuredClone(s.board)
    const p = prop('q', [blk('a', 0, 0, 'See the target.', 'text', 'answer')], [link('new:a', 'item:tgt', '', 'leader')], 'above')
    const pl = place(s.board, p)
    audit(s.board, snapshot, p, pl, '[routed]')
    expect(pl.laid.omittedLinks).toBe(0)
    expect(pl.gen.filter((g) => g.kind === 'arrow')).toHaveLength(1)
  })
  it('two columns stack when the viewport is narrow, and stay side by side when it is wide', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'compare them')])
    const p = COMPARE('q')
    const keyOf = (pl: Placed) => new Map(pl.gen.filter((g): g is TextItem => g.kind === 'text').map((g) => [p.blocks.find((b) => b.content === g.source)!.key, boundsOf(g.groupId ? pl.gen.find((x) => x.groupId === g.groupId && x.kind !== 'text')! : g, pl.after, M)]))
    const wide = keyOf(place(s.board, p, { viewport: { x: -200, y: -200, w: 1600, h: 900 } }))
    expect(wide.get('r1')!.x).toBeGreaterThan(wide.get('l1')!.x + wide.get('l1')!.w)
    expect(Math.abs(wide.get('r1')!.y - wide.get('l1')!.y)).toBeLessThan(1)
    const snapshot = structuredClone(s.board)
    const narrowPl = place(s.board, p, { viewport: { x: -100, y: -100, w: 480, h: 800 } })
    audit(s.board, snapshot, p, narrowPl, '[narrow]')
    const narrow = keyOf(narrowPl)
    const order = [...narrow.entries()].sort((a, b) => a[1].y - b[1].y).map(([k]) => k)
    expect(order).toEqual(['l0', 'r0', 'l1', 'r1', 'l2', 'r2'])
    for (let i = 1; i < order.length; i++) expect(narrow.get(order[i]!)!.y).toBeGreaterThanOrEqual(narrow.get(order[i - 1]!)!.y + narrow.get(order[i - 1]!)!.h)
    // a single column is never restacked
    const single = place(s.board, EXAMPLE('q'), { viewport: { x: -100, y: -100, w: 300, h: 800 } })
    expect(single.gen.filter((g) => g.kind === 'text')).toHaveLength(4)
  })
  it('a long formula keeps its full width once placed', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'derive it'), box('wall', 400, -300, 100, 800, filled)])
    const tex = '\\alpha_{i}+'.repeat(20) + '\\omega'
    const snapshot = structuredClone(s.board)
    const p = prop('q', [blk('f', 0, 0, tex, 'math'), blk('t', 1, 0, 'Each term is one head.')])
    const pl = place(s.board, p)
    audit(s.board, snapshot, p, pl, '[formula]')
    const f = pl.gen.find((g) => g.kind === 'text' && g.source === tex) as TextItem
    expect(f.format).toBe('math')
    const natural = M.text({ ...f, width: 2400 }).w
    expect(natural).toBeGreaterThan(1500)
    expect(boundsOf(f, pl.after, M).w).toBe(natural)
    expect(f.width).toBeGreaterThanOrEqual(natural)
  })
  it('a dense board gets the answer beyond the outer edge (fallback) rather than on top of anything', () => {
    const s = new Session()
    const cells: ItemDraft[] = [text('q', 0, 0, 'why?')]
    for (let i = -14; i <= 14; i++) for (let j = -14; j <= 14; j++) if (i || j) cells.push((i + j) % 2 ? text(`c${i + 14}x${j + 14}`, i * 110, j * 70, 'crowded') : box(`c${i + 14}x${j + 14}`, i * 110, j * 70, 90, 50, filled))
    s.add(cells)
    const snapshot = structuredClone(s.board)
    for (const build of [EXAMPLE, COMPARE]) {
      const p = build('q')
      const pl = place(s.board, p)
      expect(pl.laid.placement.fallback).toBe(true)
      audit(s.board, snapshot, p, pl, '[dense]')
      const content = { x: -1540, y: -980, w: 3170, h: 2010 }
      for (const g of pl.gen.filter((x) => x.kind !== 'arrow')) expect(intersects(boundsOf(g, pl.after, M), content)).toBe(false)
      expect((pl.gen.find((g) => g.kind === 'text') as TextItem).relatesTo).toContain('q')
    }
  })
  it('a hollow frame around the anchor does not push the answer outside it', () => {
    const s = new Session()
    s.add([box('frame', -1500, -1000, 3000, 2000), text('q', 0, 0, 'why?')])
    const snapshot = structuredClone(s.board)
    const p = EXAMPLE('q')
    const pl = place(s.board, p, { viewport: { x: -1500, y: -1000, w: 3000, h: 2000 } })
    audit(s.board, snapshot, p, pl, '[frame]')
    expect(pl.laid.placement.fallback).toBe(false)
    expect(contains({ x: -1500, y: -1000, w: 3000, h: 2000 }, pl.laid.bounds)).toBe(true)
  })
  it('respects a reserved rect (a text box being typed into)', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'why?')])
    const typing = { x: 60, y: -20, w: 400, h: 80 }
    const pl = place(s.board, EXAMPLE('q'), { reserved: [typing] })
    for (const g of pl.gen.filter((x) => x.kind !== 'arrow')) expect(intersects(boundsOf(g, pl.after, M), typing)).toBe(false)
  })

  it('property: random boards never get an overlapping, non-finite or destructive placement', () => {
    const builders = [EXAMPLE, COMPARE, (a: Id) => prop(a, [blk('a', 0, 0, 'Yes.', 'text', 'answer')]), (a: Id) => prop(a, [blk('a', 0, 0, 'One', 'ellipse'), blk('b', 3, 0, 'Two', 'box'), blk('c', 5, 1, 'x^2+y^2=z^2', 'math')], [link('new:a', 'new:b', 'then'), link('new:b', 'new:c', ''), link(`item:${a}`, 'new:a', 'from here', 'dashed')], 'auto')]
    for (let seed = 1; seed <= 160; seed++) {
      const r = rng(seed)
      const tag = `[seed ${seed}]`
      const ox = (r() - 0.5) * 20000, oy = (r() - 0.5) * 20000
      const span = 300 + r() * 2200
      const n = 1 + Math.floor(r() * 45)
      const items: ItemDraft[] = []
      for (let i = 0; i < n; i++) {
        const x = ox + (r() - 0.5) * span, y = oy + (r() - 0.5) * span
        const k = r()
        if (k < 0.3) items.push(text(`i${i}`, x, y, 'note '.repeat(1 + Math.floor(r() * 6)).trim()))
        else if (k < 0.5) items.push(box(`i${i}`, x, y, 20 + r() * 300, 20 + r() * 200, filled))
        else if (k < 0.65) items.push(box(`i${i}`, x, y, 20 + r() * 900, 20 + r() * 900))
        else if (k < 0.75) items.push(ellipse(`i${i}`, x, y, 30 + r() * 300, 30 + r() * 300, r() < 0.5 ? filled : {}))
        else if (k < 0.88) items.push(ink(`i${i}`, r() < 0.5 ? circle(x, y, 10 + r() * 150) : line(x, y, x + (r() - 0.5) * 600, y + (r() - 0.5) * 600)))
        else items.push(arrow(`i${i}`, pt(x, y), pt(x + (r() - 0.5) * 700, y + (r() - 0.5) * 700), r() < 0.5 ? { label: 'edge' } : {}))
      }
      const s = new Session()
      s.add(items)
      const anchor = `i${Math.floor(r() * n)}`
      const ab = boundsOf(s.board.items[anchor]!, s.board, M)
      const vw = 400 + r() * 1400, vh = 400 + r() * 700
      const viewport = { x: ab.x - r() * vw, y: ab.y - r() * vh, w: vw, h: vh }
      const p = builders[Math.floor(r() * builders.length)]!(anchor)
      p.side = (['right', 'below', 'left', 'above', 'auto'] as const)[Math.floor(r() * 5)]!
      expect(checkProposal(p, new Set(s.board.order)).ok, tag).toBe(true)
      const snapshot = structuredClone(s.board)
      const placed = place(s.board, p, { viewport })
      audit(s.board, snapshot, p, placed, tag)
      const again = place(s.board, p, { viewport })
      expect(again.laid.placement, `${tag} not deterministic`).toEqual(placed.laid.placement)
      expect(again.laid.bounds, `${tag} not deterministic`).toEqual(placed.laid.bounds)
    }
  })
})
