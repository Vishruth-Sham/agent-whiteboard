import { describe, expect, it } from 'vitest'
import { create, duplicate, move, remove, restyle, resize, setArrowLabel, setText, type Tx } from '../../../src/board/commands.ts'
import { MAX_HISTORY, MAX_HISTORY_BYTES, emptyHistory, record, redo, undo } from '../../../src/board/history.ts'
import { AGENT, HUMAN, MAX_RECENT_CHANGES, parseBoard, type Board, type TextItem } from '../../../src/board/types.ts'
import { describeItem, describeSelection } from '../../../src/ui/provenance.ts'
import { M, Session, agentStyle, arrow, bound, box, ink, line, pt, rng, text } from '../helpers.ts'

const roundTrips = (b: Board) => {
  const r = parseBoard(JSON.parse(JSON.stringify(b)))
  expect(r.ok, r.ok ? '' : r.reason).toBe(true)
  if (r.ok) expect(r.board).toEqual(JSON.parse(JSON.stringify(b)))
}
function doUndo(s: Session): Tx {
  const r = undo(s.board, s.history)!
  s.board = r.board
  s.history = r.history
  return r.tx
}
function doRedo(s: Session): Tx {
  const r = redo(s.board, s.history)!
  s.board = r.board
  s.history = r.history
  return r.tx
}
const agentText = (id: string, x: number, y: number, source: string) => text(id, x, y, source, { style: agentStyle(), role: 'answer' })

describe('history', () => {
  it('a multi-object transaction undoes and redoes atomically', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 50, 50), box('b', 100, 0, 50, 50), text('t', 0, 100, 'hello')])
    const before = structuredClone(s.board)
    s.edit([...move(s.board, ['a', 'b'], 10, 20), ...setText(s.board, 't', 'changed'), ...create([ink('new', line(0, 0, 5, 5))]), ...remove(s.board, ['b'], M)], { label: 'big' })
    const after = structuredClone(s.board)
    expect(s.history.undo.at(-1)!.patches.length).toBeGreaterThanOrEqual(4)
    expect(Object.keys(after.items).sort()).toEqual(['a', 'new', 't'])

    doUndo(s)
    expect(s.board.order).toEqual(before.order)
    for (const id of before.order) expect({ ...s.board.items[id], modifiedRev: 0 }).toEqual({ ...before.items[id], modifiedRev: 0 })
    expect(s.board.items.new).toBeUndefined()
    expect(s.history.redo).toHaveLength(1)

    doRedo(s)
    expect(s.board.order).toEqual(after.order)
    for (const id of after.order) expect({ ...s.board.items[id], modifiedRev: 0 }).toEqual({ ...after.items[id], modifiedRev: 0 })
    expect(s.board.items.b).toBeUndefined()
    roundTrips(s.board)
  })
  it('a transaction that touches the same item twice still undoes to the original', () => {
    const s = new Session()
    s.add([text('t', 0, 0, 'one')])
    const step1 = setText(s.board, 't', 'two')
    const mid = { ...s.board, items: { ...s.board.items, t: step1[0]!.after! } }
    s.edit([...step1, ...move(mid, ['t'], 40, 0)])
    expect((s.board.items.t as TextItem).source).toBe('two')
    expect((s.board.items.t as TextItem).at.x).toBe(40)
    doUndo(s)
    expect((s.board.items.t as TextItem).source).toBe('one')
    expect((s.board.items.t as TextItem).at.x).toBe(0)
    doRedo(s)
    expect((s.board.items.t as TextItem).source).toBe('two')
    expect((s.board.items.t as TextItem).at.x).toBe(40)
  })
  it('undo/redo restore z-order', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 50, 50), box('b', 100, 0, 50, 50), box('c', 200, 0, 50, 50)])
    s.edit(remove(s.board, ['b'], M))
    expect(s.board.order).toEqual(['a', 'c'])
    doUndo(s)
    expect(s.board.order).toEqual(['a', 'b', 'c'])
  })
  it('nothing to undo or redo returns null', () => {
    const s = new Session()
    expect(undo(s.board, s.history)).toBeNull()
    expect(redo(s.board, s.history)).toBeNull()
    s.add([box('a', 0, 0, 50, 50)])
    expect(redo(s.board, s.history)).toBeNull()
  })
  it('a new edit after undo invalidates redo', () => {
    const s = new Session()
    s.add([box('a', 0, 0, 50, 50)])
    s.edit(move(s.board, ['a'], 10, 0))
    doUndo(s)
    expect(s.history.redo).toHaveLength(1)
    s.edit(move(s.board, ['a'], 0, 99))
    expect(s.history.redo).toHaveLength(0)
    expect(redo(s.board, s.history)).toBeNull()
    expect(s.board.items.a).toMatchObject({ box: { x: 0, y: 99 } })
  })
  it('revisions strictly increase across edit, undo and redo, and items carry the replay revision', () => {
    const s = new Session()
    const seen: number[] = [s.board.revision]
    const step = (fn: () => void) => {
      fn()
      seen.push(s.board.revision)
    }
    step(() => s.add([box('a', 0, 0, 50, 50), text('t', 0, 100, 'x')]))
    step(() => s.edit(move(s.board, ['a'], 5, 5)))
    step(() => doUndo(s))
    expect(s.board.items.a!.modifiedRev).toBe(s.board.revision)
    step(() => doRedo(s))
    expect(s.board.items.a!.modifiedRev).toBe(s.board.revision)
    step(() => doUndo(s))
    step(() => doUndo(s))
    step(() => doRedo(s))
    step(() => s.edit(setText(s.board, 't', 'y')))
    step(() => doUndo(s))
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBe(seen[i - 1]! + 1)
    // the log mirrors it, one record per revision
    expect(s.board.recentChanges.map((r) => r.revision)).toEqual(seen.slice(1))
    roundTrips(s.board)
  })

  it('undo and redo keep original author stamps; the change record names the human who replayed', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'why?')])
    const answer = s.agent([agentText('ans', 300, 0, 'Because.'), arrow('lead', bound('ans'), bound('q'), { style: agentStyle() })], 'runA', 'Demo')
    const original = structuredClone(s.board.items.ans!)
    expect(original.createdBy).toBe('agent')
    expect(original.runId).toBe('runA')
    expect(original.attribution.origin).toEqual({ actorId: AGENT, revision: 2, action: 'create', runId: 'runA', providerLabel: 'Demo' })

    doUndo(s)
    expect(s.board.items.ans).toBeUndefined()
    const undone = s.board.recentChanges.at(-1)!
    expect(undone).toMatchObject({ actorId: HUMAN, reversesTxId: answer.id, runId: 'runA', revision: 3 })
    expect(undone.changes).toEqual([{ itemId: 'ans', action: 'undo' }, { itemId: 'lead', action: 'undo' }])
    expect(s.board.items.q!.lastEditedBy).toBe('human')

    doRedo(s)
    const restored = s.board.items.ans!
    expect(restored.createdBy).toBe('agent')
    expect(restored.lastEditedBy).toBe('agent')
    expect(restored.attribution).toEqual(original.attribution)
    expect(restored.attribution.content.providerLabel).toBe('Demo')
    expect(restored.runId).toBe('runA')
    expect(restored.createdRev).toBe(original.createdRev)
    expect(restored.modifiedRev).toBe(4)
    expect(s.board.items.lead!.createdBy).toBe('agent')
    const redone = s.board.recentChanges.at(-1)!
    expect(redone).toMatchObject({ actorId: HUMAN, reversesTxId: answer.id, runId: 'runA', revision: 4 })
    expect(redone.changes.every((c) => c.action === 'redo')).toBe(true)
    expect(redone.txId).not.toBe(answer.id)
    roundTrips(s.board)
  })
  it('undoing a human edit of agent text restores the agent content stamp; redo restores the human one', () => {
    const s = new Session()
    s.agent([agentText('ans', 0, 0, 'x = 1')])
    s.edit(setText(s.board, 'ans', 'x = 2'))
    expect(s.board.items.ans!.attribution.content.actorId).toBe(HUMAN)
    doUndo(s)
    expect((s.board.items.ans as TextItem).source).toBe('x = 1')
    expect(s.board.items.ans!.attribution.content).toMatchObject({ actorId: AGENT, providerLabel: 'Demo' })
    expect(s.board.items.ans!.lastEditedBy).toBe('agent')
    doRedo(s)
    expect((s.board.items.ans as TextItem).source).toBe('x = 2')
    expect(s.board.items.ans!.attribution.content).toMatchObject({ actorId: HUMAN, action: 'editContent' })
    expect(s.board.items.ans!.createdBy).toBe('agent')
    roundTrips(s.board)
  })
  it('lastApplied is restored when an agent contribution is undone, and reinstated on redo', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'why?')])
    expect(s.board.lastApplied).toBeUndefined()
    s.agent([agentText('a1', 300, 0, 'one')], 'run1')
    const first = structuredClone(s.board.lastApplied)
    expect(first).toEqual({ runId: 'run1', capturedRev: 1, addedIds: ['a1'] })
    s.add([text('q2', 0, 200, 'and then?')])
    s.agent([agentText('a2', 300, 200, 'two')], 'run2')
    expect(s.board.lastApplied).toEqual({ runId: 'run2', capturedRev: 3, addedIds: ['a2'] })
    doUndo(s)
    expect(s.board.lastApplied).toEqual(first)
    doUndo(s) // the human's q2
    expect(s.board.lastApplied).toEqual(first)
    doUndo(s) // the first answer
    expect(s.board.lastApplied).toBeUndefined()
    expect('lastApplied' in s.board).toBe(false)
    roundTrips(s.board)
    doRedo(s)
    expect(s.board.lastApplied).toEqual(first)
    doRedo(s)
    doRedo(s)
    expect(s.board.lastApplied).toEqual({ runId: 'run2', capturedRev: 3, addedIds: ['a2'] })
  })

  it('history is bounded at 100 transactions and drops the oldest', () => {
    expect(MAX_HISTORY).toBe(100)
    const s = new Session()
    s.add([box('a', 0, 0, 50, 50)])
    const firstTx = s.history.undo[0]!.id
    for (let i = 0; i < 120; i++) s.edit(move(s.board, ['a'], 1, 0))
    expect(s.history.undo).toHaveLength(100)
    expect(s.history.undo.some((t) => t.id === firstTx)).toBe(false)
    let n = 0
    while (undo(s.board, s.history)) {
      doUndo(s)
      n++
    }
    expect(n).toBe(100)
    expect(s.board.items.a).toMatchObject({ box: { x: 20 } }) // the create and the 20 oldest moves are no longer undoable
  })
  it('history is also bounded by bytes but always keeps the newest transaction', () => {
    const fake = (id: string, bytes: number): Tx => ({ id, label: '', actorId: HUMAN, patches: [], orderBefore: null, orderAfter: null, lastAppliedBefore: undefined, lastAppliedAfter: undefined, bytes })
    let h = emptyHistory()
    for (let i = 0; i < 5; i++) h = record(h, fake(`t${i}`, MAX_HISTORY_BYTES / 4))
    expect(h.undo.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4'])
    h = record(h, fake('huge', MAX_HISTORY_BYTES * 3))
    expect(h.undo.map((t) => t.id)).toEqual(['huge'])
  })
  it('transactions account for their size', () => {
    const s = new Session()
    const small = s.add([box('a', 0, 0, 50, 50)])
    const big = s.add([ink('i', line(0, 0, 1000, 1000, 2000))])
    expect(small.bytes).toBeGreaterThan(0)
    expect(big.bytes).toBeGreaterThan(small.bytes * 20)
  })

  it('recentChanges keeps only the newest 200 records', () => {
    expect(MAX_RECENT_CHANGES).toBe(200)
    const s = new Session()
    s.add([box('a', 0, 0, 50, 50)])
    for (let i = 0; i < 230; i++) s.edit(move(s.board, ['a'], 1, 0))
    for (let i = 0; i < 10; i++) doUndo(s)
    expect(s.board.revision).toBe(241)
    expect(s.board.recentChanges).toHaveLength(200)
    expect(s.board.recentChanges[0]!.revision).toBe(42)
    expect(s.board.recentChanges.at(-1)!.revision).toBe(241)
    // per-item stamps survive log compaction
    expect(s.board.items.a!.attribution.origin.revision).toBe(1)
    roundTrips(s.board)
  })

  it('seeded random edit/undo/redo sequences always leave a valid, serialisable board', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed)
      const s = new Session()
      let n = 0, last = 0
      for (let i = 0; i < 60; i++) {
        const k = r()
        const ids = s.board.order
        const pick = ids[Math.floor(r() * ids.length)]
        if (k < 0.3 || !pick) s.add([r() < 0.5 ? box(`b${n++}`, r() * 500 - 250, r() * 500 - 250, 20 + r() * 50, 20 + r() * 50) : text(`t${n++}`, r() * 500 - 250, r() * 500 - 250, 'note')], r() < 0.3 ? AGENT : HUMAN)
        else if (k < 0.4 && ids.length >= 2) {
          const other = ids.find((id) => id !== pick && s.board.items[id]!.kind !== 'arrow')
          if (other && s.board.items[pick]!.kind !== 'arrow') s.add([arrow(`a${n++}`, bound(pick), bound(other))])
        } else if (k < 0.55) { const c = move(s.board, [pick], r() * 40 - 20, 7); if (c.length) s.edit(c) }
        else if (k < 0.65) s.edit(remove(s.board, [pick], M))
        else if (k < 0.72) s.edit(duplicate(s.board, [pick], M).changes)
        else if (k < 0.88 && s.history.undo.length) doUndo(s)
        else if (s.history.redo.length) doRedo(s)
        expect(s.board.revision, `seed ${seed} step ${i}`).toBeGreaterThanOrEqual(last)
        last = s.board.revision
        const parsed = parseBoard(JSON.parse(JSON.stringify(s.board)))
        expect(parsed.ok, `seed ${seed} step ${i}: ${parsed.ok ? '' : parsed.reason}`).toBe(true)
      }
    }
  })
})

describe('attribution', () => {
  const setup = () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'why these weights?')])
    s.agent([agentText('eq', 300, 0, 'w = (0.75, 0.25)'), arrow('lead', bound('eq'), bound('q'), { style: agentStyle(), label: 'weights used here' })], 'runD', 'Demo')
    return s
  }
  const title = (s: Session, id: string) => describeSelection([s.board.items[id]!]).title

  it('create initialises every stamp from the same origin', () => {
    const s = setup()
    const a = s.board.items.eq!.attribution
    for (const k of ['origin', 'lastAction', 'content', 'geometry', 'style'] as const) expect(a[k]).toEqual({ actorId: AGENT, revision: 2, action: 'create', runId: 'runD', providerLabel: 'Demo' })
    const h = s.board.items.q!.attribution
    for (const k of ['origin', 'lastAction', 'content', 'geometry', 'style'] as const) expect(h[k]).toEqual({ actorId: HUMAN, revision: 1, action: 'create' })
    expect(title(s, 'eq')).toBe('Created by Demo · Text unchanged')
    expect(title(s, 'q')).toBe('Created by you · Text unchanged')
  })
  it('a human edit never carries a provider label, even if one is passed', () => {
    const s = new Session()
    s.add([text('q', 0, 0, 'x')], HUMAN, { providerLabel: 'Demo' })
    expect(s.board.items.q!.attribution.origin.providerLabel).toBeUndefined()
  })
  it('C03: moving an agent item stamps geometry human and leaves content with the agent', () => {
    const s = setup()
    s.edit(move(s.board, ['eq'], 40, 25))
    const it = s.board.items.eq!
    expect(it.attribution.geometry).toEqual({ actorId: HUMAN, revision: 3, action: 'move' })
    expect(it.attribution.lastAction).toEqual({ actorId: HUMAN, revision: 3, action: 'move' })
    expect(it.attribution.content).toMatchObject({ actorId: AGENT, revision: 2, providerLabel: 'Demo' })
    expect(it.attribution.origin).toMatchObject({ actorId: AGENT, providerLabel: 'Demo' })
    expect(it.attribution.style.actorId).toBe(AGENT)
    expect(it.createdBy).toBe('agent')
    expect(it.lastEditedBy).toBe('human')
    expect(it.createdRev).toBe(2)
    expect(it.modifiedRev).toBe(3)
    expect(describeItem(it)).toEqual(['Created by Demo', 'Moved by you', 'Text unchanged'])
    expect(title(s, 'eq')).toBe('Created by Demo · Moved by you · Text unchanged')
    // the bound leader followed by derivation and is still entirely the agent's
    expect(s.board.items.lead!.attribution.geometry.actorId).toBe(AGENT)
    expect(s.board.items.lead!.modifiedRev).toBe(2)
  })
  it('C04: editing agent text stamps content human while the origin stays agent', () => {
    const s = setup()
    s.edit(setText(s.board, 'eq', 'w = (0.5, 0.5)'))
    const it = s.board.items.eq!
    expect(it.attribution.content).toEqual({ actorId: HUMAN, revision: 3, action: 'editContent' })
    expect(it.attribution.origin).toMatchObject({ actorId: AGENT, action: 'create', providerLabel: 'Demo' })
    expect(it.attribution.geometry.actorId).toBe(AGENT)
    expect(it.createdBy).toBe('agent')
    expect(it.lastEditedBy).toBe('human')
    expect(title(s, 'eq')).toBe('Created by Demo · Text edited by you')
    s.edit(move(s.board, ['eq'], 5, 5))
    expect(title(s, 'eq')).toBe('Created by Demo · Moved by you · Text edited by you')
    expect(s.board.items.eq!.attribution.content.revision).toBe(3)
  })
  it('editing an arrow label is a content edit; restyle and resize stamp their own facet', () => {
    const s = setup()
    s.edit(setArrowLabel(s.board, 'lead', 'here'))
    expect(s.board.items.lead!.attribution.content).toMatchObject({ actorId: HUMAN, action: 'editContent' })
    expect(s.board.items.lead!.attribution.geometry.actorId).toBe(AGENT)
    expect(title(s, 'lead')).toBe('Created by Demo · Text edited by you')
    s.edit(restyle(s.board, ['eq'], { ink: '#AA0000' }))
    expect(s.board.items.eq!.attribution.style).toMatchObject({ actorId: HUMAN, action: 'restyle' })
    expect(s.board.items.eq!.attribution.content.actorId).toBe(AGENT)
    expect(s.board.items.eq!.attribution.geometry.actorId).toBe(AGENT)
    expect(title(s, 'eq')).toBe('Created by Demo · Text unchanged · Restyled by you')
    s.edit(resize(s.board, 'eq', { x: 300, y: 0, w: 200, h: 40 }))
    expect(s.board.items.eq!.attribution.geometry).toMatchObject({ actorId: HUMAN, action: 'resize' })
    expect(describeItem(s.board.items.eq!)).toContain('Resized by you')
  })
  it('no-op edits produce no changes', () => {
    const s = setup()
    expect(setText(s.board, 'eq', 'w = (0.75, 0.25)')).toEqual([])
    expect(move(s.board, ['eq'], 0, 0)).toEqual([])
    expect(setArrowLabel(s.board, 'lead', 'weights used here')).toEqual([])
    expect(setText(s.board, 'missing', 'x')).toEqual([])
  })
  it('C10: a human duplicate of an agent statement is a human item with the agent wording', () => {
    const s = setup()
    const { changes, newIds } = duplicate(s.board, ['eq'], M)
    s.edit(changes, { label: 'Duplicate' })
    const copy = s.board.items[newIds[0]!]!
    expect(copy.createdBy).toBe('human')
    expect(copy.attribution.origin).toEqual({ actorId: HUMAN, revision: 3, action: 'duplicate' })
    expect(copy.attribution.geometry).toEqual({ actorId: HUMAN, revision: 3, action: 'duplicate' })
    expect(copy.attribution.content).toEqual(s.board.items.eq!.attribution.content)
    expect(copy.attribution.content).toMatchObject({ actorId: AGENT, providerLabel: 'Demo', runId: 'runD' })
    expect(copy.attribution.copiedFrom).toBe('eq')
    expect(copy.runId).toBeUndefined()
    expect(copy.createdRev).toBe(3)
    expect((copy as TextItem).source).toBe('w = (0.75, 0.25)')
    expect(describeItem(copy)).toEqual(['Copied by you', 'Wording by Demo'])
    expect(s.board.recentChanges.at(-1)).toMatchObject({ actorId: HUMAN, changes: [{ itemId: copy.id, action: 'duplicate' }] })
    // the original is untouched
    expect(s.board.items.eq!.modifiedRev).toBe(2)

    // then move the copy: independent geometry, wording still the agent's
    const origAt = { ...(s.board.items.eq as TextItem).at }
    s.edit(move(s.board, [copy.id], 100, 100))
    const moved = s.board.items[copy.id]!
    expect(moved.attribution.geometry).toEqual({ actorId: HUMAN, revision: 4, action: 'move' })
    expect(moved.attribution.content.actorId).toBe(AGENT)
    expect(moved.attribution.origin.action).toBe('duplicate')
    expect((s.board.items.eq as TextItem).at).toEqual(origAt)
    expect(describeItem(moved)).toEqual(['Copied by you', 'Moved by you', 'Wording by Demo'])

    // deleting the original leaves the copy valid; copiedFrom is history, not a live reference
    s.edit(remove(s.board, ['eq'], M))
    expect(s.board.items.eq).toBeUndefined()
    expect(s.board.items[copy.id]!.attribution.copiedFrom).toBe('eq')
    roundTrips(s.board)

    // rewriting the copy finally makes the wording the human's
    s.edit(setText(s.board, copy.id, 'mine now'))
    expect(s.board.items[copy.id]!.attribution.content.actorId).toBe(HUMAN)
    expect(describeItem(s.board.items[copy.id]!)).toEqual(['Copied by you', 'Moved by you', 'Text edited by you'])
  })
  it('C09: a Demo mark keeps its label when later contributions come from another provider', () => {
    const s = setup()
    s.agent([agentText('live1', 300, 300, 'live answer')], 'runL', 'Claude')
    expect(s.board.items.eq!.attribution.origin.providerLabel).toBe('Demo')
    expect(s.board.items.live1!.attribution.origin.providerLabel).toBe('Claude')
    expect(title(s, 'live1')).toBe('Created by Claude · Text unchanged')
    expect(title(s, 'eq')).toBe('Created by Demo · Text unchanged')
  })
  it('mixed selections are summarised by counts', () => {
    const s = setup()
    s.edit(move(s.board, ['eq'], 1, 1))
    const d = describeSelection([s.board.items.q!, s.board.items.eq!, s.board.items.lead!])
    expect(d.title).toBe('Mixed authors · 1 by you, 2 by Demo')
    expect(d.detail).toEqual(['0 with edited text', '1 moved or resized since creation'])
    const same = describeSelection([s.board.items.eq!, s.board.items.lead!])
    expect(same.title).toBe('2 items created by Demo')
  })
  it('items without words do not claim text', () => {
    const s = new Session()
    s.add([box('r', 0, 0, 10, 10), arrow('plain', pt(0, 0), pt(10, 10))])
    expect(describeItem(s.board.items.r!)).toEqual(['Created by you'])
    expect(describeItem(s.board.items.plain!)).toEqual(['Created by you'])
  })
})
