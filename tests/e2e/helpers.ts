/** Shared helpers for the browser acceptance suite (brief §18.2–18.4). */
import { expect, type Page, type Request } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AskRequest } from '../../shared/contracts.ts'
import type { Board, Item, TextItem } from '../../src/board/types.ts'
import type { EditorState } from '../../src/editor/store.ts'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SHOTS = path.join(ROOT, 'docs', 'screenshots')
mkdirSync(SHOTS, { recursive: true })
export const shot = (name: string) => path.join(SHOTS, name)

export type Pt = { x: number; y: number }
export type Box = { x: number; y: number; w: number; h: number }
type PreviewResult = { ok: true; request: AskRequest } | { ok: false; code: string }
type Wb = {
  getState: () => EditorState
  previewRequest: () => Promise<PreviewResult>
  liveAsk: (opts: { said: string; voice?: boolean }) => Promise<void>
  renderCrop: (ids: string[], rect: Box, annotate?: boolean) => Promise<{ width: number; height: number; pngBase64: string }>
}
declare global {
  interface Window { __wb: Wb }
}

export const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 900, height: 700 },
] as const

export const QUESTION = 'Why do we need separate Q and V in attention?'

// ---- fixture bridge ----------------------------------------------------------
export type FixtureControl = { sleepMs?: number; failCode?: string | null; malformed?: boolean; reset?: boolean }
export async function fixture(page: Page, control: FixtureControl): Promise<void> {
  const res = await page.request.post('/api/test/fixture', { data: control })
  expect(res.ok(), `fixture control ${JSON.stringify(control)}`).toBeTruthy()
}
export async function stats(page: Page): Promise<{ askCount: number; providerCalls: number }> {
  return (await (await page.request.get('/api/test/stats')).json()) as { askCount: number; providerCalls: number }
}

/** Collect every POST /api/ask the page makes, with the parsed body. */
export function watchAsks(page: Page): { bodies: AskRequest[]; count: () => number } {
  const bodies: AskRequest[] = []
  page.on('request', (r: Request) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/ask') bodies.push(r.postDataJSON() as AskRequest)
  })
  return { bodies, count: () => bodies.length }
}

// ---- page --------------------------------------------------------------------
export async function waitReady(page: Page): Promise<void> {
  await page.waitForFunction(() => !!window.__wb?.getState().ready && window.__wb.getState().status !== null)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  // One frame so the font-version bump has re-measured text.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
}
export async function openBoard(page: Page): Promise<void> {
  await fixture(page, { reset: true })
  await page.goto('/')
  await waitReady(page)
}

export const state = (page: Page): Promise<EditorState> => page.evaluate(() => window.__wb.getState())
export const board = async (page: Page): Promise<Board> => (await state(page)).board
export async function items(page: Page): Promise<Item[]> {
  const b = await board(page)
  return b.order.map((id) => b.items[id]!)
}
export async function texts(page: Page): Promise<TextItem[]> {
  return (await items(page)).filter((i): i is TextItem => i.kind === 'text')
}
export async function findText(page: Page, needle: string | RegExp): Promise<TextItem> {
  const all = await texts(page)
  const hit = all.filter((t) => (typeof needle === 'string' ? t.source.includes(needle) : needle.test(t.source)))
  expect(hit.length, `exactly one text matching ${String(needle)} (have: ${all.map((t) => JSON.stringify(t.source.slice(0, 30))).join(', ')})`).toBe(1)
  return hit[0]!
}
export const preview = (page: Page): Promise<PreviewResult> => page.evaluate(() => window.__wb.previewRequest())

/** Screen-space rect of a rendered text item. */
export async function rectOf(page: Page, id: string): Promise<Box> {
  const bb = await page.locator(`[data-item="${id}"]`).boundingBox()
  expect(bb, `text ${id} is rendered`).not.toBeNull()
  return { x: bb!.x, y: bb!.y, w: bb!.width, h: bb!.height }
}
export const centreOf = (r: Box): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
export const overlap = (a: Box, b: Box, slack = 0): boolean =>
  a.x + slack < b.x + b.w && b.x + slack < a.x + a.w && a.y + slack < b.y + b.h && b.y + slack < a.y + a.h

export async function toWorld(page: Page, p: Pt): Promise<Pt> {
  const { camera } = await state(page)
  return { x: (p.x - camera.pan.x) / camera.zoom, y: (p.y - camera.pan.y) / camera.zoom }
}
export async function toScreen(page: Page, p: Pt): Promise<Pt> {
  const { camera } = await state(page)
  return { x: p.x * camera.zoom + camera.pan.x, y: p.y * camera.zoom + camera.pan.y }
}

// ---- input -------------------------------------------------------------------
/** Double-click empty canvas and leave the text editor open with `text` typed. Enter makes new lines. */
export async function startText(page: Page, at: Pt, text: string): Promise<void> {
  await page.mouse.dblclick(at.x, at.y)
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toBeFocused()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (i) await page.keyboard.press('Enter')
    await page.keyboard.type(lines[i]!)
  }
}
/** Type a text and commit it by pressing Escape-free blur (click on the document menu strip is avoided: Tab away). */
export async function addText(page: Page, at: Pt, text: string): Promise<string> {
  const before = new Set((await board(page)).order)
  await startText(page, at, text)
  await page.evaluate(() => (document.querySelector('.board') as HTMLElement).focus()) // blur commits
  await expect(page.locator('textarea.wb-editor')).toHaveCount(0)
  const id = (await board(page)).order.find((i) => !before.has(i))
  expect(id, `text "${text}" was committed`).toBeTruthy()
  return id!
}
/** Type a text and invoke from the editor with Ctrl+Enter. Returns the new text's id. */
export async function askText(page: Page, at: Pt, text: string): Promise<string> {
  const before = new Set((await board(page)).order)
  await startText(page, at, text)
  await page.keyboard.press('Control+Enter')
  await page.waitForFunction((n) => window.__wb.getState().board.order.length > n, before.size)
  return (await board(page)).order.find((i) => !before.has(i))!
}

/** Draw one pen stroke through the given screen points, then return to the select tool. */
export async function drawStroke(page: Page, pts: Pt[], opts: { keepTool?: boolean; steps?: number } = {}): Promise<string> {
  const before = new Set((await board(page)).order)
  await focusBoard(page)
  await page.keyboard.press('p')
  await page.mouse.move(pts[0]!.x, pts[0]!.y)
  await page.mouse.down()
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: opts.steps ?? 2 })
  await page.mouse.up()
  if (!opts.keepTool) await page.keyboard.press('v')
  const id = (await board(page)).order.find((i) => !before.has(i))
  expect(id, 'stroke committed').toBeTruthy()
  return id!
}
/** A closed, slightly wobbly loop around a screen rect. */
export function loopAround(r: Box, padPx = 14, n = 28): Pt[] {
  const c = centreOf(r)
  const rx = r.w / 2 + padPx, ry = r.h / 2 + padPx
  const pts: Pt[] = []
  for (let i = 0; i <= n + 1; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2
    const wob = 1 + 0.04 * Math.sin(i * 1.7)
    pts.push({ x: c.x + Math.cos(a) * rx * wob, y: c.y + Math.sin(a) * ry * wob })
  }
  return pts
}
export async function drawLoop(page: Page, r: Box, padPx = 14): Promise<string> {
  return drawStroke(page, loopAround(r, padPx))
}

export async function focusBoard(page: Page): Promise<void> {
  await page.evaluate(() => (document.querySelector('.board') as HTMLElement).focus())
}
export async function clickItem(page: Page, id: string, opts: { shift?: boolean } = {}): Promise<void> {
  const c = centreOf(await rectOf(page, id))
  await page.waitForTimeout(420) // never let two scripted clicks on one spot read as a double-click
  if (opts.shift) await page.keyboard.down('Shift')
  await page.mouse.click(c.x, c.y)
  if (opts.shift) await page.keyboard.up('Shift')
  await expect.poll(async () => (await state(page)).selection).toContain(id)
}
export async function dragBy(page: Page, from: Pt, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 })
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 })
  await page.mouse.up()
}
/** Double-click a text, replace part of its source, commit by blur. */
export async function editText(page: Page, id: string, edit: (old: string) => string): Promise<void> {
  const c = centreOf(await rectOf(page, id))
  await page.mouse.dblclick(c.x, c.y)
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toBeFocused()
  const old = await editor.inputValue()
  await editor.fill(edit(old))
  await focusBoard(page)
  await expect(editor).toHaveCount(0)
}
/** Space-drag pan by a screen delta. */
export async function panBy(page: Page, dx: number, dy: number, from: Pt = { x: 700, y: 500 }): Promise<void> {
  await focusBoard(page)
  await page.keyboard.down('Space')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Space')
}

// ---- runs --------------------------------------------------------------------
export async function waitPhase(page: Page, phase: string): Promise<void> {
  await page.waitForFunction((p) => window.__wb.getState().run.phase === p, phase)
}
/** Wait until no run is active (phase idle, done or stopped). */
export async function waitRunEnd(page: Page): Promise<void> {
  await page.waitForFunction(() => ['idle', 'done', 'stopped'].includes(window.__wb.getState().run.phase))
}
/** Wait for the agent's contribution after `prevRevision` to be committed and return its item ids. */
export async function waitAnswer(page: Page, prevRunId?: string): Promise<string[]> {
  await page.waitForFunction((prev) => {
    const s = window.__wb.getState()
    return !!s.board.lastApplied && s.board.lastApplied.runId !== prev && ['idle', 'done'].includes(s.run.phase)
  }, prevRunId ?? null)
  return (await board(page)).lastApplied!.addedIds
}
export const lastRunId = async (page: Page): Promise<string | undefined> => (await board(page)).lastApplied?.runId
export async function waitSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved')
}

/** Type the scene-A question and wait for the Demo answer. Returns ids. */
export async function sceneA(page: Page, at: Pt = { x: 120, y: 110 }, question = QUESTION): Promise<{ questionId: string; answerIds: string[] }> {
  const questionId = await askText(page, at, question)
  const answerIds = await waitAnswer(page)
  return { questionId, answerIds }
}

/** No two rendered texts in `ids` may overlap on screen. */
export async function expectNoTextOverlap(page: Page, ids: string[], opts: { allowCulled?: boolean } = {}): Promise<void> {
  const b = await board(page)
  const rects: Array<{ id: string; r: Box }> = []
  for (const id of ids) {
    if (b.items[id]?.kind !== 'text') continue
    // Items outside the viewport are culled from the DOM; callers fit the view first when they need all of them.
    if (await page.locator(`[data-item="${id}"]`).count()) rects.push({ id, r: await rectOf(page, id) })
    else expect(opts.allowCulled, `text ${id} is rendered`).toBe(true)
  }
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++)
      expect(overlap(rects[i]!.r, rects[j]!.r, 1), `texts ${rects[i]!.id} and ${rects[j]!.id} overlap`).toBe(false)
}

export async function exportJson(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('doc-menu').click()
      await page.getByRole('menuitem', { name: 'Export JSON' }).click()
    })(),
  ])
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const c of stream) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
export async function importJson(page: Page, json: string, name = 'board.json'): Promise<void> {
  await page.getByTestId('import-input').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(json) })
}
