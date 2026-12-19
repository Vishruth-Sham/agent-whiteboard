#!/usr/bin/env node
/**
 * Runs the eval cases against the running app (npm run dev) with the real model, and saves for
 * each case: the action stream, timings, token counts, the final board layout and a screenshot.
 *
 *   node evals/run.mjs [--only id,id] [--cat sketch,ui] [--out evals/results/NAME] [--url http://localhost:5173] [--record]
 *
 * Then: node evals/judge.mjs <out>   and   node evals/report.mjs <out>
 */
import { chromium } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CASES } from './cases.mjs'
import { expectationFailures, layoutDefects } from './checks.mjs'
import { hand } from './hand.mjs'

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? dflt : process.argv[i + 1] }
const url = arg('url', 'http://localhost:5173')
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)
const out = resolve(arg('out', join(import.meta.dirname, 'results', stamp)))
const only = arg('only')?.split(','), cats = arg('cat')?.split(',')
const record = process.argv.includes('--record')
// --collaborator sonnet runs the cases on Sonnet instead of Codex.
const collaborator = arg('collaborator')
// --tidy-compare draws with the code tidy-up off, then scores and shoots the same board before and after tidying it.
const tidyCompare = process.argv.includes('--tidy-compare')
const cases = CASES.filter((c) => (!only || only.includes(c.id)) && (!cats || cats.includes(c.cat)))
mkdirSync(out, { recursive: true })

const browser = await chromium.launch()
const results = []
for (const c of cases) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(record ? { recordVideo: { dir: join(out, 'video', c.id), size: { width: 1440, height: 900 } } } : {}) })
  await ctx.addInitScript(([who, noTidy]) => {
    try { localStorage.setItem('wb.liveConsent', '1') } catch { /* private mode */ }
    if (noTidy) try { localStorage.setItem('wb.tidy', '0') } catch { /* private mode */ }
    if (who) try { localStorage.setItem('wb.collaborator', who) } catch { /* private mode */ }
    // Keep a copy of every live response stream, with arrival times.
    const real = window.fetch
    window.__turns = []
    window.fetch = async (...a) => {
      const r = await real(...a)
      if (!String(a[0]).includes('/api/live') || !r.body) return r
      const t = { t0: performance.now(), events: [], ended: false, request: (() => { try { const q = JSON.parse(a[1].body); return { items: q.items.length, image: !!q.image, pointer: q.pointer ?? null } } catch { return null } })() }
      window.__turns.push(t)
      const [x, y] = r.body.tee()
      ;(async () => {
        const rd = y.getReader(), td = new TextDecoder()
        let buf = ''
        for (;;) {
          const { done, value } = await rd.read().catch(() => ({ done: true }))
          if (done) break
          buf += td.decode(value, { stream: true })
          const lines = buf.split('\n'); buf = lines.pop()
          for (const l of lines) if (l.trim()) { try { const e = JSON.parse(l); if (e.t !== 'part') t.events.push({ at: Math.round(performance.now() - t.t0), ...e }); else t.parts = (t.parts ?? 0) + 1 } catch { /* partial */ } }
        }
        t.ended = true
      })()
      return new Response(x, r)
    }
  }, [collaborator ?? null, tidyCompare])
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  await page.goto(url)
  await page.waitForFunction(() => !!window.__wb?.getState().ready && window.__wb.getState().status !== null)
  const realtime = await page.evaluate(() => window.__wb.getState().status?.realtime)
  if (!realtime) { console.error('The app is not in live mode (status.realtime is false). Start it with the Codex provider.'); process.exit(2) }

  const agentIds = () => page.evaluate(() => Object.values(window.__wb.getState().board.items).filter((i) => i.createdBy === 'agent').map((i) => i.id))
  const idle = async (n, limit = 120_000) => {
    const t0 = Date.now()
    for (;;) {
      await page.waitForTimeout(150)
      const s = await page.evaluate((n) => ({ phase: window.__wb.getState().run.phase, ended: window.__turns[n]?.ended }), n)
      if (s.ended && (s.phase === 'idle' || s.phase === 'done' || s.phase === 'stopped')) return true
      if (Date.now() - t0 > limit) return false
    }
  }
  const turns = []
  const t0 = Date.now()
  let pendingInterrupt = null
  for (const [n, turn] of c.turns.entries()) {
    if (turn.draw) {
      await page.keyboard.press('p')
      for (const stroke of turn.draw) {
        const pts = hand(stroke)
        await page.mouse.move(...pts[0]); await page.mouse.down()
        for (const p of pts.slice(1)) await page.mouse.move(...p)
        await page.mouse.up()
      }
      await page.keyboard.press('v')
      await page.mouse.move(1300, 800)
    }
    if (turn.point) await page.mouse.move(...turn.point, { steps: 4 })
    const pointer = turn.point ? await page.evaluate(([x, y]) => { const c = window.__wb.getState().camera; return { x: (x - c.pan.x) / c.zoom, y: (y - c.pan.y) / c.zoom } }, turn.point) : null
    if (pendingInterrupt !== null) await page.waitForTimeout(Math.max(0, pendingInterrupt - Date.now()))
    await page.evaluate((t) => { void window.__wb.liveAsk({ said: t.said, ...(t.voice ? { voice: true } : {}) }) }, turn)
    if (turn.interruptAfterMs) { pendingInterrupt = Date.now() + turn.interruptAfterMs; turns.push({ said: turn.said, pending: true }); continue }
    const ok = await idle(n)
    await page.waitForTimeout(500)
    const dump = await page.evaluate(() => window.__turns.map((t) => ({ events: t.events, parts: t.parts ?? 0, request: t.request })))
    // Fill in any earlier turn that was talked over, then this one.
    for (const [k, d] of dump.entries()) {
      if (turns[k] && !turns[k].pending) continue
      const end = d.events.find((e) => e.t === 'done' || e.t === 'error')
      turns[k] = {
        said: c.turns[k].said, ops: d.events.filter((e) => e.t === 'op').map((e) => ({ at: e.at, ...e.op })), parts: d.parts, request: d.request,
        status: !ok && k === n ? 'TIMEOUT' : end?.t === 'done' ? 'OK' : end?.code ?? 'CANCELLED',
        firstMs: end?.firstMs ?? d.events.find((e) => e.t === 'op')?.at ?? null, ms: end?.ms ?? null, skipped: end?.skipped ?? 0, tokens: end?.tokens ?? null,
        agentIds: await agentIds(), ...(k === n && pointer ? { pointer } : {}), ...(pendingInterrupt !== null && k === n ? { startedAfterMs: c.turns[k - 1]?.interruptAfterMs } : {}),
      }
    }
    pendingInterrupt = null
    if (c.turns.length > 1 && n < c.turns.length - 1) {
      await page.getByText('Fit', { exact: true }).click().catch(() => {})
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(out, `${c.id}.turn${n + 1}.png`) })
    }
  }
  await page.getByText('Fit', { exact: true }).click().catch(() => {})
  await page.mouse.move(5, 895)
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(out, `${c.id}.png`) })
  const layout = await page.evaluate(() => window.__wb.layout())
  const said = await page.evaluate(() => window.__wb.getState().say)
  const run = { id: c.id, cat: c.cat, turns, layout, said, errors, wallMs: Date.now() - t0 }
  run.defects = layoutDefects(layout.filter((i) => i.by === 'agent' || true))
  if (tidyCompare) {
    run.rawDefects = run.defects
    run.tidyChanges = await page.evaluate(() => window.__wb.tidyBoard())
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${c.id}.tidy.png`) })
    run.layout = await page.evaluate(() => window.__wb.layout())
    run.defects = layoutDefects(run.layout)
    console.log(`${c.id.padEnd(18)} tidy: ${run.tidyChanges} changes, defects ${run.rawDefects.length} -> ${run.defects.length}`)
  }
  run.expectFails = expectationFailures(c, run)
  run.skipped = turns.reduce((n, t) => n + (t.skipped ?? 0), 0)
  writeFileSync(join(out, `${c.id}.json`), JSON.stringify(run))
  results.push(run)
  const last = turns.at(-1)
  console.log(`${c.id.padEnd(18)} first ${String(last.firstMs).padStart(5)} ms  total ${String(last.ms).padStart(6)} ms  ${String(last.ops.length).padStart(3)} ops  in ${last.tokens?.input ?? '?'} out ${last.tokens?.output ?? '?'}  defects ${run.defects.length}  ${run.expectFails.length ? 'EXPECT: ' + run.expectFails.join('; ') : 'ok'}${run.defects.length ? '\n    ' + run.defects.map((d) => `${d.type} ${d.detail}`).join('\n    ') : ''}`)
  await ctx.close()
}
await browser.close()
// Re-running a few cases into an existing results folder keeps the others.
const before = existsSync(join(out, 'run.json')) ? JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')).cases : []
const done = new Set([...before, ...results.map((r) => r.id)])
writeFileSync(join(out, 'run.json'), JSON.stringify({ at: new Date().toISOString(), url, cases: CASES.map((c) => c.id).filter((id) => done.has(id)) }))
console.log(`\nSaved to ${out}`)
