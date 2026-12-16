/**
 * Opt-in live probe (brief §14.2). Run with `npm run probe:live`.
 * It proves that the configured provider reads pixels, that cancellation and malformed
 * output are handled, and that the model has no tools.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { BoardError, checkProposal, type AskRequest, type Proposal, type SceneItem } from '../shared/contracts.ts'
import { readPngSize } from '../server/index.ts'
import {
  ClaudeAgentProvider,
  initViolation,
  isLiveConfigured,
  type InitInfo,
  type QueryFn,
} from '../server/providers/claudeAgent.ts'
import { PROMPT_VERSION } from '../server/prompt.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDir = path.join(root, 'tests', 'fixtures', 'probe')
const CASE_TIMEOUT_MS = 75_000

type Row = { name: string; pass: boolean; ms: number; note: string }
const rows: Row[] = []
let lastInit: InitInfo | null = null

/** Small valid PNG, plain white. The API needs a real image even for a text-only scene. */
function blankPng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0xff)])
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function item(id: string, kind: SceneItem['kind'], bounds: SceneItem['bounds'], rev: number, source?: string): SceneItem {
  return {
    id,
    kind,
    bounds,
    ...(source !== undefined ? { source, format: 'plain' as const } : {}),
    createdBy: 'human',
    lastEditedBy: 'human',
    contentBy: 'human',
    geometryBy: 'human',
    lastActionKind: 'create',
    modifiedRev: rev,
  }
}

const WORLD = { x: 0, y: 0, w: 800, h: 400 }

/**
 * Identical scene data for both images. The loop's bounds are the whole crop, so the
 * text payload cannot reveal which label is circled. Only the pixels can.
 */
function pairedRequest(runId: string, png: Buffer, size: { width: number; height: number }): AskRequest {
  return {
    protocol: 1,
    runId,
    boardId: 'probe',
    capturedRev: 4,
    focus: { mode: 'recent', primaryIds: ['q1', 'loop1'], recentIds: ['loop1', 'q1'], focusBounds: WORLD },
    objects: [
      item('labelA', 'text', { x: 140, y: 180, w: 90, h: 28 }, 1, 'softmax'),
      item('labelB', 'text', { x: 560, y: 180, w: 90, h: 28 }, 2, 'softmax'),
      item('loop1', 'ink', WORLD, 3),
      item('q1', 'text', { x: 360, y: 300, w: 50, h: 28 }, 4, 'why?'),
    ],
    crops: [{ worldBounds: WORLD, width: size.width, height: size.height, pngBase64: png.toString('base64') }],
    omittedSupportCount: 0,
  }
}

function textOnlyRequest(runId: string): AskRequest {
  const png = blankPng(64, 32)
  const bounds = { x: -200, y: -80, w: 320, h: 28 }
  return {
    protocol: 1,
    runId,
    boardId: 'probe',
    capturedRev: 1,
    focus: { mode: 'text', primaryIds: ['q1'], recentIds: ['q1'], focusBounds: bounds },
    objects: [item('q1', 'text', bounds, 1, 'Why softmax for attention weights? I know dot products.')],
    crops: [{ worldBounds: { x: -220, y: -96, w: 360, h: 180 }, width: 64, height: 32, pngBase64: png.toString('base64') }],
    omittedSupportCount: 0,
  }
}

const idsOf = (req: AskRequest) => new Set(req.objects.map((o) => o.id))

/** Which of the two labels the proposal points at: its anchor, else its link targets. */
function pickedLabel(p: Proposal): string {
  if (p.anchorId === 'labelA' || p.anchorId === 'labelB') return p.anchorId
  const linked = new Set<string>()
  for (const l of p.links) {
    for (const ref of [l.from, l.to]) if (ref === 'item:labelA' || ref === 'item:labelB') linked.add(ref.slice(5))
  }
  return linked.size === 1 ? [...linked][0]! : linked.size === 0 ? `neither (anchor ${p.anchorId})` : 'both'
}

function codeOf(err: unknown): string {
  return err instanceof BoardError ? err.code : 'UNEXPECTED_ERROR'
}

async function runCase(name: string, fn: (signal: AbortSignal) => Promise<{ pass: boolean; note: string }>): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CASE_TIMEOUT_MS)
  const started = Date.now()
  let result: { pass: boolean; note: string }
  try {
    result = await fn(controller.signal)
  } catch (err) {
    // Codes only. Raw provider text is never printed.
    result = { pass: false, note: `failed with ${codeOf(err)}` }
  } finally {
    clearTimeout(timer)
  }
  rows.push({ name, ms: Date.now() - started, ...result })
  console.log(`  ${result.pass ? 'PASS' : 'FAIL'}  ${name}  (${Date.now() - started} ms)  ${result.note}`)
}

async function main(): Promise<number> {
  console.log('Live provider probe')
  console.log('-------------------')
  console.log('NOTICE: this calls the configured provider with small test images and may incur cost.')
  console.log('It makes about four short model calls. Nothing from your boards is sent.\n')

  if (!isLiveConfigured(process.env)) {
    console.error('Not configured. No call was made.')
    console.error('Set provider credentials in the environment of this command, for example:')
    console.error('  ANTHROPIC_API_KEY=...  npm run probe:live')
    console.error('Bedrock and Vertex work through CLAUDE_CODE_USE_BEDROCK=1 or CLAUDE_CODE_USE_VERTEX=1 and their usual variables.')
    console.error('A local Claude Code login is used only if you opt in with BOARD_ALLOW_CLI_LOGIN=1.')
    console.error('Optional: BOARD_MODEL=<model id>.')
    return 2
  }
  console.log(`prompt version ${PROMPT_VERSION}, model override ${process.env.BOARD_MODEL?.trim() || '(runtime default)'}, node ${process.version}\n`)

  const provider = new ClaudeAgentProvider({ onInit: (info) => (lastInit = info) })

  // (a) Paired image test.
  for (const [file, expected] of [
    ['circle-left.png', 'labelA'],
    ['circle-right.png', 'labelB'],
  ] as const) {
    const name = `a. loop in ${file} selects ${expected}`
    const full = path.join(fixtureDir, file)
    if (!existsSync(full)) {
      rows.push({ name, pass: false, ms: 0, note: 'fixture image missing' })
      console.log(`  FAIL  ${name}  tests/fixtures/probe/${file} is missing. Generate it with: npm run probe:crop`)
      continue
    }
    await runCase(name, async (signal) => {
      const png = readFileSync(full)
      const size = readPngSize(png)
      if (!size || size.width > 1600 || size.height > 1600) return { pass: false, note: 'fixture is not a PNG of at most 1600 px' }
      const req = pairedRequest(`probe-${expected}`, png, size)
      const check = checkProposal(await provider.propose(req, signal), idsOf(req))
      if (!check.ok) return { pass: false, note: `proposal rejected (${check.reason})` }
      const picked = pickedLabel(check.proposal)
      return { pass: picked === expected, note: `picked ${picked}, ${check.proposal.blocks.length} blocks` }
    })
  }

  // (b) Text-only scene. The request still carries a small valid PNG: the contract requires a crop.
  await runCase('b. text-only scene (with a blank 64x32 PNG)', async (signal) => {
    const req = textOnlyRequest('probe-text')
    const check = checkProposal(await provider.propose(req, signal), idsOf(req))
    if (!check.ok) return { pass: false, note: `proposal rejected (${check.reason})` }
    return { pass: check.proposal.anchorId === 'q1', note: `anchor ${check.proposal.anchorId}, ${check.proposal.blocks.length} blocks` }
  })

  // (c) Cancellation.
  await runCase('c. abort after 300 ms gives CANCELLED', async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 300)
    try {
      await provider.propose(textOnlyRequest('probe-cancel'), controller.signal)
      return { pass: false, note: 'a result arrived after the abort' }
    } catch (err) {
      return { pass: codeOf(err) === 'CANCELLED', note: `rejected with ${codeOf(err)}, no result` }
    } finally {
      clearTimeout(timer)
    }
  })

  // (d) Malformed response. Uses an injected fake runtime: no network call.
  await runCase('d. prose instead of JSON gives INVALID_PROPOSAL (offline)', async (signal) => {
    const fakeQuery: QueryFn = () =>
      (async function* () {
        yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], plugins: [], agents: [], skills: [], model: 'fake', permissionMode: 'dontAsk' }
        yield { type: 'result', subtype: 'success', is_error: false, result: 'Sure! Here is the answer: {"protocol":1}' }
      })() as unknown as ReturnType<QueryFn>
    const fake = new ClaudeAgentProvider({ query: fakeQuery, env: { ANTHROPIC_API_KEY: 'offline-placeholder' } })
    try {
      await fake.propose(textOnlyRequest('probe-malformed'), signal)
      return { pass: false, note: 'prose was accepted' }
    } catch (err) {
      return { pass: codeOf(err) === 'INVALID_PROPOSAL', note: `rejected with ${codeOf(err)}` }
    }
  })

  // (e) Init metadata from the last live run.
  const init = lastInit as InitInfo | null
  if (!init) {
    rows.push({ name: 'e. runtime reports no general tools', pass: false, ms: 0, note: 'no init metadata received' })
  } else {
    const violation = initViolation(init)
    console.log('\nRuntime init metadata')
    console.log(`  model            ${init.model}`)
    console.log(`  permission mode  ${init.permissionMode}`)
    console.log(`  tools            ${init.tools.length ? init.tools.join(', ') : '(none)'}   <- only the structured-output channel is allowed`)
    console.log(`  MCP servers      ${init.mcpServers.length ? init.mcpServers.join(', ') : '(none)'}`)
    console.log(`  external plugins ${init.externalPlugins.length ? init.externalPlugins.join(', ') : '(none)'}`)
    console.log(`  built-in plugins ${init.builtinPlugins.length ? init.builtinPlugins.join(', ') : '(none)'}`)
    console.log(`  agents           ${init.agents.length ? init.agents.join(', ') : '(none)'}   <- built-in definitions, unreachable without an Agent tool`)
    console.log(`  skills           ${init.skills.length} listed, unreachable without a Skill tool`)
    rows.push({
      name: 'e. runtime reports no shell, file, network or agent tools',
      pass: violation === null,
      ms: 0,
      note: violation === null ? `tools: ${init.tools.join(', ') || 'none'}` : `violation: ${violation}`,
    })
  }

  console.log('\nResult')
  const width = Math.max(...rows.map((r) => r.name.length))
  for (const r of rows) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}  ${String(r.ms).padStart(6)} ms  ${r.note}`)
  const failed = rows.filter((r) => !r.pass).length
  console.log(failed === 0 ? '\nAll probe cases passed.' : `\n${failed} of ${rows.length} probe cases failed.`)
  return failed === 0 ? 0 : 1
}

main().then(
  (code) => process.exit(code),
  () => {
    console.error('Probe stopped on an unexpected error.')
    process.exit(1)
  },
)
