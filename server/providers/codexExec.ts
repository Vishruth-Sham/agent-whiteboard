/**
 * Live provider: the Codex CLI run headless (`codex exec`). One fresh, ephemeral run per
 * invocation in an empty throwaway directory with a read-only sandbox, user config and
 * rules ignored, and the reply constrained by `--output-schema`. Authentication is the
 * CLI's own login (ChatGPT sign-in or OPENAI_API_KEY), read from CODEX_HOME.
 *
 * Unlike the Claude adapter, the Codex CLI cannot be started with zero tools: its shell
 * tool exists but runs inside a read-only sandbox rooted in an empty directory, and the
 * prompt tells the model it has no tools. The reply is still only ever a Proposal.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BoardError, type AskRequest, type BoardProvider, type Proposal, type Trace } from '../../shared/contracts.ts'
import { PROPOSAL_JSON_SCHEMA, SYSTEM_PROMPT, buildUserContent } from '../prompt.ts'
import { parseStrictJsonObject, type Env } from './claudeAgent.ts'

/** Result of one CLI run. stdout and stderr stay inside this module. */
export type RunResult = { code: number | null; stdout: string; stderr: string }

/** Runs `codex` with the given args, stdin and env. Injectable for contract tests. */
export type RunFn = (
  args: string[],
  opts: { bin: string; stdin: string; env: Record<string, string>; cwd: string; signal: AbortSignal; onLine?: (line: string) => void },
) => Promise<RunResult>

/** Turn one `codex exec --json` event line into a dev-panel trace entry. */
export function traceCodexEvent(line: string, trace: Trace): void {
  let ev: { type?: string; item?: Record<string, unknown>; message?: string; error?: { message?: string } }
  try {
    ev = JSON.parse(line)
  } catch {
    return
  }
  const item = ev.item
  if (ev.type === 'item.completed' && item) {
    const text = typeof item.text === 'string' ? item.text : ''
    if (item.type === 'reasoning' && text) trace('thinking', text)
    else if (item.type === 'agent_message' && text) trace('answer', text)
    else if (item.type === 'command_execution') trace('tool', `Ran: ${String(item.command ?? '')}\n${String(item.aggregated_output ?? '').slice(0, 2000)}`)
    else if (item.type === 'error') trace('error', String(item.message ?? text))
    else if (item.type) trace('tool', `${String(item.type)}: ${JSON.stringify(item).slice(0, 1000)}`)
  } else if (ev.type === 'turn.completed') {
    trace('info', `Tokens: ${JSON.stringify((ev as { usage?: unknown }).usage ?? {})}`)
  } else if (ev.type === 'error' || ev.type === 'turn.failed') {
    trace('error', ev.message ?? ev.error?.message ?? line)
  }
}

/** Variables the subprocess may inherit. */
const ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'CODEX_HOME',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
] as const

export function buildCodexEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of ENV_KEYS) {
    const v = env[k]
    if (typeof v === 'string' && v !== '') out[k] = v
  }
  return out
}

/**
 * OpenAI structured outputs require every object to list all its properties as required
 * and to forbid extra ones. Optional fields become nullable-required; the null is
 * stripped again before validation, so the board sees the original shape.
 */
export function strictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictSchema)
  if (typeof schema !== 'object' || schema === null) return schema
  const s: Record<string, unknown> = {}
  // Structured outputs accept anyOf but not oneOf; the variants here are disjoint anyway.
  for (const [k, v] of Object.entries(schema)) s[k === 'oneOf' ? 'anyOf' : k] = strictSchema(v)
  if (s.type === 'object' && s.properties && typeof s.properties === 'object') {
    const props = s.properties as Record<string, unknown>
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : [])
    for (const key of Object.keys(props)) {
      if (!required.has(key)) props[key] = { anyOf: [props[key], { type: 'null' }] }
    }
    s.required = Object.keys(props)
    s.additionalProperties = false
  }
  return s
}

/** Remove the nulls that strictSchema allowed for optional fields. */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls)
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) if (v !== null) out[k] = dropNulls(v)
  return out
}

/** Board answers are short: medium keeps them quick. Override with BOARD_REASONING_EFFORT. */
export const DEFAULT_REASONING_EFFORT = 'medium'

/** The CLI bundled with the ChatGPT desktop app, which is newer than most standalone installs. */
export const APP_CODEX_BIN = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'

/** CODEX_BIN, else the ChatGPT app's bundled CLI when present, else `codex` on PATH. */
export function codexBin(env: Env, exists: (p: string) => boolean = existsSync): string {
  const set = env.CODEX_BIN?.trim()
  if (set) return set
  return exists(APP_CODEX_BIN) ? APP_CODEX_BIN : 'codex'
}

/**
 * The run ignores the user's Codex config (no MCP servers, plugins or hooks), so the model
 * and reasoning effort chosen there are read from its top-level keys and passed explicitly.
 * BOARD_MODEL / BOARD_REASONING_EFFORT override them.
 */
export function readCodexChoice(toml: string): { model?: string; effort?: string } {
  const top = toml.split(/^\s*\[/m)[0] ?? ''
  const get = (key: string) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm').exec(top)?.[1]
  return { model: get('model'), effort: get('model_reasoning_effort') }
}

function userCodexChoice(env: Env): { model?: string; effort?: string } {
  try {
    const home = env.CODEX_HOME?.trim() || join(env.HOME?.trim() || homedir(), '.codex')
    return readCodexChoice(readFileSync(join(home, 'config.toml'), 'utf8'))
  } catch {
    return {}
  }
}

type ErrorHint = 'AUTH' | 'RATE_LIMIT' | null

/** Classify CLI output by its text without ever passing the text on. */
export function hintFromOutput(text: string): ErrorHint {
  if (/\b(401|403)\b|unauthori[sz]ed|not logged in|codex login|api key|authenticat/i.test(text)) return 'AUTH'
  if (/\b429\b|rate.?limit|usage limit|quota|too many requests/i.test(text)) return 'RATE_LIMIT'
  return null
}

const defaultRun: RunFn = (args, { bin, stdin, env, cwd, signal, onLine }) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], signal })
    let stdout = ''
    let stderr = ''
    let pending = ''
    child.stdout.on('data', (d: Buffer) => {
      const chunk = d.toString()
      stdout += chunk
      if (!onLine) return
      pending += chunk
      let nl: number
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).trim()
        pending = pending.slice(nl + 1)
        if (line) onLine(line)
      }
    })
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(stdin)
  })

export type CodexExecOptions = { run?: RunFn; env?: Env }

export class CodexExecProvider implements BoardProvider {
  readonly label = 'Codex'
  readonly name = 'Codex CLI (headless)'
  private readonly run: RunFn
  private readonly env: Env

  constructor(opts: CodexExecOptions = {}) {
    this.run = opts.run ?? defaultRun
    this.env = opts.env ?? process.env
  }

  async propose(input: AskRequest, signal: AbortSignal, trace?: Trace): Promise<Proposal> {
    if (signal.aborted) throw new BoardError('CANCELLED')
    const root = await mkdtemp(join(tmpdir(), 'board-codex-'))
    const cwd = join(root, 'cwd')
    try {
      await mkdir(cwd)
      const schemaPath = join(root, 'schema.json')
      const outPath = join(root, 'last.txt')
      await writeFile(schemaPath, JSON.stringify(strictSchema(PROPOSAL_JSON_SCHEMA)))

      const content = buildUserContent(input)
      const text = content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n\n')
      const images: string[] = []
      let n = 0
      for (const b of content) {
        if (b.type !== 'image') continue
        const p = join(root, `crop-${++n}.png`)
        await writeFile(p, Buffer.from(b.source.data, 'base64'))
        images.push(p)
      }

      const chosen = userCodexChoice(this.env)
      const model = this.env.BOARD_MODEL?.trim() || chosen.model
      const effort = this.env.BOARD_REASONING_EFFORT?.trim() || DEFAULT_REASONING_EFFORT
      const args = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        '--sandbox',
        'read-only',
        '--color',
        'never',
        '--json',
        '-c',
        'model_reasoning_summary="detailed"',
        '-C',
        cwd,
        '--output-schema',
        schemaPath,
        '-o',
        outPath,
        ...(model ? ['-m', model] : []),
        ...(effort && /^[a-z]+$/.test(effort) ? ['-c', `model_reasoning_effort="${effort}"`] : []),
        ...images.flatMap((p) => ['-i', p]),
        '-',
      ]
      const stdin = `${SYSTEM_PROMPT}\n\nYou have no tools here: do not run commands or read files. Answer from this message and the attached images only.\n\n${text}`

      trace?.('info', `Running ${codexBin(this.env)} with model ${model ?? '(CLI default)'}${effort ? `, reasoning ${effort}` : ''}.`)
      let res: RunResult
      try {
        res = await this.run(args, {
          bin: codexBin(this.env),
          stdin,
          env: buildCodexEnv(this.env),
          cwd,
          signal,
          ...(trace ? { onLine: (line: string) => traceCodexEvent(line, trace) } : {}),
        })
      } catch (err) {
        if (signal.aborted) throw new BoardError('CANCELLED')
        trace?.('error', `Could not start Codex: ${err instanceof Error ? err.message : String(err)}`)
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') throw new BoardError('NOT_CONFIGURED')
        throw new BoardError('PROVIDER', true)
      }
      if (signal.aborted) throw new BoardError('CANCELLED')
      if (res.code !== 0) {
        trace?.('error', `Codex exited with code ${res.code}.\n${res.stderr.split('\n').filter((l) => l.trim()).slice(-15).join('\n')}`)
        const hint = hintFromOutput(`${res.stderr}\n${res.stdout}`)
        if (hint === 'AUTH') throw new BoardError('AUTH', false)
        if (hint === 'RATE_LIMIT') throw new BoardError('RATE_LIMIT', true)
        throw new BoardError('PROVIDER', true)
      }
      const last = await readFile(outPath, 'utf8').catch(() => '')
      if (!last.trim()) {
        trace?.('error', 'Codex finished without a final answer.')
        throw new BoardError('INVALID_PROPOSAL', true)
      }
      try {
        return dropNulls(parseStrictJsonObject(last)) as Proposal
      } catch (err) {
        trace?.('error', `Codex's answer is not one JSON object:\n${last.slice(0, 4000)}`)
        throw err
      }
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => {})
    }
  }
}
