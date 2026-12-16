/**
 * Live provider: Claude Agent SDK for TypeScript, used as a tool-less inference call
 * (brief §14.2). One fresh, short-lived query per invocation. The model can read the
 * scene and the PNG crops and can return one Proposal. It has no shell, file, network,
 * MCP, plugin, skill or sub-agent capability, and the adapter refuses to continue if the
 * runtime reports otherwise.
 */
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query as sdkQuery, type Options, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { BoardError, type AskRequest, type BoardProvider, type Proposal } from '../../shared/contracts.ts'
import { PROPOSAL_JSON_SCHEMA, SYSTEM_PROMPT, buildUserContent } from '../prompt.ts'

/** The slice of the SDK's `query()` this adapter uses. Injectable for contract tests. */
export type QueryFn = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>
  options?: Options
}) => AsyncIterable<SDKMessage> & { close?: () => void }

export type Env = Record<string, string | undefined>

/**
 * Turn budget. Schema-constrained output is delivered through one internal tool call:
 * turn 1 emits the call, turn 2 closes the reply. The third turn allows a single
 * correction when the first attempt fails the schema. There is nothing else to do
 * with a turn, because no other tool exists.
 */
export const MAX_TURNS = 3

/** The only tool name the runtime may list: its own structured-output channel. */
export const INTERNAL_OUTPUT_TOOLS: ReadonlySet<string> = new Set(['StructuredOutput'])

/**
 * Sub-agent definitions compiled into the pinned runtime (claude-agent-sdk 0.3.348,
 * verified offline). The runtime lists them even with every tool disabled. They are
 * unreachable without an Agent/Task tool, which the tool check above forbids. Any
 * other name means something outside this adapter added an agent: fail closed.
 */
export const BUILTIN_AGENTS: ReadonlySet<string> = new Set([
  'claude',
  'Explore',
  'general-purpose',
  'Plan',
  'statusline-setup',
])

/** Belt and braces on top of `tools: []`. */
const DISALLOWED_TOOLS = [
  'Bash',
  'BashOutput',
  'KillShell',
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Glob',
  'Grep',
  'WebFetch',
  'WebSearch',
  'Task',
  'Agent',
  'Skill',
  'TodoWrite',
  'ToolSearch',
  'Workflow',
]

/** Variables the subprocess may inherit. Everything else in the server env stays here. */
const BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
] as const
/** Passed only when CLAUDE_CODE_USE_BEDROCK is set: that provider cannot authenticate without them. */
const BEDROCK_ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
] as const
/** Passed only when CLAUDE_CODE_USE_VERTEX is set. */
const VERTEX_ENV_KEYS = [
  'CLAUDE_CODE_USE_VERTEX',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLOUD_ML_REGION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
] as const

const truthy = (v: string | undefined): boolean => !!v && v !== '0' && v.toLowerCase() !== 'false'

/**
 * True when the server environment carries explicit provider credentials. A local CLI
 * login is not presumed to permit this integration: it counts only with
 * BOARD_ALLOW_CLI_LOGIN=1.
 */
export function isLiveConfigured(env: Env): boolean {
  return (
    !!env.ANTHROPIC_API_KEY?.trim() ||
    !!env.ANTHROPIC_AUTH_TOKEN?.trim() ||
    truthy(env.CLAUDE_CODE_USE_BEDROCK) ||
    truthy(env.CLAUDE_CODE_USE_VERTEX) ||
    env.BOARD_ALLOW_CLI_LOGIN === '1'
  )
}

/** Explicit allowlist for the subprocess environment. Only variables that are present. */
export function buildChildEnv(env: Env, configDir?: string): Record<string, string> {
  const keys: string[] = [...BASE_ENV_KEYS]
  if (truthy(env.CLAUDE_CODE_USE_BEDROCK)) keys.push(...BEDROCK_ENV_KEYS)
  if (truthy(env.CLAUDE_CODE_USE_VERTEX)) keys.push(...VERTEX_ENV_KEYS)
  const out: Record<string, string> = {}
  for (const k of keys) {
    const v = env[k]
    if (typeof v === 'string' && v !== '') out[k] = v
  }
  // Without an explicit opt-in to the CLI login, point the runtime at an empty config
  // directory so no user-level settings, hooks, MCP servers, plugins or stored login load.
  if (configDir && env.BOARD_ALLOW_CLI_LOGIN !== '1') out.CLAUDE_CONFIG_DIR = configDir
  return out
}

/**
 * Parse a text result that must be exactly one JSON object. A single ```json fence
 * around the whole reply is tolerated. Prose is never scraped for a JSON substring.
 */
export function parseStrictJsonObject(text: string): unknown {
  let s = text.trim()
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(s)
  if (fenced) s = (fenced[1] ?? '').trim()
  if (!s.startsWith('{') || !s.endsWith('}')) throw new BoardError('INVALID_PROPOSAL', true)
  let value: unknown
  try {
    value = JSON.parse(s)
  } catch {
    throw new BoardError('INVALID_PROPOSAL', true)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BoardError('INVALID_PROPOSAL', true)
  }
  return value
}

/** Safe metadata from the runtime's init message. Names only, no content. */
export type InitInfo = {
  tools: string[]
  mcpServers: string[]
  /** Plugins compiled into the runtime itself (reported with path "builtin"). */
  builtinPlugins: string[]
  /** Plugins loaded from anywhere else. Must be empty. */
  externalPlugins: string[]
  agents: string[]
  skills: string[]
  model: string
  permissionMode: string
}

/** Why an init message is unacceptable, or null when the runtime is locked down. */
export function initViolation(init: InitInfo): string | null {
  const extra = init.tools.filter((t) => !INTERNAL_OUTPUT_TOOLS.has(t))
  if (extra.length > 0) return 'tools'
  if (init.mcpServers.length > 0) return 'mcp'
  if (init.externalPlugins.length > 0) return 'plugins'
  if (init.agents.some((a) => !BUILTIN_AGENTS.has(a))) return 'agents'
  return null
}

type ErrorHint = 'AUTH' | 'RATE_LIMIT' | 'PROVIDER' | null

function hintFromAssistantError(e: string | undefined): ErrorHint {
  switch (e) {
    case undefined:
      return null
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
    case 'verification_required':
    case 'billing_error':
    case 'cloud_credential_error':
      return 'AUTH'
    case 'rate_limit':
    case 'overloaded':
      return 'RATE_LIMIT'
    default:
      return 'PROVIDER'
  }
}

function hintFromStatus(status: number | null | undefined): ErrorHint {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429 || status === 529) return 'RATE_LIMIT'
  return null
}

/** Classify a thrown error by its text without ever passing the text on. */
function hintFromThrown(err: unknown): ErrorHint {
  const msg = err instanceof Error ? err.message : ''
  if (/\b(401|403)\b|authenticat|unauthori[sz]ed|api key|credential|not logged in|\/login/i.test(msg)) return 'AUTH'
  if (/\b(429|529)\b|rate.?limit|overloaded|quota/i.test(msg)) return 'RATE_LIMIT'
  return null
}

function boardErrorFor(hint: ErrorHint): BoardError {
  if (hint === 'AUTH') return new BoardError('AUTH', false)
  if (hint === 'RATE_LIMIT') return new BoardError('RATE_LIMIT', true)
  return new BoardError('PROVIDER', true)
}

export type ClaudeAgentOptions = {
  /** Defaults to the real SDK `query`. */
  query?: QueryFn
  /** Server environment to draw the allowlisted child env and BOARD_MODEL from. */
  env?: Env
  /** Receives the init metadata of each run (used by the live probe). */
  onInit?: (info: InitInfo) => void
}

export class ClaudeAgentProvider implements BoardProvider {
  readonly label = 'Claude'
  readonly name = 'Claude Agent SDK'
  private readonly query: QueryFn
  private readonly env: Env
  private readonly onInit?: (info: InitInfo) => void

  constructor(opts: ClaudeAgentOptions = {}) {
    this.query = opts.query ?? (sdkQuery as QueryFn)
    this.env = opts.env ?? process.env
    this.onInit = opts.onInit
  }

  async propose(input: AskRequest, signal: AbortSignal): Promise<Proposal> {
    if (signal.aborted) throw new BoardError('CANCELLED')
    if (!isLiveConfigured(this.env)) throw new BoardError('NOT_CONFIGURED')

    const abortController = new AbortController()
    const onAbort = () => abortController.abort()
    signal.addEventListener('abort', onAbort, { once: true })

    // Empty, throwaway working and config directories: no project instructions,
    // no settings files, nothing for a file tool to find even if one existed.
    const root = await mkdtemp(join(tmpdir(), 'board-run-'))
    const cwd = join(root, 'cwd')
    const configDir = join(root, 'config')
    let stream: ReturnType<QueryFn> | undefined
    try {
      await mkdir(cwd)
      await mkdir(configDir)

      const content = buildUserContent(input)
      const userMessage: SDKUserMessage = {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
      }
      async function* prompt(): AsyncGenerator<SDKUserMessage> {
        yield userMessage
      }

      const model = this.env.BOARD_MODEL?.trim()
      const options: Options = {
        systemPrompt: SYSTEM_PROMPT,
        tools: [],
        allowedTools: [],
        disallowedTools: DISALLOWED_TOOLS,
        permissionMode: 'dontAsk',
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        plugins: [],
        skills: [],
        agents: {},
        hooks: {},
        persistSession: false,
        cwd,
        env: buildChildEnv(this.env, configDir),
        outputFormat: { type: 'json_schema', schema: PROPOSAL_JSON_SCHEMA },
        maxTurns: MAX_TURNS,
        abortController,
        ...(model ? { model } : {}),
      }

      stream = this.query({ prompt: prompt(), options })
      let hint: ErrorHint = null
      let sawInit = false
      for await (const msg of stream) {
        if (signal.aborted) throw new BoardError('CANCELLED')
        if (msg.type === 'system' && msg.subtype === 'init') {
          const info: InitInfo = {
            tools: [...(msg.tools ?? [])],
            mcpServers: (msg.mcp_servers ?? []).map((s) => s.name),
            builtinPlugins: (msg.plugins ?? []).filter((p) => p.path === 'builtin').map((p) => p.name),
            externalPlugins: (msg.plugins ?? []).filter((p) => p.path !== 'builtin').map((p) => p.name),
            agents: [...(msg.agents ?? [])],
            skills: [...(msg.skills ?? [])],
            model: msg.model,
            permissionMode: msg.permissionMode,
          }
          sawInit = true
          this.onInit?.(info)
          if (initViolation(info)) {
            // Fail closed before the model's reply can matter.
            abortController.abort()
            throw new BoardError('NOT_CONFIGURED')
          }
          continue
        }
        if (msg.type === 'assistant') {
          // Only the typed error category is read here. Partial content is never used.
          hint = hintFromAssistantError(msg.error) ?? hint
          continue
        }
        if (msg.type !== 'result') continue

        // Terminal result. A reply produced by a runtime that never reported its
        // capabilities is not trusted.
        if (!sawInit) throw new BoardError('NOT_CONFIGURED')
        if (msg.subtype !== 'success') {
          if (hint === 'AUTH' || hint === 'RATE_LIMIT') throw boardErrorFor(hint)
          if (msg.subtype === 'error_max_turns' || msg.subtype === 'error_max_structured_output_retries') {
            throw new BoardError('INVALID_PROPOSAL', true)
          }
          throw new BoardError('PROVIDER', true)
        }
        if (msg.is_error) throw boardErrorFor(hintFromStatus(msg.api_error_status) ?? hint)
        if (msg.structured_output !== undefined && msg.structured_output !== null) {
          const out = msg.structured_output
          if (typeof out !== 'object' || Array.isArray(out)) throw new BoardError('INVALID_PROPOSAL', true)
          return out as Proposal
        }
        return parseStrictJsonObject(msg.result) as Proposal
      }
      if (signal.aborted) throw new BoardError('CANCELLED')
      throw boardErrorFor(hint)
    } catch (err) {
      if (signal.aborted) throw new BoardError('CANCELLED')
      if (err instanceof BoardError) throw err
      // Raw provider text stops here.
      throw boardErrorFor(hintFromThrown(err))
    } finally {
      signal.removeEventListener('abort', onAbort)
      try {
        stream?.close?.()
      } catch {
        /* already closed */
      }
      await rm(root, { recursive: true, force: true }).catch(() => {})
    }
  }
}
