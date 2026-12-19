/** Hold-to-talk: hold M, speak, release to ask. Speech recognition is faked in the page. */
import { expect, test } from '@playwright/test'
import { QUESTION, board, focusBoard, openBoard, waitAnswer, watchAsks } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  // A fake recognizer the test can drive: window.__say(text, final) emits a result.
  await page.addInitScript(() => {
    type Handler = ((e: unknown) => void) | null
    class FakeRec {
      continuous = false
      interimResults = false
      lang = ''
      onresult: Handler = null
      onerror: Handler = null
      onend: (() => void) | null = null
      start() { (window as unknown as { __rec: FakeRec }).__rec = this }
      stop() { setTimeout(() => this.onend?.(), 10) }
      abort() { setTimeout(() => this.onend?.(), 10) }
    }
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
      Object.defineProperty(window, name, { value: FakeRec, configurable: true, writable: true })
    }
    ;(window as unknown as { __say: (t: string, f: boolean) => void }).__say = (t, f) => {
      const r = (window as unknown as { __rec: FakeRec }).__rec
      const res = Object.assign([{ transcript: t }], { isFinal: f })
      r.onresult?.({ resultIndex: 0, results: [res] })
    }
  })
  await openBoard(page)
})

test('V01 hold M, speak, release: the words are written on the board and asked', async ({ page }) => {
  const asks = watchAsks(page)
  await expect(page.getByTestId('hint')).toContainText('hold M to speak')
  await page.mouse.move(500, 360)
  await focusBoard(page)
  await page.keyboard.down('m')
  await expect(page.getByTestId('listening')).toBeVisible()
  await page.evaluate((q) => (window as unknown as { __say: (t: string, f: boolean) => void }).__say(q, false), QUESTION)
  await expect(page.getByTestId('listening')).toContainText(QUESTION)
  await page.evaluate((q) => (window as unknown as { __say: (t: string, f: boolean) => void }).__say(q, true), QUESTION)
  await page.keyboard.up('m')
  const added = await waitAnswer(page)
  expect(added.length).toBeGreaterThan(0)
  await expect(page.getByTestId('listening')).toHaveCount(0)
  const b = await board(page)
  const spoken = Object.values(b.items).find((it) => it.kind === 'text' && it.source === QUESTION)
  expect(spoken, 'spoken words became a text').toBeTruthy()
  expect(asks.count()).toBe(1)
  expect(asks.bodies[0]!.focus.primaryIds).toContain(spoken!.id)
})

test('V02 Escape while holding M cancels without asking', async ({ page }) => {
  const asks = watchAsks(page)
  await focusBoard(page)
  await page.keyboard.down('m')
  await page.evaluate(() => (window as unknown as { __say: (t: string, f: boolean) => void }).__say('never mind', true))
  await page.keyboard.press('Escape')
  await page.keyboard.up('m')
  await expect(page.getByTestId('listening')).toHaveCount(0)
  await page.waitForTimeout(200)
  expect((await board(page)).order).toHaveLength(0)
  expect(asks.count()).toBe(0)
})
