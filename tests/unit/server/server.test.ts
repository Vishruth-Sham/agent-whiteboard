// @vitest-environment node
import http from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  ApiErrorSchema,
  AskResponseSchema,
  BoardError,
  ERROR_COPY,
  LIMITS,
  StatusSchema,
  type AskRequest,
  type BoardProvider,
  type Proposal,
} from '../../../shared/contracts.ts'
import { createServer, readPngSize, selectProvider, type BoardServer, type ServerOptions } from '../../../server/index.ts'
import { FixtureProvider, resetFixtureControl } from '../../../server/providers/fixture.ts'
import { makePng, makeRequest, textItem } from './png.ts'

type Reply = { status: number; headers: http.IncomingHttpHeaders; text: string; json: any }

/** Raw HTTP so tests can set Host, Origin and Content-Length freely. */
function send(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string | number>; body?: string | Buffer; chunks?: Buffer[] } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: opts.headers, agent: false },
      (res) => {
        const parts: Buffer[] = []
        res.on('data', (c: Buffer) => parts.push(c))
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8')
          let json: unknown = null
          try {
            json = JSON.parse(text)
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json })
        })
      },
    )
    req.on('error', reject)
    if (opts.chunks) {
      for (const c of opts.chunks) req.write(c)
      req.end()
    } else req.end(opts.body)
  })
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const post = (port: number, body: unknown, headers: Record<string, string | number> = {}) =>
  send(port, { method: 'POST', path: '/api/ask', headers: { ...JSON_HEADERS, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })

const question = () => makeRequest([textItem('q1', 'Why separate Q and V?')], ['q1'])

function expectError(r: Reply, status: number, code: keyof typeof ERROR_COPY) {
  expect(r.status).toBe(status)
  const parsed = ApiErrorSchema.safeParse(r.json)
  expect(parsed.success).toBe(true)
  expect(r.json.error.code).toBe(code)
  expect(r.json.error.message).toBe(ERROR_COPY[code])
}

const open: BoardServer[] = []
const logs: string[] = []
async function boot(opts: ServerOptions = {}): Promise<{ board: BoardServer; port: number }> {
  const board = createServer({ env: {}, log: (l) => logs.push(l), ...opts })
  open.push(board)
  const { port } = await board.listen(0)
  return { board, port }
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((b) => b.close()))
  resetFixtureControl()
  logs.length = 0
})

/** A provider the test controls. */
function manualProvider() {
  const calls: Array<{ input: AskRequest; signal: AbortSignal }> = []
  let release: (p: Proposal) => void = () => {}
  let started: () => void = () => {}
  const onStart = new Promise<void>((r) => (started = r))
  const provider: BoardProvider = {
    label: 'Test',
    name: 'Manual test provider',
    propose(input, signal) {
      calls.push({ input, signal })
      started()
      return new Promise<Proposal>((resolve, reject) => {
        release = resolve
        signal.addEventListener('abort', () => reject(new BoardError('CANCELLED')))
      })
    },
  }
  return { provider, calls, onStart, release: (p: Proposal) => release(p) }
}

const answer = (anchorId: string, content = 'ok'): Proposal => ({
  protocol: 1,
  intent: 'explain',
  anchorId,
  side: 'below',
  blocks: [{ key: 'b1', role: 'answer', visual: 'text', content, row: 0, col: 0 }],
  links: [],
})

describe('GET /api/status', () => {
  it('reports demo mode for the default fixture provider', async () => {
    const { port } = await boot()
    const r = await send(port, { path: '/api/status' })
    expect(r.status).toBe(200)
    const s = StatusSchema.parse(r.json)
    expect(s).toMatchObject({ protocol: 1, mode: 'demo', providerLabel: 'Demo', configured: true })
    expect(r.headers['cache-control']).toBe('no-store')
  })

  it('reports live without secrets and without calling the provider', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider, env: { ANTHROPIC_API_KEY: 'sk-ant-very-secret' } })
    const r = await send(port, { path: '/api/status' })
    expect(StatusSchema.parse(r.json)).toMatchObject({ mode: 'live', providerLabel: 'Test', configured: true })
    expect(r.text).not.toContain('sk-ant')
    expect(m.calls).toHaveLength(0)
  })

  it('claude without credentials is unavailable, and ask never falls back to the fixture', async () => {
    const { port, board } = await boot({ env: { BOARD_PROVIDER: 'claude', HOME: '/home/someone' } })
    const s = StatusSchema.parse((await send(port, { path: '/api/status' })).json)
    expect(s).toMatchObject({ mode: 'unavailable', configured: false })
    expectError(await post(port, question()), 503, 'NOT_CONFIGURED')
    expect(board.stats.providerCalls).toBe(0)
  })

  it('selectProvider maps the environment', () => {
    expect(selectProvider({}).status.mode).toBe('demo')
    expect(selectProvider({ BOARD_PROVIDER: 'fixture' }).provider).toBeInstanceOf(FixtureProvider)
    expect(selectProvider({ BOARD_PROVIDER: 'claude' })).toMatchObject({ provider: null, status: { mode: 'unavailable' } })
    expect(selectProvider({ BOARD_PROVIDER: 'codex' })).toMatchObject({ status: { mode: 'live', providerLabel: 'Codex' } })
    const live = selectProvider({ BOARD_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k' })
    expect(live.status).toMatchObject({ mode: 'live', configured: true })
    expect(live.provider?.label).toBe('Claude')
    expect(selectProvider({ BOARD_PROVIDER: 'gpt' })).toMatchObject({ provider: null, status: { mode: 'unavailable' } })
    for (const env of [{}, { BOARD_PROVIDER: 'claude' }, { BOARD_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k' }, { BOARD_PROVIDER: 'x' }]) {
      expect(StatusSchema.safeParse(selectProvider(env).status).success).toBe(true)
    }
  })
})

describe('request gatekeeping', () => {
  it.each(['evil.example', 'evil.example:8787', '127.0.0.1.evil.example', 'localhost.evil.example:80', '0.0.0.0:8787'])(
    'rejects Host %s',
    async (host) => {
      const { port, board } = await boot()
      expect((await send(port, { path: '/api/status', headers: { Host: host } })).status).toBe(403)
      expectError(await post(port, question(), { Host: host }), 403, 'BAD_REQUEST')
      expect(board.stats.providerCalls).toBe(0)
    },
  )

  it.each(['localhost:5173', '127.0.0.1:8787', 'localhost'])('accepts Host %s', async (host) => {
    const { port } = await boot()
    expect((await send(port, { path: '/api/status', headers: { Host: host } })).status).toBe(200)
  })

  it.each(['https://evil.example', 'http://localhost.evil.example', 'null', 'file://', 'http://192.168.1.5:5173'])(
    'rejects Origin %s',
    async (origin) => {
      const { port, board } = await boot()
      expectError(await post(port, question(), { Origin: origin }), 403, 'BAD_REQUEST')
      expect((await send(port, { path: '/api/status', headers: { Origin: origin } })).status).toBe(403)
      expect(board.stats.providerCalls).toBe(0)
    },
  )

  it('accepts loopback origins and sends no CORS headers', async () => {
    const { port } = await boot()
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:4173']) {
      const r = await post(port, question(), { Origin: origin })
      expect(r.status).toBe(200)
      expect(r.headers['access-control-allow-origin']).toBeUndefined()
    }
  })

  it.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'application/jsonp'])('requires JSON, not %s', async (ct) => {
    const { port, board } = await boot()
    const r = await send(port, { method: 'POST', path: '/api/ask', headers: ct ? { 'Content-Type': ct } : {}, body: JSON.stringify(question()) })
    expectError(r, 400, 'BAD_REQUEST')
    expect(board.stats.providerCalls).toBe(0)
  })

  it('accepts a charset parameter', async () => {
    const { port } = await boot()
    expect((await post(port, question(), { 'Content-Type': 'application/json; charset=utf-8' })).status).toBe(200)
  })

  it('rejects other methods and unknown API routes', async () => {
    const { port } = await boot()
    expect((await send(port, { path: '/api/ask' })).status).toBe(405)
    expect((await send(port, { method: 'POST', path: '/api/status', headers: JSON_HEADERS, body: '{}' })).status).toBe(405)
    expect((await send(port, { path: '/api/nope' })).status).toBe(404)
    expect((await send(port, { path: '/' })).status).toBe(404)
  })

  it('rejects an oversized declared Content-Length before reading', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider })
    const r = await new Promise<Reply>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, method: 'POST', path: '/api/ask', agent: false, headers: { ...JSON_HEADERS, 'Content-Length': LIMITS.httpBytes + 1 } },
        (res) => {
          let text = ''
          res.on('data', (c) => (text += c))
          res.on('end', () => {
            resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: JSON.parse(text) })
            req.destroy()
          })
        },
      )
      req.on('error', reject)
      req.write('{"protocol":1,') // The reply must come without the rest of the body.
    })
    expectError(r, 413, 'CONTEXT_TOO_LARGE')
    expect(m.calls).toHaveLength(0)
  })

  it('rejects an oversized streamed body', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider })
    const mb = Buffer.alloc(1024 * 1024, 0x20)
    const r = await send(port, {
      method: 'POST',
      path: '/api/ask',
      headers: { ...JSON_HEADERS, 'Transfer-Encoding': 'chunked' },
      chunks: Array.from({ length: 8 }, () => mb),
    })
    expectError(r, 413, 'CONTEXT_TOO_LARGE')
    expect(m.calls).toHaveLength(0)
  })

  it.each([
    ['malformed JSON', '{"protocol":1,'],
    ['a JSON array', '[]'],
    ['an unknown field', JSON.stringify({ ...question(), extra: 1 })],
    ['a wrong protocol', JSON.stringify({ ...question(), protocol: 2 })],
    ['no crops', JSON.stringify({ ...question(), crops: [] })],
    ['a reserved id', JSON.stringify({ ...question(), runId: '__proto__' })],
  ])('rejects %s', async (_name, body) => {
    const { port, board } = await boot()
    expectError(await post(port, body), 400, 'BAD_REQUEST')
    expect(board.stats.providerCalls).toBe(0)
  })
})

describe('PNG checks', () => {
  const withCrop = (png: Buffer, width: number, height: number, n = 1) => {
    const req = question()
    req.crops = Array.from({ length: n }, () => ({ worldBounds: { x: 0, y: 0, w: 100, h: 50 }, width, height, pngBase64: png.toString('base64') }))
    return req
  }

  it('reads IHDR', () => {
    expect(readPngSize(makePng(8, 4))).toEqual({ width: 8, height: 4 })
    expect(readPngSize(Buffer.from('not a png at all, just some text that is long enough'))).toBeNull()
    expect(readPngSize(makePng(8, 4).subarray(0, 20))).toBeNull()
  })

  it('rejects a bad signature', async () => {
    const { port, board } = await boot()
    const jpegish = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)])
    expectError(await post(port, withCrop(jpegish, 8, 4)), 400, 'BAD_REQUEST')
    const corrupted = makePng(8, 4)
    corrupted[1] = 0x51
    expectError(await post(port, withCrop(corrupted, 8, 4)), 400, 'BAD_REQUEST')
    expectError(await post(port, withCrop(Buffer.from('<svg onload=alert(1)>'.padEnd(64)), 8, 4)), 400, 'BAD_REQUEST')
    expect(board.stats.providerCalls).toBe(0)
  })

  it('rejects declared dimensions that differ from IHDR', async () => {
    const { port, board } = await boot()
    expectError(await post(port, withCrop(makePng(8, 4), 4, 8)), 400, 'BAD_REQUEST')
    expectError(await post(port, withCrop(makePng(8, 4), 8, 5)), 400, 'BAD_REQUEST')
    expect(board.stats.providerCalls).toBe(0)
  })

  it('rejects an image larger than the long-edge limit', async () => {
    const { port } = await boot()
    const big = makePng(LIMITS.cropLongEdge + 1, 1)
    expectError(await post(port, withCrop(big, LIMITS.cropLongEdge + 1, 1)), 400, 'BAD_REQUEST')
  })

  it('rejects combined PNG bytes over the budget', async () => {
    const { port, board } = await boot()
    const png = makePng(8, 4)
    // Valid PNG with trailing padding: 2.2 MiB each, 4.4 MiB together.
    const padded = Buffer.concat([png, Buffer.alloc(Math.ceil(LIMITS.pngBytes * 0.55) - png.length)])
    expect((await post(port, withCrop(padded, 8, 4, 1))).status).toBe(200)
    expectError(await post(port, withCrop(padded, 8, 4, 2)), 413, 'CONTEXT_TOO_LARGE')
    expect(board.stats.providerCalls).toBe(1)
  })

  it('rejects scene text over the budget', async () => {
    const { port } = await boot()
    const req = makeRequest([textItem('q1', 'x'.repeat(9000)), textItem('q2', 'y'.repeat(9000))], ['q1'])
    expectError(await post(port, req), 413, 'CONTEXT_TOO_LARGE')
  })
})

describe('POST /api/ask', () => {
  it('returns the validated envelope from the request', async () => {
    const { port } = await boot()
    const req = question()
    const r = await post(port, req)
    expect(r.status).toBe(200)
    const body = AskResponseSchema.parse(r.json)
    expect(body).toMatchObject({ runId: req.runId, boardId: 'board1', capturedRev: 7 })
    expect(body.proposal.anchorId).toBe('q1')
    expect(Object.keys(r.json).sort()).toEqual(['boardId', 'capturedRev', 'proposal', 'runId'])
  })

  it('allows one run at a time', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider })
    const first = post(port, question())
    await m.onStart
    const second = await post(port, question())
    expectError(second, 409, 'BUSY')
    expect(second.json.error.retryable).toBe(true)
    expect(m.calls).toHaveLength(1)
    m.release(answer('q1'))
    expect((await first).status).toBe(200)
    // The slot is free again.
    const third = post(port, question())
    await new Promise((r) => setTimeout(r, 50))
    expect(m.calls).toHaveLength(2)
    m.release(answer('q1'))
    expect((await third).status).toBe(200)
  })

  it('rejects a repeated runId without calling the provider again', async () => {
    const { port, board } = await boot()
    const req = question()
    expect((await post(port, req)).status).toBe(200)
    expectError(await post(port, req), 400, 'BAD_REQUEST')
    expect(board.stats.providerCalls).toBe(1)
  })

  it('keeps the run-ID cache bounded', async () => {
    const { port, board } = await boot()
    const first = question()
    expect((await post(port, first)).status).toBe(200)
    for (let i = 0; i < 200; i++) expect((await post(port, question())).status).toBe(200)
    // The oldest ID has been evicted, so the cache did not grow past its bound.
    expect((await post(port, first)).status).toBe(200)
    expect(board.stats.providerCalls).toBe(202)
  })

  it('times out, aborts the provider and reports TIMEOUT', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider, timeoutMs: 60 })
    const r = await post(port, question())
    expectError(r, 504, 'TIMEOUT')
    expect(r.json.error.retryable).toBe(true)
    expect(m.calls[0]!.signal.aborted).toBe(true)
  })

  it('times out even when the provider ignores the signal', async () => {
    const deaf: BoardProvider = { label: 'Test', name: 'deaf', propose: () => new Promise<Proposal>(() => {}) }
    const { port } = await boot({ provider: deaf, timeoutMs: 60 })
    expectError(await post(port, question()), 504, 'TIMEOUT')
  })

  it('reads BOARD_TIMEOUT_MS from the environment', async () => {
    const m = manualProvider()
    const { port } = await boot({ provider: m.provider, env: { BOARD_TIMEOUT_MS: '40' } })
    expectError(await post(port, question()), 504, 'TIMEOUT')
  })

  it('aborts the provider when the client disconnects', async () => {
    const m = manualProvider()
    const { port, board } = await boot({ provider: m.provider })
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/ask', headers: JSON_HEADERS, agent: false })
    req.on('error', () => {})
    req.end(JSON.stringify(question()))
    await m.onStart
    expect(m.calls[0]!.signal.aborted).toBe(false)
    const aborted = new Promise<void>((r) => m.calls[0]!.signal.addEventListener('abort', () => r()))
    req.destroy()
    await aborted
    expect(m.calls[0]!.signal.aborted).toBe(true)
    // The slot is released and the server keeps working.
    await new Promise((r) => setTimeout(r, 20))
    expect((await send(port, { path: '/api/status' })).status).toBe(200)
    expect(board.stats.providerCalls).toBe(1)
    expect(logs.some((l) => l.includes('status=CANCELLED'))).toBe(true)
  })

  it.each([
    ['prose', 'I think the answer is 7' as unknown as Proposal],
    ['an unknown anchor', answer('ghost')],
    ['unsafe markup', answer('q1', '<script>alert("LEAK-MARKER")</script>')],
    ['an extra field', { ...answer('q1'), html: 'LEAK-MARKER' } as unknown as Proposal],
    ['null', null as unknown as Proposal],
  ])('turns %s from the provider into INVALID_PROPOSAL without leaking it', async (_name, bad) => {
    const provider: BoardProvider = { label: 'Test', name: 'bad', propose: async () => bad }
    const { port } = await boot({ provider })
    const r = await post(port, question())
    expectError(r, 502, 'INVALID_PROPOSAL')
    expect(r.text).not.toContain('LEAK-MARKER')
    expect(r.text).not.toContain('answer is 7')
    expect(Object.keys(r.json)).toEqual(['error'])
    expect(logs.join('\n')).not.toContain('LEAK-MARKER')
  })

  it.each([
    ['AUTH', 401],
    ['RATE_LIMIT', 429],
    ['PROVIDER', 502],
    ['NOT_CONFIGURED', 503],
    ['TIMEOUT', 504],
  ] as const)('maps provider BoardError %s to HTTP %i', async (code, status) => {
    const provider: BoardProvider = { label: 'Test', name: 'failing', propose: async () => Promise.reject(new BoardError(code)) }
    const { port } = await boot({ provider })
    expectError(await post(port, question()), status, code)
  })

  it('hides unexpected provider errors', async () => {
    const provider: BoardProvider = {
      label: 'Test',
      name: 'throwing',
      propose: async () => Promise.reject(new Error('upstream said: sk-ant-secret LEAK-MARKER')),
    }
    const { port } = await boot({ provider })
    const r = await post(port, question())
    expectError(r, 502, 'PROVIDER')
    expect(r.text).not.toContain('LEAK-MARKER')
    expect(logs.join('\n')).not.toContain('LEAK-MARKER')
  })

  it('logs sizes and counts but never board content', async () => {
    const { port } = await boot()
    const req = makeRequest([textItem('q1', 'Why separate Q and V? PRIVATE-BOARD-TEXT')], ['q1'], { startingPoint: 'PRIVATE-NOTE' })
    expect((await post(port, req)).status).toBe(200)
    const all = logs.join('\n')
    expect(all).toMatch(/status=OK ms=\d+ bytes=\d+ png=\d+ objects=1 crops=1 blocks=7 links=0/)
    expect(all).not.toContain('PRIVATE')
    expect(all).not.toContain('Q helps decide')
  })
})

describe('test hooks', () => {
  it('are absent unless enabled', async () => {
    const { port } = await boot()
    expect((await send(port, { path: '/api/test/stats' })).status).toBe(404)
    expect((await send(port, { method: 'POST', path: '/api/test/fixture', headers: JSON_HEADERS, body: '{"reset":true}' })).status).toBe(404)
  })

  it('are absent for a non-fixture provider even when requested', async () => {
    const { port } = await boot({ provider: manualProvider().provider, env: { BOARD_TEST_HOOKS: '1' }, testHooks: true })
    expect((await send(port, { path: '/api/test/stats' })).status).toBe(404)
  })

  it('control the fixture and count calls', async () => {
    const { port } = await boot({ env: { BOARD_TEST_HOOKS: '1' } })
    const set = (body: unknown) => send(port, { method: 'POST', path: '/api/test/fixture', headers: JSON_HEADERS, body: JSON.stringify(body) })
    const stats = async () => (await send(port, { path: '/api/test/stats' })).json

    expect(await stats()).toEqual({ askCount: 0, providerCalls: 0 })
    expect((await post(port, question())).status).toBe(200)
    expect(await stats()).toEqual({ askCount: 1, providerCalls: 1 })

    expect((await set({ failCode: 'RATE_LIMIT' })).json).toEqual({ sleepMs: 0, failCode: 'RATE_LIMIT', malformed: false })
    expectError(await post(port, question()), 429, 'RATE_LIMIT')

    expect((await set({ failCode: null, malformed: true })).json).toMatchObject({ failCode: null, malformed: true })
    expectError(await post(port, question()), 502, 'INVALID_PROPOSAL')

    expect((await set({ reset: true, sleepMs: 5 })).json).toEqual({ sleepMs: 5, failCode: null, malformed: false })
    expect(await stats()).toEqual({ askCount: 0, providerCalls: 0 })
    expect((await post(port, question())).status).toBe(200)

    expect((await set({ failCode: 'NOPE' })).status).toBe(400)
    expect((await set({ sleepMs: -1 })).status).toBe(400)
  })

  it('a fixture delay longer than the timeout gives TIMEOUT', async () => {
    const { port } = await boot({ testHooks: true, timeoutMs: 50 })
    await send(port, { method: 'POST', path: '/api/test/fixture', headers: JSON_HEADERS, body: '{"sleepMs":5000}' })
    expectError(await post(port, question()), 504, 'TIMEOUT')
  })
})

describe('--serve-dist', () => {
  let root = ''
  let dist = ''
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'board-dist-'))
    dist = path.join(root, 'dist')
    mkdirSync(path.join(dist, 'assets'), { recursive: true })
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>board</title>')
    writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)')
    writeFileSync(path.join(dist, 'assets', 'app.css'), 'body{}')
    writeFileSync(path.join(root, 'secret.txt'), 'TOP-SECRET')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('serves files with content types and falls back to index.html for routes', async () => {
    const { port } = await boot({ serveDist: dist })
    const index = await send(port, { path: '/' })
    expect(index.status).toBe(200)
    expect(index.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(index.text).toContain('<title>board</title>')
    const js = await send(port, { path: '/assets/app-abc123.js?v=1' })
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(js.headers['x-content-type-options']).toBe('nosniff')
    expect(js.text).toBe('console.log(1)')
    expect((await send(port, { path: '/assets/app.css' })).headers['content-type']).toBe('text/css; charset=utf-8')
    const spa = await send(port, { path: '/board/abc' })
    expect(spa.status).toBe(200)
    expect(spa.text).toContain('<title>board</title>')
    expect((await send(port, { path: '/assets/missing.js' })).status).toBe(404)
    expect((await send(port, { method: 'HEAD', path: '/' })).text).toBe('')
    expect((await send(port, { method: 'POST', path: '/', headers: JSON_HEADERS, body: '{}' })).status).toBe(405)
    // API routes still win, and the host check still applies.
    expect((await send(port, { path: '/api/status' })).json.mode).toBe('demo')
    expect((await send(port, { path: '/api/unknown' })).status).toBe(404)
    expect((await send(port, { path: '/', headers: { Host: 'evil.example' } })).status).toBe(403)
  })

  it.each(['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/%2e%2e%5csecret.txt', '//etc/passwd', '/assets/%00.js'])(
    'does not escape dist via %s',
    async (p) => {
      const { port } = await boot({ serveDist: dist })
      const r = await send(port, { path: p })
      expect(r.text).not.toContain('TOP-SECRET')
      expect(r.text).not.toContain('root:')
      expect([200, 400, 403, 404]).toContain(r.status)
      if (r.status === 200) expect(r.text).toContain('<title>board</title>')
    },
  )

  it('does not serve files without the flag', async () => {
    const { port } = await boot()
    expect((await send(port, { path: '/index.html' })).status).toBe(404)
  })
})

describe('binding', () => {
  it('listens on loopback only', async () => {
    const { board } = await boot()
    const addr = board.server.address()
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1')
  })
})

describe('developer mode', () => {
  /** Read SSE frames until `until` matches or the timeout passes. */
  function readEvents(port: number, until: (evs: any[]) => boolean): Promise<any[]> {
    return new Promise((resolve, reject) => {
      const evs: any[] = []
      const req = http.get({ host: '127.0.0.1', port, path: '/api/dev/events', agent: false }, (res) => {
        let buf = ''
        res.on('data', (c: Buffer) => {
          buf += c.toString()
          let i: number
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i)
            buf = buf.slice(i + 2)
            if (frame.startsWith('data: ')) evs.push(JSON.parse(frame.slice(6)))
          }
          if (until(evs)) {
            req.destroy()
            resolve(evs)
          }
        })
      })
      req.on('error', (e) => (evs.length ? resolve(evs) : reject(e)))
      setTimeout(() => {
        req.destroy()
        resolve(evs)
      }, 3000)
    })
  }

  it('is off by default', async () => {
    const { port } = await boot({ provider: new FixtureProvider() })
    expect((await send(port, { path: '/api/dev/events' })).status).toBe(404)
  })

  it('streams the ask, provider traces and the outcome', async () => {
    const traced = {
      label: 'Test',
      name: 'Tracing provider',
      async propose(_: unknown, __: AbortSignal, trace?: (k: any, t: string) => void) {
        trace?.('thinking', 'pondering the question')
        trace?.('answer', '{"not":"a proposal"}')
        return { not: 'a proposal' } as any
      },
    }
    const { port } = await boot({ provider: traced, mode: 'live', dev: true })
    const events = readEvents(port, (evs) => evs.some((e) => e.kind === 'error' && /INVALID_PROPOSAL/.test(e.text)))
    await new Promise((r) => setTimeout(r, 50))
    const r = await post(port, question())
    expect(r.status).toBe(502)
    const evs = await events
    const kinds = evs.map((e) => e.kind)
    expect(kinds[0]).toBe('info') // server started
    expect(kinds).toEqual(expect.arrayContaining(['ask', 'thinking', 'answer', 'error']))
    expect(evs.find((e) => e.kind === 'ask').text).toContain('Why separate Q and V?')
    expect(evs.find((e) => e.kind === 'thinking').text).toBe('pondering the question')
    expect(evs.filter((e) => e.kind === 'error').map((e) => e.text).join('\n')).toMatch(/broke a board rule/)
  })
})
