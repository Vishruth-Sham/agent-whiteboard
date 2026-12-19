#!/usr/bin/env node
/**
 * Records a short, real session for the README: a person draws by hand and talks, and the
 * collaborator works on the same board. Nothing is mocked: it runs against the running app and
 * the real model, so every recording differs a little.
 *
 *   node evals/demo.mjs [--out docs/showcase] [--url http://localhost:5173] [--collaborator sonnet]
 *
 * Writes demo.webm, and demo.gif when ffmpeg is installed.
 */
import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { hand } from './hand.mjs'

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? dflt : process.argv[i + 1] }
const out = resolve(arg('out', join(import.meta.dirname, '..', 'docs', 'showcase')))
const url = arg('url', 'http://localhost:5173')
const collaborator = arg('collaborator')
const W = 1280, H = 720
mkdirSync(out, { recursive: true })
const tmp = join(out, '.rec')
rmSync(tmp, { recursive: true, force: true })

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: tmp, size: { width: W, height: H } } })
await ctx.addInitScript((who) => {
  try { localStorage.setItem('wb.liveConsent', '1'); if (who) localStorage.setItem('wb.collaborator', who) } catch { /* private mode */ }
  // Headless recordings have no mouse pointer: draw one, so the person's hand is visible.
  window.addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div')
    c.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:18px;height:18px;margin:-3px 0 0 -3px;pointer-events:none;background:no-repeat url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 18 18%27%3E%3Cpath d=%27M3 2l11 6.5-5 1.2-2.4 4.8z%27 fill=%27%23111%27 stroke=%27%23fff%27 stroke-width=%271.2%27/%3E%3C/svg%3E")'
    document.body.appendChild(c)
    window.addEventListener('pointermove', (e) => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px)` }, true)
  })
}, collaborator ?? null)
const page = await ctx.newPage()
await page.goto(url)
await page.waitForFunction(() => !!window.__wb?.getState().ready && window.__wb.getState().status !== null)
await page.addStyleTag({ content: '.dev-toggle{display:none}' })
const t0 = Date.now()
const marks = []
const mark = (name) => marks.push([name, (Date.now() - t0) / 1000])
const idle = async () => { for (let i = 0; i < 600; i++) { await page.waitForTimeout(150); const p = await page.evaluate(() => window.__wb.getState().run.phase); if (i > 6 && (p === 'idle' || p === 'done' || p === 'stopped')) return } }
const say = async (said) => { await page.evaluate((said) => { void window.__wb.liveAsk({ said, voice: true }) }, said); await idle(); await page.waitForTimeout(900) }
const pen = async (pts, pace = 2) => {
  await page.keyboard.press('p')
  const h = hand(pts)
  await page.mouse.move(...h[0], { steps: 10 }); await page.mouse.down()
  for (const [i, p] of h.slice(1).entries()) { await page.mouse.move(...p); if (i % pace === 0) await page.waitForTimeout(16) }
  await page.mouse.up()
  await page.keyboard.press('v')
}

await page.mouse.move(300, 600)
await page.waitForTimeout(600)
// 1. The person sketches a triangle by hand and asks for it to be labelled.
await pen([[180, 470], [300, 250], [430, 470], [180, 470]])
await page.mouse.move(330, 560, { steps: 8 })
mark('label')
await say('label the corners of my triangle A, B and C, and mark the right angle if there is one, otherwise write the angle sum inside')
// 2. Something new, drawn live beside it.
mark('house')
await page.mouse.move(820, 380, { steps: 10 })
await say('now draw a little house with a tree, to the right of my triangle')
// 3. Change it in place.
mark('edit')
await say('make the roof red and add a sun above the tree')
// 4. A diagram, laid out for it where the person points (opt-in: the view pans to follow it).
if (process.argv.includes('--diagram')) {
  await page.mouse.move(260, 590, { steps: 16 })
  mark('diagram')
  await say('right here, a small flowchart of making tea, left to right, with a decision for milk')
}
// 5. Pointing.
await page.mouse.move(640, 640, { steps: 16 })
mark('point')
await say('write "drawn together" right here')
await page.waitForTimeout(1500)
const total = (Date.now() - t0) / 1000
await ctx.close()
await browser.close()

const webm = join(out, 'demo.webm')
renameSync(join(tmp, readdirSync(tmp).find((f) => f.endsWith('.webm'))), webm)
rmSync(tmp, { recursive: true, force: true })
console.log(`Recorded ${total.toFixed(1)} s: ${marks.map(([n, t]) => `${n} at ${t.toFixed(1)}`).join(', ')}\n${webm}`)
// 1.6x speed, 12 frames a second, one shared palette: small enough for a README.
const gif = join(out, 'demo.gif')
const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', webm, '-filter_complex', `[0:v]setpts=PTS/1.6,fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, gif], { stdio: 'inherit' })
console.log(r.status === 0 ? gif : 'ffmpeg is not installed or failed: only demo.webm was written.')
