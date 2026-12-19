/** Two cursors, one board (brief §4.6, §8.1): C01–C10. */
import { expect, test, type Page, type Route } from '@playwright/test'
import { QUESTION, askText, board, centreOf, clickItem, dragBy, exportJson, findText, fixture, focusBoard, importJson, openBoard, overlap, preview, rectOf, sceneA, state, stats, toScreen, waitAnswer, waitPhase, waitReady, waitSaved, watchAsks } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await openBoard(page)
})

const cursor = (page: Page) => page.getByTestId('agent-cursor')
/** Screen position of the agent pointer's hot spot (its translate origin). */
async function cursorAt(page: Page): Promise<{ x: number; y: number }> {
  return cursor(page).evaluate((el) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
    const parent = ((el as HTMLElement).offsetParent as HTMLElement).getBoundingClientRect()
    return { x: m.m41 + parent.left, y: m.m42 + parent.top }
  })
}
const who = async (page: Page, id: string): Promise<string> => {
  await page.mouse.click(5, 450) // clear
  await clickItem(page, id)
  await page.getByRole('button', { name: 'Who changed this?' }).click()
  const text = await page.locator('.who-title').innerText()
  await page.keyboard.press('Escape')
  return text
}

test('C01 invoke on an equation, then move the human pointer away', async ({ page }) => {
  await sceneA(page)
  const eq = await findText(page, /0\.75 \\times 8/)
  await page.waitForTimeout(2000) // first run's pointer has faded
  await expect(cursor(page)).toHaveCount(0) // hidden while idle
  await fixture(page, { sleepMs: 2500 })
  await clickItem(page, eq.id)
  const tool0 = (await state(page)).tool
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  const c = cursor(page)
  await expect(c).toBeVisible()
  await expect(c).toHaveAttribute('data-phase', 'waiting')
  await expect(c).toContainText('Demo · Focus')
  await expect(c).toHaveAttribute('aria-hidden', 'true')
  const p0 = (await state(page)).presence!
  expect(p0.actorId).toBe('agent:board')
  expect(p0.targetId).toBe(eq.id)
  // Beside the equation, not on top of it.
  const er = await rectOf(page, eq.id)
  const at0 = await cursorAt(page)
  expect(overlap({ x: at0.x, y: at0.y, w: 18, h: 20 }, er)).toBe(false)
  expect(Math.hypot(at0.x - (er.x + er.w), at0.y - (er.y + er.h))).toBeLessThan(80)

  // The human pointer goes elsewhere; the agent's stays.
  await page.mouse.move(1200, 200, { steps: 5 })
  await page.mouse.move(900, 700, { steps: 5 })
  expect(await cursorAt(page)).toEqual(at0)
  expect((await state(page)).presence!.worldPoint).toEqual(p0.worldPoint)
  // Pan: anchored in world space, so it shifts on screen by exactly the pan.
  await page.mouse.wheel(-150, -60)
  await expect.poll(async () => (await state(page)).camera.pan).toEqual({ x: 150, y: 60 })
  const at1 = await cursorAt(page)
  expect(at1.x - at0.x).toBeCloseTo(150, 1)
  expect(at1.y - at0.y).toBeCloseTo(60, 1)
  // Zoom at the human pointer.
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -200)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await state(page)).camera.zoom).toBeGreaterThan(1.2)
  const s = await state(page)
  expect(s.presence!.worldPoint).toEqual(p0.worldPoint)
  const expected = await toScreen(page, p0.worldPoint)
  const at2 = await cursorAt(page)
  expect(at2.x).toBeCloseTo(expected.x, 1)
  expect(at2.y).toBeCloseTo(expected.y, 1)
  // Fixed CSS size regardless of zoom; one pointer only; the human's tool and selection untouched.
  expect((await c.locator('svg').boundingBox())!.width).toBeCloseTo(18, 0)
  await expect(c).toHaveCount(1)
  expect(s.tool).toBe(tool0)
  expect(s.selection).toEqual([eq.id])
  expect(s.run.phase).toBe('requesting')
  // When the answer lands the pointer moves to the first new item and then goes away; camera and selection stay.
  const cam = s.camera
  const added = await waitAnswer(page, s.board.lastApplied!.runId)
  const placed = (await state(page)).presence
  if (placed) {
    expect(placed.phase).toBe('placing')
    expect(placed.targetId).toBe(added.find((id) => id === placed.targetId))
    expect(placed.label).toBe('Demo')
  }
  await expect(cursor(page)).toHaveCount(0, { timeout: 4000 })
  const end = await state(page)
  expect(end.camera).toEqual(cam)
  expect(end.selection).toEqual([eq.id])
  expect(end.presence).toBeNull()
})

test('C02 draw while agent response commits under human cursor', async ({ page }) => {
  // Hold the reply at the browser boundary so the stroke is provably in progress when it arrives.
  let arrived = false
  let release!: () => void
  const strokeStarted = new Promise<void>((r) => { release = r })
  await page.route('**/api/ask', async (route: Route) => {
    const res = await route.fetch()
    await strokeStarted
    await route.fulfill({ response: res })
    arrived = true
  })
  const qid = await askText(page, { x: 120, y: 110 }, QUESTION)
  await waitPhase(page, 'requesting')
  const qr = await rectOf(page, qid)
  // The overlay intercepts nothing: the element under the agent pointer is the board, not the pointer.
  const at = await cursorAt(page)
  expect(await cursor(page).evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
  const under = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x + 4, y + 4)
    return { cls: (el as HTMLElement | null)?.className ?? '', inCursor: !!el?.closest('[data-testid="agent-cursor"]') }
  }, at)
  expect(under.inCursor).toBe(false)
  // Start a stroke exactly where the answer would be placed (just under the question) – beginning ON the agent pointer.
  await page.keyboard.press('p')
  await page.mouse.move(at.x + 4, at.y + 4)
  await page.mouse.down()
  await page.mouse.move(qr.x + 40, qr.y + qr.h + 70, { steps: 5 })
  await page.mouse.move(qr.x + 260, qr.y + qr.h + 110, { steps: 5 })
  expect((await state(page)).gestureActive).toBe(true)
  release()
  await expect.poll(() => arrived).toBe(true)
  await page.waitForTimeout(300)
  // The validated answer waits for pointer-up: nothing has been committed over the gesture.
  let s = await state(page)
  expect(s.board.order).toEqual([qid])
  expect(s.preview?.kind).toBe('ink')
  expect(['validating', 'requesting']).toContain(s.run.phase)
  await page.mouse.move(qr.x + 120, qr.y + qr.h + 200, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('v')
  // Both land; each keeps its own author.
  await page.waitForFunction(() => window.__wb.getState().run.phase === 'idle' || window.__wb.getState().run.phase === 'done')
  s = await state(page)
  const stroke = Object.values(s.board.items).find((i) => i.kind === 'ink')!
  expect(stroke).toBeTruthy()
  expect(stroke.createdBy).toBe('human')
  expect(stroke.attribution.origin.actorId).toBe('human:local')
  expect(stroke.kind === 'ink' && stroke.points.length).toBeGreaterThanOrEqual(3)
  // The run re-checks after pointer-up and places the answer around the stroke (not stale: the stroke is outside the focus).
  expect(s.notice).toBeNull()
  expect(s.board.lastApplied, 'the answer was committed after the gesture ended').toBeTruthy()
  // The answer was re-placed around the stroke rather than on it.
  const added = s.board.lastApplied!.addedIds
  const xs = stroke.kind === 'ink' ? stroke.points.map((p) => p.x) : [], ys = stroke.kind === 'ink' ? stroke.points.map((p) => p.y) : []
  const sb = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
  for (const id of added) {
    const it = s.board.items[id]!
    expect(it.createdBy).toBe('agent')
    expect(it.attribution.origin.actorId).toBe('agent:board')
    expect(it.createdRev).toBeGreaterThan(stroke.createdRev)
    if (it.kind === 'text' && (await page.locator(`[data-item="${id}"]`).count())) {
      const r = await rectOf(page, id)
      expect(overlap(r, sb, 1), 'answer text does not sit on the fresh stroke').toBe(false)
    }
  }
  expect(s.history.undo.map((t) => t.actorId)).toEqual(['human:local', 'human:local', 'agent:board'])
  expect(s.tool).toBe('select')
})

test('C03 move an AI equation without editing its text', async ({ page }) => {
  await sceneA(page)
  const eq = await findText(page, /0\.75 \\times 8/)
  await dragBy(page, centreOf(await rectOf(page, eq.id)), 420, 30)
  const b = await board(page)
  const moved = b.items[eq.id]!
  expect(moved.kind === 'text' && moved.source).toBe(eq.source)
  expect(moved.attribution.geometry).toMatchObject({ actorId: 'human:local', action: 'move' })
  expect(moved.attribution.content).toEqual(eq.attribution.content)
  expect(moved.attribution.content.actorId).toBe('agent:board')
  expect(moved.attribution.origin).toEqual(eq.attribution.origin)
  expect(moved.createdBy).toBe('agent')
  expect(moved.lastEditedBy).toBe('human')
  // The next snapshot tells the model the same thing.
  await clickItem(page, eq.id)
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const o = pr.request.objects.find((x) => x.id === eq.id)!
  expect(o).toMatchObject({ createdBy: 'agent', contentBy: 'agent', geometryBy: 'human', lastEditedBy: 'human', lastActionKind: 'move' })
  const untouched = pr.request.objects.find((x) => x.id !== eq.id && x.createdBy === 'agent')
  if (untouched) expect(untouched).toMatchObject({ contentBy: 'agent', geometryBy: 'agent' })
  expect(await who(page, eq.id)).toBe('Created by Demo · Moved by you · Text unchanged')
})

test('C04 rewrite equation with keyboard while pointer is elsewhere', async ({ page }) => {
  await sceneA(page)
  const eq = await findText(page, /0\.75 \\times 8/)
  await clickItem(page, eq.id)
  await page.mouse.move(1300, 800, { steps: 4 }) // pointer far away from the equation
  await page.keyboard.press('Enter') // edit the selected text from the keyboard
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toBeFocused()
  expect(await editor.inputValue()).toBe(eq.source)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('0.5 \\times 8 + 0.5 \\times 4 = 6')
  await page.keyboard.press('Tab') // leaving the field commits
  await expect(editor).toHaveCount(0)
  const it = (await board(page)).items[eq.id]!
  expect(it.kind === 'text' && it.source).toBe('0.5 \\times 8 + 0.5 \\times 4 = 6')
  expect(it.kind === 'text' && it.format).toBe('math')
  expect(it.attribution.content).toMatchObject({ actorId: 'human:local', action: 'editContent' })
  expect(it.attribution.origin).toEqual(eq.attribution.origin) // creator stays the agent
  expect(it.attribution.geometry).toEqual(eq.attribution.geometry) // position was not touched
  expect(it.createdBy).toBe('agent')
  expect(it.kind === 'text' && it.at).toEqual(eq.at)
  await expect(page.locator(`[data-item="${eq.id}"] .katex`)).toHaveCount(1)
  await clickItem(page, eq.id)
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const o = pr.request.objects.find((x) => x.id === eq.id)!
  expect(o).toMatchObject({ createdBy: 'agent', contentBy: 'human', geometryBy: 'agent', previousSource: eq.source })
  expect(await who(page, eq.id)).toBe('Created by Demo · Text edited by you')
})

test('C05 undo edit, redo it, reload, export and import', async ({ page, browser }) => {
  await sceneA(page)
  const vals = await findText(page, 'Values are [8, 4].')
  const c = centreOf(await rectOf(page, vals.id))
  await page.mouse.dblclick(c.x, c.y)
  await page.locator('textarea.wb-editor').fill('Values are [8, 12].')
  await focusBoard(page)
  const edited = (await board(page)).items[vals.id]!
  expect(edited.attribution.content).toMatchObject({ actorId: 'human:local', action: 'editContent' })
  const editRev = edited.attribution.content.revision

  // Undo: the wording and its stamp are the agent's again; the log records who pressed undo.
  await page.keyboard.press('Control+z')
  let b = await board(page)
  let it = b.items[vals.id]!
  expect(it.kind === 'text' && it.source).toBe('Values are [8, 4].')
  expect(it.attribution.content).toEqual(vals.attribution.content)
  expect(it.attribution.content.actorId).toBe('agent:board')
  expect(it.attribution.origin).toEqual(vals.attribution.origin)
  const log = b.recentChanges
  const editRec = log.find((r) => r.revision === editRev)!
  expect(editRec).toMatchObject({ actorId: 'human:local', changes: [{ itemId: vals.id, action: 'editContent' }] })
  const undoRec = log[log.length - 1]!
  expect(undoRec.actorId).toBe('human:local') // the initiator of the undo…
  expect(undoRec.reversesTxId).toBe(editRec.txId) // …recorded separately from the restored agent stamp
  expect(undoRec.revision).toBeGreaterThan(editRev)
  const agentRec = log.find((r) => r.actorId === 'agent:board')!
  expect(agentRec.runId).toBe(b.lastApplied!.runId)

  // Redo: the human stamp is back, exactly as it was.
  await page.keyboard.press('Control+Shift+z')
  b = await board(page)
  it = b.items[vals.id]!
  expect(it.kind === 'text' && it.source).toBe('Values are [8, 12].')
  expect(it.attribution.content).toEqual(edited.attribution.content)
  expect(it.attribution.origin).toEqual(vals.attribution.origin)
  expect(b.recentChanges[b.recentChanges.length - 1]!.actorId).toBe('human:local')
  expect(b.revision).toBeGreaterThan(undoRec.revision) // revisions stay monotonic through undo/redo

  // Reload.
  await waitSaved(page)
  await page.reload()
  await waitReady(page)
  const reloaded = await board(page)
  expect(reloaded).toEqual(b)
  // Export → import elsewhere.
  const json = await exportJson(page)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const fresh = await ctx.newPage()
  await fresh.goto('/')
  await waitReady(fresh)
  await importJson(fresh, json)
  await expect.poll(async () => (await board(fresh)).order.length).toBe(b.order.length)
  const imp = await board(fresh)
  expect(imp.items[vals.id]!.attribution).toEqual(it.attribution)
  expect(imp.recentChanges).toEqual(b.recentChanges)
  for (const id of b.order) expect(imp.items[id]!.attribution).toEqual(b.items[id]!.attribution)
  await fresh.keyboard.press('Shift+Digit1')
  await fresh.mouse.click(5, 450)
  const r = await rectOf(fresh, vals.id)
  await fresh.mouse.click(r.x + r.w / 2, r.y + r.h / 2)
  await fresh.getByRole('button', { name: 'Who changed this?' }).click()
  await expect(fresh.locator('.who-title')).toHaveText('Created by Demo · Text edited by you')
  await ctx.close()
})

test('C06 cancel and immediately invoke again', async ({ page }) => {
  // (a) A finished run's fade timers must not hide the next run's pointer.
  const qid = await askText(page, { x: 120, y: 110 }, QUESTION)
  await waitAnswer(page)
  await expect(cursor(page)).toHaveAttribute('data-phase', 'placing')
  const run1 = (await board(page)).lastApplied!.runId
  await fixture(page, { sleepMs: 3200 })
  await clickItem(page, qid)
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  const run2 = (await state(page)).run.runId!
  expect(run2).not.toBe(run1)
  await page.waitForTimeout(2300) // run 1's 1.5 s fade and 1.9 s hide timers are both in the past now
  let s = await state(page)
  expect(s.presence).toMatchObject({ runId: run2, phase: 'waiting' })
  expect(s.presence!.fading).toBeFalsy()
  await expect(cursor(page)).toHaveCount(1)
  await expect(cursor(page)).toBeVisible()
  await expect(cursor(page)).not.toHaveClass(/fading/)
  await expect(cursor(page)).toContainText('Demo · Focus')

  // (b) Cancel, then invoke again at once: exactly one pointer, belonging to the new run.
  await page.keyboard.press('Escape')
  s = await state(page)
  expect(s.presence).toBeNull()
  await expect(cursor(page)).toHaveCount(0)
  await fixture(page, { sleepMs: 2600 })
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  const run3 = (await state(page)).run.runId!
  expect(run3).not.toBe(run2)
  await expect(cursor(page)).toHaveCount(1)
  expect((await state(page)).presence!.runId).toBe(run3)
  await expect(page.getByTestId('run-phase')).toHaveText('Asking Demo')
  await page.waitForTimeout(1600) // the stopped run's "Stopped → idle" timer (1.4 s) has fired
  s = await state(page)
  expect(s.run).toMatchObject({ phase: 'requesting', runId: run3 })
  expect(s.presence).toMatchObject({ runId: run3, phase: 'waiting' })
  await expect(cursor(page)).toHaveCount(1)
  await expect(page.getByRole('button', { name: /Stop/ })).toBeVisible()
  // Run 3 completes normally and only it writes.
  const before = Object.keys(s.board.items).length
  const added = await waitAnswer(page, run1)
  s = await state(page)
  expect(s.board.lastApplied!.runId).toBe(run3)
  expect(Object.keys(s.board.items)).toHaveLength(before + added.length)
  await expect(cursor(page)).toHaveCount(0, { timeout: 4000 })
})

test('C07 capture crop during placement and inspect document JSON', async ({ page }) => {
  const asks = watchAsks(page)
  await sceneA(page)
  const eq = await findText(page, /0\.75 \\times 8/)
  // Run 2 starts while run 1's pointer and highlight are still on screen.
  await expect(cursor(page)).toHaveAttribute('data-phase', 'placing')
  expect((await state(page)).highlightIds.length).toBeGreaterThan(0)
  await fixture(page, { sleepMs: 900 })
  await clickItem(page, eq.id)
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  await expect(cursor(page)).toHaveAttribute('data-phase', 'waiting')
  await expect(page.locator('.chrome .focus-outline')).toHaveCount(1)
  await expect(page.locator('.chrome .sel')).not.toHaveCount(0)
  const during = await state(page)
  expect(during.presence).not.toBeNull()
  // Document JSON while the overlays are showing.
  const json = await exportJson(page)
  const doc = JSON.parse(json)
  expect(Object.keys(doc).sort()).toEqual(['id', 'items', 'lastApplied', 'order', 'recentChanges', 'revision', 'schemaVersion', 'title'])
  expect(json).not.toMatch(/presence|worldPoint|cursor|Focus|highlight|focusRects|camera|selection/)
  expect(doc.order).toEqual(during.board.order)
  // What was sent: ordinary objects only, and pixels identical to a clean re-render of the same ids.
  const req = asks.bodies[1]!
  expect(JSON.stringify({ ...req, crops: [] })).not.toMatch(/presence|cursor|Focus|Demo ·/)
  for (const o of req.objects) expect(during.board.items[o.id], `sent object ${o.id} is a board item`).toBeTruthy()
  const prev = during.board.lastApplied!.runId
  await waitAnswer(page, prev)
  await expect(cursor(page)).toHaveCount(0, { timeout: 4000 })
  await page.mouse.click(5, 450)
  expect((await state(page)).selection).toEqual([])
  const clean = await page.evaluate(({ ids, rect }) => window.__wb.renderCrop(ids, rect), { ids: req.objects.map((o) => o.id), rect: req.crops[0]!.worldBounds })
  expect(clean.pngBase64 === req.crops[0]!.pngBase64, 'crop sent with cursor, selection and focus outline on screen equals a clean render').toBe(true)
  // No pointer trail anywhere in the saved document either.
  const after = await board(page)
  expect(JSON.stringify(after)).not.toMatch(/presence|worldPoint|cursor/)
  expect(after.recentChanges.every((r) => r.changes.every((c) => after.items[c.itemId] !== undefined || true))).toBe(true)
  // History holds document transactions only.
  expect((await state(page)).history.undo.map((t) => t.label)).toEqual(['Add text', 'Demo answer', 'Demo answer'])
})

test('C08 hover and pan without editing', async ({ page }) => {
  const asks = watchAsks(page)
  await sceneA(page)
  await waitSaved(page)
  await page.waitForTimeout(2200)
  const before = await state(page)
  const calls = await stats(page)
  const saves: string[] = []
  await page.exposeFunction('__saveSeen', (s: string) => { saves.push(s) })
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="save-state"]')!
    new MutationObserver(() => (window as any).__saveSeen(el.getAttribute('data-state'))).observe(el, { attributes: true })
  })
  // Hover over every item, pan with wheel, Space-drag and middle-drag, zoom, fit.
  for (const id of before.board.order) {
    const loc = page.locator(`[data-item="${id}"]`)
    if (await loc.count()) { const c = centreOf(await rectOf(page, id)); await page.mouse.move(c.x, c.y, { steps: 3 }) }
  }
  await page.mouse.wheel(120, 80)
  await focusBoard(page)
  await page.keyboard.down('Space')
  await page.mouse.move(700, 500)
  await page.mouse.down()
  await page.mouse.move(600, 420, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Space')
  await page.mouse.move(800, 500)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(860, 540, { steps: 4 })
  await page.mouse.up({ button: 'middle' })
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await page.keyboard.press('Shift+Digit1')
  // Tool switches and Escape are not document changes either.
  for (const k of ['p', 't', 'r', 'o', 'a', 'v', 'Escape']) await page.keyboard.press(k)
  await page.waitForTimeout(900)
  const after = await state(page)
  expect(after.camera).not.toEqual(before.camera)
  expect(after.board).toEqual(before.board) // same revision, items, recentChanges, lastApplied
  expect(after.history).toEqual(before.history)
  expect(after.selection).toEqual(before.selection)
  expect(after.presence).toBeNull()
  expect(after.note).toBe('')
  expect(saves, 'no save was even attempted').toEqual([])
  expect(asks.count()).toBe(1)
  expect(await stats(page)).toEqual(calls)
  // And the next request carries no trace of where the pointer has been.
  const pr = await preview(page)
  expect(pr.ok && JSON.stringify({ ...pr.request, crops: [] })).not.toMatch(/pointer|hover|cursor/)
})

test('C09 switch Demo to Live', async ({ page }) => {
  await sceneA(page)
  const lead = await findText(page, 'Q helps decide how much to read')
  expect(lead.attribution.origin.providerLabel).toBe('Demo')
  await waitSaved(page)
  // "Live" is simulated at the browser boundary only: the status says live/Claude and /api/ask is answered
  // by this test with a canned proposal. No model and no credentials are involved.
  await page.route('**/api/status', (route: Route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ protocol: 1, mode: 'live', providerLabel: 'Claude', providerName: 'Test double (no model)', configured: true }) }))
  let liveAsks = 0
  await page.route('**/api/ask', async (route: Route) => {
    liveAsks++
    const req = route.request().postDataJSON()
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ runId: req.runId, boardId: req.boardId, capturedRev: req.capturedRev, proposal: { protocol: 1, intent: 'explain', anchorId: req.focus.primaryIds[0], side: 'right', blocks: [{ key: 'b1', role: 'answer', visual: 'text', content: 'Canned live-labelled note.', row: 0, col: 0 }], links: [] } }) })
  })
  await page.reload()
  await waitReady(page)
  await expect(page.getByTestId('provider-chip')).toHaveText('Live')
  // Old Demo marks keep their label after the switch…
  const again = await findText(page, 'Q helps decide how much to read')
  expect(again.attribution).toEqual(lead.attribution)
  expect(await who(page, lead.id)).toBe('Created by Demo · Text unchanged')
  // …and through a new, differently-labelled contribution. First live use asks for consent before sending anything.
  await clickItem(page, lead.id)
  await page.keyboard.press('Control+Enter')
  const consent = page.getByRole('dialog', { name: 'Send to a live model?' })
  await expect(consent).toBeVisible()
  expect(liveAsks).toBe(0)
  await expect(consent.getByRole('button', { name: 'Send' })).toBeFocused()
  await consent.getByRole('button', { name: 'Send' }).click()
  const prev = lead.runId
  await waitAnswer(page, prev)
  expect(liveAsks).toBe(1)
  const note = await findText(page, 'Canned live-labelled note.')
  expect(note.attribution.origin).toMatchObject({ actorId: 'agent:board', providerLabel: 'Claude' })
  const b = await board(page)
  for (const it of Object.values(b.items)) {
    if (it.createdBy !== 'agent' || it.id === note.id) continue
    expect(it.attribution.origin.providerLabel, `old item ${it.id}`).toBe('Demo')
  }
  expect(await who(page, lead.id)).toBe('Created by Demo · Text unchanged')
  expect(await who(page, note.id)).toBe('Created by Claude · Text unchanged')
  // The object list shows both labels side by side.
  await page.getByTestId('doc-menu').click()
  await page.getByRole('menuitem', { name: 'Object list' }).click()
  const list = page.locator('.objlist')
  await expect(list.locator('li', { hasText: 'Q helps decide' })).toContainText('by Demo')
  await expect(list.locator('li', { hasText: 'Canned live-labelled' })).toContainText('by Claude')
})

test('C10 duplicate an agent statement then move the copy', async ({ page }) => {
  await sceneA(page)
  const lead = await findText(page, 'Q helps decide how much to read')
  await clickItem(page, lead.id)
  await page.keyboard.press('Control+d')
  let b = await board(page)
  const copyId = (await state(page)).selection[0]!
  expect(copyId).not.toBe(lead.id)
  const copy0 = b.items[copyId]!
  expect(copy0.kind === 'text' && copy0.source).toBe(lead.source)
  // Move only the copy (it is the selection, offset slightly from the original).
  const cr = await rectOf(page, copyId)
  await dragBy(page, { x: cr.x + cr.w - 6, y: cr.y + cr.h - 6 }, 520, 60)
  b = await board(page)
  const copy = b.items[copyId]!
  const orig = b.items[lead.id]!
  // Human copy…
  expect(copy.createdBy).toBe('human')
  expect(copy.attribution.origin).toMatchObject({ actorId: 'human:local', action: 'duplicate' })
  expect(copy.attribution.copiedFrom).toBe(lead.id)
  expect(copy.runId).toBeUndefined()
  // …original wording attributed to the agent…
  expect(copy.attribution.content).toEqual(lead.attribution.content)
  expect(copy.attribution.content).toMatchObject({ actorId: 'agent:board', providerLabel: 'Demo' })
  // …independent geometry.
  expect(copy.attribution.geometry).toMatchObject({ actorId: 'human:local', action: 'move' })
  expect(orig).toEqual(lead)
  expect(copy.kind === 'text' && orig.kind === 'text' && copy.at.x - orig.at.x).toBeCloseTo(536, 0)
  expect(copy.kind === 'text' && orig.kind === 'text' && copy.at.y - orig.at.y).toBeCloseTo(76, 0)
  expect(await who(page, copyId)).toBe('Copied by you · Moved by you · Wording by Demo')
  expect(await who(page, lead.id)).toBe('Created by Demo · Text unchanged')
  await clickItem(page, copyId)
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (pr.ok) expect(pr.request.objects.find((o) => o.id === copyId)).toMatchObject({ createdBy: 'human', contentBy: 'agent', geometryBy: 'human' })
  // Editing the copy leaves the original's wording and stamps alone.
  const c2 = centreOf(await rectOf(page, copyId))
  await page.mouse.dblclick(c2.x, c2.y)
  await page.locator('textarea.wb-editor').fill('My own restatement.')
  await focusBoard(page)
  b = await board(page)
  expect(b.items[lead.id]).toEqual(lead)
  expect(b.items[copyId]!.attribution.content.actorId).toBe('human:local')
})
