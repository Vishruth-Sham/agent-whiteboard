/**
 * The reference interaction end to end (brief §2 and §16, scenes A–E) against the Demo provider,
 * with the before/after screenshots that go in docs/screenshots.
 */
import { expect, test } from '@playwright/test'
import { QUESTION, askText, board, centreOf, clickItem, drawLoop, expectNoTextOverlap, exportJson, findText, focusBoard, importJson, openBoard, rectOf, shot, startText, state, stats, texts, waitAnswer, waitReady, waitSaved, watchAsks } from './helpers.ts'

test.setTimeout(90_000)

test('demo walkthrough: scenes A to E', async ({ page, browser }) => {
  const asks = watchAsks(page)
  await openBoard(page)
  /** Let the agent pointer and the placement flash fade so stills show the settled board. */
  const settle = async () => { await expect(page.getByTestId('agent-cursor')).toHaveCount(0, { timeout: 5000 }); await page.mouse.move(1380, 500); await page.waitForTimeout(150) }
  const humanIds = async () => Object.values((await board(page)).items).filter((i) => i.createdBy === 'human').map((i) => i.id)

  // ---- Scene A: the question, typed straight onto the board --------------------------------
  await startText(page, { x: 120, y: 110 }, QUESTION)
  await page.screenshot({ path: shot('01-question.png') })
  await page.keyboard.press('Control+Enter')
  const answerA = await waitAnswer(page)
  let b = await board(page)
  const question = Object.values(b.items).find((i) => i.createdBy === 'human')!
  expect(question.kind === 'text' && question.source).toBe(QUESTION)
  const lead = await findText(page, 'Q helps decide how much to read from each token. V supplies what gets mixed.')
  expect(lead.fontSize).toBeGreaterThanOrEqual(20) // the lead reads comfortably without zooming
  await findText(page, 'One attention head, two eligible keys, no dropout.')
  await findText(page, 'Scaled query–key scores are [ln 3, 0].')
  const weights = await findText(page, 'Softmax gives weights [0.75, 0.25].')
  const values = await findText(page, 'Values are [8, 4].')
  const output = await findText(page, /^0\.75 \\times 8 \+ 0\.25 \\times 4 = 7$/)
  expect(output.format).toBe('math')
  await findText(page, 'Tying projections is possible')
  await expectNoTextOverlap(page, [question.id, ...answerA])
  // Each line is its own selectable object, not a baked image.
  await clickItem(page, weights.id)
  expect((await state(page)).selection).toEqual([weights.id])
  await page.mouse.click(1300, 760)
  expect((await state(page)).camera).toEqual({ pan: { x: 0, y: 0 }, zoom: 1 }) // nothing was rearranged or panned
  await settle()
  await page.screenshot({ path: shot('02-first-answer.png') })

  // ---- Scene B: a rough loop and "Why these weights?" beside it; nothing is selected -----------
  const loopId = await drawLoop(page, await rectOf(page, weights.id))
  const wr = await rectOf(page, weights.id)
  expect((await state(page)).selection).toEqual([])
  const whyId = await askText(page, { x: wr.x + wr.w + 40, y: wr.y - 6 }, 'Why these weights?')
  const answerB = await waitAnswer(page, b.lastApplied!.runId)
  b = await board(page)
  const reqB = asks.bodies[1]!
  expect(reqB.focus.primaryIds).toEqual(expect.arrayContaining([loopId, weights.id, whyId]))
  expect(reqB.objects.find((o) => o.id === weights.id)?.source).toBe(weights.source)
  await findText(page, 'The first score gives three times the weight of the second.')
  const expStep = await findText(page, /e\^\{\\ln 3\} = 3,\\quad e\^\{0\} = 1/)
  const divStep = await findText(page, /\\frac\{3\}\{3\+1\} = 0\.75/)
  for (const id of answerB) {
    const it = b.items[id]!
    if (it.kind === 'text') expect(it.relatesTo, 'attached to the circled line').toContain(weights.id)
  }
  const leaderB = answerB.map((id) => b.items[id]!).find((i) => i.kind === 'arrow')
  console.log(`[demo] scene B leader to the weights line: ${leaderB ? 'drawn' : 'omitted by layout (would cross text)'}`)
  // The first answer stayed exactly where it was.
  for (const id of answerA) expect(b.items[id]).toEqual((await board(page)).items[id])
  expect(b.items[lead.id]).toEqual(lead)
  await expectNoTextOverlap(page, [question.id, whyId, ...answerA, ...answerB])
  await settle()
  await page.screenshot({ path: shot('03-loop-followup.png') })

  // ---- Scene C: change one value, ask "Same weights?" ---------------------------------------
  const vc = centreOf(await rectOf(page, values.id))
  await page.mouse.dblclick(vc.x, vc.y)
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toHaveValue('Values are [8, 4].')
  await page.keyboard.press('End')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace') // "4]."
  await page.keyboard.type('12].')
  await focusBoard(page)
  b = await board(page)
  const edited = b.items[values.id]!
  expect(edited.kind === 'text' && edited.source).toBe('Values are [8, 12].')
  expect(edited.attribution.content.actorId).toBe('human:local')
  expect(edited.attribution.origin.actorId).toBe('agent:board')
  const vr = await rectOf(page, values.id)
  const sameId = await askText(page, { x: vr.x + vr.w + 100, y: vr.y + 5 }, 'Same weights?')
  const answerC = await waitAnswer(page, b.lastApplied!.runId)
  b = await board(page)
  const reqC = asks.bodies[2]!
  expect(reqC.objects.find((o) => o.id === values.id)).toMatchObject({ source: 'Values are [8, 12].', previousSource: 'Values are [8, 4].', contentBy: 'human', createdBy: 'agent' })
  await findText(page, 'Yes, if Q and K stay fixed. The updated output is 0.75 × 8 + 0.25 × 12 = 9.')
  const flag = await findText(page, 'The 7 above applied to the earlier values [8, 4]. It no longer matches the board.')
  await findText(page, 'This changes V directly. Changing an upstream token representation instead could also change Q or K')
  expect(flag.relatesTo).toContain(output.id)
  const leaderC = answerC.map((id) => b.items[id]!).find((i) => i.kind === 'arrow')
  console.log(`[demo] scene C leader to the old "= 7": ${leaderC ? 'drawn' : 'omitted by layout (would cross text)'}`)
  // The original calculation is left intact.
  expect(b.items[output.id]).toEqual(output)
  await expectNoTextOverlap(page, [question.id, whyId, sameId, ...answerA, ...answerB, ...answerC])
  await settle()
  await page.screenshot({ path: shot('04-counterfactual.png') })

  // ---- Scene D: an alternative understanding → two-column comparison ----------------------------
  // The first screen is full by now, so the person scrolls down to clear space, as they would on paper.
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, 620)
  await expect.poll(async () => (await state(page)).camera.pan).toEqual({ x: 0, y: -620 })
  const altId = await askText(page, { x: 300, y: 160 }, 'so Q is the information returned?')
  const answerD = await waitAnswer(page, b.lastApplied!.runId)
  b = await board(page)
  await findText(page, 'Not quite. Q influences the weights. V supplies the content that is returned.')
  await findText(page, 'Hold the values fixed at [8, 12]. These weights are illustrative.')
  const colL = await findText(page, 'Weights [0.75, 0.25]')
  const colR = await findText(page, 'Weights [0.25, 0.75]')
  const nine = await findText(page, /0\.75 \\times 8 \+ 0\.25 \\times 12 = 9/)
  const eleven = await findText(page, /0\.25 \\times 8 \+ 0\.75 \\times 12 = 11/)
  await findText(page, 'Only the weights changed, so the output moved from 9 to 11.')
  // Two columns side by side (unless the layout stacked them for width): same row, left of / right of.
  const [l, r, n, e] = [await rectOf(page, colL.id), await rectOf(page, colR.id), await rectOf(page, nine.id), await rectOf(page, eleven.id)]
  expect(Math.abs(l.y - r.y)).toBeLessThan(4)
  expect(r.x).toBeGreaterThan(l.x + l.w)
  expect(Math.abs(n.y - e.y)).toBeLessThan(4)
  expect(Math.abs(n.x - l.x)).toBeLessThan(4)
  expect(Math.abs(e.x - r.x)).toBeLessThan(4)
  const everything = [question.id, whyId, sameId, altId, ...answerA, ...answerB, ...answerC, ...answerD]
  await expectNoTextOverlap(page, everything, { allowCulled: true })
  expect((await state(page)).camera).toEqual({ pan: { x: 0, y: -620 }, zoom: 1 }) // the app itself never moved the view
  for (const id of answerD) {
    if (b.items[id]!.kind !== 'text') continue
    const box = await rectOf(page, id)
    expect(box.x >= 0 && box.y >= 0 && box.x + box.w <= 1440 && box.y + box.h <= 900, 'the comparison is fully on screen').toBe(true)
  }
  await settle()
  await page.screenshot({ path: shot('05-alternatives.png') })

  // ---- Scene E: recovery ----------------------------------------------------------------------
  const full = await board(page)
  const humans = await humanIds()
  expect(humans.sort()).toEqual([question.id, loopId, whyId, sameId, altId].sort())
  const callsBefore = await stats(page)
  const asksBefore = asks.count()
  await focusBoard(page)
  await page.keyboard.press('Control+z')
  b = await board(page)
  for (const id of answerD) expect(b.items[id], 'undo removes exactly the latest contribution').toBeUndefined()
  for (const id of [...humans, ...answerA, ...answerB, ...answerC]) expect(b.items[id]).toEqual(full.items[id])
  await page.keyboard.press('Control+Shift+z')
  b = await board(page)
  // Redo restores the same items (ids, content, geometry, attribution); only the revision counters move forward.
  const sansRev = (items: typeof b.items) => Object.fromEntries(Object.entries(items).map(([id, it]) => [id, { ...it, modifiedRev: 0, createdRev: 0 }]))
  expect(sansRev(b.items)).toEqual(sansRev(full.items))
  expect(b.order).toEqual(full.order)
  expect(b.revision).toBeGreaterThan(full.revision)
  expect(await stats(page), 'redo makes no provider call').toEqual(callsBefore)
  expect(asks.count()).toBe(asksBefore)

  await waitSaved(page)
  await page.waitForTimeout(600)
  await page.reload()
  await waitReady(page)
  const reloaded = await board(page)
  expect(reloaded).toEqual(b)
  expect((await texts(page)).length).toBe(Object.values(b.items).filter((i) => i.kind === 'text').length)
  expect((await state(page)).camera).toEqual({ pan: { x: 0, y: -620 }, zoom: 1 }) // the view comes back too
  await page.keyboard.press('Shift+Digit1')
  await expectNoTextOverlap(page, everything) // the whole board at once: nothing overlaps anything
  // All content is still editable after reload.
  const dc = centreOf(await rectOf(page, expStep.id))
  await page.mouse.dblclick(dc.x, dc.y)
  await expect(editor).toHaveValue('e^{\\ln 3} = 3,\\quad e^{0} = 1')
  await page.keyboard.press('Escape')
  // Select the equation from scene B and invoke again: still a recognisable, addressable object.
  await clickItem(page, divStep.id)
  await page.keyboard.press('Control+Enter')
  const again = await waitAnswer(page, reloaded.lastApplied!.runId)
  const reqE = asks.bodies[asks.bodies.length - 1]!
  expect(reqE.focus.mode).toBe('selection')
  expect(reqE.focus.primaryIds).toEqual([divStep.id])
  expect(reqE.objects.find((o) => o.id === divStep.id)).toMatchObject({ kind: 'text', format: 'math', source: divStep.source, createdBy: 'agent' })
  expect(again.length).toBeGreaterThan(0)
  await expectNoTextOverlap(page, [...everything, ...again])
  await settle()

  // Zoom stills of the finished board.
  const finished = await board(page)
  const zoomTo = async (z: number, name: string) => {
    await page.getByRole('button', { name: 'Reset zoom to 100%' }).click()
    // Bring world (40, 80) under the pointer at (60, 70), then zoom about that point.
    const cam = (await state(page)).camera
    await page.mouse.move(60, 70)
    await page.mouse.wheel(cam.pan.x - 20, cam.pan.y + 10)
    await expect.poll(async () => Math.abs((await state(page)).camera.pan.x - 20) + Math.abs((await state(page)).camera.pan.y + 10)).toBeLessThan(0.01)
    if (z !== 1) {
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -Math.log(z) / 0.0022)
      await page.keyboard.up('Control')
    }
    await expect.poll(async () => Math.round((await state(page)).camera.zoom * 100)).toBe(Math.round(z * 100))
    await page.mouse.move(1380, 500)
    await page.waitForTimeout(150)
    await page.screenshot({ path: shot(name) })
  }
  await page.mouse.click(1380, 700)
  await page.keyboard.press('Escape')
  await zoomTo(0.8, 'zoom-80.png')
  await zoomTo(1.5, 'zoom-150.png')
  await zoomTo(1, 'zoom-100.png')
  expect(await board(page)).toEqual(finished) // looking around changed nothing

  // Export, then import into a fresh board in a new profile.
  const json = await exportJson(page)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const fresh = await ctx.newPage()
  await fresh.goto('/')
  await waitReady(fresh)
  await importJson(fresh, json)
  await expect.poll(async () => (await board(fresh)).order.length).toBe(finished.order.length)
  const imported = await board(fresh)
  expect({ ...imported, id: finished.id }).toEqual(finished) // positions, formulas, grouping, bindings, attribution
  // Same relative layout on screen once both are at the same view.
  const measure = (p: typeof page) => p.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('.texts [data-item]')]
    const cam = window.__wb.getState().camera
    return els.map((el) => { const r = el.getBoundingClientRect(); return [el.dataset.item, Math.round((r.x - cam.pan.x) / cam.zoom), Math.round((r.y - cam.pan.y) / cam.zoom), Math.round(r.width / cam.zoom), Math.round(r.height / cam.zoom)] }).sort()
  })
  await page.keyboard.press('Shift+Digit1')
  await fresh.keyboard.press('Shift+Digit1')
  expect(await measure(fresh)).toEqual(await measure(page))
  await expect(fresh.locator('.texts .katex')).toHaveCount(await page.locator('.texts .katex').count())
  await ctx.close()
})
