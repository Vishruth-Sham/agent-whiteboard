#!/usr/bin/env node
/**
 * Turns a results directory into a report: report.md, summary.json, and README assets
 * (gallery.png and scores.svg) rendered with the same headless browser.
 *
 *   node evals/report.mjs <results dir> [--gallery id,id,...]
 */
import { chromium } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CASES } from './cases.mjs'

const dir = resolve(process.argv[2] ?? '')
if (!existsSync(join(dir, 'run.json'))) { console.error('usage: node evals/report.mjs <results dir>'); process.exit(2) }
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? dflt : process.argv[i + 1] }
const DIMS = ['form', 'layout', 'legibility', 'faithful', 'craft']
const CAT = { sketch: 'Sketches', diagram: 'Diagrams', structure: 'Tables and lists', data: 'Charts and plots', ui: 'UI screens', qa: 'Quick questions', followup: 'Follow-up edits', handwriting: 'Your handwriting', collab: 'Pointing, hand-over, interrupting' }
const median = (a) => { const s = a.filter((v) => v !== null && v !== undefined).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null }
const mean = (a) => { const s = a.filter((v) => v !== null && v !== undefined); return s.length ? s.reduce((x, y) => x + y, 0) / s.length : null }
const sec = (ms) => (ms === null ? '–' : (ms / 1000).toFixed(1) + 's')
const f1 = (v) => (v === null ? '–' : v.toFixed(1))

const ids = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')).cases
const rows = ids.map((id) => {
  const run = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))
  const judge = existsSync(join(dir, `${id}.judge.json`)) ? JSON.parse(readFileSync(join(dir, `${id}.judge.json`), 'utf8')) : null
  const c = CASES.find((x) => x.id === id)
  const last = run.turns.at(-1)
  const judged = judge && !judge.error
  return {
    id, cat: run.cat, said: c.turns.map((t) => t.said || '(hands over the marker)').join(' → '),
    status: last.status, firstMs: last.firstMs, ms: last.ms, ops: last.ops.filter((o) => o.op !== 'frame').length,
    input: last.tokens?.input ?? null, cached: last.tokens?.cached ?? null, output: last.tokens?.output ?? null,
    skipped: run.skipped, defects: run.defects, expectFails: run.expectFails,
    judge: judged ? judge : null, score: judged ? mean(DIMS.map((d) => judge[d])) : null,
    pass: last.status === 'OK' && run.expectFails.length === 0 && (!judged || judge.verdict === 'pass'),
  }
})
const agg = (rs) => ({
  n: rs.length, pass: rs.filter((r) => r.pass).length, score: mean(rs.map((r) => r.score)),
  ...Object.fromEntries(DIMS.map((d) => [d, mean(rs.map((r) => r.judge?.[d]))])),
  firstMs: median(rs.map((r) => r.firstMs)), ms: median(rs.map((r) => r.ms)), output: median(rs.map((r) => r.output)), input: median(rs.map((r) => r.input)),
  clean: rs.filter((r) => r.defects.length === 0).length,
})
const cats = [...new Set(rows.map((r) => r.cat))]
const summary = { at: new Date().toISOString(), judgeModel: rows.find((r) => r.judge)?.judge.model ?? null, all: agg(rows), byCategory: Object.fromEntries(cats.map((c) => [c, agg(rows.filter((r) => r.cat === c))])), cases: rows }
writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 1))

const A = summary.all
let md = `# Whiteboard collaborator eval\n\n${A.n} cases, each run live against the real model on a fresh board. A case passes when the turn completed, it did the right kind of thing (checked from its actions and the board), and the vision judge${summary.judgeModel ? ` (${summary.judgeModel})` : ''} would keep the result.\n\n`
md += `| | |\n|---|---|\n| Passed | **${A.pass} of ${A.n}** |\n| Judge score (1 to 5) | **${f1(A.score)}** (form ${f1(A.form)}, layout ${f1(A.layout)}, legibility ${f1(A.legibility)}, faithful ${f1(A.faithful)}, craft ${f1(A.craft)}) |\n| First mark on the board, median | **${sec(A.firstMs)}** |\n| Whole turn, median | **${sec(A.ms)}** |\n| Tokens per turn, median | ${A.input ?? '–'} in, ${A.output ?? '–'} out |\n| Boards with no automatic layout defect | ${A.clean} of ${A.n} |\n\n`
md += `## By kind of request\n\n| Kind | Passed | Judge | First mark | Whole turn | Output tokens |\n|---|---|---|---|---|---|\n`
for (const c of cats) { const g = summary.byCategory[c]; md += `| ${CAT[c] ?? c} | ${g.pass}/${g.n} | ${f1(g.score)} | ${sec(g.firstMs)} | ${sec(g.ms)} | ${g.output ?? '–'} |\n` }
md += `\n## Every case\n\n| Case | Asked | Result | Judge | First | Total | Out | Notes |\n|---|---|---|---|---|---|---|---|\n`
for (const r of rows) {
  const notes = [...r.expectFails, ...r.defects.map((d) => `${d.type}: ${d.detail}`), ...(r.judge?.defects ?? []).map((d) => `judge: ${d}`), ...(r.skipped ? [`${r.skipped} unreadable action(s) skipped`] : [])]
  md += `| ${r.id} | ${r.said.replace(/\|/g, '/')} | ${r.pass ? 'pass' : '**fail**'} | ${r.judge ? DIMS.map((d) => r.judge[d]).join(' ') : '–'} | ${sec(r.firstMs)} | ${sec(r.ms)} | ${r.output ?? '–'} | ${notes.join('; ').replace(/\|/g, '/') || ''} |\n`
}
md += `\nJudge columns are form, layout, legibility, faithful, craft.\n`
writeFileSync(join(dir, 'report.md'), md)

// README assets.
const pick = (arg('gallery')?.split(',') ?? rows.filter((r) => r.pass).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).map((r) => r.id)).filter((id) => existsSync(join(dir, `${id}.png`))).slice(0, 9)
const b64 = (id) => readFileSync(join(dir, `${id}.png`)).toString('base64')
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 400 }, deviceScaleFactor: 2 })
await page.setContent(`<style>body{margin:0;padding:24px;background:#F7F6F2;font:15px/1.3 -apple-system,system-ui,sans-serif;color:#1c2330}
.g{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.c{background:#FAFAF7;border:1px solid #d9d6cc;border-radius:12px;overflow:hidden}
.i{height:262px;overflow:hidden}.i img{width:100%;margin-top:-4.4%;display:block}.q{padding:10px 14px;border-top:1px solid #e4e1d8;font-weight:600}.q span{font-weight:400;color:#6b7280;float:right}</style>
<div class="g">${pick.map((id) => { const r = rows.find((x) => x.id === id); return `<div class="c"><div class="i"><img src="data:image/png;base64,${b64(id)}"></div><div class="q">“${esc(r.said.length > 52 ? r.said.slice(0, 50) + '…' : r.said)}” <span>${sec(r.ms)}</span></div></div>` }).join('')}</div>`)
await page.locator('.g').screenshot({ path: join(dir, 'gallery.png') })
await browser.close()

const W = 760, rowH = 34, left = 250, barW = 300
const svgRows = cats.map((c, i) => { const g = summary.byCategory[c]; const y = 64 + i * rowH; const w = g.score ? (g.score / 5) * barW : 0
  return `<text x="${left - 14}" y="${y + 15}" text-anchor="end">${CAT[c] ?? c}</text><rect x="${left}" y="${y}" width="${barW}" height="20" rx="4" fill="#E6E9F2"/><rect x="${left}" y="${y}" width="${w.toFixed(1)}" height="20" rx="4" fill="#2D4E8F"/><text x="${left + barW + 12}" y="${y + 15}" font-weight="600">${f1(g.score)}</text><text x="${left + barW + 60}" y="${y + 15}" fill="#6b7280">${g.pass}/${g.n} pass · first mark ${sec(g.firstMs)}</text>` }).join('')
writeFileSync(join(dir, 'scores.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${84 + cats.length * rowH}" width="${W}" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="14" fill="#1c2330"><rect width="100%" height="100%" rx="12" fill="#FAFAF7" stroke="#d9d6cc"/><text x="24" y="34" font-size="17" font-weight="700">${A.pass} of ${A.n} cases pass · judge score ${f1(A.score)} / 5 · first mark in ${sec(A.firstMs)}</text>${svgRows}</svg>\n`)
console.log(md.split('## Every case')[0])
console.log(`Wrote report.md, summary.json, gallery.png and scores.svg to ${dir}`)
