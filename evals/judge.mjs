#!/usr/bin/env node
/**
 * Vision judge. A different, stronger model than the one that drew looks at each screenshot and
 * scores it against a fixed rubric. It runs through the Codex CLI with a clean profile (no
 * skills, plugins or memory), so the only thing it sees is the rubric, the request and the image.
 *
 *   node evals/judge.mjs <results dir> [--model gpt-6.3-astra] [--only id,id] [--jobs 4]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CASES } from './cases.mjs'

const dir = resolve(process.argv[2] ?? '')
if (!existsSync(join(dir, 'run.json'))) { console.error('usage: node evals/judge.mjs <results dir>'); process.exit(2) }
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? dflt : process.argv[i + 1] }
const model = arg('model', 'gpt-6.3-astra')
const jobs = Number(arg('jobs', '4'))
const only = arg('only')?.split(',')
const bin = process.env.CODEX_BIN ?? (existsSync('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex') ? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' : 'codex')

// A profile with nothing in it but the login, linked so a token refresh lands in the real file.
const home = join(tmpdir(), 'wb-eval-codex-home')
mkdirSync(home, { recursive: true })
if (!existsSync(join(home, 'auth.json'))) symlinkSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'))
const work = join(tmpdir(), 'wb-eval-judge')
mkdirSync(work, { recursive: true })

export const DIMENSIONS = ['form', 'layout', 'legibility', 'faithful', 'craft']
const score = { type: 'integer', minimum: 1, maximum: 5 }
const schema = {
  type: 'object', additionalProperties: false, required: [...DIMENSIONS, 'defects', 'verdict', 'note'],
  properties: { form: score, layout: score, legibility: score, faithful: score, craft: score, defects: { type: 'array', items: { type: 'string' }, maxItems: 6 }, verdict: { type: 'string', enum: ['pass', 'fail'] }, note: { type: 'string' } },
}
writeFileSync(join(work, 'schema.json'), JSON.stringify(schema))

const RUBRIC = `You are grading a shared whiteboard. A person asked a collaborator for something and the collaborator drew or wrote on the board. The attached image is the board afterwards (the app's toolbar and buttons around the edge are not part of the work; ignore them). Marks in near-black are the person's own; coloured marks are the collaborator's.

Judge it as you would judge a capable human colleague standing at the same whiteboard with a marker. Be strict: 5 means you would not change anything, 3 means usable but you would fix things, 1 means you would wipe it and start over.

Score each from 1 to 5:
- form: did they pick the right kind of thing for the request (a sketch for an object, boxes and arrows for a process, a table for a comparison, a wireframe for a screen, one line or a spoken reply for a quick question)?
- layout: alignment, even spacing, consistent sizes, nothing overlapping or colliding, nothing crammed or stranded, reads in a sensible order.
- legibility: every word readable, text not crossed by lines or spilling out of boxes, sensible text sizes.
- faithful: does it do what was asked, completely and correctly? Wrong facts, missing parts and unrequested extras all count against it.
- craft: does it look like a person who can draw made it? Shapes are what they should be (straight things straight, round things round, parts connected and in proportion), and a stranger could tell what it is.

Then list up to six concrete defects you can see (empty if none), a verdict of "pass" if the person would keep it as is or with trivial touch-ups and "fail" if they would redo it, and a one-sentence note.

Do not run any commands or read any files. Reply with the JSON only.`

function ask(c, run) {
  const turns = run.turns.map((t, i) => `Turn ${i + 1}${c.turns[i]?.draw ? ' (the person first drew something by hand in near-black)' : ''}${c.turns[i]?.point ? ' (the person was pointing at an empty spot towards the bottom right)' : ''}: ${t.said ? JSON.stringify(t.said) : '(said nothing: handed over the marker, meaning "your turn, do the obvious next thing")'}${t.status === 'CANCELLED' ? ' [the person interrupted this before it finished, so unfinished work from this turn is expected]' : ''}`).join('\n')
  const spoken = run.turns.flatMap((t) => t.ops.filter((o) => o.op === 'say').map((o) => o.text))
  const multi = run.turns.length > 1 && existsSync(join(dir, `${c.id}.turn1.png`))
  const prompt = `${RUBRIC}\n\nTHE REQUEST\n${turns}\n${spoken.length ? `\nThe collaborator also said aloud: ${spoken.map((s) => JSON.stringify(s)).join(' ')}\n` : ''}${multi ? '\nTwo images are attached: the board after turn 1, then the final board. Grade the final board, and whether the last turn changed the first correctly.\n' : ''}`
  const outFile = join(work, `${c.id}.json`)
  const images = multi ? [join(dir, `${c.id}.turn1.png`), join(dir, `${c.id}.png`)] : [join(dir, `${c.id}.png`)]
  return new Promise((done) => {
    const p = spawn(bin, ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-m', model, '-c', 'model_reasoning_effort=medium', '--output-schema', join(work, 'schema.json'), '-o', outFile, ...images.flatMap((i) => ['-i', i]), '--', prompt], { cwd: work, env: { ...process.env, CODEX_HOME: home }, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err = (err + d).slice(-2000) })
    const timer = setTimeout(() => p.kill(), 240_000)
    p.on('close', () => {
      clearTimeout(timer)
      try { done(JSON.parse(readFileSync(outFile, 'utf8'))) } catch { done({ error: err.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300) || 'no answer' }) }
    })
  })
}

const todo = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')).cases.filter((id) => !only || only.includes(id))
let next = 0
await Promise.all(Array.from({ length: jobs }, async () => {
  for (;;) {
    const id = todo[next++]
    if (!id) return
    const c = CASES.find((x) => x.id === id)
    const run = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))
    let j = await ask(c, run)
    if (j.error) j = await ask(c, run)
    writeFileSync(join(dir, `${id}.judge.json`), JSON.stringify({ model, ...j }))
    console.log(`${id.padEnd(18)} ${j.error ? 'ERROR ' + j.error : `${DIMENSIONS.map((d) => `${d} ${j[d]}`).join('  ')}  ${j.verdict}${j.defects.length ? '\n    - ' + j.defects.join('\n    - ') : ''}`}`)
  }
}))
