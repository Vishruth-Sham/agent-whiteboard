// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { AskRequestSchema, BoardError, ProposalSchema, checkProposal, type AskRequest } from '../../../shared/contracts.ts'
import { FixtureProvider, fixtureControl, fixturePropose, resetFixtureControl } from '../../../server/providers/fixture.ts'
import { inkItem, makeRequest, textItem, walkthrough } from './png.ts'

const provider = new FixtureProvider()
const live = () => new AbortController().signal
const ids = (req: AskRequest) => new Set(req.objects.map((o) => o.id))

async function ask(req: AskRequest) {
  expect(AskRequestSchema.safeParse(req).success).toBe(true)
  const raw = await provider.propose(req, live())
  const check = checkProposal(raw, ids(req))
  if (!check.ok) throw new Error(`rejected: ${check.reason}`)
  return check.proposal
}

afterEach(resetFixtureControl)

describe('fixture provider', () => {
  it('is labelled Demo', () => {
    expect(provider.label).toBe('Demo')
  })

  it.each(['Why do we need separate Q and V in attention?', 'Why separate Q and V? I know dot products.', 'q and v in attention'])(
    'scene A for %s',
    async (question) => {
      const req = makeRequest([textItem('q1', question)], ['q1'])
      const p = await ask(req)
      expect(p.anchorId).toBe('q1')
      expect(p.side).toBe('below')
      expect(p.links).toEqual([])
      expect(p.blocks.every((b) => b.col === 0)).toBe(true)
      expect(p.blocks.map((b) => b.row)).toEqual([0, 1, 2, 3, 4, 5, 6])
      const c = p.blocks.map((b) => b.content)
      expect(c[0]).toBe('Q helps decide how much to read from each token. V supplies what gets mixed.')
      expect(p.blocks[1]!.role).toBe('assumption')
      expect(c).toContain('Scaled query–key scores are [ln 3, 0].')
      expect(c).toContain('Softmax gives weights [0.75, 0.25].')
      expect(c).toContain('Values are [8, 4].')
      const sum = p.blocks.find((b) => b.visual === 'math')
      expect(sum?.content).toBe('0.75 \\times 8 + 0.25 \\times 4 = 7')
      expect(c.at(-1)).toMatch(/^Tying projections is possible/)
    },
  )

  it('scene B from "Why these weights?" anchors on the nearest weights object', async () => {
    const q = textItem('q2', 'Why these weights?', 165)
    const req = makeRequest([textItem('q1', 'Why separate Q and V?'), ...walkthrough(), inkItem('loop', { x: -5, y: 150, w: 320, h: 50 }), q], ['q2'])
    const p = await ask(req)
    expect(p.anchorId).toBe('weights')
    const all = p.blocks.map((b) => b.content).join(' ')
    expect(all).toContain('e^{\\ln 3} = 3')
    expect(all).toContain('e^{0} = 1')
    expect(all).toContain('3+1')
    expect(all).not.toMatch(/query vector|q\s*=\s*\[/i)
    expect(p.links).toHaveLength(1)
    expect(p.links[0]).toMatchObject({ from: `new:${p.blocks.at(-1)!.key}`, to: 'item:weights', style: 'leader' })
    expect(p.links[0]!.label.length).toBeGreaterThan(0)
  })

  it('scene B prefers a non-question, non-ink object in the primary focus', async () => {
    const req = makeRequest([...walkthrough(), inkItem('loop', { x: 0, y: 230, w: 300, h: 40 }), textItem('q2', '?', 400)], ['q2', 'loop', 'output'])
    const p = await ask(req)
    expect(p.anchorId).toBe('output')
    expect(p.links[0]!.to).toBe('item:output')
  })

  it('scene B from an ink-only focus, and from a bare "why?"', async () => {
    const scene = [textItem('q1', 'Why separate Q and V?'), ...walkthrough(), inkItem('loop', { x: 0, y: 150, w: 300, h: 40 })]
    expect((await ask(makeRequest(scene, ['loop']))).anchorId).toBe('weights')
    const why = textItem('q2', 'why?', 170)
    expect((await ask(makeRequest([...scene, why], ['q2']))).anchorId).toBe('weights')
  })

  it('a bare "?" without the walkthrough needs a live model', async () => {
    const p = await ask(makeRequest([textItem('q1', '?'), textItem('n1', 'photosynthesis')], ['q1']))
    expect(p.blocks).toHaveLength(1)
    expect(p.blocks[0]!.role).toBe('uncertainty')
  })

  it.each([
    ['Values are [8, 12].', '0.75 × 8 + 0.25 × 12 = 9.'],
    ['Values are [8, 16].', '0.75 × 8 + 0.25 × 16 = 10.'],
    ['Values are [ 2 ,5 ].', '0.75 × 2 + 0.25 × 5 = 2.75.'],
  ])('scene C recomputes from %s', async (values, expected) => {
    const scene = walkthrough(values)
    const edited = scene.find((o) => o.id === 'values')!
    Object.assign(edited, { contentBy: 'human', lastEditedBy: 'human', lastActionKind: 'editContent', previousSource: 'Values are [8, 4].' })
    const req = makeRequest([...scene, textItem('q3', 'Same weights?', 300)], ['q3'])
    const p = await ask(req)
    expect(p.blocks[0]!.role).toBe('answer')
    expect(p.blocks[0]!.content).toBe(`Yes, if Q and K stay fixed. The updated output is ${expected}`)
    const correction = p.blocks.find((b) => b.role === 'correction')
    expect(correction?.content).toMatch(/7 .*earlier values \[8, 4\]/)
    const assumption = p.blocks.find((b) => b.role === 'assumption')
    expect(assumption?.content).toMatch(/V directly/)
    expect(assumption?.content).toMatch(/upstream token representation/)
    expect(p.links).toEqual([{ from: `new:${correction!.key}`, to: 'item:output', label: 'used the earlier values', style: 'leader' }])
  })

  it('scene C without a values line does not invent numbers', async () => {
    const p = await ask(makeRequest([textItem('q3', 'same weights?')], ['q3']))
    expect(p.blocks).toHaveLength(1)
    expect(p.blocks[0]!.role).toBe('uncertainty')
    expect(p.blocks[0]!.content).not.toMatch(/= \d/)
  })

  it('scene D compares two aligned columns', async () => {
    const req = makeRequest([...walkthrough('Values are [8, 12].'), textItem('q4', 'so Q is the information returned?', 320)], ['q4'])
    const p = await ask(req)
    expect(p.intent).toBe('compare')
    const col0 = p.blocks.filter((b) => b.col === 0)
    const col1 = p.blocks.filter((b) => b.col === 1)
    expect(col1.length).toBeGreaterThanOrEqual(2)
    const mathRows = p.blocks.filter((b) => b.visual === 'math')
    expect(mathRows.map((b) => b.content)).toEqual(['0.75 \\times 8 + 0.25 \\times 12 = 9', '0.25 \\times 8 + 0.75 \\times 12 = 11'])
    expect(mathRows[0]!.row).toBe(mathRows[1]!.row)
    expect(mathRows.map((b) => b.col)).toEqual([0, 1])
    const all = p.blocks.map((b) => b.content).join(' ')
    expect(all).toMatch(/illustrative/)
    expect(all).toMatch(/Q influences the weights/)
    expect(all).toMatch(/V supplies the content/)
    expect(all).toContain('[8, 12]')
    expect(col0.some((b) => b.content.includes('[0.75, 0.25]'))).toBe(true)
    expect(col1.some((b) => b.content.includes('[0.25, 0.75]'))).toBe(true)
  })

  it('anything else says it needs a live model', async () => {
    const req = makeRequest([textItem('q1', 'Why separate Q and V?'), ...walkthrough(), textItem('q9', 'Explain the French Revolution', 500)], ['q9'])
    const p = await ask(req)
    expect(p.anchorId).toBe('q9')
    expect(p.blocks).toHaveLength(1)
    expect(p.blocks[0]!.role).toBe('uncertainty')
    expect(p.blocks[0]!.content).toMatch(/needs a live model/)
  })

  it('an old question in the scene does not answer for a new unknown one', () => {
    const req = makeRequest([textItem('q1', 'Why separate Q and V?'), textItem('q9', 'What is a transformer?', 500)], ['q9'], {
      focus: { mode: 'text', primaryIds: ['q9'], recentIds: ['q1', 'q9'], focusBounds: { x: 0, y: 0, w: 1, h: 1 } },
    })
    expect(fixturePropose(req).blocks[0]!.role).toBe('uncertainty')
  })

  describe('test hooks', () => {
    const req = () => makeRequest([textItem('q1', 'Why separate Q and V?')], ['q1'])

    it('sleep is abortable and rejects with CANCELLED', async () => {
      fixtureControl.sleepMs = 10_000
      const controller = new AbortController()
      const started = Date.now()
      const pending = provider.propose(req(), controller.signal)
      setTimeout(() => controller.abort(), 20)
      await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
      expect(Date.now() - started).toBeLessThan(2000)
    })

    it('an already aborted signal rejects at once', async () => {
      const controller = new AbortController()
      controller.abort()
      await expect(provider.propose(req(), controller.signal)).rejects.toBeInstanceOf(BoardError)
    })

    it('failCode throws that BoardError', async () => {
      fixtureControl.failCode = 'RATE_LIMIT'
      await expect(provider.propose(req(), live())).rejects.toMatchObject({ code: 'RATE_LIMIT', retryable: true })
    })

    it('malformed returns something the validator rejects', async () => {
      fixtureControl.malformed = true
      const r = req()
      const raw = await provider.propose(r, live())
      expect(ProposalSchema.safeParse(raw).success).toBe(false)
      expect(checkProposal(raw, ids(r)).ok).toBe(false)
    })
  })
})
