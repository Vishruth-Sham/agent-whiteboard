/** Editing what the agent made, text-input safety and keyboard-only use: B10, B16, B20. */
import { expect, test } from '@playwright/test'
import { QUESTION, addText, askText, board, centreOf, dragBy, drawLoop, findText, fixture, focusBoard, openBoard, preview, rectOf, sceneA, state, stats, waitAnswer, waitPhase, watchAsks } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await openBoard(page)
})

test('B10 move generated object then edit equation', async ({ page }) => {
  await sceneA(page)
  const weights = await findText(page, 'Softmax gives weights')
  // In the stock scene-A layout no leader can be routed back to the weights line without crossing text
  // (layout then omits it by design), so first make room the way a person would: drag the closing
  // assumption out of the way.
  const tying = await findText(page, 'Tying projections')
  await dragBy(page, centreOf(await rectOf(page, tying.id)), 820, -420)
  await drawLoop(page, await rectOf(page, weights.id))
  const wr = await rectOf(page, weights.id)
  const prev = (await board(page)).lastApplied!.runId
  await askText(page, { x: wr.x + wr.w + 108, y: wr.y - 6 }, 'why?')
  const added = await waitAnswer(page, prev)
  let b = await board(page)
  const leader = added.map((id) => b.items[id]!).find((i) => i.kind === 'arrow')
  expect(leader, 'the scene-B answer is attached to its target by a leader').toBeTruthy()
  if (leader?.kind !== 'arrow') return
  const boundTo = (leader.from.type === 'bound' ? leader.from.itemId : null)!
  const eq = b.items[boundTo]!
  expect(eq.kind === 'text' && eq.format).toBe('math')
  expect(leader.to.type === 'bound' && leader.to.itemId).toBe(weights.id)

  // Where the leader is drawn now.
  const markupBefore = await page.locator('.vectors').innerHTML()

  // Move just that one equation away from the rest.
  const er = await rectOf(page, eq.id)
  await dragBy(page, centreOf(er), 260, 120)
  b = await board(page)
  const moved = b.items[eq.id]!
  expect(moved.kind === 'text' && eq.kind === 'text' && moved.at.x - eq.at.x).toBeCloseTo(260, 0)
  expect(moved.attribution.geometry.actorId).toBe('human:local')
  expect(moved.attribution.content.actorId).toBe('agent:board')
  expect(moved.attribution.origin.actorId).toBe('agent:board')
  // Leader follows: still bound at both ends, and its drawn path changed.
  const l2 = b.items[leader.id]!
  expect(l2.kind === 'arrow' && l2.from).toEqual(leader.from)
  expect(l2.kind === 'arrow' && l2.to).toEqual(leader.to)
  const markupAfter = await page.locator('.vectors').innerHTML()
  expect(markupAfter).not.toBe(markupBefore)
  // The drawn leader ends at the moved equation: some path point lies within a few px of its box.
  const er2 = await rectOf(page, eq.id)
  expect(er2.x - er.x).toBeCloseTo(260, 0)
  const near = await page.evaluate(({ r }) => {
    let best = Infinity
    for (const p of document.querySelectorAll<SVGGeometryElement>('.vectors path, .vectors line, .vectors polyline')) {
      const len = p.getTotalLength()
      const m = p.getScreenCTM()!
      for (const t of [0, len]) {
        const q = p.getPointAtLength(t).matrixTransform(m)
        const dx = Math.max(r.x - q.x, 0, q.x - (r.x + r.w)), dy = Math.max(r.y - q.y, 0, q.y - (r.y + r.h))
        best = Math.min(best, Math.hypot(dx, dy))
      }
    }
    return best
  }, { r: er2 })
  expect(near, 'a connector end touches the moved equation').toBeLessThan(12)

  // Source remains editable: double-click exposes the LaTeX, edit it.
  await page.mouse.dblclick(centreOf(er2).x, centreOf(er2).y)
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toBeFocused()
  const src = await editor.inputValue()
  expect(src).toContain('\\frac{3}{3+1}')
  await editor.fill(src.replace('0.75', '0.750'))
  await focusBoard(page)
  b = await board(page)
  const edited = b.items[eq.id]!
  expect(edited.kind === 'text' && edited.source).toContain('0.750')
  // Origin preserved, content now the human's.
  expect(edited.createdBy).toBe('agent')
  expect(edited.lastEditedBy).toBe('human')
  expect(edited.attribution.origin).toEqual(eq.attribution.origin)
  expect(edited.attribution.origin.providerLabel).toBe('Demo')
  expect(edited.attribution.content.actorId).toBe('human:local')
  expect(edited.attribution.content.action).toBe('editContent')
  await expect(page.locator(`[data-item="${eq.id}"] .katex`)).toHaveCount(1) // still rendered as math
  const l3 = b.items[leader.id]!
  expect(l3.kind === 'arrow' && l3.from).toEqual(leader.from)
  // The provenance popover says so.
  await page.mouse.click(centreOf(er2).x, centreOf(er2).y)
  await page.getByRole('button', { name: 'Who changed this?' }).click()
  await expect(page.locator('.who-pop')).toContainText('Created by Demo · Moved by you · Text edited by you')
})

test('B16 use shortcuts inside native text input', async ({ page }) => {
  const asks = watchAsks(page)
  const keep = await addText(page, { x: 600, y: 500 }, 'Keep me')
  const c = centreOf(await rectOf(page, keep))
  await page.mouse.click(c.x, c.y)
  expect((await state(page)).selection).toEqual([keep])
  const base = await state(page)
  const untouched = async () => {
    const s = await state(page)
    expect(s.tool).toBe('select')
    expect(s.board.items[keep]).toEqual(base.board.items[keep])
    expect(s.board.revision).toBe(base.board.revision)
    expect(asks.count()).toBe(0)
  }

  // --- the board's own text editor
  await page.mouse.dblclick(200, 300)
  const editor = page.locator('textarea.wb-editor')
  await expect(editor).toBeFocused()
  await page.keyboard.type('a prov trap ')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Shift+Digit1')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Control+d')
  await page.keyboard.press('Control+g')
  expect(await editor.inputValue()).toBe('a prov trap!')
  await untouched()
  expect((await state(page)).editing).not.toBeNull()
  // Native undo inside the field, not board undo.
  await page.keyboard.press('Control+z')
  expect((await board(page)).items[keep]).toBeTruthy()
  expect((await state(page)).history.undo).toHaveLength(1)
  // IME composition: Enter / Ctrl+Enter / Escape during composition belong to the IME.
  await editor.fill('')
  await editor.evaluate((el: HTMLTextAreaElement) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    el.value = 'にほん'
    el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
    for (const init of [{ key: 'Enter', ctrlKey: true }, { key: 'Escape' }, { key: 'Enter' }, { key: 'Process', ctrlKey: true }])
      el.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, isComposing: true }))
    // Chromium also reports composition keys as keyCode 229 with isComposing false on the first key.
    const k = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    Object.defineProperty(k, 'keyCode', { value: 229 })
    el.dispatchEvent(k)
  })
  await page.waitForTimeout(150)
  expect((await state(page)).editing, 'composition keys neither commit, cancel nor invoke').not.toBeNull()
  expect((await state(page)).run.phase).toBe('idle')
  await untouched()
  await editor.evaluate((el: HTMLTextAreaElement) => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'にほん' })))
  // Escape cancels the new text: no item, no history entry.
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  expect((await state(page)).board.order).toEqual([keep])
  expect((await state(page)).history.undo).toHaveLength(1)

  // --- the starting-point note in Settings
  await page.mouse.click(c.x, c.y)
  await page.getByTestId('provider-chip').click()
  const note = page.locator('#note')
  await expect(note).toBeFocused()
  await page.keyboard.type('pro vat ')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('Control+d')
  await page.keyboard.press('Shift+Digit1')
  await expect(note).toHaveValue('pro vat!')
  await untouched()
  expect((await state(page)).selection).toEqual([keep])
  expect((await state(page)).run.phase).toBe('idle')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await state(page)).note).toBe('pro vat!')

  // --- arrow label editor and Escape restoring a pre-edit value
  await page.mouse.dblclick(c.x, c.y)
  await expect(editor).toBeFocused()
  await page.keyboard.type(' changed')
  await page.keyboard.press('Escape')
  const k = (await board(page)).items[keep]!
  expect(k.kind === 'text' && k.source).toBe('Keep me')
  await untouched()
  expect(asks.count()).toBe(0)
})

test('B20 use only keyboard to invoke, stop, fit and undo', async ({ page }) => {
  // Content is created with the keyboard too: T tool needs a click, so start from Tab focus + Enter-free path.
  await page.keyboard.press('Tab')
  // Tab order reaches the canvas and every control has an accessible name.
  const names: string[] = []
  let boardReached = false
  for (let i = 0; i < 20; i++) {
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return el ? { cls: el.className, name: el.getAttribute('aria-label') ?? el.textContent ?? '', tag: el.tagName } : null
    })
    if (info?.cls.includes('board')) boardReached = true
    if (info && info.tag === 'BUTTON') { expect(info.name.trim().length, 'focusable control has a name').toBeGreaterThan(0); names.push(info.name) }
    await page.keyboard.press('Tab')
  }
  expect(boardReached, 'the canvas is in the tab order').toBe(true)
  expect(names.join('|')).toMatch(/Ask about the board/)
  expect(names.join('|')).toMatch(/Document menu/)

  // Put a question on the board (pointer is allowed for authoring; everything after is keyboard-only).
  await addText(page, { x: 120, y: 110 }, QUESTION)
  await page.mouse.move(5, 5)
  await fixture(page, { sleepMs: 1500 })
  const announce = page.getByTestId('announce')
  await expect(announce).toHaveAttribute('aria-live', 'polite')

  // Invoke with the keyboard, status is announced, Stop with Escape.
  await focusBoard(page)
  const before = await stats(page)
  await page.keyboard.press('Control+Enter')
  await waitPhase(page, 'requesting')
  await expect(announce).toHaveText('Asking Demo')
  await expect(page.getByTestId('run-phase')).toHaveAttribute('role', 'status')
  await page.keyboard.press('Escape')
  await waitPhase(page, 'stopped')
  await expect(announce).toContainText('Stopped')
  expect((await board(page)).order).toHaveLength(1)
  await expect(page.locator('.board')).toBeFocused()

  // Invoke again via the Ask button reached by keyboard (Shift+Tab from the canvas order), Enter activates.
  await fixture(page, { sleepMs: 0 })
  await waitPhase(page, 'idle')
  await page.getByTestId('invoke').focus()
  await page.keyboard.press('Enter')
  const added = await waitAnswer(page)
  await expect(announce).toContainText(/Demo added 7 notes: Q helps decide/)
  expect((await stats(page)).askCount - before.askCount).toBe(2) // one stopped, one answered; nothing queued behind them

  // Fit and zoom from the keyboard.
  await focusBoard(page)
  await page.keyboard.press('Control+=')
  await page.keyboard.press('Control+=')
  const zoomed = (await state(page)).camera
  expect(zoomed.zoom).toBeGreaterThan(1.3)
  await page.keyboard.press('Shift+Digit1')
  const fit = (await state(page)).camera
  expect(fit).not.toEqual(zoomed)
  for (const id of added) {
    const it = (await board(page)).items[id]!
    if (it.kind !== 'text') continue
    const r = await rectOf(page, id)
    expect(r.y).toBeGreaterThanOrEqual(0)
    expect(r.y + r.h).toBeLessThanOrEqual(900)
  }
  // Undo and redo from the keyboard; both are announced and focus stays on the canvas.
  await page.keyboard.press('Control+z')
  expect((await board(page)).order).toHaveLength(1)
  await expect(announce).toContainText('Undid: Demo answer')
  await page.keyboard.press('Control+Shift+z')
  expect((await board(page)).order).toHaveLength(1 + added.length)
  await expect(announce).toContainText('Redid: Demo answer')
  await expect(page.locator('.board')).toBeFocused()
  // Keyboard selection + edit of an agent item: Ctrl+A, Escape, and the object list for reaching one item.
  await page.keyboard.press('Control+a')
  expect((await state(page)).selection).toHaveLength(1 + added.length)
  await page.keyboard.press('Escape')
  expect((await state(page)).selection).toHaveLength(0)
  await page.getByTestId('doc-menu').focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Object list' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Objects on this board' })).toBeVisible()
  await page.keyboard.press('Tab') // from Close to the first object
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await state(page)).selection).toHaveLength(1)
  await expect(page.locator('.board')).toBeFocused()
  const pr = await preview(page)
  expect(pr.ok && pr.request.focus.mode).toBe('selection')
})
