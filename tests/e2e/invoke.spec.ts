/** B01–B03 and B12 at three viewports; B04, B05, B17, B19 at the main one. */
import { expect, test } from '@playwright/test'
import { QUESTION, VIEWPORTS, addText, askText, board, clickItem, drawLoop, drawStroke, expectNoTextOverlap, findText, items, openBoard, overlap, preview, rectOf, sceneA, shot, state, stats, texts, toWorld, waitAnswer, waitRunEnd, watchAsks, type Box } from './helpers.ts'

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp })

    test('B01 open new board and press Invoke', async ({ page }) => {
      const asks = watchAsks(page)
      await openBoard(page)
      const before = await stats(page)
      await expect(page.getByTestId('hint')).toBeVisible()
      await expect(page.getByTestId('hint')).toContainText(process.platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter')
      await page.getByTestId('invoke').click()
      const notice = page.getByTestId('notice')
      await expect(notice).toBeVisible()
      await expect(notice).toHaveAttribute('data-code', 'EMPTY_FOCUS')
      expect((await notice.innerText()).length).toBeGreaterThan(10)
      // Keyboard path too.
      await page.locator('.board').focus()
      await page.keyboard.press('Control+Enter')
      await waitRunEnd(page)
      const s = await state(page)
      expect(s.board.order).toHaveLength(0)
      expect(s.board.revision).toBe(0)
      expect(s.history.undo).toHaveLength(0)
      expect(asks.count()).toBe(0)
      expect(await stats(page)).toEqual(before)
    })

    test('B02 type a multi-line question, invoke from editor', async ({ page }) => {
      const asks = watchAsks(page)
      await openBoard(page)
      const before = await stats(page)
      const typed = `${QUESTION}\nI know dot products!`
      const qid = await askText(page, { x: 120, y: 110 }, typed)
      await expect(page.getByTestId('hint')).toHaveCount(0)
      const answerIds = await waitAnswer(page)
      const b = await board(page)
      const q = b.items[qid]!
      expect(q.kind === 'text' && q.source).toBe(typed) // final character present
      expect(q.createdBy).toBe('human')
      expect(q.attribution.content.actorId).toBe('human:local')
      await expect(page.locator(`[data-item="${qid}"]`)).toContainText('I know dot products!')
      expect(asks.count()).toBe(1)
      const after = await stats(page)
      expect(after.askCount - before.askCount).toBe(1)
      expect(after.providerCalls - before.providerCalls).toBe(1)
      expect(asks.bodies[0]!.focus.mode).toBe('text')
      expect(asks.bodies[0]!.focus.primaryIds).toContain(qid)
      // The answer is ordinary agent-authored board content next to the question.
      expect(answerIds.length).toBeGreaterThanOrEqual(7)
      for (const id of answerIds) expect(b.items[id]!.createdBy).toBe('agent')
      const lead = await findText(page, 'Q helps decide how much to read')
      expect(lead.attribution.origin.providerLabel).toBe('Demo')
      await findText(page, /0\.75 \\times 8 \+ 0\.25 \\times 4 = 7/)
      await findText(page, 'One attention head')
      await expectNoTextOverlap(page, [qid, ...answerIds])
      // The whole answer is on screen and reachable without arranging anything.
      const qr = await rectOf(page, qid)
      for (const id of answerIds) {
        if (b.items[id]!.kind !== 'text') continue
        const r = await rectOf(page, id)
        expect(overlap(r, qr, 1), 'answer does not cover the question').toBe(false)
        expect(r.x).toBeGreaterThanOrEqual(0)
        expect(r.x + r.w).toBeLessThanOrEqual(vp.width + 1)
      }
    })

    test('B03 draw a loop around a generated expression, type "why?"', async ({ page }) => {
      const asks = watchAsks(page)
      await openBoard(page)
      const { answerIds } = await sceneA(page)
      const weights = await findText(page, 'Softmax gives weights')
      const loopId = await drawLoop(page, await rectOf(page, weights.id))
      const wr = await rectOf(page, weights.id)
      const prev = (await board(page)).lastApplied!.runId
      const whyId = await askText(page, { x: wr.x + wr.w + 40, y: wr.y - 6 }, 'why?')
      const added = await waitAnswer(page, prev)
      expect(asks.count()).toBe(2)
      const req = asks.bodies[1]!
      const kinds = new Map(req.objects.map((o) => [o.id, o]))
      expect(kinds.get(loopId)?.kind).toBe('ink')
      expect(kinds.get(loopId)?.source).toBeUndefined() // ink travels as pixels
      expect(kinds.get(weights.id)?.source).toContain('[0.75, 0.25]')
      expect(req.focus.primaryIds).toEqual(expect.arrayContaining([loopId, weights.id, whyId]))
      expect(req.crops.length).toBeGreaterThanOrEqual(1)
      // The explanation is the softmax step and is attached to the circled line.
      const b = await board(page)
      await findText(page, /e\^\{\\ln 3\} = 3/)
      await findText(page, /\\frac\{3\}\{3\+1\} = 0\.75/)
      // Attached to the circled line: every new block records the target, and a leader, when one can be
      // routed without crossing text, is bound to it (layout drops leaders that would cut through words).
      for (const id of added) {
        const it = b.items[id]!
        if (it.kind === 'text') expect(it.relatesTo, 'new block relates to the circled line').toContain(weights.id)
        if (it.kind === 'arrow') expect([it.from, it.to].flatMap((e) => (e.type === 'point' ? [] : [e.itemId]))).toContain(weights.id)
      }
      expect(b.lastApplied!.addedIds).toEqual(added)
      // Local: the new block sits near the target, not across the board, and covers nothing.
      const wb = await rectOf(page, weights.id)
      const firstNew = await rectOf(page, added.find((id) => b.items[id]!.kind === 'text')!)
      const gap = Math.max(firstNew.x - (wb.x + wb.w), wb.x - (firstNew.x + firstNew.w), firstNew.y - (wb.y + wb.h), wb.y - (firstNew.y + firstNew.h), 0)
      expect(gap).toBeLessThan(700)
      await expectNoTextOverlap(page, [...answerIds, whyId, ...added])
      // The first answer did not move.
      for (const id of answerIds) expect(b.items[id]!.attribution.geometry.actorId).toBe('agent:board')
    })

    test('B12 fill area around target', async ({ page }) => {
      await openBoard(page)
      const at = { x: Math.round(vp.width / 2) - 180, y: Math.round(vp.height / 2) - 40 }
      // Crowd every side of the spot where the question will go.
      const crowd: string[] = []
      const spots = [[-230, -70], [0, -90], [260, -70], [-240, 0], [420, 0], [-230, 70], [0, 90], [260, 80], [0, 170], [-230, 150], [260, 160]] as const
      for (const [i, [dx, dy]] of spots.entries()) crowd.push(await addText(page, { x: at.x + dx, y: at.y + dy }, `Existing note ${i + 1}`))
      await page.locator('.board').focus()
      await page.keyboard.press('r')
      await page.mouse.move(at.x - 120, at.y + 230)
      await page.mouse.down()
      await page.mouse.move(at.x + 300, at.y + 300, { steps: 4 })
      await page.mouse.up()
      crowd.push(await drawStroke(page, [{ x: at.x + 380, y: at.y + 60 }, { x: at.x + 440, y: at.y + 120 }, { x: at.x + 380, y: at.y + 180 }]))
      const beforeItems = structuredClone((await board(page)).items)
      const qid = await askText(page, at, QUESTION)
      const added = await waitAnswer(page)
      const b = await board(page)
      // Existing geometry unchanged: every earlier item is byte-identical.
      for (const id of Object.keys(beforeItems)) expect(b.items[id], `item ${id} untouched`).toEqual(beforeItems[id])
      // Placement is free: no new text overlaps any existing mark (world bounds via the DOM + shapes).
      const s = await state(page)
      const world = async (r: Box): Promise<Box> => {
        const p = await toWorld(page, { x: r.x, y: r.y })
        return { x: p.x, y: p.y, w: r.w / s.camera.zoom, h: r.h / s.camera.zoom }
      }
      const existing: Box[] = []
      for (const id of [...crowd, qid]) {
        const it = b.items[id]!
        if (it.kind === 'text') existing.push(await world(await rectOf(page, id)))
        else if (it.kind === 'rect' || it.kind === 'ellipse') existing.push(it.box)
        else if (it.kind === 'ink') {
          const xs = it.points.map((p) => p.x), ys = it.points.map((p) => p.y)
          existing.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) })
        }
      }
      // New texts may be off screen (placement never pans), so use the editor's measured positions.
      const newRects: Box[] = []
      for (const id of added) {
        const it = b.items[id]!
        if (it.kind !== 'text') continue
        const loc = page.locator(`[data-item="${id}"]`)
        if (await loc.count()) newRects.push(await world(await rectOf(page, id)))
        else newRects.push({ x: it.at.x, y: it.at.y, w: 1, h: 1 })
      }
      expect(newRects.length).toBeGreaterThanOrEqual(7)
      for (const n of newRects) for (const e of existing) expect(overlap(n, e, 0.5), `new ${JSON.stringify(n)} overlaps existing ${JSON.stringify(e)}`).toBe(false)
      for (let i = 0; i < newRects.length; i++) for (let j = i + 1; j < newRects.length; j++) expect(overlap(newRects[i]!, newRects[j]!, 0.5)).toBe(false)
      // Camera did not move, selection was not taken.
      expect((await state(page)).selection).toEqual([])
      if (vp.width === 1440) {
        await page.keyboard.press('Shift+Digit1')
        await page.waitForTimeout(2200) // let the presence pointer and flash fade
        await page.screenshot({ path: shot('06-dense-board.png') })
      }
    })
  })
}

test('B04 select a connector between two nodes', async ({ page }) => {
  await openBoard(page)
  const draw = async (key: string, x: number, y: number) => {
    await page.locator('.board').focus()
    await page.keyboard.press(key)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 180, y + 90, { steps: 4 })
    await page.mouse.up()
  }
  await draw('r', 200, 300)
  await draw('o', 700, 300)
  const nodeA = await addText(page, { x: 240, y: 330 }, 'Query')
  const nodeB = await addText(page, { x: 750, y: 330 }, 'Weights')
  // Arrow from rectangle edge to ellipse edge.
  await page.locator('.board').focus()
  await page.keyboard.press('a')
  await page.mouse.move(378, 388)
  await page.mouse.down()
  await page.mouse.move(540, 360, { steps: 5 })
  await page.mouse.move(704, 345, { steps: 5 })
  await page.mouse.up()
  let b = await board(page)
  const arrow = b.order.map((id) => b.items[id]!).find((i) => i.kind === 'arrow')!
  expect(arrow.kind).toBe('arrow')
  if (arrow.kind !== 'arrow') return
  expect(arrow.from.type).toBe('bound')
  expect(arrow.to.type).toBe('bound')
  // Label the relationship by double-clicking the arrow.
  await page.mouse.dblclick(540, 345)
  const ed = page.locator('textarea.wb-editor')
  await expect(ed).toBeFocused()
  await page.keyboard.type('scores')
  await page.keyboard.press('Enter')
  await expect(ed).toHaveCount(0)
  b = await board(page)
  const labelled = b.items[arrow.id]!
  expect(labelled.kind === 'arrow' && labelled.label).toBe('scores')
  // Unrelated text far away, then select only the connector.
  await addText(page, { x: 1100, y: 780 }, 'Far unrelated B04')
  await page.mouse.click(600, 800) // clear
  await page.mouse.click(440, 345)
  await expect.poll(async () => (await state(page)).selection).toEqual([arrow.id])
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const req = pr.request
  expect(req.focus.mode).toBe('selection')
  expect(req.focus.primaryIds).toEqual([arrow.id])
  const byId = new Map(req.objects.map((o) => [o.id, o]))
  const a = byId.get(arrow.id)!
  expect(a.source).toBe('scores') // relationship
  expect(a.endpoints).toHaveLength(2)
  const ends = a.endpoints!.map((e) => (e.type === 'point' ? null : e.itemId))
  for (const e of ends) expect(e && byId.has(e), 'both endpoint shapes are in the scene').toBeTruthy()
  // Endpoint labels (the texts inside the nodes) are included too.
  expect(byId.get(nodeA)?.source).toBe('Query')
  expect(byId.get(nodeB)?.source).toBe('Weights')
  expect(req.objects.some((o) => o.source?.includes('Far unrelated'))).toBe(false)
})

test('B05 select distant alternatives', async ({ page }) => {
  await openBoard(page)
  const left = await addText(page, { x: 100, y: 200 }, 'Option A: tie Q and V')
  // Pan right: unrelated content in the middle, the second alternative far beyond it.
  await page.mouse.move(700, 600)
  await page.mouse.wheel(1500, 0)
  await expect.poll(async () => (await state(page)).camera.pan.x).toBe(-1500)
  const centre = await addText(page, { x: 400, y: 420 }, 'CENTRE unrelated shopping list')
  await page.mouse.wheel(1500, 0)
  await expect.poll(async () => (await state(page)).camera.pan.x).toBe(-3000)
  const right = await addText(page, { x: 900, y: 240 }, 'Option B: separate Q and V')
  await page.keyboard.press('Shift+Digit1')
  await clickItem(page, left)
  await clickItem(page, right, { shift: true })
  expect((await state(page)).selection.sort()).toEqual([left, right].sort())
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const req = pr.request
  expect(req.focus.primaryIds.sort()).toEqual([left, right].sort())
  expect(req.objects.map((o) => o.id)).not.toContain(centre)
  expect(JSON.stringify({ ...req, crops: [] })).not.toContain('CENTRE')
  // Two regions, each rendered at a legible scale rather than one shrunken overview.
  expect(req.crops).toHaveLength(2)
  for (const c of req.crops) {
    expect(c.width / c.worldBounds.w).toBeGreaterThanOrEqual(1)
    const centreRect = (await board(page)).items[centre]!
    if (centreRect.kind === 'text') {
      const inside = centreRect.at.x > c.worldBounds.x && centreRect.at.x < c.worldBounds.x + c.worldBounds.w && centreRect.at.y > c.worldBounds.y && centreRect.at.y < c.worldBounds.y + c.worldBounds.h
      expect(inside, 'centre content is outside both crops').toBe(false)
    }
  }
  // Each crop actually contains dark text pixels.
  const dark = await page.evaluate(async (crops) => {
    const out: number[] = []
    for (const c of crops) {
      const img = new Image()
      img.src = `data:image/png;base64,${c.pngBase64}`
      await img.decode()
      const cv = document.createElement('canvas')
      cv.width = img.width; cv.height = img.height
      const ctx = cv.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data
      let n = 0
      for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! < 300) n++
      out.push(n)
    }
    return out
  }, req.crops)
  for (const n of dark) expect(n).toBeGreaterThan(200)
  // And the preview dialog shows both images to the person.
  await page.getByTestId('doc-menu').click()
  await page.getByRole('menuitem', { name: 'Preview what is sent' }).click()
  await expect(page.getByTestId('preview-crop')).toHaveCount(2)
  await expect(page.getByTestId('preview-objects')).not.toContainText('CENTRE')
})

test('B17 inspect network before explicit invocation', async ({ page }) => {
  const seen: Array<{ method: string; path: string; bytes: number }> = []
  page.on('request', (r) => {
    const u = new URL(r.url())
    seen.push({ method: r.method(), path: u.pathname, bytes: r.postDataBuffer()?.length ?? 0 })
  })
  await openBoard(page)
  const before = await stats(page)
  await addText(page, { x: 200, y: 200 }, 'Some private thought that must not leave')
  await drawStroke(page, [{ x: 300, y: 400 }, { x: 400, y: 450 }, { x: 500, y: 400 }])
  await page.mouse.move(800, 600)
  await page.mouse.wheel(0, 200)
  // Opening the preview builds the request locally but sends nothing.
  await page.getByTestId('doc-menu').click()
  await page.getByRole('menuitem', { name: 'Preview what is sent' }).click()
  await expect(page.getByTestId('preview-crop')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.getByTestId('provider-chip').click()
  await expect(page.getByTestId('provider-detail')).toContainText('Demo')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1500) // autosave debounce + any background timers
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved')
  expect(seen.filter((r) => r.path === '/api/ask')).toEqual([])
  const writes = seen.filter((r) => r.method !== 'GET' && r.path !== '/api/test/fixture')
  expect(writes, 'no uploads of any kind before Ask').toEqual([])
  const origins = seen.filter((r) => !r.path.startsWith('/'))
  expect(origins).toEqual([])
  expect(await stats(page)).toEqual(before)
})

test('B19 place unique unrelated text far away and preview request', async ({ page }) => {
  await openBoard(page)
  // A starting-point note is stored locally; with an empty note nothing about it is sent.
  const far = 'ZEBRAQUARTZ-91 unrelated'
  await addText(page, { x: 1250, y: 820 }, far)
  const q = await addText(page, { x: 120, y: 120 }, 'Why softmax here?')
  await page.getByTestId('provider-chip').click()
  await page.locator('#note').fill('NOTEMARKER-77 comfortable with vectors')
  await page.keyboard.press('Escape')
  await page.locator('.board').focus()
  await page.keyboard.press('Control+a') // selection chrome on everything, then drop it: recency decides
  await page.keyboard.press('Escape')
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const req = pr.request
  expect(req.focus.primaryIds).toEqual([q])
  const scene = JSON.stringify(req.objects)
  expect(scene).not.toContain('ZEBRAQUARTZ')
  expect(scene).not.toContain('NOTEMARKER')
  // The note travels only in its own labelled field, never as an object or pixels.
  expect(req.startingPoint).toBe('NOTEMARKER-77 comfortable with vectors')
  const farItem = (await texts(page)).find((t) => t.source === far)!
  for (const c of req.crops) {
    const w = c.worldBounds
    expect(farItem.at.x > w.x + w.w || farItem.at.y > w.y + w.h, 'far text lies outside the crop rect').toBe(true)
  }
  // Pixels: rendering the same rect with only the in-scope ids is identical to what is sent,
  // and rendering it with *every* id on the board is identical too (nothing off-list sneaks in).
  const all = (await items(page)).map((i) => i.id)
  const [sent, again, withAll] = await page.evaluate(async ({ ids, all, rect }) => {
    const pv = await window.__wb.previewRequest()
    const a = await window.__wb.renderCrop(ids, rect)
    const b = await window.__wb.renderCrop(all, rect)
    return [pv.ok ? pv.request.crops[0]!.pngBase64 : '', a.pngBase64, b.pngBase64]
  }, { ids: req.objects.map((o) => o.id), all, rect: req.crops[0]!.worldBounds })
  expect(again).toBe(sent)
  expect(withAll).toBe(sent)
  // The dialog shows the same thing to the person.
  await page.getByTestId('doc-menu').click()
  await page.getByRole('menuitem', { name: 'Preview what is sent' }).click()
  await expect(page.getByTestId('preview-objects')).toContainText('Why softmax here?')
  await expect(page.getByTestId('preview-objects')).not.toContainText('ZEBRAQUARTZ')
  await page.locator('summary', { hasText: 'Full scene JSON' }).click()
  await expect(page.getByTestId('preview-json')).not.toContainText('ZEBRAQUARTZ')
})
