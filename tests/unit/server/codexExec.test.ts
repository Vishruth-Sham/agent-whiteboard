// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BoardError, checkProposal } from '../../../shared/contracts.ts'
import {
  CodexExecProvider,
  buildCodexEnv,
  dropNulls,
  APP_CODEX_BIN,
  codexBin,
  hintFromOutput,
  readCodexChoice,
  traceCodexEvent,
  strictSchema,
  type RunFn,
} from '../../../server/providers/codexExec.ts'
import { EXAMPLE_PROPOSAL, SYSTEM_PROMPT } from '../../../server/prompt.ts'
import { makeRequest, textItem } from './png.ts'

const req = () => makeRequest([textItem('q1', 'What is 2 + 2?')], ['q1'])
type Call = { args: string[]; stdin: string; env: Record<string, string>; cwd: string }

/** Fake CLI: records the call, writes `reply` to the -o file, exits with `code`. */
function fakeRun(reply: string | null, code = 0, stderr = '') {
  const calls: Call[] = []
  const seen: { schema?: unknown; images: boolean[] } = { images: [] }
  const run: RunFn = async (args, { stdin, env, cwd }) => {
    calls.push({ args, stdin, env, cwd })
    seen.schema = JSON.parse(readFileSync(args[args.indexOf('--output-schema') + 1]!, 'utf8'))
    args.forEach((a, i) => a === '-i' && seen.images.push(existsSync(args[i + 1]!)))
    if (reply !== null) writeFileSync(args[args.indexOf('-o') + 1]!, reply)
    return { code, stdout: '', stderr }
  }
  return { run, calls, seen }
}

describe('CodexExecProvider', () => {
  it('runs codex exec headless and locked down, and returns the Proposal', async () => {
    const f = fakeRun(JSON.stringify(EXAMPLE_PROPOSAL))
    const p = new CodexExecProvider({ run: f.run, env: { PATH: '/bin', SECRET_THING: 'x', BOARD_MODEL: 'gpt-x', CODEX_HOME: '/nonexistent' } })
    const out = await p.propose(req(), new AbortController().signal)
    expect(out).toEqual(EXAMPLE_PROPOSAL)
    const { args, stdin, env, cwd } = f.calls[0]!
    expect(args[0]).toBe('exec')
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check']) expect(args).toContain(flag)
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only')
    expect(args[args.indexOf('-C') + 1]).toBe(cwd)
    expect(args[args.indexOf('-m') + 1]).toBe('gpt-x')
    expect(args.at(-1)).toBe('-')
    expect(f.seen.images).toEqual([true])
    expect(stdin.startsWith(SYSTEM_PROMPT)).toBe(true)
    expect(stdin).not.toContain('base64')
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/nonexistent' })
    expect(existsSync(cwd)).toBe(false) // temp dir removed
  })

  it('sends a strict schema and strips the nulls it allows', async () => {
    const withNull = { ...EXAMPLE_PROPOSAL, extraOptional: null }
    const f = fakeRun(JSON.stringify(withNull))
    const out = await new CodexExecProvider({ run: f.run, env: {} }).propose(req(), new AbortController().signal)
    expect(out).not.toHaveProperty('extraOptional')
    const s = f.seen.schema as Record<string, unknown>
    expect(s.additionalProperties).toBe(false)
    expect(s.required).toEqual(Object.keys(s.properties as object))
  })

  it('maps failures to board errors without leaking CLI text', async () => {
    const sig = new AbortController().signal
    const cases: [ReturnType<typeof fakeRun>, string][] = [
      [fakeRun(null, 1, 'Error: 401 Unauthorized, run codex login'), 'AUTH'],
      [fakeRun(null, 1, "You've hit your usage limit"), 'RATE_LIMIT'],
      [fakeRun(null, 1, 'boom sk-secret'), 'PROVIDER'],
      [fakeRun('', 0), 'INVALID_PROPOSAL'],
      [fakeRun('Sure! here it is', 0), 'INVALID_PROPOSAL'],
    ]
    for (const [f, code] of cases) {
      const err = await new CodexExecProvider({ run: f.run, env: {} }).propose(req(), sig).catch((e) => e)
      expect(err).toBeInstanceOf(BoardError)
      expect(err.code).toBe(code)
      expect(String(err.message)).not.toContain('sk-secret')
    }
  })

  it('reports a missing CLI as not configured and honours cancellation', async () => {
    const missing: RunFn = async () => {
      throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' })
    }
    const e1 = await new CodexExecProvider({ run: missing, env: {} }).propose(req(), new AbortController().signal).catch((e) => e)
    expect(e1.code).toBe('NOT_CONFIGURED')
    const ac = new AbortController()
    ac.abort()
    const e2 = await new CodexExecProvider({ run: fakeRun('{}').run, env: {} }).propose(req(), ac.signal).catch((e) => e)
    expect(e2.code).toBe('CANCELLED')
  })

  it('helpers', () => {
    expect(buildCodexEnv({ OPENAI_API_KEY: 'k', CODEX_HOME: '/c', OTHER: 'x' })).toEqual({ OPENAI_API_KEY: 'k', CODEX_HOME: '/c' })
    expect(dropNulls({ a: null, b: [{ c: null, d: 1 }] })).toEqual({ b: [{ d: 1 }] })
    expect(hintFromOutput('nothing relevant')).toBeNull()
    expect(readCodexChoice('model = "m1"\nmodel_reasoning_effort = "high"\n[profiles.x]\nmodel = "m2"\n')).toEqual({ model: 'm1', effort: 'high' })
    expect(readCodexChoice('[a]\nmodel = "m2"')).toEqual({ model: undefined, effort: undefined })
    expect(codexBin({ CODEX_BIN: '/x/codex' })).toBe('/x/codex')
    expect(codexBin({}, () => true)).toBe(APP_CODEX_BIN)
    expect(codexBin({}, () => false)).toBe('codex')
    expect(strictSchema({ type: 'object', properties: { a: { type: 'string' } } })).toEqual({
      type: 'object',
      properties: { a: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      required: ['a'],
      additionalProperties: false,
    })
    expect(checkProposal(EXAMPLE_PROPOSAL, new Set(['sum7'])).ok).toBe(true)
  })

  it('turns codex --json events into dev traces and passes --json', async () => {
    const got: [string, string][] = []
    const t = (k: string, x: string) => got.push([k, x])
    traceCodexEvent('{"type":"item.completed","item":{"type":"reasoning","text":"thinking hard"}}', t as never)
    traceCodexEvent('{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}', t as never)
    traceCodexEvent('{"type":"item.completed","item":{"type":"command_execution","command":"ls","aggregated_output":"x"}}', t as never)
    traceCodexEvent('{"type":"turn.failed","error":{"message":"boom"}}', t as never)
    traceCodexEvent('not json', t as never)
    expect(got.map((g) => g[0])).toEqual(['thinking', 'answer', 'tool', 'error'])
    expect(got[0]![1]).toBe('thinking hard')

    const f = fakeRun(JSON.stringify(EXAMPLE_PROPOSAL))
    const lines: string[] = []
    const run: RunFn = async (args, o) => {
      o.onLine?.('{"type":"item.completed","item":{"type":"reasoning","text":"r"}}')
      return f.run(args, o)
    }
    await new CodexExecProvider({ run, env: { CODEX_HOME: '/nonexistent' } }).propose(req(), new AbortController().signal, (k, x) => lines.push(`${k}:${x}`))
    expect(f.calls[0]!.args).toContain('--json')
    expect(lines).toContain('thinking:r')
  })
})
