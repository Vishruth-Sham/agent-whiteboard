import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/render/crop.ts', () => ({
  renderCrop: vi.fn(async (_board: unknown, _ids: string[], world: { x: number; y: number; w: number; h: number }) => ({
    worldBounds: world,
    width: 1,
    height: 1,
    pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    bytes: 68,
  })),
}))

import { AskRequestSchema, ERROR_COPY, type AskRequest, type ErrorCode, type Proposal, type Status } from '../../../shared/contracts.ts'
import { cancelRun, invoke, isRunning, isStale } from '../../../src/agent/run.ts'
import { recentHumanEdits } from '../../../src/agent/focus.ts'
import * as cmd from '../../../src/board/commands.ts'
import { boundsOf, intersects } from '../../../src/board/geometry.ts'
import { AGENT, HUMAN, parseBoard, type Board, type Id, type TextItem } from '../../../src/board/types.ts'
import { commit, env, redoAction, saver, select, setNote, undoAction } from '../../../src/editor/actions.ts'
import { getState, resetStore, setState, type Editing } from '../../../src/editor/store.ts'
import { renderCrop } from '../../../src/render/crop.ts'
import { M, Session, agentStyle, box, ink, line, text } from '../helpers.ts'

const DEMO: Status = { protocol: 1, mode: 'demo', providerLabel: 'Demo', providerName: 'Local fixture', configured: true }
type Call = { url: string; init: RequestInit; req: AskRequest; resolve: (r: unknown) => void; reject: (e: unknown) => void }
let calls: Call[] = []
let statusCalls = 0
let statusReply: unknown = DEMO
const asks = () => calls

const json = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const proposalFor = (anchorId: Id, extra: Partial<Proposal> = {}): Proposal => ({
  protocol: 1,
  intent: 'explain',
  anchorId,
  side: 'right',
  blocks: [
    { key: 'b1', role: 'answer', visual: 'text', content: 'Because the scores are exponentiated.', row: 0, col: 0 },
    { key: 'b2', role: 'step', visual: 'math', content: 'e^{\\ln 3}=3', row: 1, col: 0 },
  ],
  links: [{ from: 'new:b1', to: 'new:b2', label: '', style: 'arrow' }],
  ...extra,
})
/** What the bridge would send back for this request. */
const envelope = (c: Call, proposal: Proposal = proposalFor(c.req.focus.primaryIds[0]!), over: Record<string, unknown> = {}) =>
  json({ runId: c.req.runId, boardId: c.req.boardId, capturedRev: c.req.capturedRev, proposal, ...over })
const apiError = (code: ErrorCode, status: number, retryable = true) => json({ error: { code, message: 'safe message', retryable } }, status)

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 50 && !cond(); i++) await tick()
  if (!cond()) throw new Error(`timed out waiting for ${what}`)
}
/** Start an invocation and wait until its request is on the wire. */
async function ask(): Promise<{ done: Promise<void>; call: Call }> {
  const n = calls.length
  const done = invoke()
  await until(() => calls.length > n, 'the ask request')
  return { done, call: calls[n]! }
}

/** q: the human's question (recent). eq: an older agent line right under it (supporting context). */
function seed(extra: (s: Session) => void = () => undefined): Board {
  const s = new Session('brun')
  s.agent([text('eq', 200, 260, 'softmax(z)', { style: agentStyle(), role: 'answer' })], 'runOld', 'Demo')
  s.add([text('q', 200, 200, 'why these weights?')])
  extra(s)
  resetStore()
  saver.adopt(s.board, false)
  setState({ board: s.board, status: DEMO, ready: true })
  return s.board
}
const agentItems = (b: Board = getState().board) => b.order.map((id) => b.items[id]!).filter((it) => it.runId && it.runId !== 'runOld')
function expectUntouched(before: Board, historyDepth = 0): void {
  const s = getState()
  expect(s.board).toBe(before)
  expect(s.history.undo).toHaveLength(historyDepth)
  expect(s.history.redo).toHaveLength(0)
  expect(s.presence).toBeNull()
  expect(s.resultIds).toEqual([])
  expect(isRunning()).toBe(false)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  calls = []
  statusCalls = 0
  statusReply = DEMO
  env.measurer = M
  vi.stubGlobal('document', { fonts: undefined })
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => {
    if (url === '/api/status') {
      statusCalls++
      return Promise.resolve(json(statusReply))
    }
    return new Promise((resolve, reject) => { calls.push({ url, init, req: JSON.parse(String(init.body)) as AskRequest, resolve, reject }) })
  }))
  vi.mocked(renderCrop).mockClear()
})
afterEach(async () => {
  cancelRun('test')
  await tick(5000)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('invoke: success', () => {
  it('commits one transaction of agent-stamped items with lastApplied', async () => {
    const before = seed()
    setNote('I know softmax, not the scaling.')
    const { done, call } = await ask()
    expect(getState().run.phase).toBe('requesting')
    expect(getState().presence).toMatchObject({ actorId: AGENT, phase: 'waiting', runId: call.req.runId })
    expect(isRunning()).toBe(true)
    // the request that went out
    expect(call.url).toBe('/api/ask')
    expect(call.init.method).toBe('POST')
    expect(AskRequestSchema.safeParse(call.req).success).toBe(true)
    expect(call.req).toMatchObject({ boardId: 'brun', capturedRev: before.revision, startingPoint: 'I know softmax, not the scaling.' })
    expect(call.req.focus.primaryIds).toEqual(['q'])
    expect(call.req.objects.map((o) => o.id)).toEqual(['q', 'eq'])
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
    expect(getState().board).toBe(before) // nothing is written while waiting

    call.resolve(envelope(call))
    await done
    const s = getState()
    expect(asks()).toHaveLength(1)
    expect(s.history.undo).toHaveLength(1)
    const tx = s.history.undo[0]!
    expect(tx).toMatchObject({ actorId: AGENT, runId: call.req.runId, label: 'Demo answer' })
    expect(s.board.revision).toBe(before.revision + 1)
    const added = agentItems()
    expect(added.map((i) => i.kind).sort()).toEqual(['arrow', 'text', 'text'])
    expect(tx.patches.map((p) => p.id).sort()).toEqual(added.map((i) => i.id).sort())
    for (const it of added) {
      expect(it.createdBy).toBe('agent')
      expect(it.lastEditedBy).toBe('agent')
      expect(it.runId).toBe(call.req.runId)
      for (const k of ['origin', 'lastAction', 'content', 'geometry', 'style'] as const) expect(it.attribution[k]).toEqual({ actorId: AGENT, revision: s.board.revision, action: 'create', runId: call.req.runId, providerLabel: 'Demo' })
    }
    expect(s.board.lastApplied).toEqual({ runId: call.req.runId, capturedRev: before.revision, addedIds: added.map((i) => i.id) })
    expect(s.board.recentChanges.at(-1)).toMatchObject({ actorId: AGENT, runId: call.req.runId, txId: tx.id })
    expect((added.filter((i) => i.kind === 'text') as TextItem[]).map((t) => t.source)).toEqual(['Because the scores are exponentiated.', 'e^{\\ln 3}=3'])
    // existing work is untouched and nothing overlaps it
    for (const id of before.order) expect(s.board.items[id]).toBe(before.items[id])
    for (const it of added.filter((i) => i.kind !== 'arrow')) for (const id of before.order) expect(intersects(boundsOf(it, s.board, M), boundsOf(before.items[id]!, before, M))).toBe(false)
    expect(parseBoard(JSON.parse(JSON.stringify(s.board))).ok).toBe(true)
    // the private note never enters the document
    expect(JSON.stringify(s.board)).not.toContain('I know softmax')
    // transient state
    expect(s.run.phase).toBe('done')
    expect(s.resultIds).toEqual(added.map((i) => i.id))
    expect(s.presence).toMatchObject({ actorId: AGENT, phase: 'placing', label: 'Demo' })
    expect(s.notice).toBeNull()
    expect(s.announce).toContain('Demo added 2 notes')
    expect(isRunning()).toBe(false)
    await tick(2000)
    expect(getState().run).toEqual({ phase: 'idle', runId: null, focusRects: [] })
    expect(getState().presence).toBeNull()
    expect(recentHumanEdits(getState().board).substantive).toEqual([]) // the question has been answered
  })
  it('the whole answer undoes and redoes as one step, still agent-authored', async () => {
    const before = seed()
    const { done, call } = await ask()
    call.resolve(envelope(call))
    await done
    const ids = agentItems().map((i) => i.id)
    undoAction()
    expect(agentItems()).toEqual([])
    expect(getState().board.order).toEqual(before.order)
    expect(getState().board.lastApplied).toEqual(before.lastApplied)
    expect(getState().board.revision).toBe(before.revision + 2)
    redoAction()
    expect(agentItems().map((i) => i.id)).toEqual(ids)
    for (const it of agentItems()) expect(it.attribution.origin).toMatchObject({ actorId: AGENT, providerLabel: 'Demo', runId: call.req.runId })
    expect(getState().board.lastApplied?.runId).toBe(call.req.runId)
    expect(getState().board.recentChanges.at(-1)).toMatchObject({ actorId: HUMAN, reversesTxId: getState().history.undo[0]!.id })
    expect(asks()).toHaveLength(1) // redo makes no provider call
  })
  it('a deliberate selection is the focus, and selection changes during the wait are ignored', async () => {
    seed()
    select(['eq'], true)
    const { done, call } = await ask()
    expect(call.req.focus).toMatchObject({ mode: 'selection', primaryIds: ['eq'] })
    select([], false)
    setState({ camera: { pan: { x: -5000, y: 900 }, zoom: 0.5 } })
    call.resolve(envelope(call, proposalFor('eq')))
    await done
    expect(agentItems()).toHaveLength(3)
    expect(getState().camera).toEqual({ pan: { x: -5000, y: 900 }, zoom: 0.5 }) // the camera is never moved for the user
    expect(getState().notice).toMatchObject({ tone: 'info', actions: ['show', 'dismiss'] }) // placed off screen: offer Show result
  })
})

describe('invoke: one run at a time', () => {
  it('a second invoke while one is active makes no second request', async () => {
    seed()
    const { done, call } = await ask()
    await invoke()
    await invoke()
    await tick()
    expect(asks()).toHaveLength(1)
    expect(getState().announce).toMatch(/already in progress/)
    expect(getState().run.runId).toBe(call.req.runId)
    call.resolve(envelope(call))
    await done
    expect(getState().history.undo).toHaveLength(1)
    expect(agentItems()).toHaveLength(3)
  })
  it('pressing the shortcut repeatedly in the same tick still makes one provider call', async () => {
    seed()
    const ps = [invoke(), invoke(), invoke(), invoke()]
    await until(() => calls.length > 0)
    await tick()
    expect(asks()).toHaveLength(1)
    calls[0]!.resolve(envelope(calls[0]!))
    await Promise.all(ps)
    expect(getState().history.undo).toHaveLength(1)
  })
  it('even when the status has to be fetched first', async () => {
    seed()
    setState({ status: null })
    const ps = [invoke(), invoke(), invoke()]
    await until(() => calls.length > 0)
    await tick()
    expect(statusCalls).toBeGreaterThanOrEqual(1)
    expect(asks()).toHaveLength(1)
    calls[0]!.resolve(envelope(calls[0]!))
    await Promise.all(ps)
    expect(getState().history.undo).toHaveLength(1)
    expect(getState().status).toEqual(DEMO)
  })
  it('a replayed response for an earlier run is rejected by the next run', async () => {
    seed()
    const first = await ask()
    const stale = envelope(first.call)
    first.call.resolve(stale)
    await first.done
    await tick(2000)
    const depth = getState().history.undo.length
    commit(cmd.create([text('q2', 200, 600, 'and why the square root?')]), { label: 'Add text' })
    const board = getState().board
    const second = await ask()
    expect(second.call.req.runId).not.toBe(first.call.req.runId)
    second.call.resolve(stale) // same payload again: wrong runId and capturedRev for this run
    await second.done
    expect(getState().board).toBe(board)
    expect(getState().history.undo).toHaveLength(depth + 1)
    expect(getState().notice?.code).toBe('INVALID_PROPOSAL')
  })
})

describe('invoke: cancellation', () => {
  it('Stop, then a late reply: no mutation, no history entry, no stuck spinner', async () => {
    const before = seed()
    const { done, call } = await ask()
    cancelRun()
    expect((call.init.signal as AbortSignal).aborted).toBe(true)
    expect(getState().run.phase).toBe('stopped')
    expect(getState().presence).toBeNull()
    expect(getState().announce).toBe('Stopped. Your board is unchanged.')
    expect(isRunning()).toBe(false)
    // the provider ignored the abort and answers anyway
    call.resolve(envelope(call))
    await done
    await tick()
    expectUntouched(before)
    expect(getState().notice).toBeNull()
    expect(['stopped', 'idle']).toContain(getState().run.phase)
    await tick(1500)
    expect(getState().run).toEqual({ phase: 'idle', runId: null, focusRects: [] })
    expectUntouched(before)
  })
  it('Stop when the transport honours the abort: quiet, no error notice', async () => {
    const before = seed()
    const { done, call } = await ask()
    ;(call.init.signal as AbortSignal).addEventListener('abort', () => call.reject(new DOMException('aborted', 'AbortError')))
    cancelRun()
    await done
    expectUntouched(before)
    expect(getState().notice).toBeNull()
  })
  it('cancel and immediately ask again: the old reply cannot apply or disturb the new run', async () => {
    const before = seed()
    const first = await ask()
    cancelRun()
    const second = await ask()
    expect(second.call.req.runId).not.toBe(first.call.req.runId)
    expect(getState().presence).toMatchObject({ runId: second.call.req.runId })
    first.call.resolve(envelope(first.call))
    await first.done
    await tick(1500) // the first run's "stopped -> idle" timer fires here
    expect(getState().board).toBe(before)
    expect(getState().run).toMatchObject({ phase: 'requesting', runId: second.call.req.runId })
    expect(getState().presence).toMatchObject({ runId: second.call.req.runId }) // no ghost cursor, and the old timer did not hide the new one
    expect(isRunning()).toBe(true)
    second.call.resolve(envelope(second.call))
    await second.done
    expect(getState().history.undo).toHaveLength(1)
    expect(agentItems().every((i) => i.runId === second.call.req.runId)).toBe(true)
    expect(agentItems()).toHaveLength(3)
  })
  it('a cancelled request does not consume the question', async () => {
    seed()
    const { done, call } = await ask()
    cancelRun()
    call.resolve(envelope(call))
    await done
    expect(recentHumanEdits(getState().board).substantive.map((i) => i.id)).toEqual(['q'])
    expect(getState().board.lastApplied?.runId).toBe('runOld')
  })
  it('undo during a run cancels it; the late reply is dropped', async () => {
    seed()
    commit(cmd.create([box('extra', 800, 500, 40, 40)]), { label: 'Rectangle' })
    const { done, call } = await ask()
    undoAction()
    expect(isRunning()).toBe(false)
    expect((call.init.signal as AbortSignal).aborted).toBe(true)
    const board = getState().board
    expect(board.items.extra).toBeUndefined()
    call.resolve(envelope(call))
    await done
    expect(getState().board).toBe(board)
    expect(agentItems()).toEqual([])
    expect(getState().notice).toBeNull()
    expect(getState().run.phase).toBe('idle')
  })
  it('cancelling during preparation never contacts the provider', async () => {
    const before = seed()
    let release: (v: unknown) => void = () => undefined
    vi.mocked(renderCrop).mockImplementationOnce((_b, _i, world) => new Promise((res) => { release = () => res({ worldBounds: world, width: 1, height: 1, pngBase64: 'AAAA', bytes: 3 }) }) as never)
    const done = invoke()
    await tick()
    expect(getState().run.phase).toBe('preparing')
    cancelRun()
    release(null)
    await done
    await tick()
    expect(asks()).toHaveLength(0)
    expectUntouched(before)
  })
})

describe('invoke: failures leave the board alone', () => {
  const failing: Array<[string, (c: Call) => unknown, ErrorCode, string[]]> = [
    ['TIMEOUT', () => apiError('TIMEOUT', 504), 'TIMEOUT', ['retry', 'dismiss']],
    ['RATE_LIMIT (not retryable)', () => apiError('RATE_LIMIT', 429, false), 'RATE_LIMIT', ['dismiss']],
    ['RATE_LIMIT (retryable)', () => apiError('RATE_LIMIT', 429, true), 'RATE_LIMIT', ['retry', 'dismiss']],
    ['INVALID_PROPOSAL from the bridge', () => apiError('INVALID_PROPOSAL', 502), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['AUTH', () => apiError('AUTH', 401, false), 'AUTH', ['settings', 'dismiss']],
    ['NOT_CONFIGURED', () => apiError('NOT_CONFIGURED', 503, false), 'NOT_CONFIGURED', ['settings', 'dismiss']],
    ['BUSY', () => apiError('BUSY', 409), 'BUSY', ['dismiss']],
    ['PROVIDER', () => apiError('PROVIDER', 502), 'PROVIDER', ['retry', 'dismiss']],
    ['an error body that is not the error contract', () => json({ message: 'stack trace here', stack: 'at secret.ts:1' }, 500), 'PROVIDER', ['retry', 'dismiss']],
    ['a non-JSON error page', () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') } }), 'PROVIDER', ['retry', 'dismiss']],
    ['a 200 that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a malformed envelope', () => json({ hello: 'world' }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a bare proposal without the envelope', (c) => json(proposalFor(c.req.focus.primaryIds[0]!)), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['an envelope with extra keys', (c) => envelope(c, undefined, { transcript: 'hidden' }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a mismatched runId', (c) => envelope(c, undefined, { runId: 'rsomeoneelse' }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a mismatched boardId', (c) => envelope(c, undefined, { boardId: 'bother' }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a mismatched capturedRev', (c) => envelope(c, undefined, { capturedRev: c.req.capturedRev + 1 }), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['an anchor outside the captured context', (c) => envelope(c, proposalFor('ghost')), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a proposal with unknown fields', (c) => envelope(c, { ...proposalFor('q'), html: '<b>x</b>' } as Proposal), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['unsafe markup in a block', (c) => envelope(c, proposalFor('q', { blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: '<script>alert(1)</script>', row: 0, col: 0 }], links: [] })), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a link to an item that was never sent', (c) => envelope(c, proposalFor('q', { links: [{ from: 'new:b1', to: 'item:secret', label: '', style: 'leader' }] })), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['a wrong protocol', (c) => envelope(c, { ...proposalFor('q'), protocol: 2 } as unknown as Proposal), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
    ['null', () => json(null), 'INVALID_PROPOSAL', ['retry', 'dismiss']],
  ]
  for (const [name, reply, code, actions] of failing)
    it(`${name} -> ${code}, board unchanged`, async () => {
      const before = seed((s) => s.add([text('secret', 4000, 4000, 'never sent')]))
      const { done, call } = await ask()
      call.resolve(reply(call))
      await done
      expectUntouched(before)
      const n = getState().notice!
      expect(n).toMatchObject({ code, actions, tone: code === 'BUSY' ? 'info' : 'error' })
      expect(n.text).toBe(ERROR_COPY[code])
      expect(n.text).not.toMatch(/stack|secret\.ts|safe message/)
      expect(getState().run).toEqual({ phase: 'idle', runId: null, focusRects: [] })
      expect(asks()).toHaveLength(1) // no silent retry
      await tick(3000)
      expect(asks()).toHaveLength(1)
      expectUntouched(before)
    })
  it('a network failure -> PROVIDER with retry', async () => {
    const before = seed()
    const { done, call } = await ask()
    call.reject(new TypeError('fetch failed'))
    await done
    expectUntouched(before)
    expect(getState().notice).toMatchObject({ code: 'PROVIDER', actions: ['retry', 'dismiss'] })
  })
  it('retry after a failure works and applies exactly once', async () => {
    seed()
    const first = await ask()
    first.call.resolve(apiError('TIMEOUT', 504))
    await first.done
    const second = await ask()
    expect(getState().notice).toBeNull() // the old error is cleared when a new run starts
    second.call.resolve(envelope(second.call))
    await second.done
    expect(getState().history.undo).toHaveLength(1)
    expect(agentItems()).toHaveLength(3)
  })
})

describe('invoke: nothing is sent when there is nothing to ask', () => {
  it('empty board -> EMPTY_FOCUS and zero requests', async () => {
    resetStore()
    setState({ status: DEMO })
    const board = getState().board
    await invoke()
    await tick()
    expect(fetch).not.toHaveBeenCalled()
    expect(renderCrop).not.toHaveBeenCalled()
    expect(getState().notice).toMatchObject({ code: 'EMPTY_FOCUS', tone: 'info', actions: ['dismiss'], text: ERROR_COPY.EMPTY_FOCUS })
    expect(getState().board).toBe(board)
    expect(getState().run.phase).toBe('idle')
    expect(isRunning()).toBe(false)
  })
  it('empty board with unknown status does not even ask for status', async () => {
    resetStore()
    await invoke()
    expect(fetch).not.toHaveBeenCalled()
    expect(getState().notice?.code).toBe('EMPTY_FOCUS')
  })
  it('looking at an empty part of a board with nothing recent -> EMPTY_FOCUS', async () => {
    const s = new Session('brun')
    s.agent([text('eq', 200, 260, 'softmax(z)', { style: agentStyle() })])
    resetStore()
    setState({ board: s.board, status: DEMO, camera: { pan: { x: -9000, y: -9000 }, zoom: 1 } })
    await invoke()
    expect(asks()).toHaveLength(0)
    expect(getState().notice?.code).toBe('EMPTY_FOCUS')
  })
  it('an over-large selection -> CONTEXT_TOO_LARGE and zero requests', async () => {
    const before = seed((s) => s.add(Array.from({ length: 51 }, (_, i) => box(`b${i}`, 300 + (i % 10) * 30, 400 + Math.floor(i / 10) * 30, 20, 20))))
    select(before.order.filter((id) => id.startsWith('b')), true)
    await invoke()
    await tick()
    expect(asks()).toHaveLength(0)
    expect(getState().notice).toMatchObject({ code: 'CONTEXT_TOO_LARGE', actions: ['dismiss'] })
    expect(getState().board).toBe(before)
    expect(isRunning()).toBe(false)
  })
  it('a crop failure -> CROP_FAILED and zero requests', async () => {
    const before = seed()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(renderCrop).mockRejectedValueOnce(new Error('tainted canvas'))
    await invoke()
    await tick()
    warn.mockRestore()
    expect(asks()).toHaveLength(0)
    expectUntouched(before)
    expect(getState().notice).toMatchObject({ code: 'CROP_FAILED', actions: ['retry', 'dismiss'] })
  })
  it('an unavailable provider -> NOT_CONFIGURED; live mode asks for consent first', async () => {
    const before = seed()
    setState({ status: { ...DEMO, mode: 'unavailable', configured: false } })
    await invoke()
    expect(getState().notice).toMatchObject({ code: 'NOT_CONFIGURED', actions: ['settings', 'dismiss'] })
    setState({ status: { ...DEMO, mode: 'live', providerLabel: 'Claude' }, notice: null })
    await invoke()
    expect(getState().dialog).toBe('consent')
    expect(asks()).toHaveLength(0)
    expect(renderCrop).not.toHaveBeenCalled()
    expect(getState().board).toBe(before)
    expect(isRunning()).toBe(false)
  })
  it('an unreachable bridge is reported without touching the board', async () => {
    const before = seed()
    setState({ status: null })
    statusReply = { not: 'a status' }
    await invoke()
    expect(statusCalls).toBe(1)
    expect(asks()).toHaveLength(0)
    expect(getState().notice).toMatchObject({ code: 'PROVIDER', tone: 'error' })
    expect(getState().board).toBe(before)
  })
  it('never starts over an active gesture', async () => {
    seed()
    setState({ gestureActive: true })
    await invoke()
    expect(asks()).toHaveLength(0)
    expect(isRunning()).toBe(false)
  })
})

describe('invoke: the board changed while waiting', () => {
  const staleCase = (name: string, change: () => void, setup: (s: Session) => void = () => undefined, proposal: () => Proposal = () => proposalFor('q')) =>
    it(`${name} -> STALE, nothing added`, async () => {
      seed(setup)
      const { done, call } = await ask()
      change()
      const live = getState().board
      const depth = getState().history.undo.length
      call.resolve(envelope(call, proposal()))
      await done
      expect(getState().board).toBe(live) // the human's own change stands, nothing else
      expect(getState().history.undo).toHaveLength(depth)
      expect(agentItems()).toEqual([])
      expect(getState().notice).toMatchObject({ code: 'STALE', text: ERROR_COPY.STALE, actions: ['retry', 'dismiss'] })
      expect(getState().run.phase).toBe('idle')
      expect(getState().presence).toBeNull()
      expect(getState().board.lastApplied?.runId).toBe('runOld')
      expect(isRunning()).toBe(false)
    })
  staleCase('editing the focus text', () => commit(cmd.setText(getState().board, 'q', 'why NOT these weights?'), { label: 'Edit text' }))
  staleCase('deleting the focus item', () => commit(cmd.remove(getState().board, ['q'], M), { label: 'Delete' }))
  staleCase('moving the focus item', () => commit(cmd.move(getState().board, ['q'], 300, 0), { label: 'Move' }))
  staleCase('restyling the focus item', () => commit(cmd.restyle(getState().board, ['q'], { ink: '#AA0000' }), { label: 'Style' }))
  staleCase('deleting a supporting item', () => commit(cmd.remove(getState().board, ['eq'], M), { label: 'Delete' }))
  staleCase('rewriting a supporting item', () => commit(cmd.setText(getState().board, 'eq', 'argmax(z)'), { label: 'Edit text' }))
  staleCase('moving the anchor when it is supporting context', () => commit(cmd.move(getState().board, ['eq'], 0, 40), { label: 'Move' }), undefined, () => proposalFor('eq'))
  staleCase('moving an existing link target', () => commit(cmd.move(getState().board, ['eq'], 0, 40), { label: 'Move' }), undefined, () => proposalFor('q', { links: [{ from: 'new:b1', to: 'item:eq', label: '', style: 'leader' }] }))
  staleCase('editing the focus and typing the old words back', () => {
    commit(cmd.setText(getState().board, 'q', 'changed'), { label: 'Edit text' })
    commit(cmd.setText(getState().board, 'q', 'why these weights?'), { label: 'Edit text' })
  })
  staleCase('new human ink inside the focus', () => commit(cmd.create([ink('strike', line(190, 213, 400, 213))]), { label: 'Draw' }))
  staleCase('a new note written on top of the focus', () => commit(cmd.create([text('n', 210, 205, '??')]), { label: 'Add text' }))
  staleCase('editing a focus item right now (editor still open)', () => {
    const editing: Editing = { id: 'q', isNew: false, kind: 'text', at: { x: 200, y: 200 }, width: 380, fontSize: 20, original: 'why these weights?', priorSelection: [] }
    setState({ editing })
  })

  it('moving supporting context is tolerated: the answer is still applied', async () => {
    seed()
    const { done, call } = await ask()
    commit(cmd.move(getState().board, ['eq'], 0, 30), { label: 'Move' })
    call.resolve(envelope(call))
    await done
    expect(getState().notice).toBeNull()
    expect(agentItems()).toHaveLength(3)
    expect(getState().history.undo.map((t) => t.actorId)).toEqual([HUMAN, AGENT])
  })
  it('unrelated new human ink far away survives, the answer is applied, and the ink stays recent', async () => {
    const before = seed()
    const { done, call } = await ask()
    commit(cmd.create([ink('farInk', line(3000, 3000, 3200, 3100))]), { label: 'Draw' })
    const inkItem = getState().board.items.farInk!
    call.resolve(envelope(call))
    await done
    const s = getState()
    expect(s.notice).toBeNull()
    expect(s.board.items.farInk).toBe(inkItem)
    expect(s.board.items.farInk!.createdBy).toBe('human')
    expect(agentItems()).toHaveLength(3)
    expect(s.history.undo.map((t) => t.actorId)).toEqual([HUMAN, AGENT])
    expect(s.board.order.indexOf('farInk')).toBeLessThan(s.board.order.indexOf(agentItems()[0]!.id))
    expect(s.board.lastApplied).toMatchObject({ runId: call.req.runId, capturedRev: before.revision })
    // made while the model was working: still a recent human edit for the next invocation
    expect(recentHumanEdits(s.board).substantive.map((i) => i.id)).toEqual(['farInk'])
    // it survives undo and redo of the answer
    undoAction()
    expect(getState().board.items.farInk).toBeDefined()
    expect(agentItems()).toEqual([])
    redoAction()
    expect(getState().board.items.farInk).toBeDefined()
    expect(agentItems()).toHaveLength(3)
  })
  it('new human marks where the answer would have gone are avoided: collisions are re-checked at commit', async () => {
    seed()
    const { done, call } = await ask()
    // exactly where "right of q, one gap away" lands
    commit(cmd.create([text('squatter', 420, 195, 'I was typed here first'), box('blockR', 400, 120, 500, 60, { style: { ink: '#23282D', fill: '#EEEEEE', strokeWidth: 2 } })]), { label: 'Add' })
    call.resolve(envelope(call))
    await done
    const s = getState()
    expect(s.notice?.code).toBeUndefined()
    const added = agentItems()
    expect(added).toHaveLength(3)
    for (const it of added.filter((i) => i.kind !== 'arrow')) for (const id of ['squatter', 'blockR', 'q', 'eq']) expect(intersects(boundsOf(it, s.board, M), boundsOf(s.board.items[id]!, s.board, M)), `${it.id} over ${id}`).toBe(false)
  })
  it('never applies over an active gesture: waits for pointer-up, then re-checks', async () => {
    const before = seed()
    const { done, call } = await ask()
    setState({ gestureActive: true })
    call.resolve(envelope(call))
    await tick()
    await tick()
    expect(getState().board).toBe(before)
    expect(isRunning()).toBe(true)
    // the gesture ends by committing a stroke far away
    commit(cmd.create([ink('farInk', line(3000, 3000, 3200, 3100))]), { label: 'Draw' })
    setState({ gestureActive: false })
    await done
    expect(getState().board.items.farInk).toBeDefined()
    expect(agentItems()).toHaveLength(3)
    expect(getState().notice).toBeNull()
  })
  it('a gesture that ends by changing the focus makes the waiting answer stale', async () => {
    seed()
    const { done, call } = await ask()
    setState({ gestureActive: true })
    call.resolve(envelope(call))
    await tick()
    commit(cmd.move(getState().board, ['q'], 50, 50), { label: 'Move' })
    setState({ gestureActive: false })
    await done
    expect(agentItems()).toEqual([])
    expect(getState().notice?.code).toBe('STALE')
  })
  it('Stop while the answer waits behind a gesture drops it', async () => {
    seed()
    const { done, call } = await ask()
    setState({ gestureActive: true })
    call.resolve(envelope(call))
    await tick()
    cancelRun()
    setState({ gestureActive: false })
    await done
    expect(agentItems()).toEqual([])
    expect(getState().notice).toBeNull()
  })
})

describe('isStale', () => {
  function fixture() {
    const s = new Session('bstale')
    s.add([text('p', 0, 0, 'primary'), text('sup', 0, 60, 'support'), box('n1', 0, 300, 80, 40), box('n2', 300, 300, 80, 40), text('other', 5000, 5000, 'unrelated')])
    s.add([{ id: 'edge', kind: 'arrow', from: { type: 'bound', itemId: 'n1', side: 'auto' }, to: { type: 'bound', itemId: 'n2', side: 'auto' }, bends: [], style: cmd.userStyle() }])
    const captured = s.board
    const objects = ['p', 'sup', 'n1', 'n2', 'edge'].map((id) => ({ id })) as AskRequest['objects']
    const req = { focus: { primaryIds: ['p'] }, objects } as AskRequest
    const rects = [{ x: -10, y: -10, w: 100, h: 50 }]
    const stale = (depends: Id[] = ['p']) => isStale(captured, s.board, req, depends, rects)
    return { s, captured, req, rects, stale }
  }
  beforeEach(() => { env.measurer = M })

  it('an unchanged board is not stale', () => {
    const f = fixture()
    expect(f.stale()).toBe(false)
    expect(isStale(f.captured, structuredClone(f.captured), f.req, ['p'], f.rects)).toBe(false)
  })
  it('a different board is stale', () => {
    const f = fixture()
    expect(isStale(f.captured, { ...f.captured, id: 'bother' }, f.req, ['p'], f.rects)).toBe(true)
  })
  it('any change to a primary item is stale: text, move, restyle, delete', () => {
    for (const change of [(b: Board) => cmd.setText(b, 'p', 'x'), (b: Board) => cmd.move(b, ['p'], 1, 0), (b: Board) => cmd.restyle(b, ['p'], { ink: '#AA0000' }), (b: Board) => cmd.remove(b, ['p'], M)]) {
      const f = fixture()
      f.s.edit(change(f.s.board))
      expect(f.stale()).toBe(true)
    }
  })
  it('an edit that was undone still counts for a primary item (its revision moved)', () => {
    const f = fixture()
    f.s.edit(cmd.setText(f.s.board, 'p', 'x'))
    f.s.edit(cmd.setText(f.s.board, 'p', 'primary'))
    expect(f.stale()).toBe(true)
  })
  it('supporting context may be moved or restyled, but not rewritten, rebound or deleted', () => {
    let f = fixture()
    f.s.edit(cmd.move(f.s.board, ['sup'], 500, 500))
    expect(f.stale()).toBe(false)
    f.s.edit(cmd.restyle(f.s.board, ['sup'], { ink: '#AA0000' }))
    expect(f.stale()).toBe(false)
    f.s.edit(cmd.setText(f.s.board, 'sup', 'rewritten'))
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.edit(cmd.remove(f.s.board, ['sup'], M))
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.edit(cmd.rebind(f.s.board, 'edge', 'to', { type: 'point', p: { x: 900, y: 900 } }))
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.edit(cmd.setArrowLabel(f.s.board, 'edge', 'now labelled'))
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.edit(cmd.remove(f.s.board, ['n2'], M)) // also freezes the arrow's binding
    expect(f.stale()).toBe(true)
  })
  it('the anchor and existing link endpoints are held to the strict standard', () => {
    const f = fixture()
    f.s.edit(cmd.move(f.s.board, ['sup'], 5, 5))
    expect(f.stale(['p'])).toBe(false)
    expect(f.stale(['sup'])).toBe(true)
    expect(f.stale(['p', 'n1', 'sup'])).toBe(true)
  })
  it('changes to items that were never sent are ignored', () => {
    const f = fixture()
    f.s.edit(cmd.setText(f.s.board, 'other', 'rewritten'))
    f.s.edit(cmd.remove(f.s.board, ['other'], M))
    expect(f.stale()).toBe(false)
  })
  it('new marks inside the focus are stale; elsewhere they are not', () => {
    let f = fixture()
    f.s.add([ink('farInk', line(4000, 0, 4100, 50))])
    f.s.add([text('farText', -3000, -3000, 'elsewhere')])
    expect(f.stale()).toBe(false)
    f.s.add([ink('strike', line(-5, 10, 80, 12))])
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.add([text('onTop', 20, 20, '?')])
    expect(f.stale()).toBe(true)
    f = fixture()
    f.s.add([ink('edgeTouch', line(95, 45, 300, 300))]) // starts just outside the focus rect
    expect(f.stale()).toBe(false)
  })
  it('a new mark that is drawn and then removed again leaves nothing stale', () => {
    const f = fixture()
    f.s.add([ink('strike', line(-5, 10, 80, 12))])
    f.s.edit(cmd.remove(f.s.board, ['strike'], M))
    expect(f.stale()).toBe(false)
  })
})
