import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { move } from '../../../src/board/commands.ts'
import type { Board } from '../../../src/board/types.ts'
import { SaveConflict, Saver, exportJson, getMeta, loadCurrent, setMeta, writeBoard, type SaveState } from '../../../src/storage/db.ts'
import { parseBoard } from '../../../src/board/types.ts'
import { Session, agentStyle, arrow, bound, box, onArrow, text } from '../helpers.ts'

let seq = 0
function session(): Session {
  const s = new Session(`bstore${++seq}`)
  s.add([box('a', -50, -50, 100, 100), box('b', 300, 0, 100, 100), text('t', 0, 200, 'hello')])
  s.add([arrow('ab', bound('a'), bound('b'), { label: 'to b' })])
  s.agent([text('ans', 500, 0, 'answer', { style: agentStyle(), role: 'answer', relatesTo: ['t'] }), arrow('r', bound('ans'), onArrow('ab', 0.3), { style: agentStyle() })])
  return s
}
/** Read or write the raw stored row through a second connection, as another tab would. */
function raw<T>(fn: (boards: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode = 'readonly'): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('agent-whiteboard', 1)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('boards', mode)
      const req = fn(tx.objectStore('boards'))
      tx.oncomplete = () => { open.result.close(); resolve(req.result) }
      tx.onerror = () => reject(tx.error)
    }
  })
}

describe('writeBoard / loadCurrent', () => {
  it('reports none before anything is saved', async () => {
    expect(await loadCurrent()).toEqual({ kind: 'none' })
  })
  it('round-trips items, bindings, order, stamps and lastApplied', async () => {
    const s = session()
    s.edit([{ id: 'a', after: s.board.items.a!, action: 'restyle' }], { order: ['t', 'b', 'a', 'ab', 'ans', 'r'] })
    await writeBoard(s.board, 'w1', null, { makeCurrent: true })
    const got = await loadCurrent()
    expect(got.kind).toBe('ok')
    if (got.kind !== 'ok') return
    expect(got.board).toEqual(s.board)
    expect(got.board.order).toEqual(['t', 'b', 'a', 'ab', 'ans', 'r'])
    expect(got.board.items.ab).toMatchObject({ from: { type: 'bound', itemId: 'a' }, to: { type: 'bound', itemId: 'b' }, label: 'to b' })
    expect(got.board.items.r).toMatchObject({ to: { type: 'onArrow', itemId: 'ab', t: 0.3 } })
    expect(got.board.items.ans!.attribution.origin).toMatchObject({ actorId: 'agent:board', providerLabel: 'Demo' })
    expect(got.board.lastApplied).toEqual(s.board.lastApplied)
    expect(got.board.recentChanges).toEqual(s.board.recentChanges)
    expect(got.view).toBeUndefined()
  })
  it('returns the stored camera alongside the board, and meta values round trip', async () => {
    const s = session()
    await writeBoard(s.board, 'w1', null, { makeCurrent: true })
    await setMeta(`view:${s.board.id}`, { pan: { x: -10, y: 20 }, zoom: 1.5 })
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.view).toEqual({ pan: { x: -10, y: 20 }, zoom: 1.5 })
    await setMeta('note', 'private')
    expect(await getMeta('note')).toBe('private')
    await setMeta('note', undefined)
    expect(await getMeta('note')).toBeUndefined()
  })
  it('a write without makeCurrent does not change which board loads', async () => {
    const a = session(), b = session()
    await writeBoard(a.board, 'w1', null, { makeCurrent: true })
    await writeBoard(b.board, 'w1', null)
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board.id).toBe(a.board.id)
  })
  it('keeps a recovery copy of the board being replaced, in the same write', async () => {
    const old = session(), next = session()
    await writeBoard(old.board, 'w1', null, { makeCurrent: true })
    await writeBoard(next.board, 'w1', null, { makeCurrent: true, recoveryOf: old.board })
    const rec = await getMeta<{ savedAt: number; board: Board }>('recovery')
    expect(rec?.board).toEqual(old.board)
    expect(parseBoard(rec!.board).ok).toBe(true)
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board.id).toBe(next.board.id)
    // the outgoing board's own row is still there too
    expect((await raw((st) => st.get(old.board.id)) as { revision: number }).revision).toBe(old.board.revision)
  })
  it('later revisions by the same writer overwrite', async () => {
    const s = session()
    await writeBoard(s.board, 'w1', null, { makeCurrent: true })
    const rev = s.board.revision
    s.edit(move(s.board, ['a'], 500, 500))
    await writeBoard(s.board, 'w1', rev, { makeCurrent: true })
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board).toEqual(s.board)
  })

  it('a damaged stored board is reported, handed back raw, and not overwritten by loading', async () => {
    const s = session()
    await writeBoard(s.board, 'w1', null, { makeCurrent: true })
    const cases: Array<[string, (d: any) => void]> = [
      ['dangling endpoint', (d) => { delete d.items.b; d.order = d.order.filter((x: string) => x !== 'b') }],
      ['newer version', (d) => { d.schemaVersion = 7 }],
      ['reserved id', (d) => { d.id = '__proto__' }],
      ['garbage', (d) => { for (const k of Object.keys(d)) delete d[k]; d.hello = 'world' }],
    ]
    for (const [name, damage] of cases) {
      const doc = JSON.parse(JSON.stringify(s.board))
      damage(doc)
      const row = { id: s.board.id, revision: s.board.revision, writer: 'w1', savedAt: 1, board: doc }
      await raw((st) => st.put(row), 'readwrite')
      const got = await loadCurrent()
      expect(got.kind, name).toBe('damaged')
      if (got.kind !== 'damaged') continue
      expect(got.raw, name).toEqual(doc)
      expect(got.reason.length, name).toBeGreaterThan(0)
      // still exactly what was stored: nothing "repaired" it or replaced it with an empty board
      expect(await raw((st) => st.get(s.board.id)), name).toEqual(row)
      expect((await loadCurrent()).kind, name).toBe('damaged')
    }
    expect((await loadCurrent() as { reason: string }).reason).toBe('Not a board file.')
  })
  it('a current pointer to a missing row loads as none', async () => {
    await setMeta('current', 'bmissing')
    expect(await loadCurrent()).toEqual({ kind: 'none' })
  })

  it('stale tab: a writer that never saw the newer revision gets SaveConflict and nothing is overwritten', async () => {
    const s = session()
    await writeBoard(s.board, 'tabA', null, { makeCurrent: true })
    const seenByB = s.board.revision
    const tabB = new Session(s.board.id)
    tabB.board = s.board
    // tab A keeps working and saves twice
    s.edit(move(s.board, ['a'], 10, 0))
    await writeBoard(s.board, 'tabA', seenByB, { makeCurrent: true })
    s.edit(move(s.board, ['a'], 10, 0))
    await writeBoard(s.board, 'tabA', s.board.revision - 1, { makeCurrent: true })
    // tab B, still on the old revision, edits and tries to save
    tabB.edit(move(tabB.board, ['b'], 0, 999))
    await expect(writeBoard(tabB.board, 'tabB', seenByB, { makeCurrent: true })).rejects.toBeInstanceOf(SaveConflict)
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board).toEqual(s.board)
    // even when B's revision number happens to be higher
    for (let i = 0; i < 5; i++) tabB.edit(move(tabB.board, ['b'], 1, 0))
    expect(tabB.board.revision).toBeGreaterThan(s.board.revision)
    await expect(writeBoard(tabB.board, 'tabB', seenByB, { makeCurrent: true })).rejects.toBeInstanceOf(SaveConflict)
    const again = await loadCurrent()
    expect(again.kind === 'ok' && again.board).toEqual(s.board)
    // tab A is unaffected and can keep saving
    s.edit(move(s.board, ['a'], 10, 0))
    await writeBoard(s.board, 'tabA', s.board.revision - 1, { makeCurrent: true })
  })
  it('a second tab that loaded the latest revision may take over, and then the first tab conflicts', async () => {
    const s = session()
    await writeBoard(s.board, 'tabA', null, { makeCurrent: true })
    const seen = s.board.revision
    const tabB = new Session(s.board.id)
    tabB.board = s.board
    tabB.edit(move(tabB.board, ['b'], 0, 50))
    await writeBoard(tabB.board, 'tabB', seen, { makeCurrent: true })
    s.edit(move(s.board, ['a'], 10, 0))
    await expect(writeBoard(s.board, 'tabA', seen, { makeCurrent: true })).rejects.toBeInstanceOf(SaveConflict)
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board).toEqual(tabB.board)
  })
  it('exportJson is plain versioned JSON that parses back to the same board', () => {
    const s = session()
    const out = exportJson(s.board)
    expect(JSON.parse(out).schemaVersion).toBe(1)
    const r = parseBoard(JSON.parse(out))
    expect(r.ok && r.board).toEqual(s.board)
    expect(out).not.toMatch(/selection|camera|viewport|note"/)
  })
})

describe('Saver', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  type Call = { board: Board; writer: string; lastSeen: number | null; makeCurrent?: boolean; resolve: () => void; reject: (e: Error) => void }
  function rig(delay?: number) {
    const states: SaveState[] = []
    const calls: Call[] = []
    const write = ((board: Board, writer: string, lastSeen: number | null, opts: { makeCurrent?: boolean } = {}) =>
      new Promise<void>((resolve, reject) => { calls.push({ board, writer, lastSeen, makeCurrent: opts.makeCurrent, resolve, reject }) })) as typeof writeBoard
    const saver = delay === undefined ? new Saver((s) => states.push(s), write) : new Saver((s) => states.push(s), write, delay)
    return { saver, states, calls }
  }
  const boards = (n: number) => {
    const s = new Session('bsaver')
    s.add([box('a', 0, 0, 10, 10)])
    const out = [s.board]
    for (let i = 1; i < n; i++) { s.edit(move(s.board, ['a'], 1, 0)); out.push(s.board) }
    return out
  }
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it('coalesces a burst into one write of the newest board, about 250 ms after the last edit', async () => {
    const { saver, states, calls } = rig()
    const bs = boards(6)
    for (const b of bs) { saver.queue(b); await tick(40) }
    expect(calls).toHaveLength(0)
    expect(saver.dirty).toBe(true)
    await tick(200)
    expect(calls).toHaveLength(0)
    await tick(20)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.board).toBe(bs[5])
    expect(calls[0]!.makeCurrent).toBe(true)
    expect(calls[0]!.writer).toBe(saver.writer)
    expect(saver.dirty).toBe(true) // not durable yet
    expect(states.at(-1)).toBe('saving')
    calls[0]!.resolve()
    await tick(0)
    expect(states.at(-1)).toBe('saved')
    expect(saver.dirty).toBe(false)
    expect(states.filter((s) => s === 'dirty')).toHaveLength(6)
    await tick(1000)
    expect(calls).toHaveLength(1)
  })
  it('serialises writes: edits during a write wait, then go out as one follow-up', async () => {
    const { saver, states, calls } = rig()
    const bs = boards(5)
    saver.queue(bs[0]!)
    await tick(250)
    expect(calls).toHaveLength(1)
    saver.queue(bs[1]!)
    saver.queue(bs[2]!)
    await tick(600) // the debounce fires while the first write is still in flight
    expect(calls).toHaveLength(1)
    expect(saver.dirty).toBe(true)
    saver.queue(bs[3]!)
    calls[0]!.resolve()
    await tick(0)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.board).toBe(bs[3])
    expect(calls[1]!.lastSeen).toBe(bs[0]!.revision)
    expect(states).not.toContain('saved') // never reported saved while a newer revision was pending
    calls[1]!.resolve()
    await tick(0)
    expect(states.at(-1)).toBe('saved')
    expect(saver.dirty).toBe(false)
    await tick(1000)
    expect(calls).toHaveLength(2)
  })
  it('flush writes immediately and tracks the last durable revision for conflict detection', async () => {
    const { saver, calls } = rig()
    const bs = boards(3)
    saver.adopt(bs[0]!, true)
    saver.queue(bs[1]!)
    const p = saver.flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.lastSeen).toBe(bs[0]!.revision)
    calls[0]!.resolve()
    await p
    saver.queue(bs[2]!)
    void saver.flush()
    expect(calls[1]!.lastSeen).toBe(bs[1]!.revision)
    calls[1]!.resolve()
    await tick(300)
    expect(calls).toHaveLength(2)
  })
  it('a never-persisted board is written with no baseline', async () => {
    const { saver, calls } = rig()
    const bs = boards(2)
    saver.adopt(bs[0]!, false)
    saver.queue(bs[1]!)
    void saver.flush()
    expect(calls[0]!.lastSeen).toBeNull()
  })
  it('a rejected write (quota) reports failed, stays dirty and can be retried with the newest board', async () => {
    const { saver, states, calls } = rig()
    const bs = boards(3)
    saver.queue(bs[0]!)
    await tick(250)
    calls[0]!.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError'))
    await tick(0)
    expect(states.at(-1)).toBe('failed')
    expect(saver.dirty).toBe(true)
    expect(states).not.toContain('saved')
    await tick(5000)
    expect(calls).toHaveLength(1) // no silent retry loop
    saver.retry()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.board).toBe(bs[0])
    expect(calls[1]!.lastSeen).toBeNull() // the failed write never became the baseline
    calls[1]!.reject(new Error('still full'))
    await tick(0)
    expect(states.at(-1)).toBe('failed')
    // a newer edit replaces the board waiting to be saved
    saver.queue(bs[2]!)
    await tick(250)
    expect(calls[2]!.board).toBe(bs[2])
    calls[2]!.resolve()
    await tick(0)
    expect(states.at(-1)).toBe('saved')
    expect(saver.dirty).toBe(false)
  })
  it('a failure does not discard a newer board queued during the failed write', async () => {
    const { saver, calls } = rig()
    const bs = boards(2)
    saver.queue(bs[0]!)
    await tick(250)
    saver.queue(bs[1]!)
    calls[0]!.reject(new Error('quota'))
    await tick(0)
    saver.retry()
    expect(calls.at(-1)!.board).toBe(bs[1])
  })
  it('SaveConflict reports conflict and halts: a stale tab never keeps trying to overwrite', async () => {
    const { saver, states, calls } = rig()
    const bs = boards(3)
    saver.adopt(bs[0]!, true)
    saver.queue(bs[1]!)
    await tick(250)
    calls[0]!.reject(new SaveConflict('newer revision saved by another tab'))
    await tick(0)
    expect(states.at(-1)).toBe('conflict')
    expect(saver.dirty).toBe(true)
    saver.queue(bs[2]!)
    saver.retry()
    await saver.flush()
    await tick(1000)
    expect(calls).toHaveLength(1)
    expect(states.at(-1)).toBe('conflict')
    // adopting a board (reload / replace) clears the halt
    saver.adopt(bs[2]!, true)
    saver.queue(bs[2]!)
    await tick(250)
    expect(calls).toHaveLength(2)
  })
  it('honours a custom delay', async () => {
    const { saver, calls } = rig(20)
    saver.queue(boards(1)[0]!)
    await tick(19)
    expect(calls).toHaveLength(0)
    await tick(2)
    expect(calls).toHaveLength(1)
  })
})

describe('Saver against IndexedDB', () => {
  it('two savers on one board: the stale one ends in conflict and the stored board is the fresh one', async () => {
    const s = new Session('bshared')
    s.add([box('a', 0, 0, 10, 10)])
    await writeBoard(s.board, 'seed', null, { makeCurrent: true })
    const statesA: SaveState[] = [], statesB: SaveState[] = []
    const a = new Saver((x) => statesA.push(x), writeBoard, 1), b = new Saver((x) => statesB.push(x), writeBoard, 1)
    a.adopt(s.board, true)
    b.adopt(s.board, true)
    const tabB = new Session('bshared')
    tabB.board = s.board
    s.edit(move(s.board, ['a'], 5, 0))
    a.queue(s.board)
    await a.flush()
    expect(statesA.at(-1)).toBe('saved')
    tabB.edit(move(tabB.board, ['a'], 0, 77))
    b.queue(tabB.board)
    await b.flush()
    expect(statesB.at(-1)).toBe('conflict')
    expect(b.dirty).toBe(true)
    const got = await loadCurrent()
    expect(got.kind === 'ok' && got.board).toEqual(s.board)
  })
})
