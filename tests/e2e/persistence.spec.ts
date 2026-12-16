/** Saving, reload, export/import, damaged files and the unconfigured live bridge: B13, B14, B18. */
import { expect, test } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { QUESTION, ROOT, addText, askText, board, clickItem, drawLoop, exportJson, findText, focusBoard, importJson, openBoard, rectOf, sceneA, state, waitAnswer, waitReady, waitSaved, watchAsks } from './helpers.ts'

test('B13 save, refresh, export and reimport', async ({ page, browser }) => {
  await openBoard(page)
  // Agent answer + a follow-up, human shapes joined by a bound, labelled arrow, and an explicit group.
  await sceneA(page)
  const weights = await findText(page, 'Softmax gives weights')
  const loopId = await drawLoop(page, await rectOf(page, weights.id))
  const wr = await rectOf(page, weights.id)
  const prev = (await board(page)).lastApplied!.runId
  await askText(page, { x: wr.x + wr.w + 40, y: wr.y - 6 }, 'why?')
  await waitAnswer(page, prev)
  const shape = async (key: string, x: number, y: number) => {
    await focusBoard(page)
    await page.keyboard.press(key)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 140, y + 70, { steps: 4 })
    await page.mouse.up()
    return (await state(page)).selection[0]!
  }
  const rect = await shape('r', 940, 120)
  const ell = await shape('o', 1220, 120)
  await page.keyboard.press('a')
  await page.mouse.move(1076, 155)
  await page.mouse.down()
  await page.mouse.move(1150, 150, { steps: 4 })
  await page.mouse.move(1224, 155, { steps: 4 })
  await page.mouse.up()
  const arrowId = (await state(page)).selection[0]!
  await page.mouse.dblclick(1150, 155)
  await page.keyboard.type('feeds')
  await page.keyboard.press('Enter')
  const n1 = await addText(page, { x: 940, y: 240 }, 'note one')
  const n2 = await addText(page, { x: 940, y: 290 }, 'note two')
  await clickItem(page, n1)
  await clickItem(page, n2, { shift: true })
  await page.keyboard.press('Control+g')
  await page.mouse.click(1100, 600)

  const original = await board(page)
  const arrow = original.items[arrowId]!
  expect(arrow.kind === 'arrow' && arrow.from).toEqual({ type: 'bound', itemId: rect, side: 'auto' })
  expect(arrow.kind === 'arrow' && arrow.to).toEqual({ type: 'bound', itemId: ell, side: 'auto' })
  expect(arrow.kind === 'arrow' && arrow.label).toBe('feeds')
  expect(original.items[n1]!.groupId).toBeTruthy()
  expect(original.items[n1]!.groupId).toBe(original.items[n2]!.groupId)
  expect(original.items[loopId]!.kind).toBe('ink')
  const rendered = async (p: typeof page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.texts [data-item]')].map((el) => {
    const r = el.getBoundingClientRect()
    return [el.dataset.item, Math.round(r.width), Math.round(r.height)]
  }).sort())

  // --- save + refresh
  await waitSaved(page)
  const camera = (await state(page)).camera
  const before = await rendered(page)
  await page.waitForTimeout(600) // view debounce
  await page.reload()
  await waitReady(page)
  const reloaded = await board(page)
  expect(reloaded).toEqual(original)
  expect((await state(page)).camera).toEqual(camera)
  expect(await rendered(page)).toEqual(before)
  await expect(page.locator(`[data-item="${weights.id}"]`)).toBeVisible()
  // Still editable after reload: clicking a grouped note selects the whole group.
  await clickItem(page, n1)
  expect((await state(page)).selection.sort()).toEqual([n1, n2].sort())

  // --- export, then import into a brand-new browser profile
  const json = await exportJson(page)
  expect(JSON.parse(json)).toEqual(original)
  expect(json).not.toMatch(/"(presence|camera|selection|viewport|history|note|status)"|pngBase64/)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const fresh = await ctx.newPage()
  await fresh.goto('/')
  await waitReady(fresh)
  expect((await board(fresh)).order).toHaveLength(0)
  await importJson(fresh, json)
  await expect.poll(async () => (await board(fresh)).order.length).toBe(original.order.length)
  const imported = await board(fresh)
  expect(imported.id).not.toBe(original.id)
  expect({ ...imported, id: original.id }).toEqual(original) // content, order, groups, bindings, attribution
  await waitSaved(fresh)
  // Relationships are live, not just stored: move the rectangle and the arrow's drawn start follows.
  const vecBefore = await fresh.locator('.vectors').innerHTML()
  await fresh.keyboard.press('Shift+Digit1')
  const s0 = await state(fresh)
  const r = (imported.items[rect] as { box: { x: number; y: number; w: number; h: number } }).box
  const edge = { x: r.x * s0.camera.zoom + s0.camera.pan.x + 2, y: (r.y + r.h / 2) * s0.camera.zoom + s0.camera.pan.y }
  await fresh.mouse.move(edge.x, edge.y)
  await fresh.mouse.down()
  await fresh.mouse.move(edge.x - 40, edge.y + 60, { steps: 5 })
  await fresh.mouse.up()
  const moved = await board(fresh)
  expect((moved.items[rect] as { box: { x: number } }).box.x).toBeLessThan(r.x)
  expect(moved.items[arrowId]).toMatchObject({ from: { type: 'bound', itemId: rect }, to: { type: 'bound', itemId: ell } })
  expect(await fresh.locator('.vectors').innerHTML()).not.toBe(vecBefore)
  // And it survives a reload of the fresh profile too.
  await waitSaved(fresh)
  await fresh.reload()
  await waitReady(fresh)
  expect(await board(fresh)).toEqual(moved)
  await ctx.close()
})

test('B14 import corrupted document', async ({ page }) => {
  const asks = watchAsks(page)
  await openBoard(page)
  await sceneA(page)
  await waitSaved(page)
  const good = await board(page)
  const valid = JSON.parse(await exportJson(page)) as typeof good
  const firstId = valid.order[0]!
  const mutate = (fn: (b: any) => void) => { const c = structuredClone(valid) as any; fn(c); return JSON.stringify(c) }
  const cases: Array<[string, string, RegExp]> = [
    ['truncated JSON', JSON.stringify(valid).slice(0, 400), /isn't valid JSON/],
    ['not a board', JSON.stringify({ hello: 'world' }), /Not a board file/],
    ['array', '[1,2,3]', /Not a board file/],
    ['newer version', mutate((b) => { b.schemaVersion = 99 }), /newer version/],
    ['unknown item kind', mutate((b) => { b.items[firstId].kind = 'video' }), /damaged or not a valid board/],
    ['order references a missing item', mutate((b) => { b.order.push('ighost0001') }), /broken references/],
    ['non-finite geometry', mutate((b) => { b.items[firstId].at = { x: null, y: 0 } }), /damaged or not a valid board/],
    ['extra executable field', mutate((b) => { b.items[firstId].onload = 'alert(1)' }), /damaged or not a valid board/],
    ['forged attribution', mutate((b) => { b.items[firstId].createdBy = 'agent' }), /broken references|Invalid|damaged/],
    ['binary garbage', '\u0000\u0001\u0002PK\u0003\u0004', /isn't valid JSON/],
  ]
  let dialogs = 0
  page.on('dialog', (d) => { dialogs++; void d.dismiss() })
  for (const [name, text, copy] of cases) {
    await importJson(page, text, 'bad.board.json')
    const notice = page.getByTestId('notice')
    await expect(notice, name).toContainText(copy)
    await expect(notice, name).toContainText('Your board is unchanged')
    await expect(notice).toHaveAttribute('role', 'alert')
    expect(await board(page), `${name}: current work survives`).toEqual(good)
    await notice.getByRole('button', { name: 'Dismiss' }).click()
    await expect(notice).toHaveCount(0)
  }
  expect(dialogs, 'a bad file never reaches the replace-confirmation').toBe(0)
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved')
  expect((await state(page)).history.undo.length).toBeGreaterThan(0) // undo stack intact
  await page.reload()
  await waitReady(page)
  expect(await board(page)).toEqual(good)
  expect(asks.count()).toBe(1)

  // A valid file is still guarded: declining the confirmation keeps the current board.
  await importJson(page, JSON.stringify({ ...valid, title: 'Other' }))
  await expect.poll(() => dialogs).toBe(1)
  expect(await board(page)).toEqual(good)
})

test.describe('live mode without credentials', () => {
  const PORT = 8794
  let child: ChildProcess | null = null
  test.beforeAll(async () => {
    // A second bridge with BOARD_PROVIDER=claude and an environment scrubbed of every credential
    // variable, so it must report "unavailable". No model is ever contacted.
    const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', BOARD_PROVIDER: 'claude', BOARD_PORT: String(PORT) }
    child = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'server', 'index.ts'), '--serve-dist'], { cwd: ROOT, env, stdio: 'ignore' })
    const deadline = Date.now() + 30_000
    for (;;) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/status`)
        if (res.ok) break
      } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error('second bridge did not start')
      await new Promise((r) => setTimeout(r, 200))
    }
  })
  test.afterAll(() => { child?.kill() })

  test('B18 open live mode without credentials', async ({ page }) => {
    const base = `http://127.0.0.1:${PORT}`
    const status = await (await page.request.get(`${base}/api/status`)).json()
    expect(status).toMatchObject({ mode: 'unavailable', configured: false, providerLabel: 'Claude' })
    expect(JSON.stringify(status)).not.toMatch(/sk-|Bearer|ANTHROPIC/)
    // Test hooks are fixture-only: not exposed on a live-mode bridge.
    expect((await page.request.get(`${base}/api/test/stats`)).status()).toBe(404)
    const asks: Array<{ status: number; body: any }> = []
    page.on('response', async (r) => { if (new URL(r.url()).pathname === '/api/ask') asks.push({ status: r.status(), body: await r.json().catch(() => null) }) })
    await page.goto(base)
    await waitReady(page)
    const chip = page.getByTestId('provider-chip')
    await expect(chip).toHaveText('Unavailable')
    await expect(chip).toHaveAccessibleName(/Unavailable/)
    // Asking with real content gives an explicit local notice and a way to settings; nothing is simulated.
    const qid = await askText(page, { x: 120, y: 110 }, QUESTION)
    const notice = page.getByTestId('notice')
    await expect(notice).toHaveAttribute('data-code', 'NOT_CONFIGURED')
    await expect(notice).toContainText("Live AI isn't configured")
    const s = await state(page)
    expect(s.board.order).toEqual([qid])
    expect(Object.values(s.board.items).every((i) => i.createdBy === 'human')).toBe(true)
    expect(s.board.lastApplied).toBeUndefined()
    expect(s.run.phase).toBe('idle')
    expect(s.presence).toBeNull()
    await expect(page.getByTestId('agent-cursor')).toHaveCount(0)
    expect(asks, 'the browser does not even send the board').toEqual([])
    await notice.getByRole('button', { name: 'Open settings' }).click()
    await expect(page.getByTestId('provider-detail')).toContainText('Live AI is selected but not configured. No answers will be simulated.')
    await expect(page.getByRole('dialog')).toContainText('BOARD_PROVIDER=claude')
    await page.keyboard.press('Escape')
    // The bridge itself refuses a direct request too.
    const direct = await page.request.post(`${base}/api/ask`, { data: { protocol: 1 } })
    expect(direct.ok()).toBe(false)
    expect((await direct.json()).error.code).toBe('NOT_CONFIGURED')
    await page.waitForTimeout(300)
    expect((await board(page)).order).toEqual([qid])
  })
})
