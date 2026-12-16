/**
 * M0 crop experiment (brief §6.4, §17 M0): the hardest case – ink looped around a math expression,
 * a bound arrow with a label and wrapped text – rendered by the model-only crop renderer and compared
 * with the live board. Also generates the two paired probe images used by scripts/probe-live.ts.
 * Run with `npm run probe:crop`.
 */
import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ROOT, addText, board, drawLoop, drawStroke, focusBoard, loopAround, openBoard, preview, rectOf, shot, state, type Box } from './helpers.ts'

const SURFACE = [0xfa, 0xfa, 0xf7] as const

/** Decode PNGs in the page and compare them on a common grid. */
async function analyse(page: Page, input: { model: string; live: string; liveSelected: string; world: Box; clear: Array<{ x: number; y: number }> }) {
  return page.evaluate(async ({ model, live, liveSelected, world, clear, surface }) => {
    const load = async (b64: string) => {
      const img = new Image()
      img.src = `data:image/png;base64,${b64}`
      await img.decode()
      const cv = document.createElement('canvas')
      cv.width = img.width; cv.height = img.height
      const ctx = cv.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(img, 0, 0)
      return { w: cv.width, h: cv.height, d: ctx.getImageData(0, 0, cv.width, cv.height).data }
    }
    type Img = Awaited<ReturnType<typeof load>>
    const px = (im: Img, x: number, y: number) => { const i = (Math.min(im.h - 1, Math.max(0, Math.round(y))) * im.w + Math.min(im.w - 1, Math.max(0, Math.round(x)))) * 4; return [im.d[i]!, im.d[i + 1]!, im.d[i + 2]!] as const }
    const isSel = (c: readonly number[]) => Math.abs(c[0]! - 0x33) < 36 && Math.abs(c[1]! - 0x5f) < 36 && c[2]! > 225
    const count = (im: Img, f: (c: readonly number[]) => boolean) => { let n = 0; for (let i = 0; i < im.d.length; i += 4) if (f([im.d[i]!, im.d[i + 1]!, im.d[i + 2]!])) n++; return n }
    const m = await load(model), l = await load(live), ls = await load(liveSelected)
    // Dark-ink density on a coarse grid of world cells (16 units), per image.
    const cell = 16
    const cols = Math.floor(world.w / cell), rows = Math.floor(world.h / cell)
    const density = (im: Img) => {
      const sx = im.w / world.w, sy = im.h / world.h
      const out: number[] = []
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        let dark = 0, total = 0
        for (let y = Math.floor(r * cell * sy); y < Math.floor((r + 1) * cell * sy); y++) for (let x = Math.floor(c * cell * sx); x < Math.floor((c + 1) * cell * sx); x++) {
          const i = (y * im.w + x) * 4
          total++
          if (im.d[i]! * 0.3 + im.d[i + 1]! * 0.59 + im.d[i + 2]! * 0.11 < 150) dark++
        }
        out.push(dark / Math.max(1, total))
      }
      return out
    }
    const dm = density(m), dl = density(l)
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
    const mm = mean(dm), ml = mean(dl)
    let num = 0, va = 0, vb = 0, maxDiff = 0, inked = 0, both = 0
    for (let i = 0; i < dm.length; i++) {
      num += (dm[i]! - mm) * (dl[i]! - ml); va += (dm[i]! - mm) ** 2; vb += (dl[i]! - ml) ** 2
      maxDiff = Math.max(maxDiff, Math.abs(dm[i]! - dl[i]!))
      const a = dm[i]! > 0.02, b = dl[i]! > 0.02
      if (a || b) inked++
      if (a && b) both++
    }
    // Grid dots: at clear grid points the live board shows a dot, the crop shows bare surface.
    const sm = m.w / world.w, sl = l.w / world.w
    let cropNotSurface = 0, liveDots = 0
    for (const p of clear) {
      const a = px(m, (p.x - world.x) * sm, (p.y - world.y) * sm)
      if (Math.abs(a[0] - surface[0]!) + Math.abs(a[1] - surface[1]!) + Math.abs(a[2] - surface[2]!) > 3) cropNotSurface++
      let darkest = 255
      for (const dx of [-1, 0]) for (const dy of [-1, 0]) darkest = Math.min(darkest, px(l, (p.x - world.x) * sl + dx, (p.y - world.y) * sl + dy)[0])
      if (surface[0]! - darkest > 6) liveDots++
    }
    return {
      modelSize: [m.w, m.h], liveSize: [l.w, l.h],
      corners: [px(m, 0, 0), px(m, m.w - 1, 0), px(m, 0, m.h - 1), px(m, m.w - 1, m.h - 1)],
      selPixels: { model: count(m, isSel), live: count(l, isSel), liveSelected: count(ls, isSel) },
      darkFraction: { model: mm, live: ml },
      correlation: num / Math.sqrt(va * vb), maxCellDiff: maxDiff, inkCellAgreement: both / Math.max(1, inked),
      grid: { points: clear.length, cropNotSurface, liveDots },
    }
  }, { ...input, surface: [...SURFACE] })
}

test('M0 crop: ink around math, bound labelled arrow and wrapped text match the live board', async ({ page }) => {
  await openBoard(page)
  // Everything is made with real input at zoom 1, pan 0 (screen px == world units).
  const mathId = await addText(page, { x: 300, y: 300 }, 'weights: $\\frac{3}{3+1} = 0.75$')
  const wrapId = await addText(page, { x: 300, y: 420 }, 'This sentence is long enough that it has to wrap onto a second line inside its box.')
  await focusBoard(page)
  await page.keyboard.press('r')
  await page.mouse.move(700, 280)
  await page.mouse.down()
  await page.mouse.move(860, 350, { steps: 4 })
  await page.mouse.up()
  const rectId = (await state(page)).selection[0]!
  const mr = await rectOf(page, mathId)
  await page.keyboard.press('a')
  await page.mouse.move(702, 315)
  await page.mouse.down()
  await page.mouse.move(600, 316, { steps: 4 })
  await page.mouse.move(mr.x + mr.w - 12, mr.y + mr.h / 2, { steps: 4 })
  await page.mouse.up()
  const arrowId = (await state(page)).selection[0]!
  let b = await board(page)
  expect(b.items[arrowId]).toMatchObject({ kind: 'arrow', from: { type: 'bound', itemId: rectId }, to: { type: 'bound', itemId: mathId } })
  const mid = { x: (700 + mr.x + mr.w) / 2, y: (315 + mr.y + mr.h / 2) / 2 }
  await page.mouse.dblclick(mid.x, mid.y)
  await expect(page.locator('textarea.wb-editor')).toBeFocused()
  await page.keyboard.type('feeds')
  await page.keyboard.press('Enter')
  const loopId = await drawLoop(page, mr, 16)
  // B19: unique unrelated text far away, and a starting-point note.
  const farId = await addText(page, { x: 1180, y: 830 }, 'ZEBRAQUARTZ-91')
  await page.getByTestId('provider-chip').click()
  await page.locator('#note').fill('NOTEMARKER-77')
  await page.keyboard.press('Escape')
  await page.mouse.click(1000, 120)
  b = await board(page)
  expect(await page.locator(`[data-item="${mathId}"] .katex`).count()).toBe(1)
  const wrapRect = await rectOf(page, wrapId)
  expect(wrapRect.h, 'the long text wraps').toBeGreaterThan(40)

  // The far text is the newest edit; select the near cluster the way a person would (marquee) so it is the focus.
  await page.mouse.move(250, 230)
  await page.mouse.down()
  await page.mouse.move(600, 400, { steps: 5 })
  await page.mouse.move(900, 500, { steps: 5 })
  await page.mouse.up()
  const near = [mathId, wrapId, rectId, arrowId, loopId]
  expect((await state(page)).selection.sort()).toEqual([...near].sort())
  const pr = await preview(page)
  expect(pr.ok).toBe(true)
  if (!pr.ok) return
  const req = pr.request
  // ---- scene (B19): neither the far text nor the note is an object
  expect(req.objects.map((o) => o.id).sort()).toEqual([...near].sort())
  expect(req.objects.map((o) => o.id)).not.toContain(farId)
  expect(JSON.stringify(req.objects)).not.toMatch(/ZEBRAQUARTZ|NOTEMARKER/)
  expect(req.startingPoint).toBe('NOTEMARKER-77') // only in its own labelled field
  expect(req.objects.find((o) => o.id === loopId)).toMatchObject({ kind: 'ink' })
  expect(req.objects.find((o) => o.id === loopId)!.source).toBeUndefined()
  expect(req.objects.find((o) => o.id === arrowId)).toMatchObject({ source: 'feeds', endpoints: [{ type: 'bound', itemId: rectId }, { type: 'bound', itemId: mathId }] })
  expect(req.crops).toHaveLength(1)
  const crop = req.crops[0]!
  const world = crop.worldBounds
  const far = b.items[farId]!
  expect(far.kind === 'text' && (far.at.x > world.x + world.w || far.at.y > world.y + world.h), 'far text is outside the crop rect').toBe(true)
  expect(crop.width / world.w, 'detail crop is rendered at 2 px per unit').toBeCloseTo(2, 1)

  // ---- pixels: the picture itself is compared without the model-only spatial aids (grid, ID tags)
  const pristine = await page.evaluate(({ ids, rect }) => window.__wb.renderCrop(ids, rect, false).then((c) => c.pngBase64), { ids: req.objects.map((o) => o.id), rect: world })
  expect(pristine, 'the sent crop carries the spatial aids').not.toBe(crop.pngBase64)
  writeFileSync(shot('crop-model.png'), Buffer.from(crop.pngBase64, 'base64'))
  const clip = { x: world.x, y: world.y, width: world.w, height: world.h }
  expect(clip.x >= 0 && clip.y >= 0 && clip.x + clip.width <= 1440 && clip.y + clip.height <= 900, 'crop region is on screen for the live comparison').toBe(true)
  const liveSelected = (await page.screenshot({ clip })).toString('base64')
  await page.mouse.click(1000, 120) // deselect; pointer parked away from the region
  expect((await state(page)).selection).toEqual([])
  const live = await page.screenshot({ clip, path: shot('crop-live.png') })
  // Grid dots sit at the centre of each 24-unit tile; keep those at least 14 units from every sent object's bounds.
  const clear: Array<{ x: number; y: number }> = []
  for (let gx = Math.ceil((world.x + 4 - 12) / 24) * 24 + 12; gx < world.x + world.w - 4; gx += 24)
    for (let gy = Math.ceil((world.y + 4 - 12) / 24) * 24 + 12; gy < world.y + world.h - 4; gy += 24)
      if (req.objects.every((o) => gx < o.bounds.x - 14 || gx > o.bounds.x + o.bounds.w + 14 || gy < o.bounds.y - 14 || gy > o.bounds.y + o.bounds.h + 14)) clear.push({ x: gx, y: gy })
  const a = await analyse(page, { model: pristine, live: live.toString('base64'), liveSelected, world, clear })
  console.log('[crop] ' + JSON.stringify(a))
  // No chrome: the selection outlines/handles visible on the live board are absent from the crop…
  expect(a.selPixels.liveSelected, 'detector sanity: the live board shows selection chrome').toBeGreaterThan(200)
  expect(a.selPixels.model).toBe(0)
  // …no grid…
  expect(a.grid.points).toBeGreaterThan(20)
  expect(a.grid.liveDots, 'detector sanity: the live board shows grid dots at these points').toBeGreaterThan(a.grid.points * 0.9)
  expect(a.grid.cropNotSurface).toBe(0)
  // …bare surface at the corners, no toolbar or panels.
  for (const c of a.corners) for (let i = 0; i < 3; i++) expect(Math.abs(c[i]! - SURFACE[i]!), 'corner is bare surface').toBeLessThanOrEqual(2)
  // Same picture: ink lands in the same cells as on the live board.
  expect(a.darkFraction.model).toBeGreaterThan(0.01)
  expect(a.correlation).toBeGreaterThan(0.9)
  expect(a.inkCellAgreement).toBeGreaterThan(0.85)
  // Deterministic and selection-independent: re-rendering the same ids with nothing selected is byte-identical,
  // and adding every other board item to the list changes nothing inside this rect.
  const [clean, withAll] = await page.evaluate(async ({ ids, all, rect }) => {
    const x = await window.__wb.renderCrop(ids, rect)
    const y = await window.__wb.renderCrop(all, rect)
    return [x.pngBase64, y.pngBase64]
  }, { ids: req.objects.map((o) => o.id), all: b.order, rect: world })
  expect(clean === crop.pngBase64).toBe(true)
  expect(withAll === crop.pngBase64).toBe(true)
  // The same crop is what the preview dialog shows the person.
  await page.mouse.move(250, 230)
  await page.mouse.down()
  await page.mouse.move(900, 500, { steps: 8 })
  await page.mouse.up()
  await page.getByTestId('doc-menu').click()
  await page.getByRole('menuitem', { name: 'Preview what is sent' }).click()
  await expect(page.getByTestId('preview-crop')).toHaveAttribute('src', `data:image/png;base64,${crop.pngBase64}`)
  await expect(page.getByTestId('preview-objects')).not.toContainText('ZEBRAQUARTZ')
})

test('M0 probe fixtures: circle-left.png and circle-right.png', async ({ page }) => {
  // The scene scripts/probe-live.ts describes: two identical "softmax" labels, a "why?" and one hand-drawn
  // loop, rendered for world rect {0,0,800,400}. Only the pixels say which label is circled.
  await openBoard(page)
  const WORLD = { x: 0, y: 0, w: 800, h: 400 }
  const labelA = await addText(page, { x: 140, y: 180 }, 'softmax')
  const labelB = await addText(page, { x: 560, y: 180 }, 'softmax')
  const q = await addText(page, { x: 360, y: 300 }, 'why?')
  const b0 = await board(page)
  expect(b0.items[labelA]).toMatchObject({ at: { x: 140, y: 180 } })
  expect(b0.items[labelB]).toMatchObject({ at: { x: 560, y: 180 } })
  expect(b0.items[q]).toMatchObject({ at: { x: 360, y: 300 } })
  const ra = await rectOf(page, labelA), rb = await rectOf(page, labelB)
  // The request's declared label bounds are {w: 90, h: 28}: the real labels must fit inside them.
  for (const r of [ra, rb]) { expect(r.w).toBeLessThanOrEqual(90); expect(r.h).toBeLessThanOrEqual(28.5) }
  const dir = path.join(ROOT, 'tests', 'fixtures', 'probe')
  mkdirSync(dir, { recursive: true })
  const render = async (name: string, loopId: string) => {
    const out = await page.evaluate(({ ids, rect }) => window.__wb.renderCrop(ids, rect), { ids: [labelA, labelB, q, loopId], rect: WORLD })
    expect([out.width, out.height]).toEqual([1600, 800])
    writeFileSync(path.join(dir, name), Buffer.from(out.pngBase64, 'base64'))
    return out.pngBase64
  }
  const leftLoop = await drawStroke(page, loopAround(ra, 18))
  const left = await render('circle-left.png', leftLoop)
  await page.keyboard.press('Control+z')
  expect((await board(page)).items[leftLoop]).toBeUndefined()
  const rightLoop = await drawStroke(page, loopAround(rb, 18))
  const right = await render('circle-right.png', rightLoop)
  expect(left).not.toBe(right)
  // Where is the loop ink? Count dark pixels in a ring-shaped band around each label, per image.
  const ink = await page.evaluate(async ({ imgs, boxes }) => {
    const out: number[][] = []
    for (const b64 of imgs) {
      const img = new Image()
      img.src = `data:image/png;base64,${b64}`
      await img.decode()
      const cv = document.createElement('canvas')
      cv.width = img.width; cv.height = img.height
      const ctx = cv.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const row: number[] = []
      for (const r of boxes) {
        // Outside the label's own glyph box, inside the loop's reach (2 px per world unit).
        const d = ctx.getImageData((r.x - 30) * 2, (r.y - 30) * 2, (r.w + 60) * 2, (r.h + 60) * 2)
        let n = 0
        for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
          const wx = x / 2 - 30, wy = y / 2 - 30
          if (wx > -6 && wx < r.w + 6 && wy > -6 && wy < r.h + 6) continue
          const i = (y * d.width + x) * 4
          if (d.data[i]! + d.data[i + 1]! + d.data[i + 2]! < 330) n++
        }
        row.push(n)
      }
      out.push(row)
    }
    return out
  }, { imgs: [left, right], boxes: [ra, rb] })
  console.log('[probe] loop ink around [labelA, labelB]: left image ' + JSON.stringify(ink[0]) + ', right image ' + JSON.stringify(ink[1]))
  expect(ink[0]![0]).toBeGreaterThan(800)
  expect(ink[0]![1]).toBe(0)
  expect(ink[1]![1]).toBeGreaterThan(800)
  expect(ink[1]![0]).toBe(0)
})
