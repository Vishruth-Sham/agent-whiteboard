import { describe, expect, it } from 'vitest'
import { duplicate, move, setText } from '../../../src/board/commands.ts'
import { undo } from '../../../src/board/history.ts'
import { SCHEMA_VERSION, emptyBoard, newId, parseBoard, type Board } from '../../../src/board/types.ts'
import { M, Session, agentStyle, arrow, bound, box, circle, ellipse, ink, onArrow, pt, text } from '../helpers.ts'

function rich(): Board {
  const s = new Session('board_1')
  s.add([text('q', -200.5, -100.25, 'why **these** weights? $e^x$'), box('a', 0, 0, 100, 60, { groupId: 'g1', style: { ink: '#23282D', fill: '#FFEEAA', strokeWidth: 2 } }), ellipse('e', 400, 0, 120, 80), ink('loop', circle(50, 30, 90))])
  s.add([arrow('ae', bound('a', 'e'), bound('e'), { label: 'feeds', bends: [{ x: 250, y: -40 }], dash: true })])
  s.agent([text('ans', 600, 0, 'Because.', { style: agentStyle(), role: 'answer', relatesTo: ['q'], format: 'math' }), arrow('rider', bound('ans'), onArrow('ae', 0.4), { style: agentStyle() })], 'run_1', 'Demo')
  s.edit(move(s.board, ['ans'], 10, 10))
  s.edit(setText(s.board, 'q', 'why?'))
  s.edit(duplicate(s.board, ['ans'], M).changes)
  const u = undo(s.board, s.history)!
  return u.board
}
const json = (b: unknown) => JSON.parse(JSON.stringify(b))
const bad = (mutate: (doc: any) => void, reason?: RegExp) => {
  const doc = json(rich())
  mutate(doc)
  const r = parseBoard(doc)
  expect(r.ok).toBe(false)
  if (!r.ok && reason) expect(r.reason).toMatch(reason)
}

describe('parseBoard', () => {
  it('round-trips a board through JSON exactly', () => {
    const b = rich()
    const r = parseBoard(json(b))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.board).toEqual(json(b))
    expect(r.board.order).toEqual(b.order)
    expect(r.board.lastApplied).toEqual(b.lastApplied)
    expect(r.board.recentChanges).toEqual(b.recentChanges)
    expect(r.board.items.rider).toMatchObject({ to: { type: 'onArrow', itemId: 'ae', t: 0.4 } })
    expect(r.board.items.ans!.attribution.origin.providerLabel).toBe('Demo')
    // and again: parsing is idempotent
    const again = parseBoard(json(r.board))
    expect(again.ok && again.board).toEqual(r.board)
  })
  it('accepts an empty board and does not mutate its input', () => {
    const e = emptyBoard('b0')
    expect(parseBoard(json(e))).toEqual({ ok: true, board: e })
    const doc = json(rich())
    const copy = json(doc)
    parseBoard(doc)
    expect(doc).toEqual(copy)
  })
  it('rejects things that are not boards', () => {
    for (const v of [null, undefined, 42, 'board', [], [rich()], {}, { schemaVersion: '1' }]) {
      const r = parseBoard(v)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toBe('Not a board file.')
    }
  })
  it('rejects a newer schema version without touching the content', () => {
    bad((d) => { d.schemaVersion = SCHEMA_VERSION + 1 }, /newer version/)
    bad((d) => { d.schemaVersion = 99 }, /newer version/)
  })
  it('rejects unsupported older or nonsense versions', () => {
    bad((d) => { d.schemaVersion = 0 }, /Unsupported/)
    bad((d) => { d.schemaVersion = -3 }, /Unsupported/)
    bad((d) => { d.schemaVersion = 0.5 })
    bad((d) => { d.schemaVersion = NaN })
  })
  it('rejects reserved and malformed ids', () => {
    for (const id of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf']) {
      // as an item key (JSON.parse makes "__proto__" an own property, exactly as an imported file would)
      const doc = json(rich())
      const src = JSON.stringify(doc).replaceAll('"q"', JSON.stringify(id))
      expect(parseBoard(JSON.parse(src)).ok, id).toBe(false)
      bad((d) => { d.id = id })
      bad((d) => { d.items.ans.groupId = id })
      bad((d) => { d.items.ans.relatesTo = [id] })
      bad((d) => { d.items.ae.from = { type: 'bound', itemId: id, side: 'auto' } })
      bad((d) => { d.order.push(id) })
    }
    bad((d) => { d.id = 'has space' })
    bad((d) => { d.id = '' })
    bad((d) => { d.id = 'x'.repeat(65) })
    bad((d) => { d.items.q.id = 'other' }) // key and id disagree
    bad((d) => { d.items['<script>'] = { ...d.items.q, id: '<script>' }; d.order.push('<script>') })
  })
  it('a polluted prototype cannot smuggle items in', () => {
    const doc = json(rich())
    const ghost = { ...doc.items.q, id: 'ghost' }
    Object.setPrototypeOf(doc.items, { ghost })
    doc.order.push('ghost')
    expect(parseBoard(doc).ok).toBe(false)
  })
  it('rejects duplicate and missing order ids', () => {
    bad((d) => { d.order.push('q') }, /broken references/)
    bad((d) => { d.order[0] = d.order[1] }, /broken references/)
    bad((d) => { d.order.pop() }, /broken references/)
    bad((d) => { d.order.push('nope') }, /broken references/)
    bad((d) => { d.order[0] = 'nope' }, /broken references/)
    bad((d) => { delete d.items.loop }, /broken references/)
    bad((d) => { d.order = [] })
  })
  it('rejects non-finite and out-of-range numbers', () => {
    for (const v of [NaN, Infinity, -Infinity, null, '12']) {
      bad((d) => { d.items.q.at.x = v })
      bad((d) => { d.items.a.box.y = v })
      bad((d) => { d.items.loop.points[3].y = v })
      bad((d) => { d.items.ae.bends[0].x = v })
      bad((d) => { d.items.q.fontSize = v })
      bad((d) => { d.items.q.style.strokeWidth = v })
      bad((d) => { d.revision = v })
    }
    bad((d) => { d.items.rider.to.t = 1.5 })
    bad((d) => { d.items.rider.to.t = -0.1 })
    bad((d) => { d.revision = 1.5 })
    bad((d) => { d.revision = -1 })
    bad((d) => { d.items.q.width = 1e9 })
    bad((d) => { d.items.q.fontSize = 0 })
  })
  it('rejects zero-size and negative shapes and empty ink', () => {
    bad((d) => { d.items.a.box.w = 0 })
    bad((d) => { d.items.a.box.h = 0 })
    bad((d) => { d.items.e.box.w = -10 })
    bad((d) => { d.items.e.box.h = 0 })
    bad((d) => { d.items.loop.points = [] })
  })
  it('rejects dangling and illegal endpoints', () => {
    bad((d) => { d.items.ae.to = { type: 'bound', itemId: 'gone', side: 'auto' } }, /broken references/)
    bad((d) => { d.items.rider.to = { type: 'onArrow', itemId: 'gone', t: 0.5 } }, /broken references/)
    bad((d) => { d.items.rider.to = { type: 'bound', itemId: 'ae', side: 'auto' } }, /broken references/)
    bad((d) => { d.items.rider.to = { type: 'onArrow', itemId: 'rider', t: 0.5 } }, /broken references/)
    bad((d) => { d.items.rider.to = { type: 'onArrow', itemId: 'a', t: 0.5 } }, /broken references/)
    bad((d) => { d.items.ae.to = { type: 'onArrow', itemId: 'rider', t: 0.5 } }, /broken references/)
    bad((d) => { d.items.ae.to = { type: 'bound', itemId: 'e', side: 'diagonal' } })
    bad((d) => { d.items.ae.to = { type: 'teleport', itemId: 'e' } })
    // deleting a target without freezing its arrows is caught
    bad((d) => { delete d.items.e; d.order = d.order.filter((x: string) => x !== 'e') }, /broken references/)
  })
  it('rejects stamps and revisions from the future, and origin mismatches', () => {
    const rev = rich().revision
    for (const k of ['origin', 'lastAction', 'content', 'geometry', 'style']) bad((d) => { d.items.q.attribution[k].revision = rev + 1 }, /broken references/)
    bad((d) => { d.items.q.modifiedRev = rev + 5 })
    bad((d) => { d.items.q.createdRev = d.items.q.modifiedRev + 1 })
    bad((d) => { d.revision = 0 })
    bad((d) => { d.items.ans.createdBy = 'human' }) // origin says agent
    bad((d) => { d.items.q.attribution.origin.actorId = 'agent:board' })
    bad((d) => { d.items.q.attribution.origin.actorId = 'human:mallory' })
    bad((d) => { d.items.q.attribution.content.action = 'hack' })
    bad((d) => { delete d.items.q.attribution })
    bad((d) => { delete d.items.q.attribution.geometry })
    bad((d) => { d.items.ans.attribution.origin.providerLabel = 'x'.repeat(25) })
  })
  it('rejects unknown keys at every level', () => {
    bad((d) => { d.extra = 1 })
    bad((d) => { d.selection = ['q'] })
    bad((d) => { d.camera = { pan: { x: 0, y: 0 }, zoom: 1 } })
    bad((d) => { d.items.q.onclick = 'alert(1)' })
    bad((d) => { d.items.q.at.z = 0 })
    bad((d) => { d.items.q.style.shadow = true })
    bad((d) => { d.items.q.attribution.note = 'x' })
    bad((d) => { d.items.q.attribution.origin.ip = '1.2.3.4' })
    bad((d) => { d.items.a.box.rx = 4 })
    bad((d) => { d.items.ae.from.extra = 1 })
    bad((d) => { d.items.a.points = [{ x: 0, y: 0 }] })
    bad((d) => { d.lastApplied.note = 'x' })
    bad((d) => { d.recentChanges[0].transcript = 'x' })
    bad((d) => { d.recentChanges[0].changes[0].before = {} })
  })
  it('rejects wrong kinds, bad colours, oversized fields and malformed logs', () => {
    bad((d) => { d.items.q.kind = 'image' })
    bad((d) => { d.items.q.format = 'html' })
    bad((d) => { d.items.q.style.ink = 'red' })
    bad((d) => { d.items.q.style.ink = 'url(javascript:1)' })
    bad((d) => { d.items.q.source = 'x'.repeat(8001) })
    bad((d) => { d.items.ae.label = 'x'.repeat(121) })
    bad((d) => { d.items.ae.bends = Array.from({ length: 9 }, () => ({ x: 0, y: 0 })) })
    bad((d) => { d.title = 'x'.repeat(201) })
    bad((d) => { d.items.q.role = 'boss' })
    bad((d) => { d.recentChanges = Array.from({ length: 201 }, () => d.recentChanges[0]) })
    bad((d) => { d.recentChanges[0].actorId = 'someone' })
    bad((d) => { d.lastApplied.capturedRev = -1 })
    bad((d) => { d.items = [] })
    bad((d) => { delete d.recentChanges })
    bad((d) => { delete d.title })
  })
  it('drops dangling relatesTo hints instead of rejecting', () => {
    const doc = json(rich())
    doc.items.ans.relatesTo = ['q', 'longgone', 'ans']
    const r = parseBoard(doc)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.board.items.ans!.relatesTo).toEqual(['q'])
  })
  it('newId makes short unique tokens that validate', () => {
    const ids = new Set(Array.from({ length: 500 }, () => newId('i')))
    expect(ids.size).toBe(500)
    for (const id of ids) expect(id).toMatch(/^i[a-z0-9]{8}$/)
    const s = new Session(newId('b'))
    s.add([box(newId(), 0, 0, 1, 1), arrow(newId(), pt(0, 0), pt(1, 1))])
    expect(parseBoard(json(s.board)).ok).toBe(true)
  })
})
