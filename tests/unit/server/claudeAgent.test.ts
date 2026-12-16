// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardError, checkProposal } from '../../../shared/contracts.ts'
import {
  ClaudeAgentProvider,
  MAX_TURNS,
  buildChildEnv,
  isLiveConfigured,
  parseStrictJsonObject,
  type QueryFn,
} from '../../../server/providers/claudeAgent.ts'
import { EXAMPLE_PROPOSAL, PROPOSAL_JSON_SCHEMA, SYSTEM_PROMPT } from '../../../server/prompt.ts'
import { makeRequest, textItem } from './png.ts'

type Params = Parameters<QueryFn>[0]
type Msg = Record<string, unknown>

const INIT: Msg = {
  type: 'system',
  subtype: 'init',
  tools: ['StructuredOutput'],
  mcp_servers: [],
  plugins: [{ name: 'cc-plugin-privacy', path: 'builtin' }],
  agents: ['general-purpose', 'Explore'],
  skills: ['simplify'],
  model: 'test-model',
  permissionMode: 'dontAsk',
}
const success = (extra: Msg): Msg => ({ type: 'result', subtype: 'success', is_error: false, result: '', ...extra })
const SECRET = 'RAW-PROVIDER-BODY sk-ant-secret-123 request_id=req_9'

/** A fake `query()` that records its call, drains the prompt and replays scripted messages. */
function fakeQuery(script: Msg[] | ((p: Params) => AsyncIterable<Msg>)) {
  const calls: Params[] = []
  const sent: unknown[] = []
  let closed = 0
  const fn: QueryFn = (params) => {
    calls.push(params)
    const gen = (async function* () {
      if (typeof params.prompt !== 'string') for await (const m of params.prompt) sent.push(m)
      if (typeof script === 'function') yield* script(params)
      else yield* script
    })()
    return Object.assign(gen, { close: () => void closed++ }) as unknown as ReturnType<QueryFn>
  }
  return { fn, calls, sent, closedCount: () => closed }
}

const ENV = { ANTHROPIC_API_KEY: 'test-key', PATH: '/usr/bin', HOME: '/home/someone' }
const request = () => makeRequest([textItem('sum7', '0.75 * 8 + 0.25 * 4 = 7'), textItem('q1', 'Why these weights?', 40)], ['q1'])
const signal = () => new AbortController().signal

afterEach(() => vi.unstubAllEnvs())

describe('ClaudeAgentProvider contract', () => {
  it('locks the runtime down and sends images as image blocks', async () => {
    const q = fakeQuery([INIT, success({ structured_output: EXAMPLE_PROPOSAL })])
    const req = request()
    const out = await new ClaudeAgentProvider({ query: q.fn, env: { ...ENV, BOARD_MODEL: 'some-model' } }).propose(req, signal())
    expect(checkProposal(out, new Set(req.objects.map((o) => o.id)))).toMatchObject({ ok: true })

    expect(q.calls).toHaveLength(1)
    const o = q.calls[0]!.options!
    expect(o.tools).toEqual([])
    expect(o.allowedTools).toEqual([])
    expect(o.settingSources).toEqual([])
    expect(o.mcpServers).toEqual({})
    expect(o.strictMcpConfig).toBe(true)
    expect(o.plugins).toEqual([])
    expect(o.skills).toEqual([])
    expect(o.agents).toEqual({})
    expect(o.hooks).toEqual({})
    expect(o.persistSession).toBe(false)
    expect(o.permissionMode).toBe('dontAsk')
    expect(o.allowDangerouslySkipPermissions).toBeUndefined()
    expect(o.canUseTool).toBeUndefined()
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Read', 'Write', 'WebFetch', 'Task']))
    expect(o.systemPrompt).toBe(SYSTEM_PROMPT)
    expect(o.outputFormat).toEqual({ type: 'json_schema', schema: PROPOSAL_JSON_SCHEMA })
    expect(o.maxTurns).toBe(MAX_TURNS)
    expect(o.maxTurns).toBeLessThanOrEqual(3)
    expect(o.model).toBe('some-model')
    expect(o.abortController).toBeInstanceOf(AbortController)

    // Streaming-input prompt: exactly one user message with text then image blocks.
    expect(typeof q.calls[0]!.prompt).not.toBe('string')
    expect(q.sent).toHaveLength(1)
    const msg = q.sent[0] as { type: string; parent_tool_use_id: null; message: { role: string; content: Array<Record<string, any>> } }
    expect(msg.type).toBe('user')
    expect(msg.message.role).toBe('user')
    expect(msg.message.content.map((b) => b.type)).toEqual(['text', 'image'])
    expect(msg.message.content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: req.crops[0]!.pngBase64 },
    })
    expect(msg.message.content[0]!.text).not.toContain(req.crops[0]!.pngBase64)
    expect(q.closedCount()).toBe(1)
  })

  it('runs in an empty temporary directory and removes it', async () => {
    let seen = ''
    let entries: string[] = ['?']
    const q = fakeQuery((p) => {
      seen = p.options!.cwd!
      entries = readdirSync(seen)
      return (async function* () {
        yield INIT
        yield success({ structured_output: EXAMPLE_PROPOSAL })
      })()
    })
    await new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())
    expect(seen).toMatch(/board-run-/)
    expect(seen).not.toContain(process.cwd())
    expect(entries).toEqual([])
    expect(existsSync(seen)).toBe(false)
  })

  it('omits model when BOARD_MODEL is empty', async () => {
    const q = fakeQuery([INIT, success({ structured_output: EXAMPLE_PROPOSAL })])
    await new ClaudeAgentProvider({ query: q.fn, env: { ...ENV, BOARD_MODEL: ' ' } }).propose(request(), signal())
    expect('model' in q.calls[0]!.options!).toBe(false)
  })

  it('passes only allowlisted environment variables', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'aws-secret')
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'aws-id')
    vi.stubEnv('GITHUB_TOKEN', 'gh-token')
    vi.stubEnv('OPENAI_API_KEY', 'other')
    vi.stubEnv('BOARD_MODEL', '')
    vi.stubEnv('NODE_OPTIONS', '--inspect')
    vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '')
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '')
    vi.stubEnv('BOARD_ALLOW_CLI_LOGIN', '')
    const q = fakeQuery([INIT, success({ structured_output: EXAMPLE_PROPOSAL })])
    await new ClaudeAgentProvider({ query: q.fn }).propose(request(), signal())
    const env = q.calls[0]!.options!.env!
    const allowed = new Set([
      'PATH', 'HOME', 'TMPDIR', 'LANG', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN',
      'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy',
      'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CLAUDE_CONFIG_DIR',
    ])
    expect(Object.keys(env).filter((k) => !allowed.has(k))).toEqual([])
    expect(env.ANTHROPIC_API_KEY).toBe('test-key')
    expect(env.PATH).toBe(process.env.PATH)
    expect(Object.values(env)).not.toContain('aws-secret')
    expect(Object.values(env)).not.toContain('gh-token')
    // User-level configuration is not read unless the CLI login was opted into.
    expect(env.CLAUDE_CONFIG_DIR).toMatch(/board-run-/)
    expect(Object.values(env).every((v) => typeof v === 'string' && v !== '')).toBe(true)
  })

  it('buildChildEnv adds cloud variables only behind their flag', () => {
    const base = { PATH: '/bin', AWS_SECRET_ACCESS_KEY: 's', AWS_REGION: 'us-east-1', CLOUD_ML_REGION: 'x', SECRET_THING: 'no' }
    expect(buildChildEnv(base)).toEqual({ PATH: '/bin' })
    expect(buildChildEnv({ ...base, CLAUDE_CODE_USE_BEDROCK: '1' })).toEqual({
      PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1', AWS_SECRET_ACCESS_KEY: 's', AWS_REGION: 'us-east-1',
    })
    expect(buildChildEnv({ ...base, CLAUDE_CODE_USE_VERTEX: '1' })).toEqual({ PATH: '/bin', CLAUDE_CODE_USE_VERTEX: '1', CLOUD_ML_REGION: 'x' })
    expect(buildChildEnv({ PATH: '/bin', BOARD_ALLOW_CLI_LOGIN: '1' }, '/tmp/c')).toEqual({ PATH: '/bin' })
  })

  it('accepts a bare JSON object and a single fenced one from the text result', async () => {
    const json = JSON.stringify(EXAMPLE_PROPOSAL)
    for (const result of [json, `  ${json}\n`, '```json\n' + json + '\n```', '```\n' + json + '\n```']) {
      const q = fakeQuery([INIT, success({ result })])
      await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())).resolves.toEqual(EXAMPLE_PROPOSAL)
    }
  })

  it('prefers structured_output over text', async () => {
    const q = fakeQuery([INIT, success({ structured_output: EXAMPLE_PROPOSAL, result: 'Done.' })])
    await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())).resolves.toEqual(EXAMPLE_PROPOSAL)
  })

  it.each([
    ['prose', 'Here is my answer about the weights.'],
    ['prose around JSON', `Sure! ${JSON.stringify(EXAMPLE_PROPOSAL)}`],
    ['JSON then prose', `${JSON.stringify(EXAMPLE_PROPOSAL)}\nHope that helps.`],
    ['two objects', `${JSON.stringify(EXAMPLE_PROPOSAL)}${JSON.stringify(EXAMPLE_PROPOSAL)}`],
    ['two fences', '```json\n{"a":1}\n```\n```json\n{"b":2}\n```'],
    ['an array', '[1,2]'],
    ['empty', ''],
  ])('rejects %s with INVALID_PROPOSAL', async (_name, result) => {
    const q = fakeQuery([INIT, success({ result })])
    await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())).rejects.toMatchObject({
      code: 'INVALID_PROPOSAL',
    })
    expect(() => parseStrictJsonObject(result)).toThrow(BoardError)
  })

  it.each([
    ['a Bash tool', { tools: ['StructuredOutput', 'Bash'] }],
    ['a file tool only', { tools: ['Read'] }],
    ['an MCP server', { mcp_servers: [{ name: 'files', status: 'connected' }] }],
    ['an external plugin', { plugins: [{ name: 'x', path: '/home/u/.claude/plugins/x' }] }],
    ['a custom agent', { agents: ['general-purpose', 'my-shell-agent'] }],
  ])('fails closed when init lists %s', async (_name, over) => {
    let reachedModel = false
    const q = fakeQuery((p) =>
      (async function* () {
        yield { ...INIT, ...over }
        reachedModel = !p.options!.abortController!.signal.aborted
        yield success({ structured_output: EXAMPLE_PROPOSAL })
      })(),
    )
    await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    })
    expect(reachedModel).toBe(false)
    expect(q.calls[0]!.options!.abortController!.signal.aborted).toBe(true)
  })

  it('does not trust a result that arrives without init metadata', async () => {
    const q = fakeQuery([success({ structured_output: EXAMPLE_PROPOSAL })])
    await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal())).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    })
  })

  it('abort gives CANCELLED and aborts the SDK controller', async () => {
    let sdkSignal: AbortSignal | undefined
    const q = fakeQuery((p) => {
      sdkSignal = p.options!.abortController!.signal
      return (async function* () {
        yield INIT
        await new Promise<void>((_, reject) => sdkSignal!.addEventListener('abort', () => reject(new Error(SECRET))))
      })()
    })
    const controller = new AbortController()
    const pending = new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), controller.signal)
    setTimeout(() => controller.abort(), 20)
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(sdkSignal?.aborted).toBe(true)
    expect(q.closedCount()).toBe(1)
  })

  it('an already aborted signal never starts a query', async () => {
    const q = fakeQuery([INIT])
    const controller = new AbortController()
    controller.abort()
    await expect(new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(q.calls).toHaveLength(0)
  })

  it('refuses to run without explicit credentials', async () => {
    const q = fakeQuery([INIT])
    await expect(new ClaudeAgentProvider({ query: q.fn, env: { PATH: '/bin', HOME: '/home/x' } }).propose(request(), signal())).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    })
    expect(q.calls).toHaveLength(0)
  })

  it.each<[string, Msg[] | Error, string]>([
    ['401 result', [INIT, success({ is_error: true, api_error_status: 401, result: SECRET })], 'AUTH'],
    ['429 result', [INIT, success({ is_error: true, api_error_status: 429, result: SECRET })], 'RATE_LIMIT'],
    ['500 result', [INIT, success({ is_error: true, api_error_status: 500, result: SECRET })], 'PROVIDER'],
    ['assistant auth error', [INIT, { type: 'assistant', error: 'authentication_failed', message: { content: SECRET } }, { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [SECRET] }], 'AUTH'],
    ['assistant rate limit', [INIT, { type: 'assistant', error: 'rate_limit', message: { content: SECRET } }, success({ is_error: true, result: SECRET })], 'RATE_LIMIT'],
    ['max turns', [INIT, { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [SECRET] }], 'INVALID_PROPOSAL'],
    ['structured retries exhausted', [INIT, { type: 'result', subtype: 'error_max_structured_output_retries', is_error: true, errors: [SECRET] }], 'INVALID_PROPOSAL'],
    ['execution error', [INIT, { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [SECRET] }], 'PROVIDER'],
    ['stream ends without a result', [INIT], 'PROVIDER'],
    ['thrown error', new Error(SECRET), 'PROVIDER'],
    ['thrown auth error', new Error(`401 invalid x-api-key ${SECRET}`), 'AUTH'],
    ['thrown rate limit', new Error(`429 rate_limit_error ${SECRET}`), 'RATE_LIMIT'],
  ])('maps %s to a safe BoardError', async (_name, script, code) => {
    const q = fakeQuery(
      script instanceof Error
        ? () =>
            (async function* (): AsyncGenerator<Msg> {
              yield INIT
              throw script
            })()
        : script,
    )
    const err = await new ClaudeAgentProvider({ query: q.fn, env: ENV }).propose(request(), signal()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(BoardError)
    const e = err as BoardError
    expect(e.code).toBe(code)
    expect(e.message).not.toContain('RAW-PROVIDER-BODY')
    expect(e.message).not.toContain('sk-ant')
    expect(JSON.stringify({ ...e, message: e.message, stack: undefined })).not.toContain('req_9')
    expect((e as { cause?: unknown }).cause).toBeUndefined()
  })
})

describe('isLiveConfigured', () => {
  it('needs explicit credentials', () => {
    expect(isLiveConfigured({})).toBe(false)
    expect(isLiveConfigured({ HOME: '/home/x', PATH: '/bin' })).toBe(false)
    expect(isLiveConfigured({ ANTHROPIC_API_KEY: '  ' })).toBe(false)
    expect(isLiveConfigured({ CLAUDE_CODE_USE_BEDROCK: '0' })).toBe(false)
    expect(isLiveConfigured({ ANTHROPIC_API_KEY: 'k' })).toBe(true)
    expect(isLiveConfigured({ ANTHROPIC_AUTH_TOKEN: 't' })).toBe(true)
    expect(isLiveConfigured({ CLAUDE_CODE_USE_BEDROCK: '1' })).toBe(true)
    expect(isLiveConfigured({ CLAUDE_CODE_USE_VERTEX: 'true' })).toBe(true)
  })

  it('counts a CLI login only when opted in', () => {
    expect(isLiveConfigured({ BOARD_ALLOW_CLI_LOGIN: '0' })).toBe(false)
    expect(isLiveConfigured({ BOARD_ALLOW_CLI_LOGIN: '1' })).toBe(true)
  })
})
