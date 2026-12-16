/** Run lifecycle under interference: B06–B09, B11, B15. */
import { expect, test, type Route } from '@playwright/test'
import { QUESTION, addText, askText, board, centreOf, drawStroke, editText, findText, fixture, focusBoard, openBoard, rectOf, shot, state, stats, waitAnswer, waitPhase, waitRunEnd, watchAsks } from './helpers.ts'

const AT = { x: 120, y: 110 }
const agentItems = async (page: Parameters<typeof board>[0]) => Object.values((await board(page)).items).filter((i) => i.createdBy === 'agent')

test.beforeEach(async ({ page }) => {
  await openBoard(page)
})

test('B06 draw while fixture sleeps', async ({ page }) => {
  await fixture(page, { sleepMs: 1500 })
  const qid = await askText(page, AT, QUESTION)
  await waitPhase(page, 'requesting')
  // The board stays usable: a distant stroke drawn during inference.
  const strokeId = await drawStroke(page, [{ x: 1050, y: 620 }, { x: 1150, y: 700 }, { x: 1250, y: 620 }, { x: 1300, y: 720 }])
  expect((await state(page)).run.phase).toBe('requesting')
  const stroke0 = (await board(page)).items[strokeId]!
  const added = await waitAnswer(page)
  let b = await board(page)
  expect(b.items[strokeId]).toEqual(stroke0)
  expect(b.items[strokeId]!.createdBy).toBe('human')
  expect(added.length).toBeGreaterThan(0)
  const calls = await stats(page)
  // Undo removes exactly the agent contribution; the stroke and question survive.
  await focusBoard(page)
  await page.keyboard.press('Control+z')
  b = await board(page)
  for (const id of added) expect(b.items[id]).toBeUndefined()
  expect(b.items[strokeId]).toBeTruthy()
  expect(b.items[qid]).toBeTruthy()
  expect(await agentItems(page)).toHaveLength(0)
  await page.keyboard.press('Control+Shift+z')
  b = await board(page)
  for (const id of added) expect(b.items[id]).toBeTruthy()
  expect(b.items[strokeId]).toBeTruthy()
  expect(b.order).toHaveLength(2 + added.length)
  expect(await stats(page)).toEqual(calls) // redo replays locally
  await expect(page.locator(`[data-item="${added[0]}"]`)).toBeVisible()
})

test('B07 edit or delete target while waiting', async ({ page }) => {
  await fixture(page, { sleepMs: 1200 })
  // --- edit the target while the provider is working
  const qid = await askText(page, AT, QUESTION)
  await waitPhase(page, 'requesting')
  await editText(page, qid, (old) => old.replace('separate', 'different'))
  await waitRunEnd(page)
  const notice = page.getByTestId('notice')
  await expect(notice).toHaveAttribute('data-code', 'STALE')
  await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible()
  expect(await agentItems(page)).toHaveLength(0)
  let s = await state(page)
  expect(s.board.lastApplied).toBeUndefined()
  expect(s.presence).toBeNull()
  expect(s.history.undo.map((t) => t.label)).toEqual(['Add text', 'Edit text'])
  const q = s.board.items[qid]!
  expect(q.kind === 'text' && q.source).toContain('different Q and V')

  // --- delete the target while the retry is working
  await notice.getByRole('button', { name: 'Retry' }).click()
  await waitPhase(page, 'requesting')
  const c = centreOf(await rectOf(page, qid))
  await page.mouse.click(c.x, c.y)
  await page.keyboard.press('Delete')
  expect((await board(page)).items[qid]).toBeUndefined()
  await waitRunEnd(page)
  await expect(notice).toHaveAttribute('data-code', 'STALE')
  await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible()
  s = await state(page)
  expect(s.board.order).toHaveLength(0)
  expect(s.board.lastApplied).toBeUndefined()
  expect(s.history.undo.map((t) => t.label)).toEqual(['Add text', 'Edit text', 'Delete'])

  // --- the retry action captures a fresh scene: undo the delete, retry, and the answer lands
  await fixture(page, { sleepMs: 0 })
  await focusBoard(page)
  await page.keyboard.press('Control+z')
  await notice.getByRole('button', { name: 'Retry' }).click()
  await waitAnswer(page)
  await findText(page, 'Q helps decide how much to read')
})

test('B08 stop then receive late result', async ({ page }) => {
  // The browser boundary: the bridge's reply is held back and released only after Stop.
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let fulfilError: string | null = null
  let reached = false
  await page.route('**/api/ask', async (route: Route) => {
    const res = await route.fetch()
    const body = await res.text()
    reached = true
    await held
    try { await route.fulfill({ status: 200, contentType: 'application/json', body }) } catch (e) { fulfilError = String(e) }
  })
  const qid = await askText(page, AT, QUESTION)
  await waitPhase(page, 'requesting')
  await expect.poll(() => reached).toBe(true) // a complete, valid answer exists and is in flight
  const before = await state(page)
  const stop = page.getByRole('button', { name: /Stop/ })
  await expect(stop).toBeVisible()
  await stop.click()
  await expect(page.getByTestId('run-phase')).toHaveText('Stopped')
  await expect(page.getByTestId('announce')).toContainText('Stopped')
  release()
  await page.waitForTimeout(600)
  const after = await state(page)
  expect(after.board.revision).toBe(before.board.revision)
  expect(after.board.order).toEqual([qid])
  expect(after.board.lastApplied).toBeUndefined()
  expect(after.history.undo).toHaveLength(1)
  expect(after.presence).toBeNull()
  expect(after.notice).toBeNull()
  // No stuck spinner: the status clears and Ask is available again.
  await expect(page.getByTestId('run-phase')).toHaveCount(0)
  await expect(page.getByTestId('invoke')).toBeVisible()
  await expect(page.getByTestId('agent-cursor')).toHaveCount(0)
  expect((await state(page)).run).toEqual({ phase: 'idle', runId: null, focusRects: [] })
  void fulfilError

  // Same again with Escape, where the provider itself is slow and the reply would arrive after the stop.
  await page.unroute('**/api/ask')
  await fixture(page, { sleepMs: 700 })
  await focusBoard(page)
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  await page.keyboard.press('Escape')
  await waitPhase(page, 'stopped')
  await page.waitForTimeout(1000) // past the moment the slow provider would have answered
  await waitPhase(page, 'idle')
  const end = await state(page)
  expect(end.board.revision).toBe(before.board.revision)
  expect(end.history.undo).toHaveLength(1)
  expect(end.run.phase).toBe('idle')
  // And the board is not left in a state that refuses the next ask.
  await fixture(page, { sleepMs: 0 })
  await page.keyboard.press('Control+Enter')
  await waitAnswer(page)
})

test('B08b a reply for a stopped run cannot commit into the next run', async ({ page }) => {
  // Forge the worst case at the browser boundary: run 2 receives run 1's (valid) envelope.
  const bodies: string[] = []
  let n = 0
  await page.route('**/api/ask', async (route: Route) => {
    n++
    if (n === 1) {
      const res = await route.fetch()
      bodies.push(await res.text())
      await new Promise((r) => setTimeout(r, 400))
      try { await route.fulfill({ status: 200, contentType: 'application/json', body: bodies[0]! }) } catch { /* aborted by Stop */ }
    } else {
      await route.fulfill({ status: 200, contentType: 'application/json', body: bodies[0]! })
    }
  })
  await askText(page, AT, QUESTION)
  await waitPhase(page, 'requesting')
  await expect.poll(() => bodies.length).toBe(1)
  await page.keyboard.press('Escape')
  await waitPhase(page, 'stopped')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('notice')).toHaveAttribute('data-code', 'INVALID_PROPOSAL')
  const s = await state(page)
  expect(s.board.order).toHaveLength(1)
  expect(s.board.lastApplied).toBeUndefined()
  expect(s.history.undo).toHaveLength(1)
  expect(s.run.phase).toBe('idle')
})

test('B09 press invocation shortcut repeatedly', async ({ page }) => {
  const asks = watchAsks(page)
  await fixture(page, { sleepMs: 600 })
  const before = await stats(page)
  await addText(page, AT, QUESTION)
  await focusBoard(page)
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+Enter')
  // A held key auto-repeats.
  await page.keyboard.down('Control')
  await page.keyboard.down('Enter')
  for (let i = 0; i < 5; i++) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.keyboard.up('Control')
  await expect(page.getByTestId('announce')).toContainText(/already in progress|Asking/)
  const added = await waitAnswer(page)
  await page.waitForTimeout(300)
  expect(asks.count()).toBe(1)
  const after = await stats(page)
  expect(after.providerCalls - before.providerCalls).toBe(1)
  expect(after.askCount - before.askCount).toBe(1)
  const b = await board(page)
  expect(b.order).toHaveLength(1 + added.length)
  expect(Object.values(b.items).filter((i) => i.kind === 'text' && i.source.startsWith('Q helps decide'))).toHaveLength(1)
})

test('B09b held shortcut inside the editor sends one request', async ({ page }) => {
  const asks = watchAsks(page)
  await fixture(page, { sleepMs: 400 })
  await page.mouse.dblclick(AT.x, AT.y)
  await page.keyboard.type(QUESTION)
  await page.keyboard.down('Control')
  for (let i = 0; i < 6; i++) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await page.keyboard.up('Control')
  await waitAnswer(page)
  await page.waitForTimeout(300)
  expect(asks.count()).toBe(1)
  expect(Object.values((await board(page)).items).filter((i) => i.createdBy === 'human')).toHaveLength(1)
})

test('B11 pan away before result', async ({ page }) => {
  await fixture(page, { sleepMs: 1000 })
  await askText(page, AT, QUESTION)
  await waitPhase(page, 'requesting')
  await page.mouse.move(700, 500)
  await page.mouse.wheel(4000, 2500)
  await expect.poll(async () => (await state(page)).camera.pan).toEqual({ x: -4000, y: -2500 })
  const added = await waitAnswer(page)
  const s = await state(page)
  expect(s.camera).toEqual({ pan: { x: -4000, y: -2500 }, zoom: 1 }) // never forced
  expect(s.selection).toEqual([])
  expect(s.resultIds).toEqual(added)
  await expect(page.locator(`[data-item="${added[0]}"]`)).toHaveCount(0) // culled: off screen
  const show = page.locator('button.edge', { hasText: 'Show result' })
  await expect(show).toBeVisible()
  await show.click()
  for (const id of added) {
    const it = (await board(page)).items[id]!
    if (it.kind !== 'text') continue
    const r = await rectOf(page, id)
    expect(r.x).toBeGreaterThanOrEqual(0)
    expect(r.y).toBeGreaterThanOrEqual(0)
    expect(r.x + r.w).toBeLessThanOrEqual(1440)
    expect(r.y + r.h).toBeLessThanOrEqual(900)
  }
  await expect(show).toHaveCount(0)
})

test('B15 inject malformed response, timeout, rate limit', async ({ page }) => {
  const qid = await addText(page, AT, QUESTION)
  await focusBoard(page)
  const base = await state(page)
  const notice = page.getByTestId('notice')
  const expectUntouched = async (code: string) => {
    await expect(notice).toHaveAttribute('data-code', code)
    await waitRunEnd(page)
    const s = await state(page)
    expect(s.board.order, `${code}: no partial answer`).toEqual([qid])
    expect(s.board.revision).toBe(base.board.revision)
    expect(s.board.lastApplied).toBeUndefined()
    expect(s.history.undo).toHaveLength(1)
    expect(s.presence).toBeNull()
    expect(s.run.phase).toBe('idle')
    await expect(page.getByTestId('agent-cursor')).toHaveCount(0)
    await expect(page.getByTestId('invoke')).toBeVisible()
    // Safe copy only: never raw provider output on the board or in the notice.
    const text = await notice.innerText()
    expect(text).not.toMatch(/not-a-list|<b>|stack|Error:|\{/)
    return text
  }
  const ask = async () => { await focusBoard(page); await page.keyboard.press('Control+Enter') }

  // 1. The provider returns a malformed proposal (rejected by the bridge).
  await fixture(page, { malformed: true })
  await ask()
  await expectUntouched('INVALID_PROPOSAL')
  await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible()

  // 2. Timeout.
  await fixture(page, { reset: true })
  await fixture(page, { failCode: 'TIMEOUT' })
  await ask()
  expect(await expectUntouched('TIMEOUT')).toContain('timed out')
  await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible()

  // 3. Rate limit.
  await fixture(page, { failCode: 'RATE_LIMIT' })
  await ask()
  expect(await expectUntouched('RATE_LIMIT')).toContain('limit')
  await page.screenshot({ path: shot('07-failure-state.png') })

  // 4. Forged at the browser boundary: a 200 whose body is half an answer / unsafe / not JSON.
  await fixture(page, { reset: true })
  const forged: Array<(req: any) => { status: number; body: string }> = [
    (req) => ({ status: 200, body: JSON.stringify({ protocol: 1, runId: req.runId, boardId: req.boardId, capturedRev: req.capturedRev, proposal: { protocol: 1, intent: 'explain', anchorId: req.objects[0].id, side: 'below', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: 'half' }], links: [] } }) }),
    (req) => ({ status: 200, body: JSON.stringify({ protocol: 1, runId: req.runId, boardId: req.boardId, capturedRev: req.capturedRev, proposal: { protocol: 1, intent: 'explain', anchorId: 'not-on-the-board', side: 'below', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: 'orphan', row: 0, col: 0 }], links: [] } }) }),
    (req) => ({ status: 200, body: JSON.stringify({ protocol: 1, runId: req.runId, boardId: req.boardId, capturedRev: req.capturedRev, proposal: { protocol: 1, intent: 'explain', anchorId: req.objects[0].id, side: 'below', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: '<script>alert(1)</script>', row: 0, col: 0 }], links: [] } }) }),
    (req) => ({ status: 200, body: JSON.stringify({ protocol: 1, runId: req.runId, boardId: req.boardId, capturedRev: req.capturedRev + 1, proposal: { protocol: 1, intent: 'explain', anchorId: req.objects[0].id, side: 'below', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: 'wrong revision', row: 0, col: 0 }], links: [] } }) }),
    () => ({ status: 200, body: '{"protocol":1,"runId":"r' }),
    () => ({ status: 200, body: '<html>proxy error</html>' }),
  ]
  let current = forged[0]!
  await page.route('**/api/ask', async (route: Route) => {
    const out = current(route.request().postDataJSON())
    await route.fulfill({ status: out.status, contentType: 'application/json', body: out.body })
  })
  for (const f of forged) {
    current = f
    await notice.getByRole('button', { name: 'Dismiss' }).click()
    await ask()
    await expectUntouched('INVALID_PROPOSAL')
    await expect(page.locator('.texts')).not.toContainText(/half|orphan|alert|wrong revision/)
  }
  // 5. A 500 with garbage, and a dropped connection.
  current = () => ({ status: 500, body: 'Traceback (most recent call last): secret' })
  await ask()
  expect(await expectUntouched('PROVIDER')).not.toContain('Traceback')
  await page.unroute('**/api/ask')
  await page.route('**/api/ask', (route: Route) => route.abort('connectionreset'))
  await ask()
  await expectUntouched('PROVIDER')
  await page.unroute('**/api/ask')

  // Recovery: Retry captures a fresh scene and succeeds.
  await notice.getByRole('button', { name: 'Retry' }).click()
  const added = await waitAnswer(page)
  expect(added.length).toBeGreaterThan(0)
  await expect(notice).toHaveCount(0)
})
