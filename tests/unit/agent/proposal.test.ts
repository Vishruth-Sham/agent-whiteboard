import { describe, expect, it } from 'vitest'
import { LIMITS, checkProposal, type Proposal } from '../../../shared/contracts.ts'

const ctx = new Set(['sum7', 'k1', 'arrow_1'])
/** The brief §11.3 example, verbatim. */
const example = (): any => ({
  protocol: 1,
  intent: 'explain',
  anchorId: 'sum7',
  side: 'right',
  blocks: [
    { key: 'b1', role: 'answer', visual: 'text', content: 'The first score gives three times the weight of the second.', row: 0, col: 0 },
    { key: 'b2', role: 'assumption', visual: 'text', content: 'Two unmasked keys. These are the scores after scaling.', row: 1, col: 0 },
    { key: 'b3', role: 'step', visual: 'math', content: 'e^{\\ln 3}=3,\\quad e^0=1', row: 2, col: 0 },
    { key: 'b4', role: 'step', visual: 'math', content: 'w=(3/4,1/4)=(0.75,0.25)', row: 3, col: 0 },
  ],
  links: [{ from: 'new:b4', to: 'item:sum7', label: 'weights used here', style: 'leader' }],
})
const block = (key: string, row: number, col = 0, content = 'x', extra: Record<string, unknown> = {}) => ({ key, role: 'step', visual: 'text', content, row, col, ...extra })
const reasonOf = (mutate: (p: any) => void, ids: ReadonlySet<string> = ctx): string => {
  const p = example()
  mutate(p)
  const r = checkProposal(p, ids)
  return r.ok ? 'ok' : r.reason
}

describe('checkProposal', () => {
  it('accepts the brief example and returns the parsed proposal', () => {
    const r = checkProposal(example(), ctx)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.proposal).toEqual(example() as Proposal)
    expect(checkProposal(JSON.parse(JSON.stringify(example())), new Set(['sum7'])).ok).toBe(true)
  })
  it('rejects non-objects', () => {
    for (const v of [null, undefined, 'text', 42, [], [example()], JSON.stringify(example())]) expect(checkProposal(v, ctx)).toEqual({ ok: false, reason: 'schema' })
  })
  it('rejects a wrong or missing protocol', () => {
    expect(reasonOf((p) => { p.protocol = 2 })).toBe('schema')
    expect(reasonOf((p) => { p.protocol = '1' })).toBe('schema')
    expect(reasonOf((p) => { delete p.protocol })).toBe('schema')
  })
  it('rejects extra keys anywhere', () => {
    expect(reasonOf((p) => { p.html = '<b>hi</b>' })).toBe('schema')
    expect(reasonOf((p) => { p.runId = 'r1' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].x = 100 })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].createdBy = 'human' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].style = { ink: '#000000' } })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].bends = [] })).toBe('schema')
    expect(reasonOf((p) => { p.actions = [{ type: 'deleteAll' }] })).toBe('schema')
  })
  it('rejects missing fields and unknown enum values', () => {
    expect(reasonOf((p) => { delete p.links })).toBe('schema')
    expect(reasonOf((p) => { delete p.blocks[0].role })).toBe('schema')
    expect(reasonOf((p) => { p.intent = 'destroy' })).toBe('schema')
    expect(reasonOf((p) => { p.side = 'center' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].visual = 'image' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].role = 'system' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].style = 'wavy' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks = []; p.links = [] })).toBe('empty') // nothing to add and nothing to change
  })
  it('rejects an anchor that is not in the captured context', () => {
    expect(reasonOf((p) => { p.anchorId = 'elsewhere' })).toBe('anchor')
    expect(reasonOf(() => undefined, new Set(['k1']))).toBe('anchor')
    expect(reasonOf((p) => { p.anchorId = '__proto__' })).toBe('schema')
    expect(reasonOf((p) => { p.anchorId = 'new:b1' })).toBe('schema')
  })
  it('rejects broken new: and item: references', () => {
    expect(reasonOf((p) => { p.links[0].from = 'new:b9' })).toBe('unresolved block')
    expect(reasonOf((p) => { p.links[0].to = 'item:ghost' })).toBe('unresolved item')
    expect(reasonOf((p) => { p.links.push({ from: 'item:ghost', to: 'new:b1', label: '', style: 'arrow' }) })).toBe('unresolved item')
    expect(reasonOf((p) => { p.links[0].to = 'sum7' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].to = 'item:' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].from = 'b4' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].from = 'new:b-4' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].to = 'url:https://example.com' })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].to = 'item:toString' })).toBe('unresolved item')
  })
  it('rejects self links and links between two existing items', () => {
    expect(reasonOf((p) => { p.links[0] = { from: 'new:b1', to: 'new:b1', label: '', style: 'arrow' } })).toBe('self link')
    expect(reasonOf((p) => { p.links[0] = { from: 'item:sum7', to: 'item:k1', label: '', style: 'arrow' } })).toBe('link between existing items')
    expect(reasonOf((p) => { p.links[0] = { from: 'item:sum7', to: 'item:sum7', label: '', style: 'arrow' } })).not.toBe('ok')
  })
  it('accepts links in either direction, between new blocks, cycles, and to an existing arrow', () => {
    expect(reasonOf((p) => {
      p.links = [
        { from: 'item:k1', to: 'new:b1', label: '', style: 'arrow' },
        { from: 'new:b1', to: 'new:b2', label: 'so', style: 'arrow' },
        { from: 'new:b2', to: 'new:b1', label: 'and back', style: 'dashed' },
        { from: 'new:b3', to: 'item:arrow_1', label: '', style: 'leader' },
      ]
    })).toBe('ok')
  })
  it('rejects duplicate keys, cells and links', () => {
    expect(reasonOf((p) => { p.blocks[1].key = 'b1' })).toBe('duplicate key')
    expect(reasonOf((p) => { p.blocks[1].row = 0 })).toBe('duplicate cell')
    expect(reasonOf((p) => { p.blocks[1].row = 0; p.blocks[1].col = 1 })).toBe('ok')
    expect(reasonOf((p) => { p.links.push({ ...p.links[0], label: 'again' }) })).toBe('duplicate link')
  })
  it('rejects out-of-range or non-integer grid cells and bad keys', () => {
    expect(reasonOf((p) => { p.blocks[0].row = 12 })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].row = -1 })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].row = 1.5 })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].col = 2 })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].col = '0' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].row = 11 })).toBe('ok')
    expect(reasonOf((p) => { p.blocks[0].key = 'has space' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].key = 'k'.repeat(13) })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].key = '' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].key = '__proto__' })).toBe('schema')
  })
  it('rejects oversized blocks, labels and totals', () => {
    expect(LIMITS).toMatchObject({ blockChars: 360, labelChars: 56, outputChars: 2400, blocks: 12, links: 16 })
    expect(reasonOf((p) => { p.blocks[0].content = 'x'.repeat(360) })).toBe('ok')
    expect(reasonOf((p) => { p.blocks[0].content = 'x'.repeat(361) })).toBe('schema')
    expect(reasonOf((p) => { p.links[0].label = 'l'.repeat(56) })).toBe('ok')
    expect(reasonOf((p) => { p.links[0].label = 'l'.repeat(57) })).toBe('schema')
    // each block within its own limit, the total over 2,400
    const seven = (n: number) => (p: any) => { p.blocks = Array.from({ length: 7 }, (_, i) => block(`k${i}`, i, 0, 'y'.repeat(n))); p.links = [] }
    expect(reasonOf(seven(342))).toBe('ok') // 2,394
    expect(reasonOf(seven(343))).toBe('too long') // 2,401
    // labels count towards the total
    expect(reasonOf((p) => { p.blocks = Array.from({ length: 7 }, (_, i) => block(`k${i}`, i, 0, 'y'.repeat(340))); p.links = [{ from: 'new:k0', to: 'new:k1', label: 'l'.repeat(21), style: 'arrow' }] })).toBe('too long')
    expect(reasonOf((p) => { p.blocks = Array.from({ length: 7 }, (_, i) => block(`k${i}`, i, 0, 'y'.repeat(340))); p.links = [{ from: 'new:k0', to: 'new:k1', label: 'l'.repeat(20), style: 'arrow' }] })).toBe('ok')
  })
  it('rejects more than 12 blocks and more than 16 links', () => {
    expect(reasonOf((p) => { p.blocks = Array.from({ length: 12 }, (_, i) => block(`k${i}`, i)); p.links = [] })).toBe('ok')
    expect(reasonOf((p) => { p.blocks = Array.from({ length: 13 }, (_, i) => block(`k${i}`, i % 12, i < 12 ? 0 : 1)); p.links = [] })).toBe('schema')
    const links = (n: number) => (p: any) => {
      p.blocks = Array.from({ length: 12 }, (_, i) => block(`k${i}`, i))
      p.links = Array.from({ length: n }, (_, i) => ({ from: `new:k${i % 12}`, to: `new:k${(i + 1 + Math.floor(i / 12)) % 12}`, label: '', style: 'arrow' }))
    }
    expect(reasonOf(links(16))).toBe('ok')
    expect(reasonOf(links(17))).toBe('schema')
  })
  it('rejects empty and whitespace-only blocks', () => {
    expect(reasonOf((p) => { p.blocks[0].content = '' })).toBe('schema')
    expect(reasonOf((p) => { p.blocks[0].content = '  \n\t ' })).toBe('empty block')
  })
  it('rejects unsafe markup in blocks and labels', () => {
    const unsafe = [
      '<script>alert(1)</script>', '< script >x', '</SCRIPT>', '<ScRiPt src=x>', '<iframe src="x">', '<img src=x onerror=alert(1)>', '<svg onload=x>', '<a href="x">link</a>',
      '<style>*{}</style>', '<object data=x>', '<embed src=x>', '<link rel=x>',
      'click javascript:alert(1)', 'JAVASCRIPT:void(0)',
      '\\href{https://evil.example}{x}', '\\url{https://evil.example}', '\\htmlClass{a}{b}', '\\htmlStyle{color:red}{x}', '\\includegraphics{x.png}', '\\def\\x{1}', '\\newcommand{\\x}{1}', '\\input{file}',
    ]
    for (const u of unsafe) {
      expect(reasonOf((p) => { p.blocks[2].content = u }), u).toBe('unsafe markup')
      expect(reasonOf((p) => { p.blocks[0].content = `Before ${u} after` }), u).toBe('unsafe markup')
      if (u.length <= 56) expect(reasonOf((p) => { p.links[0].label = u }), u).toBe('unsafe markup')
    }
  })
  it('ordinary text and TeX are not mistaken for markup', () => {
    const fine = ['e^{\\ln 3}=3,\\quad e^0=1', '\\frac{QK^T}{\\sqrt{d_k}}', 'Uses **bold** and `code` and $x_i$.', 'if x < 3 then y > 2', '\\text{softmax}(z)_i = \\frac{e^{z_i}}{\\sum_j e^{z_j}}', 'a \\rightarrow b, 50% of the time', 'See https://example.com for more']
    for (const f of fine) expect(reasonOf((p) => { p.blocks[2].content = f }), f).toBe('ok')
  })
  it('a clarification is a single question block with at most two leaders', () => {
    const clarify = (blocks: number, links: number) => (p: any) => {
      p.intent = 'clarify'
      p.blocks = Array.from({ length: blocks }, (_, i) => block(`c${i}`, i, 0, 'Which one do you mean?', { role: 'question' }))
      p.links = ['item:sum7', 'item:k1', 'item:arrow_1'].slice(0, links).map((to) => ({ from: 'new:c0', to, label: '', style: 'leader' }))
    }
    expect(reasonOf(clarify(1, 0))).toBe('ok')
    expect(reasonOf(clarify(1, 2))).toBe('ok')
    expect(reasonOf(clarify(2, 0))).toBe('clarify shape')
    expect(reasonOf(clarify(1, 3))).toBe('clarify shape')
    // the same shapes are fine for other intents
    expect(reasonOf((p) => { clarify(2, 0)(p); p.intent = 'explain' })).toBe('ok')
  })
  it('never repairs: one bad block rejects the whole proposal and the input is left untouched', () => {
    const p = example()
    p.blocks[3].content = '<script>1</script>'
    const copy = JSON.parse(JSON.stringify(p))
    expect(checkProposal(p, ctx).ok).toBe(false)
    expect(p).toEqual(copy)
  })
})

import { checkProposal as check2 } from '../../../shared/contracts.ts'
import { describe as d2, expect as e2, it as it2 } from 'vitest'
d2('checkProposal markup false positives', () => {
  const mk = (content: string) => ({ protocol: 1, intent: 'explain', anchorId: 'a1', side: 'auto', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content, row: 0, col: 0 }], links: [] })
  it2('accepts inequalities that look like tags', () => {
    for (const c of ['0 < a < 1', 'x<a and a>b', 'p < link budget']) e2(check2(mk(c), new Set(['a1'])).ok, c).toBe(true)
  })
  it2('still rejects real tags', () => {
    for (const c of ['<script>x</script>', '<a href="x">y</a>', '<img src=x>', 'javascript:alert(1)']) e2(check2(mk(c), new Set(['a1'])).ok, c).toBe(false)
  })
})

describe('edits to existing objects', () => {
  const ids = new Set(['sum7', 'box1', 'arr1'])
  const base = { protocol: 1, intent: 'explain', anchorId: 'sum7', side: 'auto', blocks: [], links: [] }
  it('accepts an edit-only follow-up', () => {
    expect(checkProposal({ ...base, edits: [{ op: 'delete', id: 'arr1' }, { op: 'update', id: 'box1', content: 'FFN' }, { op: 'move', id: 'sum7', dx: 10, dy: -4 }] }, ids).ok).toBe(true)
  })
  it('rejects edits outside the scene, duplicates, unsafe text and links to deleted items', () => {
    const reason = (p: unknown) => { const c = checkProposal(p, ids); return c.ok ? 'ok' : c.reason }
    expect(reason({ ...base, edits: [{ op: 'delete', id: 'nope' }] })).toBe('unresolved edit')
    const kept = checkProposal({ ...base, edits: [{ op: 'delete', id: 'nope' }, { op: 'delete', id: 'arr1' }] }, ids)
    expect(kept.ok && kept.proposal.edits).toEqual([{ op: 'delete', id: 'arr1' }]) // unknown ids are dropped, the rest stands
    expect(reason({ ...base, edits: [{ op: 'delete', id: 'box1' }, { op: 'move', id: 'box1', dx: 1, dy: 1 }] })).toBe('duplicate edit')
    expect(reason({ ...base, edits: [{ op: 'update', id: 'box1', content: '<script>x</script>' }] })).toBe('unsafe markup')
    expect(reason({ ...base, blocks: [{ key: 'b', role: 'answer', visual: 'text', content: 'hi', row: 0, col: 0 }], links: [{ from: 'new:b', to: 'item:box1', label: '', style: 'arrow' }], edits: [{ op: 'delete', id: 'box1' }] })).toBe('unresolved item')
    expect(reason({ ...base, edits: [{ op: 'rename', id: 'box1' }] })).toBe('schema')
  })
})
