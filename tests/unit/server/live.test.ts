// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { BoardError } from '../../../shared/contracts.ts'
import type { LiveEvent, LiveRequest } from '../../../shared/live.ts'
import { createServer, type BoardServer } from '../../../server/index.ts'
import { FixtureLive, LIVE_PROMPT, buildLiveMessage, type LiveEngine } from '../../../server/live.ts'
import { FixtureProvider } from '../../../server/providers/fixture.ts'

const request = (over: Partial<LiveRequest> = {}): LiveRequest => ({
  protocol: 1, runId: 'r1', boardId: 'b1', said: 'draw a cat', view: { x: 0, y: 0, w: 1400, h: 800 }, selection: [], recent: ['t1'],
  items: [{ id: 't1', kind: 'text', b: [10, 20, 120, 26], text: 'hello', by: 'you' }], omitted: 0, free: [{ x: 200, y: 0, w: 1200, h: 800 }], ...over,
})

let board: BoardServer | null = null
afterEach(async () => { await board?.close(); board = null })
async function start(live: LiveEngine | null): Promise<string> {
  board = createServer({ provider: new FixtureProvider(), live, log: () => {}, dev: false })
  return (await board.listen(0)).url
}
async function post(url: string, body: unknown): Promise<{ status: number; type: string | null; events: LiveEvent[]; raw: string }> {
  const res = await fetch(`${url}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const raw = await res.text()
  const events = res.ok ? raw.split('\n').filter(Boolean).map((l) => JSON.parse(l) as LiveEvent) : []
  return { status: res.status, type: res.headers.get('content-type'), events, raw }
}

describe('live collaborator endpoint', () => {
  it('advertises realtime only when an engine is present', async () => {
    const url = await start(new FixtureLive())
    expect((await (await fetch(`${url}/api/status`)).json()).realtime).toBe(true)
    await board!.close()
    const off = await start(null)
    expect((await (await fetch(`${off}/api/status`)).json()).realtime).toBeUndefined()
    expect((await post(off, request())).status).toBe(503)
  })

  it('streams validated operations as JSON lines and ends with a summary', async () => {
    const url = await start(new FixtureLive())
    const r = await post(url, request({ said: 'Tea' }))
    expect(r.status).toBe(200)
    expect(r.type).toMatch(/x-ndjson/)
    const ops = r.events.flatMap((e) => (e.t === 'op' ? [e.op] : []))
    expect(ops.map((o) => o.op)).toEqual(['say', 'frame', 'box', 'box', 'arrow'])
    expect(r.events.at(-1)).toMatchObject({ t: 'done', ops: 5 })
  })

  it('drops invalid lines, keeps the valid ones and reports a provider failure in the stream', async () => {
    const engine: LiveEngine = {
      label: 'T',
      async turn(_req, _signal, onText) {
        onText('{"op":"text","x":0,"y":0,"text":"kept"}\n{"op":"box","x":"oops"}\nplain words\n')
        throw new BoardError('RATE_LIMIT', true)
      },
      async warm() {},
      close() {},
    }
    const r = await post(await start(engine), request())
    expect(r.events.filter((e) => e.t === 'op')).toHaveLength(1)
    expect(r.events.at(-1)).toMatchObject({ t: 'error', code: 'RATE_LIMIT' })
  })

  it('rejects a malformed request before the model is asked', async () => {
    let asked = 0
    const engine: LiveEngine = { label: 'T', async turn() { asked++ }, async warm() {}, close() {} }
    const url = await start(engine)
    expect((await post(url, { ...request(), items: [{ id: 't1' }] })).status).toBe(400)
    expect((await post(url, { ...request(), extra: true })).status).toBe(400)
    expect(asked).toBe(0)
  })

  it('a new turn stops the one in progress', async () => {
    let aborted = false
    const engine: LiveEngine = {
      label: 'T',
      turn(req, signal, onText) {
        if (req.runId === 'slow') return new Promise((_, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new BoardError('CANCELLED')) }))
        onText('{"op":"say","text":"second"}\n')
        return Promise.resolve()
      },
      async warm() {},
      close() {},
    }
    const url = await start(engine)
    const slow = post(url, request({ runId: 'slow' }))
    await new Promise((r) => setTimeout(r, 50))
    const fast = await post(url, request({ runId: 'fast' }))
    expect(fast.events[0]).toMatchObject({ t: 'op', op: { op: 'say', text: 'second' } })
    expect((await slow).events.at(-1)).toMatchObject({ t: 'error', code: 'CANCELLED' })
    expect(aborted).toBe(true)
  })
})

describe('live prompt', () => {
  it('describes every operation the validator accepts', () => {
    for (const op of ['say', 'frame', 'box', 'text', 'arrow', 'path', 'svg', 'plot', 'edit', 'move', 'style', 'delete']) expect(LIVE_PROMPT).toContain(`"op":"${op}"`)
  })
  it('builds a compact turn message with the scene as data', () => {
    const msg = buildLiveMessage(request({ saidItemId: 't1', pointer: { x: 5, y: 6 } }))
    expect(msg).toContain('SAID: "draw a cat"')
    expect(msg).toContain('SAID ITEM: t1')
    expect(msg).toContain('POINTER: [5,6]')
    expect(msg).toContain('{"id":"t1","kind":"text","b":[10,20,120,26],"text":"hello","by":"you"}')
    expect(buildLiveMessage(request({ said: '  ' }))).toContain('SAID: (nothing: your turn)')
  })
})
