/**
 * Performance measurements on the reproducible medium board of brief §18.4:
 * 300 text/shapes, 100 connectors, 100 strokes of ~100 points.
 * These are measurements from a headless Chromium in a container, written to docs/perf.json.
 * They are not laptop numbers and the assertions are only loose sanity bounds.
 */
import { expect, test, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { QUESTION, ROOT, board, clickItem, focusBoard, importJson, openBoard, state, waitAnswer, waitSaved } from './helpers.ts'

test.setTimeout(120_000)

/** Deterministic generator (fixed seed) → a valid schema-v1 board document. */
function mediumBoard(seed = 20240501) {
  let s = seed >>> 0
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000)
  const stamp = { actorId: 'human:local', revision: 1, action: 'create' }
  const base = (id: string) => ({ id, createdBy: 'human', lastEditedBy: 'human', createdRev: 1, modifiedRev: 1, style: { ink: '#23282D', strokeWidth: 2.2 }, attribution: { origin: stamp, lastAction: stamp, content: stamp, geometry: stamp, style: stamp } })
  const items: Record<string, unknown> = {}
  const order: string[] = []
  const add = (it: { id: string } & Record<string, unknown>) => { items[it.id] = it; order.push(it.id) }
  const COLS = 25, CW = 240, CH = 200
  const cell = (n: number) => ({ x: (n % COLS) * CW + 400, y: Math.floor(n / COLS) * CH + 1200 })
  const WORDS = ['query', 'key', 'value', 'softmax', 'weights', 'scores', 'token', 'head', 'mask', 'sum', 'scale', 'logit']
  let n = 0
  const shapes: string[] = []
  for (let i = 0; i < 200; i++, n++) {
    const c = cell(n)
    const words = Array.from({ length: 3 + Math.floor(rnd() * 8) }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(' ')
    add({ ...base(`pt${i}`), kind: 'text', at: { x: c.x + rnd() * 20, y: c.y + rnd() * 40 }, width: 200, source: `Note ${i}: ${words}`, format: i % 10 === 0 ? 'math' : 'rich', fontSize: 16, ...(i % 10 === 0 ? { source: `x_{${i}} = \\frac{${i}}{${i + 1}}` } : {}) })
  }
  for (let i = 0; i < 100; i++, n++) {
    const c = cell(n)
    const id = `ps${i}`
    shapes.push(id)
    add({ ...base(id), kind: i % 2 ? 'ellipse' : 'rect', box: { x: c.x + rnd() * 30, y: c.y + rnd() * 30, w: 110 + rnd() * 60, h: 60 + rnd() * 50 } })
  }
  for (let i = 0; i < 100; i++, n++) {
    const c = cell(n)
    const pts = Array.from({ length: 100 }, (_, k) => ({ x: Math.round((c.x + k * 2 + Math.sin(k / 6 + i) * 8) * 10) / 10, y: Math.round((c.y + 60 + Math.sin(k / 9 + i * 2) * 40 + rnd() * 3) * 10) / 10 }))
    add({ ...base(`pi${i}`), kind: 'ink', points: pts })
  }
  for (let i = 0; i < 100; i++) {
    const to = shapes[(i * 7 + 13) % 100]!
    add({ ...base(`pa${i}`), kind: 'arrow', from: { type: 'bound', itemId: shapes[i]!, side: 'auto' }, to: to === shapes[i] ? { type: 'point', p: { x: 0, y: 0 } } : { type: 'bound', itemId: to, side: 'auto' }, bends: [], ...(i % 4 === 0 ? { label: `rel ${i}` } : {}) })
  }
  // Shapes are drawn above their connectors so a shape's edge can always be grabbed.
  const z = (id: string) => (id.startsWith('ps') ? 1 : 0)
  order.sort((a, b) => z(a) - z(b))
  return { schemaVersion: 1, id: 'bperfmedium', title: 'Perf medium board', revision: 1, items, order, recentChanges: [] }
}

async function recordFrames<T>(page: Page, during: () => Promise<T>): Promise<{ deltas: number[]; p50: number; p95: number; max: number; frames: number }> {
  await page.evaluate(() => {
    const w = window as any
    w.__frames = []
    w.__rec = true
    const tick = (t: number) => { w.__frames.push(t); if (w.__rec) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  await during()
  const stamps = await page.evaluate(() => { const w = window as any; w.__rec = false; return w.__frames as number[] })
  const deltas = stamps.slice(1).map((t, i) => t - stamps[i]!).sort((a, b) => a - b)
  const q = (p: number) => deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * p))] ?? 0
  const r = (v: number) => Math.round(v * 10) / 10
  return { deltas, p50: r(q(0.5)), p95: r(q(0.95)), max: r(deltas[deltas.length - 1] ?? 0), frames: deltas.length }
}

test('perf: medium board pan, drag, invocation feedback, crop and placement', async ({ page, browser }) => {
  await openBoard(page)
  const doc = mediumBoard()
  const kinds = Object.values(doc.items).map((i) => (i as { kind: string }).kind)
  const counts = { textAndShapes: kinds.filter((k) => k === 'text' || k === 'rect' || k === 'ellipse').length, connectors: kinds.filter((k) => k === 'arrow').length, strokes: kinds.filter((k) => k === 'ink').length, strokePoints: 100 }
  expect(counts).toEqual({ textAndShapes: 300, connectors: 100, strokes: 100, strokePoints: 100 })

  // Load through the real import path (file input → validation → replace board → fit).
  const tImport = Date.now()
  await importJson(page, JSON.stringify(doc), 'medium.board.json')
  await expect.poll(async () => (await board(page)).order.length).toBe(500)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
  const importMs = Date.now() - tImport
  await waitSaved(page)
  const fitZoom = (await state(page)).camera.zoom
  const drag = async (from: { x: number; y: number }, steps: number, dx: number, dy: number) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps)
    for (let i = steps - 1; i >= 6; i--) await page.mouse.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps)
    await page.mouse.up()
  }
  const screenOf = async (id: string) => {
    const s = await state(page)
    const it = s.board.items[id] as { box: { x: number; y: number; w: number; h: number } }
    // A point on the shape's top edge (shapes are hollow: the stroke is what gets hit).
    return { x: (it.box.x + it.box.w / 2) * s.camera.zoom + s.camera.pan.x, y: it.box.y * s.camera.zoom + s.camera.pan.y }
  }
  const measurePanAndDrag = async () => {
    await focusBoard(page)
    await page.keyboard.down('Space')
    const pan = await recordFrames(page, () => drag({ x: 720, y: 450 }, 90, 360, 200))
    await page.keyboard.up('Space')
    // Drag a shape that has bound connectors (they re-route every frame).
    await page.mouse.click(5, 450)
    const p = await screenOf('ps37')
    const rev = (await board(page)).revision
    const dragged = await recordFrames(page, () => drag(p, 90, 200, 120))
    expect((await state(page)).selection, 'the drag really grabbed the shape').toEqual(['ps37'])
    expect((await board(page)).revision).toBe(rev + 1)
    return { pan: { p50: pan.p50, p95: pan.p95, max: pan.max, frames: pan.frames }, drag: { p50: dragged.p50, p95: dragged.p95, max: dragged.max, frames: dragged.frames } }
  }
  // (1) Everything visible at once (fit) – nothing is culled, the worst case.
  const atFit = await measurePanAndDrag()
  // (2) At 100 %, centred on the dragged shape – the usual working view, most items culled.
  await page.getByRole('button', { name: 'Reset zoom to 100%' }).click()
  const p0 = await screenOf('ps37')
  await page.mouse.move(720, 450)
  await page.mouse.wheel(p0.x - 720, p0.y - 300)
  await page.waitForTimeout(100)
  const rendered100 = await page.locator('.texts [data-item]').count()
  const at100 = await measurePanAndDrag()

  // (3) Invocation: feedback, preparation (focus + scene + crop), provider, placement – timed inside the page.
  // Scroll to the empty area above the grid of items and ask the walkthrough question there.
  const s0 = await state(page)
  await page.mouse.move(720, 450)
  await page.mouse.wheel(-s0.camera.pan.x + 300, -s0.camera.pan.y + 250) // world (300,250)… top-left of view
  await page.waitForTimeout(100)
  await page.evaluate(() => {
    const w = window as any
    w.__t = {}
    window.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !w.__t.key) w.__t.key = performance.now() }, true)
    const seen = (name: string) => { if (!w.__t[name]) { w.__t[name] = performance.now(); requestAnimationFrame(() => { w.__t[name + 'Painted'] ??= performance.now() }) } }
    new MutationObserver(() => {
      const el = document.querySelector('[data-testid="run-phase"]')
      const text = el?.textContent ?? ''
      if (el) seen('feedback')
      if (document.querySelector('[data-testid="agent-cursor"]')) seen('cursor')
      if (text.startsWith('Asking')) seen('asking')
      if (text === 'Done') seen('done')
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await page.mouse.dblclick(500, 300)
  await page.keyboard.type(QUESTION)
  await page.keyboard.press('Control+Enter')
  const added = await waitAnswer(page)
  expect(added.length).toBeGreaterThanOrEqual(7)
  await page.waitForTimeout(100)
  const t = await page.evaluate(() => {
    const w = window as any
    const ask = performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/api/ask')).pop() as PerformanceResourceTiming
    return { ...w.__t, fetchStart: ask.fetchStart, responseEnd: ask.responseEnd } as Record<string, number>
  })
  const r = (v: number) => Math.round(v * 10) / 10
  const invocation = {
    feedbackMs: r(t.feedback! - t.key!),
    feedbackPaintedMs: r(t.feedbackPainted! - t.key!),
    agentCursorMs: r(t.cursor! - t.key!),
    preparationMs: r(t.fetchStart! - t.key!), // commit text, resolve focus, serialise scene, render crop
    providerMs: r(t.responseEnd! - t.fetchStart!), // Demo fixture over loopback
    placementMs: r(t.done! - t.responseEnd!), // validate, measure, find free space, route, commit, render
  }
  // Crop preparation on its own, warm: a normal detail selection (the answer's lead line and its neighbours) through the preview path.
  await clickItem(page, added[0]!)
  const cropRuns = await page.evaluate(async () => {
    const out: Array<{ ms: number; objects: number; bytes: number; px: string }> = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      const pr = await window.__wb.previewRequest()
      const ms = performance.now() - t0
      if (pr.ok) out.push({ ms: Math.round(ms * 10) / 10, objects: pr.request.objects.length, bytes: Math.round(pr.request.crops.reduce((n, c) => n + c.pngBase64.length * 0.75, 0)), px: pr.request.crops.map((c) => `${c.width}x${c.height}`).join('+') })
    }
    return out
  })
  expect(cropRuns.length).toBe(5)
  // A large crop: a region of the dense grid (≈40 objects) rendered directly.
  const bigCrop = await page.evaluate(async () => {
    const s = window.__wb.getState()
    const rect = { x: 400, y: 1200, w: 1600, h: 1000 }
    const t0 = performance.now()
    const c = await window.__wb.renderCrop(s.board.order, rect)
    return { ms: Math.round((performance.now() - t0) * 10) / 10, px: `${c.width}x${c.height}`, bytes: Math.round(c.pngBase64.length * 0.75) }
  })

  const result = {
    note: 'Measured in headless Chromium inside a shared CI-style container (software rendering, no GPU). These are NOT development-laptop numbers; the brief §18.4 targets (p95 frame < 25 ms, feedback < 100 ms, crop < 500 ms, placement < 200 ms) are for a typical laptop and still need measuring there.',
    environment: { browser: `chromium ${browser.version()} (headless)`, viewport: page.viewportSize(), cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model ?? 'unknown', memoryGb: Math.round(os.totalmem() / 2 ** 30), platform: `${os.platform()} ${os.release()}`, measuredAt: new Date().toISOString() },
    board: { ...counts, total: 500, loadedVia: 'Import JSON file input (real validation + replace path)', seed: 20240501 },
    importAndFirstPaintMs: importMs,
    frames: {
      unit: 'ms between requestAnimationFrame callbacks during 180 pointer moves',
      fitAllVisible: { zoom: Math.round(fitZoom * 1000) / 1000, ...atFit },
      zoom100: { renderedTexts: rendered100, ...at100 },
    },
    invocation,
    cropPreparation: { warmPreviewRuns: cropRuns, firstRunIncludesFontEmbedding: 'invocation.preparationMs above is the cold first crop of the session', large1600x1000: bigCrop },
  }
  console.log('[perf] ' + JSON.stringify(result, null, 2))
  writeFileSync(path.join(ROOT, 'docs', 'perf.json'), JSON.stringify(result, null, 2) + '\n')

  // Loose sanity bounds only.
  for (const f of [atFit.pan, atFit.drag, at100.pan, at100.drag]) {
    expect(f.frames).toBeGreaterThan(10)
    expect(f.p95).toBeLessThan(400)
  }
  expect(invocation.feedbackMs).toBeGreaterThanOrEqual(0)
  expect(invocation.feedbackMs).toBeLessThan(1000)
  expect(invocation.preparationMs).toBeLessThan(8000)
  expect(invocation.placementMs).toBeLessThan(4000)
  for (const c of cropRuns) expect(c.ms).toBeLessThan(5000)
})
