import { describe, expect, it } from 'vitest'
import { applyEdit, create, duplicate, move, rebind, remove } from '../../../src/board/commands.ts'
import { arrowPoints } from '../../../src/board/geometry.ts'
import { redo, undo } from '../../../src/board/history.ts'
import { HUMAN, InvariantError, checkInvariants, type ArrowItem, type Board } from '../../../src/board/types.ts'
import { M, Session, arrow, bound, box, onArrow, pt, text } from '../helpers.ts'

const meta = { actorId: HUMAN, label: 't' } as const
const arrowOf = (b: Board, id: string) => b.items[id] as ArrowItem

function graph(): Session {
  const s = new Session()
  s.add([box('a', 0, 0, 100, 100), box('b', 400, 0, 100, 100), arrow('ab', bound('a'), bound('b'))])
  return s
}

describe('bindings', () => {
  it('a bound arrow follows a moved target without the arrow item changing', () => {
    const s = graph()
    const before = arrowPoints(arrowOf(s.board, 'ab'), s.board, M)
    expect(before).toEqual([{ x: 100, y: 50 }, { x: 400, y: 50 }])
    const arrowBefore = s.board.items.ab
    const changes = move(s.board, ['b'], 0, 300)
    expect(changes.map((c) => c.id)).toEqual(['b'])
    const tx = s.edit(changes)
    expect(tx.patches.map((p) => p.id)).toEqual(['b'])
    expect(s.board.items.ab).toBe(arrowBefore) // same object: no stamp, no revision bump
    const after = arrowPoints(arrowOf(s.board, 'ab'), s.board, M)
    expect(after).not.toEqual(before)
    // both ends stay on their targets' borders
    const onBorder = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) => {
      const inX = p.x >= r.x - 1e-6 && p.x <= r.x + r.w + 1e-6, inY = p.y >= r.y - 1e-6 && p.y <= r.y + r.h + 1e-6
      const edgeX = Math.min(Math.abs(p.x - r.x), Math.abs(p.x - r.x - r.w)) < 1e-6, edgeY = Math.min(Math.abs(p.y - r.y), Math.abs(p.y - r.y - r.h)) < 1e-6
      return (edgeX && inY) || (edgeY && inX)
    }
    expect(onBorder(after[0]!, { x: 0, y: 0, w: 100, h: 100 })).toBe(true)
    expect(onBorder(after[1]!, { x: 400, y: 300, w: 100, h: 100 })).toBe(true)
  })
  it('moving a selection that includes a fully bound arrow leaves the arrow derived', () => {
    const s = graph()
    const arrowBefore = s.board.items.ab
    const changes = move(s.board, ['a', 'b', 'ab'], -700, -900)
    expect(changes.map((c) => c.id).sort()).toEqual(['a', 'b'])
    s.edit(changes)
    expect(s.board.items.ab).toBe(arrowBefore)
    expect(arrowPoints(arrowOf(s.board, 'ab'), s.board, M)).toEqual([{ x: -600, y: -850 }, { x: -300, y: -850 }])
  })
  it('an arrow riding on another arrow follows it', () => {
    const s = graph()
    s.add([text('note', 200, 300, 'why?'), arrow('n', bound('note'), onArrow('ab', 0.5))])
    expect(arrowPoints(arrowOf(s.board, 'n'), s.board, M).at(-1)).toEqual({ x: 250, y: 50 })
    s.edit(move(s.board, ['a', 'b'], 0, -200))
    expect(arrowPoints(arrowOf(s.board, 'n'), s.board, M).at(-1)).toEqual({ x: 250, y: -150 })
  })

  it('deleting a target freezes the endpoint where it last resolved, and undo restores the binding', () => {
    const s = graph()
    s.edit(move(s.board, ['b'], 0, 300))
    const resolved = arrowPoints(arrowOf(s.board, 'ab'), s.board, M)
    const bound0 = structuredClone(s.board.items.ab!)
    const changes = remove(s.board, ['b'], M)
    expect(changes.find((c) => c.id === 'ab')?.action).toBe('derived')
    const tx = s.edit(changes)
    expect(s.board.items.b).toBeUndefined()
    const frozen = arrowOf(s.board, 'ab')
    expect(frozen.from).toEqual(bound('a'))
    expect(frozen.to).toEqual({ type: 'point', p: resolved[1] })
    expect(arrowPoints(frozen, s.board, M)).toEqual(resolved)
    // the freeze is a derived consequence: recorded in the patch, not credited as an action
    expect(tx.patches.map((p) => p.id).sort()).toEqual(['ab', 'b'])
    expect(s.board.recentChanges.at(-1)!.changes).toEqual([{ itemId: 'b', action: 'delete' }])
    expect(frozen.attribution).toEqual(bound0.attribution)

    const u = undo(s.board, s.history)!
    expect(u.board.items.b).toBeDefined()
    expect(arrowOf(u.board, 'ab').to).toEqual(bound('b'))
    expect(arrowPoints(arrowOf(u.board, 'ab'), u.board, M)).toEqual(resolved)
    expect(u.board.order).toEqual(['a', 'b', 'ab'])
    const r = redo(u.board, u.history)!
    expect(r.board.items.b).toBeUndefined()
    expect(arrowOf(r.board, 'ab').to).toEqual({ type: 'point', p: resolved[1] })
    checkInvariants(r.board)
  })
  it('deleting an arrow freezes arrows riding on it and prunes relatesTo', () => {
    const s = graph()
    s.add([text('note', 200, 300, 'why?', { relatesTo: ['ab', 'a'] }), arrow('n', bound('note'), onArrow('ab', 0.5))])
    s.edit(remove(s.board, ['ab'], M))
    expect(arrowOf(s.board, 'n').to).toEqual({ type: 'point', p: { x: 250, y: 50 } })
    expect(s.board.items.note!.relatesTo).toEqual(['a'])
    checkInvariants(s.board)
  })
  it('deleting an arrow and both of its ends is one transaction', () => {
    const s = graph()
    const snapshot = structuredClone(s.board.items)
    const depth = s.history.undo.length
    const rev = s.board.revision
    s.edit(remove(s.board, ['ab', 'a', 'b'], M), { label: 'Delete' })
    expect(s.history.undo.length).toBe(depth + 1)
    expect(s.board.revision).toBe(rev + 1)
    expect(s.board.order).toEqual([])
    expect(Object.keys(s.board.items)).toEqual([])
    expect(s.board.recentChanges.at(-1)!.changes).toHaveLength(3)
    const u = undo(s.board, s.history)!
    expect(u.board.order).toEqual(['a', 'b', 'ab'])
    for (const id of ['a', 'b', 'ab']) expect({ ...u.board.items[id], modifiedRev: 0 }).toEqual({ ...snapshot[id], modifiedRev: 0 })
    expect(arrowOf(u.board, 'ab').from).toEqual(bound('a'))
    expect(arrowOf(u.board, 'ab').to).toEqual(bound('b'))
    checkInvariants(u.board)
  })

  it('duplicate remaps references inside the copied set', () => {
    const s = graph()
    s.add([text('lbl', 20, 40, 'A', { relatesTo: ['a'] })])
    const { changes, newIds } = duplicate(s.board, ['a', 'b', 'ab', 'lbl'], M)
    s.edit(changes)
    expect(newIds).toHaveLength(4)
    expect(new Set([...newIds, 'a', 'b', 'ab', 'lbl']).size).toBe(8)
    const copyOf = (src: string) => Object.values(s.board.items).find((i) => i.attribution.copiedFrom === src)!
    const a2 = copyOf('a'), b2 = copyOf('b'), ab2 = copyOf('ab') as ArrowItem
    expect(ab2.from).toEqual(bound(a2.id))
    expect(ab2.to).toEqual(bound(b2.id))
    expect(copyOf('lbl').relatesTo).toEqual([a2.id])
    expect(arrowPoints(ab2, s.board, M)).toEqual([{ x: 116, y: 66 }, { x: 416, y: 66 }])
    // originals untouched
    expect(arrowOf(s.board, 'ab').from).toEqual(bound('a'))
    // the copy is independent: moving the copied target moves only the copied arrow
    const orig = arrowPoints(arrowOf(s.board, 'ab'), s.board, M)
    s.edit(move(s.board, [b2.id], 0, 500))
    expect(arrowPoints(arrowOf(s.board, 'ab'), s.board, M)).toEqual(orig)
    expect(arrowPoints(s.board.items[ab2.id] as ArrowItem, s.board, M)[1]!.y).toBeGreaterThan(400)
    checkInvariants(s.board)
  })
  it('duplicate freezes references that leave the copied set', () => {
    const s = graph()
    const { changes, newIds } = duplicate(s.board, ['ab', 'b'], M)
    s.edit(changes)
    const ab2 = newIds.map((id) => s.board.items[id]!).find((i) => i.kind === 'arrow') as ArrowItem
    const b2 = newIds.map((id) => s.board.items[id]!).find((i) => i.kind === 'rect')!
    expect(ab2.from).toEqual({ type: 'point', p: { x: 116, y: 66 } }) // where it resolved, plus the copy offset
    expect(ab2.to).toEqual(bound(b2.id))
    // the frozen end no longer follows the original
    s.edit(move(s.board, ['a'], -300, 0))
    expect(arrowPoints(s.board.items[ab2.id] as ArrowItem, s.board, M)[0]).toEqual({ x: 116, y: 66 })
    checkInvariants(s.board)
  })
  it('duplicating a rider without its base arrow freezes the onArrow end', () => {
    const s = graph()
    s.add([text('note', 200, 300, 'why?'), arrow('n', bound('note'), onArrow('ab', 0.5))])
    const { changes, newIds } = duplicate(s.board, ['n'], M)
    s.edit(changes)
    const n2 = s.board.items[newIds[0]!] as ArrowItem
    expect(n2.to).toEqual({ type: 'point', p: { x: 266, y: 66 } })
    expect(n2.from.type).toBe('point')
  })
  it('duplicate copies whole groups and gives them a fresh group id', () => {
    const s = new Session()
    s.add([box('shape', 0, 0, 100, 60, { groupId: 'g1' }), text('cap', 10, 10, 'hi', { groupId: 'g1' }), box('other', 500, 0, 10, 10)])
    const { changes, newIds } = duplicate(s.board, ['cap'], M)
    s.edit(changes)
    expect(newIds).toHaveLength(2)
    const groups = new Set(newIds.map((id) => s.board.items[id]!.groupId))
    expect(groups.size).toBe(1)
    expect(groups.has('g1')).toBe(false)
    expect(groups.has(undefined)).toBe(false)
  })

  describe('invariants', () => {
    const s = graph()
    const reject = (fn: () => unknown) => expect(fn).toThrow(InvariantError)
    it('reject a bound endpoint that targets an arrow', () => {
      reject(() => applyEdit(s.board, create([arrow('x', pt(0, 500), bound('ab'))]), meta))
      reject(() => applyEdit(s.board, rebind(s.board, 'ab', 'to', bound('ab')), meta))
    })
    it('reject onArrow chains', () => {
      const one = applyEdit(s.board, create([arrow('r1', pt(0, 500), onArrow('ab', 0.5))]), meta)!.board
      reject(() => applyEdit(one, create([arrow('r2', pt(0, 600), onArrow('r1', 0.5))]), meta))
      // and the other direction: making the base ride on something once it already carries a rider
      const two = applyEdit(one, create([arrow('base2', pt(0, 700), pt(100, 700))]), meta)!.board
      reject(() => applyEdit(two, rebind(two, 'ab', 'to', onArrow('base2', 0.5)), meta))
    })
    it('reject self reference', () => {
      reject(() => applyEdit(s.board, create([arrow('self', pt(0, 500), onArrow('self', 0.5))]), meta))
      reject(() => applyEdit(s.board, rebind(s.board, 'ab', 'from', onArrow('ab', 0.2)), meta))
    })
    it('reject dangling and non-arrow onArrow targets', () => {
      reject(() => applyEdit(s.board, create([arrow('d', pt(0, 0), bound('ghost'))]), meta))
      reject(() => applyEdit(s.board, create([arrow('d', pt(0, 0), onArrow('a', 0.5))]), meta))
    })
    it('a rejected edit leaves the board untouched', () => {
      const snap = structuredClone(s.board)
      reject(() => applyEdit(s.board, create([box('ok', 900, 900, 10, 10), arrow('x', pt(0, 500), bound('ab'))]), meta))
      expect(s.board).toEqual(snap)
    })
    it('t outside [0,1] and non-finite points never validate', () => {
      expect(() => applyEdit(s.board, create([arrow('x', pt(0, 500), onArrow('ab', 1.5))]), meta)).toThrow()
      expect(() => applyEdit(s.board, create([arrow('x', pt(NaN, 500), pt(1, 1))]), meta)).toThrow()
      expect(() => applyEdit(s.board, create([box('z', 0, 0, 0, 10)]), meta)).toThrow()
    })
  })
})
