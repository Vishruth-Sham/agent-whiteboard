/** Developer panel: toggle with backtick, browser-side errors appear, server trace off by default. */
import { expect, test } from '@playwright/test'
import { fixture, focusBoard, openBoard } from './helpers.ts'

test('D01 backtick opens the developer panel and failed asks are listed', async ({ page }) => {
  await openBoard(page)
  await expect(page.getByTestId('dev-panel')).toHaveCount(0)
  await focusBoard(page)
  await page.keyboard.press('Backquote')
  const panel = page.getByTestId('dev-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('Server trace off')
  await page.keyboard.press('Backquote')
  await expect(panel).toHaveCount(0)

  // A failed ask while closed raises the badge, and the panel shows it.
  await fixture(page, { failCode: 'PROVIDER' })
  await page.mouse.dblclick(400, 300)
  await page.keyboard.type('hello')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByTestId('dev-badge')).toHaveText('1')
  await page.getByTestId('dev-toggle').click()
  await expect(panel.locator('[data-kind="error"]')).toContainText('PROVIDER')
  await fixture(page, { failCode: null })
})
