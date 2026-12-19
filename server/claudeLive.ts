/**
 * Claude (Sonnet by default) as the live collaborator, through the Claude Agent SDK and the
 * person's Claude Code login: no API key. One long-lived streaming session per board, so the
 * conversation stays warm, with token streaming: same JSON Lines drawing protocol as Codex.
 * No tools, no settings, no project instructions: the only effect of a turn is its operations.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { BoardError, type Trace } from '../shared/contracts.ts'
import type { LiveRequest, LiveUsage } from '../shared/live.ts'
import { buildChildEnv, type Env } from './providers/claudeAgent.ts'
import { buildLiveMessage, LIVE_PROMPT, type LiveEngine } from './live.ts'

export const DEFAULT_CLAUDE_LIVE_MODEL = 'claude-sonnet-5-5'
const TURN_TIMEOUT_MS = 90_000

type Turn = { onText: (d: string) => void; trace?: Trace; done: (u?: LiveUsage) => void; fail: (e: Error) => void }
type Session = { q: Query; push: (m: SDKUserMessage) => void; dir: string; turn: Turn | null; queue: Promise<unknown> }

export class ClaudeLive implements LiveEngine {
  readonly label = 'Sonnet'
  private sessions = new Map<string, Session>()
  constructor(private readonly env: Env = process.env) {}

  model(): string {
    return this.env.BOARD_CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_LIVE_MODEL
  }

  private async session(boardId: string, trace?: Trace): Promise<Session> {
    const have = this.sessions.get(boardId)
    if (have) return have
    const dir = await mkdtemp(join(tmpdir(), 'board-claude-'))
    const waiting: SDKUserMessage[] = []
    let wake: (() => void) | null = null
    async function* input(): AsyncGenerator<SDKUserMessage> {
      for (;;) {
        while (waiting.length) yield waiting.shift()!
        await new Promise<void>((r) => { wake = r })
      }
    }
    const q = query({
      prompt: input(),
      options: {
        model: this.model(),
        systemPrompt: LIVE_PROMPT,
        tools: [], allowedTools: [], permissionMode: 'dontAsk',
        settingSources: [], mcpServers: {}, strictMcpConfig: true, plugins: [], agents: {}, hooks: {},
        includePartialMessages: true, persistSession: false, maxTurns: 1000,
        effort: (this.env.BOARD_CLAUDE_EFFORT?.trim() || 'low') as 'low',
        cwd: dir,
        // The Claude Code login, with nothing else from the person's environment.
        // USER and LOGNAME let the CLI find its login in the macOS keychain.
        env: { ...buildChildEnv({ ...this.env, BOARD_ALLOW_CLI_LOGIN: '1' }), ...(this.env.USER ? { USER: this.env.USER } : {}), ...(this.env.LOGNAME ? { LOGNAME: this.env.LOGNAME } : {}) },
      },
    })
    const s: Session = { q, dir, turn: null, queue: Promise.resolve(), push: (m) => { waiting.push(m); wake?.() } }
    this.sessions.set(boardId, s)
    trace?.('info', `Claude session started (${this.model()}).`)
    void (async () => {
      try {
        for await (const m of q) {
          const t = s.turn
          if (!t) continue
          if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') t.onText(m.event.delta.text)
          // The CLI answers for itself (model "<synthetic>") when it cannot reach the model, e.g. not logged in.
          else if (m.type === 'assistant' && m.message.model === '<synthetic>') {
            const text = JSON.stringify(m.message.content)
            t.trace?.('error', `Claude: ${text.slice(0, 300)}`)
            s.turn = null
            t.fail(new BoardError(/log ?in|auth|401|403/i.test(text) ? 'AUTH' : 'PROVIDER', true))
          }
          else if (m.type === 'result') {
            s.turn = null
            if (m.subtype !== 'success') t.fail(new BoardError('PROVIDER', true))
            else {
              const u = m.usage as { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number }
              const cached = u.cache_read_input_tokens ?? 0
              t.done({ input: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0), cached, output: u.output_tokens ?? 0 })
            }
          }
        }
      } catch (err) {
        trace?.('error', `Claude session ended: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        if (this.sessions.get(boardId) === s) this.sessions.delete(boardId)
        s.turn?.fail(new BoardError(/login|auth|401/i.test(String(s)) ? 'AUTH' : 'PROVIDER', true))
        s.turn = null
        void rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    })()
    return s
  }

  async turn(req: LiveRequest, signal: AbortSignal, onText: (delta: string) => void, trace?: Trace): Promise<LiveUsage | void> {
    const s = await this.session(req.boardId, trace)
    const run = () => new Promise<LiveUsage | void>((resolve, reject) => {
      if (signal.aborted) return reject(new BoardError('CANCELLED'))
      const timer = setTimeout(() => stop(new BoardError('TIMEOUT', true)), TURN_TIMEOUT_MS)
      const stop = (err: BoardError) => {
        if (s.turn !== turn) return
        // Interrupt the model; its result message closes the turn and frees the session.
        turn.onText = () => {}
        turn.done = () => { clearTimeout(timer); reject(err) }
        turn.fail = () => { clearTimeout(timer); reject(err) }
        void s.q.interrupt().catch(() => {})
      }
      const onAbort = () => stop(new BoardError('CANCELLED'))
      const turn: Turn = {
        onText, ...(trace ? { trace } : {}),
        done: (u) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); resolve(u) },
        fail: (e) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); reject(e) },
      }
      s.turn = turn
      signal.addEventListener('abort', onAbort, { once: true })
      const content: unknown[] = [{ type: 'text', text: buildLiveMessage(req) }]
      if (req.image) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: req.image.pngBase64 } })
      s.push({ type: 'user', message: { role: 'user', content: content as never }, parent_tool_use_id: null } as SDKUserMessage)
    })
    // One turn at a time per session; a newer turn waits for the older one to wind down.
    const next = s.queue.then(run, run)
    s.queue = next.catch(() => {})
    return next
  }

  async warm(): Promise<void> {}

  close(): void {
    for (const s of this.sessions.values()) s.q.close()
    this.sessions.clear()
  }
}
