/**
 * Live collaborator in the browser. The bridge's status and its /api/live stream are stubbed, so
 * the spec exercises everything on the page: the request, operations applied as they arrive,
 * names, deferred arrows, the spoken aside, voice without a text box, and one-step undo.
 */
import { expect, test, type Page } from '@playwright/test'
import type { LiveRequest } from '../../shared/live.ts'
import { board, focusBoard, items, openBoard, startText, state } from './helpers.ts'

type Script = (req: LiveRequest) => unknown[]

async function goLive(page: Page, script: Script): Promise<LiveRequest[]> {
  const seen: LiveRequest[] = []
  await page.route('**/api/status', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), realtime: true } })
  })
  await page.route('**/api/live', async (route) => {
    const req = route.request().postDataJSON() as LiveRequest
    seen.push(req)
    const ops = script(req)
    const body = [...ops.map((op) => JSON.stringify({ t: 'op', op })), JSON.stringify({ t: 'done', ms: 5, firstMs: 1, ops: ops.length })].join('\n') + '\n'
    await route.fulfill({ status: 200, contentType: 'application/x-ndjson', body })
  })
  await openBoard(page)
  return seen
}
const settled = (page: Page) => page.waitForFunction(() => window.__wb.getState().run.phase === 'idle' && window.__wb.getState().drawIds.length === 0)

test('L01 a typed instruction is carried out mark by mark, then removed, and one undo takes the drawing back', async ({ page }) => {
  const seen = await goLive(page, (req) => [
    { op: 'delete', id: req.saidItemId },
    { op: 'say', text: 'Two steps, coming up.' },
    { op: 'frame', w: 460, h: 160 },
    { op: 'box', id: 'a', x: 0, y: 0, w: 160, h: 60, text: 'Boil water' },
    { op: 'arrow', from: 'a', to: 'b', label: 'then' },
    { op: 'box', id: 'b', x: 280, y: 0, w: 160, h: 60, text: 'Add tea', shape: 'ellipse' },
    { op: 'svg', x: 0, y: 100, color: 'green', d: 'M0 20 C 40 -10, 80 50, 120 20' },
    { op: 'text', x: 140, y: 100, text: 'steam', size: 'small', w: 10 },
  ])
  await startText(page, { x: 420, y: 300 }, 'draw how to make tea')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('say')).toContainText('Two steps, coming up.')
  await settled(page)

  expect(seen).toHaveLength(1)
  expect(seen[0]!.said).toBe('draw how to make tea')
  expect(seen[0]!.items.map((i) => i.id)).toContain(seen[0]!.saidItemId)
  const all = await items(page)
  expect(all.some((i) => i.kind === 'text' && i.source === 'draw how to make tea')).toBe(false)
  expect(all.every((i) => i.createdBy === 'agent')).toBe(true)
  expect(all.map((i) => i.kind).sort()).toEqual(['arrow', 'ellipse', 'ink', 'rect', 'text', 'text', 'text'])
  const arrow = all.find((i) => i.kind === 'arrow')!
  const rect = all.find((i) => i.kind === 'rect')!, ell = all.find((i) => i.kind === 'ellipse')!
  expect(arrow.kind === 'arrow' && [arrow.from, arrow.to]).toEqual([{ type: 'bound', itemId: rect.id, side: 'auto' }, { type: 'bound', itemId: ell.id, side: 'auto' }])
  // The whole turn, including removing the instruction, is one undo step after the person's typing.
  expect((await state(page)).history.undo).toHaveLength(2)
  await focusBoard(page)
  await page.keyboard.press('Control+z')
  const back = await items(page)
  expect(back).toHaveLength(1)
  expect(back[0]!.kind === 'text' && back[0]!.source).toBe('draw how to make tea')
})

test('L02 follow-ups reach earlier marks by the names the collaborator gave them, and new text keeps off existing marks', async ({ page }) => {
  let turn = 0
  await goLive(page, () => (++turn === 1
    ? [{ op: 'box', id: 'sun', x: 300, y: 300, w: 200, h: 80, text: 'Sun', fill: 'orange' }]
    : [{ op: 'edit', id: 'sun', text: 'Star' }, { op: 'style', id: 'sun', color: 'red' }, { op: 'text', x: 320, y: 320, text: 'a note written on top of the box' }]))
  await page.evaluate(() => void window.__wb.liveAsk({ said: 'draw the sun' }))
  await settled(page)
  await page.evaluate(() => void window.__wb.liveAsk({ said: 'call it a star, in red, and add a note' }))
  await settled(page)
  const b = await board(page)
  const all = b.order.map((id) => b.items[id]!)
  const box = all.find((i) => i.kind === 'rect')!
  expect(box.style.ink).toBe('#C0392B')
  expect(all.some((i) => i.kind === 'text' && i.source === 'Star')).toBe(true)
  const note = all.find((i) => i.kind === 'text' && i.source.startsWith('a note'))!
  const nb = await page.locator(`[data-item="${note.id}"]`).boundingBox()
  const { camera } = await state(page)
  const bx = box.kind === 'rect' ? { x: box.box.x * camera.zoom + camera.pan.x, y: box.box.y * camera.zoom + camera.pan.y, w: box.box.w * camera.zoom, h: box.box.h * camera.zoom } : null
  const apart = nb!.x >= bx!.x + bx!.w || nb!.x + nb!.width <= bx!.x || nb!.y >= bx!.y + bx!.h || nb!.y + nb!.height <= bx!.y
  expect(apart, 'the note was moved off the box').toBe(true)
})

test('L03 speech goes straight to the collaborator: nothing is typed onto the board', async ({ page }) => {
  await page.addInitScript(() => {
    class FakeRec {
      continuous = false; interimResults = false; lang = ''
      onresult: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null; onend: (() => void) | null = null
      start() { (window as unknown as { __rec: FakeRec }).__rec = this }
      stop() { setTimeout(() => this.onend?.(), 10) }
      abort() { setTimeout(() => this.onend?.(), 10) }
    }
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) Object.defineProperty(window, name, { value: FakeRec, configurable: true, writable: true })
  })
  const seen = await goLive(page, () => [{ op: 'frame', w: 200, h: 80 }, { op: 'text', x: 0, y: 0, text: 'hello' }])
  await page.mouse.move(600, 400)
  await focusBoard(page)
  await page.keyboard.down('m')
  await expect(page.getByTestId('listening')).toBeVisible()
  await page.evaluate(() => {
    const r = (window as unknown as { __rec: { onresult: ((e: unknown) => void) | null } }).__rec
    r.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'write hello' }], { isFinal: true })] })
  })
  await page.keyboard.up('m')
  await expect(page.getByTestId('say')).toContainText('write hello')
  await settled(page)
  expect(seen[0]!.said).toBe('write hello')
  expect(seen[0]!.saidItemId).toBeUndefined()
  expect(seen[0]!.pointer).toBeDefined()
  const all = await items(page)
  expect(all).toHaveLength(1)
  expect(all[0]!.kind === 'text' && all[0]!.source).toBe('hello')
})
