import { describe, expect, it } from 'vitest'
import { OpParser, type LiveOp } from '../../../shared/live.ts'
import { partialPolylines, svgToPolylines } from '../../../shared/svgPoints.ts'
import { applyOp, labelOf, type LiveCtx, type OpResult } from '../../../src/agent/liveOps.ts'
import { applyEdit } from '../../../src/board/commands.ts'
import { AGENT, emptyBoard, type Board } from '../../../src/board/types.ts'
import { M } from '../helpers.ts'

type DrawOp = Exclude<LiveOp, { op: 'say' | 'frame' }>
function run(board: Board, ctx: LiveCtx, op: DrawOp): { board: Board; res: OpResult } {
  const res = applyOp(op, board, ctx, M)
  if (res.kind !== 'changes') return { board, res }
  return { board: applyEdit(board, res.changes, { actorId: AGENT, label: 'live' })!.board, res }
}
const fresh = (): LiveCtx => ({ names: new Map(), origin: null })

describe('live operation stream', () => {
  it('splits a stream that is not line-aligned and skips junk without losing the rest', () => {
    const ops: LiveOp[] = []
    const skipped: string[] = []
    const p = new OpParser((o) => ops.push(o), (l) => skipped.push(l))
    for (const chunk of ['```json\n{"op":"say","te', 'xt":"hi"}\n\nSure, here it is\n[{"op":"box","x":0,"y":0,"w":10,', '"h":10,"extra":1},\n{"op":"nope"}\n{"op":"text","x":1,"y":2,"text":"a"}]']) p.push(chunk)
    p.end()
    expect(ops.map((o) => o.op)).toEqual(['say', 'box', 'text'])
    expect(skipped).toHaveLength(2)
    expect(ops[1]).not.toHaveProperty('extra')
  })
})

describe('forgiving validation and growing strokes', () => {
  it('clamps out-of-range numbers and drops unknown colours instead of losing the mark', () => {
    const ops: LiveOp[] = []
    const p = new OpParser((o) => ops.push(o))
    p.push('{"op":"text","x":1,"y":2,"w":10,"text":"A","color":"teal"}\n{"op":"box","x":0,"y":0,"w":0,"h":99999}\n')
    expect(ops[0]).toMatchObject({ op: 'text', w: 24 })
    expect(ops[0]).not.toHaveProperty('color', 'teal')
    expect(ops[1]).toMatchObject({ w: 4, h: 6000 })
  })
  it('exposes the stroke on the unfinished line and flattens what is whole of it', () => {
    const p = new OpParser(() => {})
    p.push('{"op":"say","text":"x"}\n{"op":"svg","x":10,"y":20,"color":"red","d":"M0 0 L 50 0 C 60 10, 70')
    const part = p.partial()!
    expect(part).toMatchObject({ x: 10, y: 20, scale: 1, color: 'red' })
    const lines = partialPolylines(part.d, { dx: part.x, dy: part.y })
    expect(lines[0]!.points).toEqual([{ x: 10, y: 20 }, { x: 60, y: 20 }])
    p.push(' 20, 80 40"}\n')
    expect(p.partial()).toBeNull()
  })
})

describe('svg strokes', () => {
  it('samples curves, splits sub-paths and closes Z', () => {
    const subs = svgToPolylines('M0 0 C 0 50, 100 50, 100 0 M 10 10 L 20 10 L 20 20 Z', { scale: 2, dx: 5, dy: 5 })
    expect(subs).toHaveLength(2)
    expect(subs[0]!.points.length).toBeGreaterThan(8)
    expect(subs[0]!.points[0]).toEqual({ x: 5, y: 5 })
    expect(subs[0]!.points.at(-1)).toEqual({ x: 205, y: 5 })
    expect(subs[1]!.closed).toBe(true)
    expect(subs[1]!.points.at(-1)).toEqual(subs[1]!.points[0])
  })
  it('rejects unreadable path data', () => {
    expect(() => svgToPolylines('hello world')).toThrow()
  })
})

describe('applying live operations', () => {
  it('draws labelled boxes in the frame, attaches arrows by name and defers an arrow whose end is not there yet', () => {
    const ctx = fresh()
    ctx.origin = { x: 1000, y: 500 }
    let board = emptyBoard()
    ;({ board } = run(board, ctx, { op: 'box', id: 'a', x: 0, y: 0, w: 160, h: 60, text: 'Input' }))
    const early = run(board, ctx, { op: 'arrow', from: 'a', to: 'b' })
    expect(early.res.kind).toBe('defer')
    ;({ board } = run(board, ctx, { op: 'box', id: 'b', x: 240, y: 0, w: 160, h: 60, text: 'Output', shape: 'ellipse' }))
    const late = run(board, ctx, { op: 'arrow', from: 'a', to: 'b', label: 'then' })
    board = late.board
    const a = board.items[ctx.names.get('a')!]!
    expect(a.kind === 'rect' && a.box).toMatchObject({ x: 1000, y: 500 })
    expect(a.createdBy).toBe('agent')
    const label = board.items[labelOf(board, a)!]!
    expect(label.kind === 'text' && label.source).toBe('Input')
    const arrow = Object.values(board.items).find((it) => it.kind === 'arrow')!
    expect(arrow.kind === 'arrow' && arrow.from).toEqual({ type: 'bound', itemId: a.id, side: 'auto' })
  })

  it('edits a box through its label, moves the pair together and deletes it with its arrows', () => {
    const ctx = fresh()
    let board = emptyBoard()
    ;({ board } = run(board, ctx, { op: 'box', id: 'a', x: 0, y: 0, w: 160, h: 60, text: 'Old' }))
    ;({ board } = run(board, ctx, { op: 'box', id: 'b', x: 300, y: 0, w: 160, h: 60, text: 'B' }))
    ;({ board } = run(board, ctx, { op: 'arrow', from: 'a', to: 'b' }))
    const aId = ctx.names.get('a')!
    ;({ board } = run(board, ctx, { op: 'edit', id: 'a', text: 'New' }))
    const labelId = labelOf(board, board.items[aId]!)!
    expect((board.items[labelId] as { source: string }).source).toBe('New')
    const y0 = (board.items[labelId] as { at: { y: number } }).at.y
    ;({ board } = run(board, ctx, { op: 'move', id: aId, dx: 0, dy: 100 }))
    expect((board.items[aId] as { box: { y: number } }).box.y).toBe(100)
    expect((board.items[labelId] as { at: { y: number } }).at.y).toBe(y0 + 100)
    ;({ board } = run(board, ctx, { op: 'style', id: 'a', color: 'red', fill: 'red' }))
    expect(board.items[aId]!.style.fill).toBeDefined()
    expect(board.items[labelId]!.style.ink).toBe(board.items[aId]!.style.ink)
    ;({ board } = run(board, ctx, { op: 'delete', id: 'a' }))
    expect(board.items[aId]).toBeUndefined()
    expect(board.items[labelId]).toBeUndefined()
    expect(Object.values(board.items).some((it) => it.kind === 'arrow')).toBe(false)
    expect(board.order).toHaveLength(2)
  })

  it('turns svg path data into ink, filling only closed shapes, and skips what it cannot use', () => {
    const ctx = fresh()
    let board = emptyBoard()
    const r = run(board, ctx, { op: 'svg', id: 'cat', d: 'M0 0 Q 50 -40 100 0 Z M 20 20 L 60 20', x: 10, y: 10, fill: 'orange' })
    board = r.board
    const inks = Object.values(board.items)
    expect(inks).toHaveLength(2)
    expect(inks.every((it) => it.kind === 'ink' && it.groupId)).toBe(true)
    expect(inks[0]!.style.fill).toBeDefined()
    expect(inks[1]!.style.fill).toBeUndefined()
    expect(run(board, ctx, { op: 'svg', d: 'not a path' }).res.kind).toBe('skip')
    expect(run(board, ctx, { op: 'edit', id: 'ghost', text: 'x' }).res.kind).toBe('skip')
    expect(run(board, ctx, { op: 'plot', x: 0, y: 0, w: 200, h: 100, fn: 'sin(x', xMin: 0, xMax: 1 }).res.kind).toBe('skip')
    expect(run(board, ctx, { op: 'plot', x: 0, y: 200, w: 200, h: 100, fn: 'sin(x)', xMin: -3, xMax: 3 }).res.kind).toBe('changes')
  })
})
