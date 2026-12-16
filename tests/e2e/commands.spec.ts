/** Plain-words board commands run locally, never reach the model, and are undoable. */
import { expect, test } from '@playwright/test'
import { addText, board, openBoard, watchAsks } from './helpers.ts'

async function say(page: import('@playwright/test').Page, text: string) {
  await page.mouse.dblclick(700, 600)
  await page.keyboard.type(text)
  await page.keyboard.press('Control+Enter')
}

test('K01 clear the screen, undo, then start a new note with a name', async ({ page }) => {
  await openBoard(page)
  const asks = watchAsks(page)
  await addText(page, { x: 300, y: 200 }, 'Keep me')
  await addText(page, { x: 300, y: 300 }, 'Me too')
  await say(page, 'clear the screen')
  await expect.poll(async () => (await board(page)).order.length).toBe(0)
  await expect(page.getByTestId('notice')).toContainText('Cleared the board')
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await board(page)).order.length).toBe(2) // both texts come back, not the command line
  await say(page, 'start a new note called Physics 101')
  await expect.poll(async () => (await board(page)).title).toBe('Physics 101')
  expect((await board(page)).order).toHaveLength(0)
  expect(asks.count()).toBe(0)
})
