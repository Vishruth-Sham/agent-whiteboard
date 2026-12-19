import { describe, expect, it } from 'vitest'
import { tidy } from '../../../src/agent/tidy.ts'
import { applyEdit, create, type ItemDraft } from '../../../src/board/commands.ts'
import { arrowPoints, solidBounds } from '../../../src/board/geometry.ts'
import { AGENT, emptyBoard, type Board, type Item } from '../../../src/board/types.ts'
import { M, arrow, box, bound, ink, line, pt, text } from '../helpers.ts'

function board(drafts: ItemDraft[]): Board {
  return applyEdit(emptyBoard('b'), create(drafts), { actorId: AGENT, label: 't' })!.board
}
function tidied(drafts: ItemDraft[]): Board {
  const b = board(drafts)
  const ch = tidy(b, drafts.map((d) => d.id), M)
  return ch.length ? applyEdit(b, ch, { actorId: AGENT, label: 'tidy' })!.board : b
}
const boxOf = (b: Board, id: string) => (b.items[id] as Extract<Item, { kind: 'rect' }>).box
const labelled = (id: string, x: number, y: number, w: number, h: number): ItemDraft[] => [
  box(id, x, y, w, h, { groupId: `g${id}` }),
  text(`${id}t`, x + 10, y + h / 2 - 10, id, { groupId: `g${id}`, width: w - 20, align: 'center' }),
]

describe('tidy', () => {
  it('lines up a nearly straight row of boxes, carrying their labels', () => {
    const b = tidied([...labelled('a', 0, 100, 120, 60), ...labelled('b', 200, 108, 120, 60), ...labelled('c', 400, 95, 120, 60)])
    const cy = ['a', 'b', 'c'].map((id) => boxOf(b, id).y)
    expect(new Set(cy).size).toBe(1)
    expect((b.items.bt as Extract<Item, { kind: 'text' }>).at.y - boxOf(b, 'b').y).toBeCloseTo(20, 5)
  })

  it('evens out nearly even gaps and equalises nearly equal heights', () => {
    const b = tidied([...labelled('a', 0, 100, 120, 60), ...labelled('b', 190, 100, 120, 66), ...labelled('c', 390, 100, 120, 60)])
    const [a, bb, c] = ['a', 'b', 'c'].map((id) => boxOf(b, id))
    expect(bb!.x - (a!.x + a!.w)).toBeCloseTo(c!.x - (bb!.x + bb!.w), 5)
    expect(new Set([a!.h, bb!.h, c!.h]).size).toBe(1)
  })

  it('leaves boxes that are clearly placed apart alone', () => {
    const drafts = [...labelled('a', 0, 100, 120, 60), ...labelled('b', 200, 180, 120, 60)]
    expect(tidy(board(drafts), drafts.map((d) => d.id), M)).toEqual([])
  })

  it('binds an arrow end that stops just short of a box', () => {
    const b = tidied([...labelled('a', 0, 0, 100, 60), ...labelled('b', 300, 0, 100, 60), arrow('x', pt(112, 30), pt(290, 30))])
    const a = b.items.x as Extract<Item, { kind: 'arrow' }>
    expect(a.from).toEqual(bound('a'))
    expect(a.to).toEqual(bound('b'))
    const pts = arrowPoints(a, b, M)
    expect(pts[0]!.x).toBeCloseTo(100, 0)
    expect(pts[pts.length - 1]!.x).toBeCloseTo(300, 0)
  })

  it('moves a free label off a line it sits on', () => {
    const b = tidied([ink('l', line(0, 100, 400, 100)), text('t', 150, 90, 'label', { width: 120 })])
    const r = solidBounds(b.items.t as Extract<Item, { kind: 'text' }>, M)
    expect(r.y > 100 || r.y + r.h < 100).toBe(true)
  })

  it('joins a stroke that ends just short of another', () => {
    const b = tidied([ink('a', line(0, 0, 100, 0)), ink('c', line(105, 0, 200, 50))])
    const a = (b.items.a as Extract<Item, { kind: 'ink' }>).points, c = (b.items.c as Extract<Item, { kind: 'ink' }>).points
    expect(a[a.length - 1]).toEqual(c[0])
  })
})

describe('tidy leaves alone', () => {
  it('a dashed line drawn as separate dashes', () => {
    const dashes = Array.from({ length: 8 }, (_, i) => ink(`d${i}`, line(0, i * 40, 0, i * 40 + 30)))
    expect(tidy(board(dashes), dashes.map((d) => d.id), M)).toEqual([])
  })
  it('two parallel lines close together', () => {
    const d = [ink('a', line(0, 0, 200, 0)), ink('b', line(10, 10, 200, 10))]
    expect(tidy(board(d), ['a', 'b'], M)).toEqual([])
  })
})

describe('tidy with containers', () => {
  it('does not stretch the fields of a phone frame to the frame', () => {
    const d = [box('phone', 0, 0, 380, 700), ...labelled('email', 26, 200, 328, 58), ...labelled('pass', 26, 280, 328, 58)]
    const b = tidied(d)
    expect(boxOf(b, 'phone')).toEqual({ x: 0, y: 0, w: 380, h: 700 })
    expect(boxOf(b, 'email').w).toBe(328)
  })
})

describe('tidy makes room', () => {
  it('pushes apart overlapping boxes in a row, and what lies beyond them', () => {
    const b = tidied([...labelled('a', 0, 0, 200, 80), ...labelled('b', 150, 0, 200, 80), ...labelled('c', 400, 0, 200, 80)])
    const [a, bb, c] = ['a', 'b', 'c'].map((id) => boxOf(b, id))
    expect(bb!.x - (a!.x + a!.w)).toBeGreaterThanOrEqual(16)
    expect(c!.x - (bb!.x + bb!.w)).toBeGreaterThanOrEqual(16)
  })
  it('widens a gap too narrow for the label of the arrow across it', () => {
    const b = tidied([...labelled('a', 0, 0, 120, 60), ...labelled('b', 160, 0, 120, 60), arrow('x', bound('a'), bound('b'), { label: 'a fairly long label' })])
    const gap = boxOf(b, 'b').x - (boxOf(b, 'a').x + 120)
    expect(gap).toBeGreaterThanOrEqual(M.label('a fairly long label').w + 30)
  })
})

describe('tidy keeps columns', () => {
  it('moves a whole column when one of its boxes needs room', () => {
    const b = tidied([...labelled('a', 0, 100, 120, 60), ...labelled('top', 200, 0, 120, 60), ...labelled('mid', 200, 100, 120, 60), ...labelled('bot', 200, 200, 120, 60), arrow('x', bound('a'), bound('mid'), { label: 'a fairly long label here' })])
    expect(new Set(['top', 'mid', 'bot'].map((id) => boxOf(b, id).x)).size).toBe(1)
    expect(boxOf(b, 'mid').x).toBeGreaterThan(200)
  })
})

it('keeps a label on its own side of the line it is moved off', () => {
  // A box outline drawn as a stroke; the label straddles its right edge, mostly inside.
  const b = tidied([ink('o', [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }, { x: 0, y: 0 }]), text('t', 150, 90, 'label', { width: 80 })])
  const r = solidBounds(b.items.t as Extract<Item, { kind: 'text' }>, M)
  expect(r.x + r.w).toBeLessThan(200)
})

describe('tidy respects drawings', () => {
  it('keeps bars on their baseline', () => {
    const d = [box('b1', 0, 100, 30, 100), box('b2', 40, 120, 30, 80), box('b3', 80, 90, 30, 110)]
    const b = tidied(d)
    for (const id of ['b1', 'b2', 'b3']) expect(boxOf(b, id).y + boxOf(b, id).h).toBe(200)
  })
  it('never moves a box out of the frame it sits in', () => {
    const d = [box('f', 0, 0, 300, 200), ...labelled('a', 20, 20, 100, 60), ...labelled('b', 190, 28, 100, 60)]
    const b = tidied(d)
    const r = boxOf(b, 'b')
    expect(r.x + r.w).toBeLessThanOrEqual(300)
  })
})

describe('tidy leaves chosen layouts', () => {
  it('a stack of touching bars', () => {
    const d = [...labelled('h', 0, 0, 120, 22), ...labelled('p', 0, 22, 90, 22), ...labelled('d', 0, 44, 60, 22)]
    const b = tidied(d)
    expect(['h', 'p', 'd'].map((id) => boxOf(b, id).y)).toEqual([0, 22, 44])
  })
  it('an X drawn corner to corner in an image placeholder', () => {
    const d = [box('img', 0, 0, 100, 60), ink('x1', line(0, 0, 100, 60)), ink('x2', line(100, 0, 0, 60)), ink('rule', line(-20, -10, 140, -10))]
    expect(tidy(board(d), d.map((x) => x.id), M)).toEqual([])
  })
})
