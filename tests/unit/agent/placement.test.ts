import { describe, expect, it } from 'vitest'
import { freeRegions, placeAt } from '../../../src/agent/layout.ts'
import { boundsOf, intersects } from '../../../src/board/geometry.ts'
import { M, Session, text } from '../helpers.ts'

describe('free space and model-chosen placement', () => {
  const view = { x: 0, y: 0, w: 1200, h: 800 }
  it('lists empty rectangles that avoid every object, nearest the focus first', () => {
    const s = new Session()
    s.add([text('a', 100, 100, 'top left'), text('b', 700, 500, 'bottom right')])
    const focus = { x: 100, y: 100, w: 200, h: 40 }
    const free = freeRegions(s.board, M, view, focus)
    expect(free.length).toBeGreaterThan(1)
    for (const r of free) for (const id of ['a', 'b']) expect(intersects(r, boundsOf(s.board.items[id]!, s.board, M))).toBe(false)
    expect(free.every((r) => r.w >= 200 && r.h >= 96)).toBe(true)
  })
  it('keeps a free chosen spot and nudges an occupied one to the nearest free place', () => {
    const s = new Session()
    s.add([text('a', 400, 300, 'occupied here')])
    const input = { board: s.board, anchorId: 'a', side: 'auto' as const, viewport: view, measurer: M }
    expect(placeAt({ w: 200, h: 60 }, { x: 40, y: 40 }, input)!.origin).toEqual({ x: 40, y: 40 })
    const moved = placeAt({ w: 200, h: 60 }, { x: 400, y: 300 }, input)!
    expect(moved.origin).not.toEqual({ x: 400, y: 300 })
    expect(intersects({ ...moved.origin, w: 200, h: 60 }, boundsOf(s.board.items.a!, s.board, M))).toBe(false)
  })
})

describe('model-chosen spot stays on screen', () => {
  it('moves a spot that would hang off the visible area', async () => {
    const { placeAt } = await import('../../../src/agent/layout.ts')
    const { emptyBoard } = await import('../../../src/board/types.ts')
    const { M } = await import('../helpers.ts')
    const input = { board: emptyBoard(), anchorId: 'x', side: 'auto' as const, viewport: { x: 0, y: 0, w: 1440, h: 900 }, measurer: M }
    const p = placeAt({ w: 380, h: 120 }, { x: 1140, y: 805 }, input)
    expect(p).not.toBeNull()
    expect(p!.origin.x + 380).toBeLessThanOrEqual(1440)
    expect(p!.origin.y + 120).toBeLessThanOrEqual(900)
  })
})
