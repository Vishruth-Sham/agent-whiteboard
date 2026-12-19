/**
 * Local bridge (brief §14.3). Loopback only. Two API routes, optional static preview.
 * Logs carry run status, timing, sizes and counts. Never content.
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  AskRequestSchema,
  BoardError,
  type TraceEvent,
  type TraceKind,
  ERROR_COPY,
  ErrorCodeSchema,
  LIMITS,
  PROTOCOL,
  checkProposal,
  type ApiError,
  type AskRequest,
  type AskResponse,
  type BoardProvider,
  type ErrorCode,
  type Status,
} from '../shared/contracts.ts'
import { ClaudeAgentProvider, isLiveConfigured, type Env } from './providers/claudeAgent.ts'
import { CodexExecProvider } from './providers/codexExec.ts'
import { InkError, runInk } from './inkProgram.ts'
import { FixtureProvider, fixtureControl, resetFixtureControl } from './providers/fixture.ts'
import { CodexLive, FixtureLive, type LiveEngine } from './live.ts'
import { ClaudeLive } from './claudeLive.ts'
import { LIVE_LIMITS, LiveRequestSchema, OpParser, type Collaborator, type LiveEvent } from '../shared/live.ts'

export const DEFAULT_PORT = 8787
export const DEFAULT_TIMEOUT_MS = 75_000
const DEV_LOG_SIZE = 300
const RUN_ID_CACHE = 200
const HOST = '127.0.0.1'

const HTTP_STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  EMPTY_FOCUS: 400,
  CROP_FAILED: 400,
  STALE: 409,
  SAVE_FAILED: 500,
  AUTH: 401,
  BUSY: 409,
  CONTEXT_TOO_LARGE: 413,
  RATE_LIMIT: 429,
  CANCELLED: 499,
  PROVIDER: 502,
  INVALID_PROPOSAL: 502,
  NOT_CONFIGURED: 503,
  TIMEOUT: 504,
}
const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['BUSY', 'RATE_LIMIT', 'TIMEOUT', 'INVALID_PROPOSAL', 'PROVIDER'])

export type Mode = Status['mode']
export type Selection = { provider: BoardProvider | null; status: Status }

/** Choose the provider from the server environment. Live never falls back to the fixture. */
const hasProgram = (p: unknown): boolean =>
  typeof p === 'object' && p !== null && typeof (p as { program?: unknown }).program === 'string' && !!(p as { program: string }).program.trim()

export function selectProvider(env: Env = process.env): Selection {
  const which = (env.BOARD_PROVIDER ?? 'fixture').trim().toLowerCase() || 'fixture'
  if (which === 'fixture') {
    const provider = new FixtureProvider()
    return {
      provider,
      status: {
        protocol: PROTOCOL,
        mode: 'demo',
        providerLabel: provider.label,
        providerName: provider.name,
        configured: true,
        detail: 'Demo answers are scripted. Nothing leaves this computer.',
      },
    }
  }
  if (which === 'claude') {
    if (isLiveConfigured(env)) {
      const provider = new ClaudeAgentProvider({ env })
      return {
        provider,
        status: {
          protocol: PROTOCOL,
          mode: 'live',
          providerLabel: provider.label,
          providerName: provider.name,
          configured: true,
          detail: 'Asking sends the focused part of the board to the provider.',
        },
      }
    }
    return {
      provider: null,
      status: {
        protocol: PROTOCOL,
        mode: 'unavailable',
        providerLabel: 'Claude',
        providerName: 'Claude Agent SDK',
        configured: false,
        detail: 'Set provider credentials in the server environment, then restart.',
      },
    }
  }
  if (which === 'codex') {
    const provider = new CodexExecProvider({ env })
    return {
      provider,
      status: {
        protocol: PROTOCOL,
        mode: 'live',
        providerLabel: provider.label,
        providerName: provider.name,
        configured: true,
        detail: 'Asking sends the focused part of the board to Codex, using the Codex CLI login.',
      },
    }
  }
  return {
    provider: null,
    status: {
      protocol: PROTOCOL,
      mode: 'unavailable',
      providerLabel: 'AI',
      providerName: 'Unknown provider',
      configured: false,
      detail: 'BOARD_PROVIDER must be "fixture", "claude" or "codex".',
    },
  }
}

export type ServerOptions = {
  /** Injected provider. `null` means live mode without configuration. Omit to select from `env`. */
  provider?: BoardProvider | null
  /** Status mode for an injected provider. Default: demo for label "Demo", live otherwise, unavailable for null. */
  mode?: Mode
  env?: Env
  timeoutMs?: number
  /** Absolute path of a built `dist/` to serve, or false. */
  serveDist?: string | false
  /** Enable /api/test/* (only honoured for the fixture provider). */
  testHooks?: boolean
  /** Developer mode: stream provider traces and full error detail at /api/dev/events. Default: BOARD_DEV=1. */
  dev?: boolean
  /** Safe one-line diagnostics. Default console.log. */
  log?: (line: string) => void
  /** Live collaborator engine. Omit to pick one from the provider: Codex streams live, the demo only with BOARD_LIVE=1. `null` turns it off. */
  live?: LiveEngine | null
}

export type BoardServer = {
  server: http.Server
  status: Status
  stats: { askCount: number; providerCalls: number }
  /** Listen on 127.0.0.1. Port 0 picks an ephemeral port. */
  listen(port?: number): Promise<{ port: number; url: string }>
  close(): Promise<void>
}

class HttpError extends Error {
  constructor(
    public status: number,
    public code: ErrorCode,
  ) {
    super(code)
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent || res.destroyed) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  })
  res.end(text)
}

function sendError(res: ServerResponse, code: ErrorCode, status = HTTP_STATUS[code], extra: Record<string, string> = {}): void {
  const body: ApiError = { error: { code, message: ERROR_COPY[code], retryable: RETRYABLE.has(code) } }
  sendJson(res, status, body, extra)
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i

function hostAllowed(req: IncomingMessage): boolean {
  const host = req.headers.host
  return typeof host === 'string' && LOOPBACK_HOST.test(host)
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const u = new URL(origin)
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
  } catch {
    return false
  }
}

function isJson(req: IncomingMessage): boolean {
  const ct = req.headers['content-type']
  return typeof ct === 'string' && /^application\/json\s*(;|$)/i.test(ct.trim())
}

/**
 * Read a body with a hard cap. Rejects from Content-Length before reading anything,
 * and again while streaming. After a rejection the rest of the upload is discarded
 * without buffering so the client can still read the error.
 */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const discard = () => {
      let wasted = 0
      req.on('data', (c: Buffer) => {
        wasted += c.length
        if (wasted > limit * 2) req.destroy()
      })
      req.resume()
    }
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      discard()
      return reject(new HttpError(413, 'CONTEXT_TOO_LARGE'))
    }
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (c: Buffer) => {
      if (done) return
      size += c.length
      if (size > limit) {
        done = true
        chunks.length = 0
        discard()
        reject(new HttpError(413, 'CONTEXT_TOO_LARGE'))
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', () => {
      if (done) return
      done = true
      reject(new HttpError(400, 'BAD_REQUEST'))
    })
    req.on('close', () => {
      if (done) return
      done = true
      reject(new HttpError(499, 'CANCELLED'))
    })
  })
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Width and height from a PNG's IHDR, or null when the bytes are not a PNG. */
export function readPngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 33) return null
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** Decode and verify every crop. Returns the combined decoded byte count. */
export function checkCrops(req: AskRequest): number {
  let total = 0
  for (const crop of req.crops) {
    if (crop.pngBase64.length % 4 !== 0) throw new HttpError(400, 'BAD_REQUEST')
    // Bound the decode by the encoded length before allocating.
    if ((crop.pngBase64.length / 4) * 3 > LIMITS.pngBytes + 3) throw new HttpError(413, 'CONTEXT_TOO_LARGE')
    const bytes = Buffer.from(crop.pngBase64, 'base64')
    total += bytes.length
    if (total > LIMITS.pngBytes) throw new HttpError(413, 'CONTEXT_TOO_LARGE')
    const size = readPngSize(bytes)
    if (!size) throw new HttpError(400, 'BAD_REQUEST')
    if (size.width !== crop.width || size.height !== crop.height) throw new HttpError(400, 'BAD_REQUEST')
    if (size.width > LIMITS.cropLongEdge || size.height > LIMITS.cropLongEdge) throw new HttpError(400, 'BAD_REQUEST')
  }
  return total
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
}

async function fileAt(p: string): Promise<{ path: string; size: number } | null> {
  try {
    const s = await stat(p)
    return s.isFile() ? { path: p, size: s.size } : null
  } catch {
    return null
  }
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  let rel: string
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    res.writeHead(400).end()
    return
  }
  if (rel.includes('\0') || rel.includes('\\')) {
    res.writeHead(400).end()
    return
  }
  const target = path.resolve(root, '.' + path.posix.normalize('/' + rel))
  if (target !== root && !target.startsWith(root + path.sep)) {
    res.writeHead(403).end()
    return
  }
  let file = target === root ? null : await fileAt(target)
  let fallback = false
  if (!file) {
    // SPA fallback for navigations only. A missing asset stays a 404.
    if (path.extname(target) !== '' && target !== root) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')
      return
    }
    file = await fileAt(path.join(root, 'index.html'))
    fallback = true
    if (!file) {
      res
        .writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('No build found. Run "npm run build" first.')
      return
    }
  }
  const ext = path.extname(file.path).toLowerCase()
  const isHtml = ext === '.html'
  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': file.size,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control':
      !isHtml && !fallback && /[\\/]assets[\\/]/.test(file.path) ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStream(file.path)
    .on('error', () => res.destroy())
    .pipe(res)
}

export function createServer(opts: ServerOptions = {}): BoardServer {
  const env = opts.env ?? process.env
  const log = opts.log ?? ((line: string) => console.log(line))
  let provider: BoardProvider | null
  let status: Status
  if (opts.provider !== undefined) {
    provider = opts.provider
    const mode: Mode = opts.mode ?? (provider === null ? 'unavailable' : provider.label === 'Demo' ? 'demo' : 'live')
    status = {
      protocol: PROTOCOL,
      mode,
      providerLabel: (provider?.label ?? 'AI').slice(0, 24),
      providerName: (provider?.name ?? 'Not configured').slice(0, 64),
      configured: provider !== null && mode !== 'unavailable',
    }
    if (mode === 'unavailable') provider = null
  } else {
    ;({ provider, status } = selectProvider(env))
  }
  const envTimeout = Number(env.BOARD_TIMEOUT_MS)
  const timeoutMs = opts.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_TIMEOUT_MS)
  const distRoot = opts.serveDist ? path.resolve(opts.serveDist) : null
  const hooksOn =
    (opts.testHooks ?? env.BOARD_TEST_HOOKS === '1') && provider instanceof FixtureProvider && status.mode === 'demo'

  const stats = { askCount: 0, providerCalls: 0 }
  const live: LiveEngine | null =
    opts.live !== undefined ? opts.live
    : env.BOARD_LIVE === '0' || !provider || opts.provider !== undefined ? null
    : provider instanceof CodexExecProvider ? new CodexLive(env)
    : provider instanceof FixtureProvider && env.BOARD_LIVE === '1' ? new FixtureLive()
    : null
  if (live) status = { ...status, realtime: true }
  // Sonnet can take Codex's place for a turn when the person picks it (Claude Code login, no API key).
  const sonnet = live instanceof CodexLive && env.BOARD_SONNET !== '0' ? new ClaudeLive(env) : null

  // ---- developer mode: ring buffer + server-sent events ----------------------
  const devOn = opts.dev ?? env.BOARD_DEV === '1'
  const devLog: TraceEvent[] = []
  const devClients = new Set<ServerResponse>()
  let devSeq = 0
  function devTrace(runId: string | null, kind: TraceKind, text: string): void {
    if (!devOn) return
    const ev: TraceEvent = { seq: ++devSeq, t: Date.now(), runId, kind, text: text.slice(0, 20_000) }
    devLog.push(ev)
    if (devLog.length > DEV_LOG_SIZE) devLog.shift()
    const frame = `data: ${JSON.stringify(ev)}\n\n`
    for (const c of devClients) c.write(frame)
  }
  function handleDevEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' })
    res.write(`retry: 2000\n\n`)
    for (const ev of devLog) res.write(`data: ${JSON.stringify(ev)}\n\n`)
    devClients.add(res)
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
    req.on('close', () => {
      clearInterval(ping)
      devClients.delete(res)
    })
  }
  devTrace(null, 'info', `Server started. Provider: ${status.providerName} (${status.mode}).`)

  const recentRunIds = new Set<string>()
  let active = false

  // ---- live collaborator: a stream of drawing operations, one JSON line each ----
  let liveAbort: AbortController | null = null
  /** Models that hit a usage limit, and until when they are skipped when a fallback is set. */
  const limitedUntil = new Map<Collaborator, number>()
  const LIMIT_BACKOFF_MS = 10 * 60_000
  async function handleLive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isJson(req)) {
      req.resume()
      return sendError(res, 'BAD_REQUEST')
    }
    if (!live) {
      req.resume()
      return sendError(res, 'NOT_CONFIGURED')
    }
    const raw = await readBody(req, LIMITS.httpBytes)
    let json: unknown
    try {
      json = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new HttpError(400, 'BAD_REQUEST')
    }
    const parsed = LiveRequestSchema.safeParse(json)
    if (!parsed.success) throw new HttpError(400, 'BAD_REQUEST')
    const ask = parsed.data
    if (ask.image) {
      const bytes = Buffer.from(ask.image.pngBase64, 'base64')
      const size = readPngSize(bytes)
      if (bytes.length > LIVE_LIMITS.pngBytes) throw new HttpError(413, 'CONTEXT_TOO_LARGE')
      if (!size || size.width !== ask.image.width || size.height !== ask.image.height) throw new HttpError(400, 'BAD_REQUEST')
    }
    // Talking over the collaborator is normal: a new turn stops the one in progress.
    liveAbort?.abort()
    const controller = new AbortController()
    liveAbort = controller
    const started = Date.now()
    let firstMs: number | null = null
    const trace = (kind: TraceKind, text: string) => devTrace(ask.runId, kind, text)
    devTrace(ask.runId, 'ask', `Live: ${ask.said || '(your turn)'}\n${ask.items.length} objects${ask.image ? ', with an image' : ''}.`)
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    const emit = (ev: LiveEvent) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + '\n') }
    const onClose = () => { if (!res.writableFinished) controller.abort() }
    res.on('close', onClose)
    let replyText = ''
    let skipped = 0
    const parser = new OpParser(
      (op) => {
        firstMs ??= Date.now() - started
        emit({ t: 'op', op })
      },
      (line, why) => {
        skipped++
        trace('error', `Skipped a line (${why}): ${line.slice(0, 300)}`)
      },
    )
    let code: ErrorCode | 'OK' = 'OK'
    try {
      let lastPart = 0
      const engines: Record<Collaborator, LiveEngine | null> = { codex: live, sonnet }
      const first: Collaborator = ask.collaborator ?? 'codex'
      const second = ask.fallback && ask.fallback !== first && engines[ask.fallback] ? ask.fallback : null
      // A model that just hit its usage limit is skipped for a while instead of being asked again.
      const skipFirst = second && (limitedUntil.get(first) ?? 0) > Date.now()
      let who: Collaborator = skipFirst ? second : first
      if (skipFirst) emit({ t: 'fallback', from: first, to: second, code: 'RATE_LIMIT' })
      const runOne = (c: Collaborator) => (engines[c] ?? live).turn(ask, controller.signal, (delta) => {
        replyText += delta
        parser.push(delta)
        // A long stroke is shown while it is still being written, a few times a second.
        const now = Date.now()
        if (now - lastPart < 60) return
        const stroke = parser.partial()
        if (!stroke) return
        lastPart = now
        firstMs ??= now - started
        emit({ t: 'part', stroke })
      }, devOn ? trace : undefined)
      let tokens
      try {
        tokens = await runOne(who)
      } catch (err) {
        const c = err instanceof BoardError ? err.code : 'PROVIDER'
        if (c === 'RATE_LIMIT') limitedUntil.set(who, Date.now() + LIMIT_BACKOFF_MS)
        // Fall back only when nothing was drawn yet, so the two never draw over each other.
        if (!second || who === second || c === 'CANCELLED' || parser.count > 0 || replyText.trim()) throw err
        trace('error', `${who} failed (${c}); ${second} takes over.`)
        emit({ t: 'fallback', from: who, to: second, code: c })
        who = second
        tokens = await runOne(who)
      }
      if (who === first) limitedUntil.delete(first)
      parser.end()
      emit({ t: 'done', ms: Date.now() - started, firstMs, ops: parser.count, skipped, ...(tokens ? { tokens } : {}) })
    } catch (err) {
      code = err instanceof BoardError && ErrorCodeSchema.safeParse(err.code).success ? err.code : 'PROVIDER'
      // An interrupted reply ends mid-line: there is nothing whole left to read.
      if (code !== 'CANCELLED') parser.end()
      if (!(err instanceof BoardError)) trace('error', err instanceof Error ? (err.stack ?? err.message) : String(err))
      emit({ t: 'error', code, message: ERROR_COPY[code] })
    } finally {
      res.off('close', onClose)
      if (liveAbort === controller) liveAbort = null
      if (replyText) trace('answer', replyText.slice(0, 8000))
      const line = `[live] run=${ask.runId} model=${ask.collaborator ?? 'codex'}${ask.fallback ? `/${ask.fallback}` : ''} status=${code} ms=${Date.now() - started} first=${firstMs ?? '-'} ops=${parser.count} objects=${ask.items.length}${ask.image ? ' image=1' : ''}`
      log(line)
      devTrace(ask.runId, code === 'OK' ? 'info' : 'error', code === 'OK' ? `Live turn done in ${Date.now() - started} ms, first mark after ${firstMs ?? '-'} ms, ${parser.count} operations.` : `${code}: ${ERROR_COPY[code]}`)
      res.end()
    }
  }

  async function handleAsk(req: IncomingMessage, res: ServerResponse): Promise<void> {
    stats.askCount++
    const started = Date.now()
    if (!isJson(req)) {
      req.resume()
      return sendError(res, 'BAD_REQUEST')
    }
    // Cheap rejections come before the body is read.
    if (!provider) {
      req.resume()
      log('[ask] status=NOT_CONFIGURED')
      return sendError(res, 'NOT_CONFIGURED')
    }
    if (active) {
      req.resume()
      log('[ask] status=BUSY')
      return sendError(res, 'BUSY')
    }

    const raw = await readBody(req, LIMITS.httpBytes)
    let json: unknown
    try {
      json = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new HttpError(400, 'BAD_REQUEST')
    }
    const parsed = AskRequestSchema.safeParse(json)
    if (!parsed.success) throw new HttpError(400, 'BAD_REQUEST')
    const ask = parsed.data
    const sceneChars = ask.objects.reduce((n, o) => n + (o.source?.length ?? 0), 0)
    if (sceneChars > LIMITS.sceneChars) throw new HttpError(413, 'CONTEXT_TOO_LARGE')
    const pngBytes = checkCrops(ask)

    // Synchronous from here to the provider call: no second run can slip in.
    if (active) return sendError(res, 'BUSY')
    if (recentRunIds.has(ask.runId)) throw new HttpError(400, 'BAD_REQUEST')
    recentRunIds.add(ask.runId)
    if (recentRunIds.size > RUN_ID_CACHE) recentRunIds.delete(recentRunIds.values().next().value as string)
    active = true

    const controller = new AbortController()
    let timedOut = false
    let clientGone = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const onClose = () => {
      if (res.writableFinished) return
      clientGone = true
      controller.abort()
    }
    res.on('close', onClose)

    const finish = (code: ErrorCode | 'OK', extra = '') => {
      const line = `[ask] run=${ask.runId} status=${code} ms=${Date.now() - started} bytes=${raw.length} png=${pngBytes} objects=${ask.objects.length} crops=${ask.crops.length}${extra}`
      log(line)
      devTrace(ask.runId, code === 'OK' ? 'info' : 'error', code === 'OK' ? `Done in ${Date.now() - started} ms.${extra}` : `${code}: ${ERROR_COPY[code]}${extra}`)
    }
    const focusText = ask.objects
      .filter((o) => ask.focus.primaryIds.includes(o.id))
      .map((o) => o.source ?? `(${o.kind})`)
      .join(' | ')
    devTrace(ask.runId, 'ask', `Asked ${status.providerLabel}: ${focusText || '(drawing only)'}\n${ask.objects.length} objects, ${ask.crops.length} image(s), ${pngBytes} bytes of PNG.`)
    const trace = (kind: TraceKind, text: string) => devTrace(ask.runId, kind, text)

    try {
      stats.providerCalls++
      // Respond on abort even if a provider ignores the signal.
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new BoardError('CANCELLED')), { once: true })
      })
      aborted.catch(() => {})
      const proposeOnce = (input: AskRequest) => {
        const pending = provider.propose(input, controller.signal, devOn ? trace : undefined)
        pending.catch(() => {})
        return Promise.race([pending, aborted])
      }
      let rawProposal = await proposeOnce(ask)
      // An Ink program runs here and becomes an ordinary drawing. A program that fails, or whose
      // picture has obvious layout mistakes (overlapping labels or boxes), gets one revision round
      // with the problems listed, the way a person would look at it and fix it.
      let revised = false
      let fallback: { proposal: unknown; issues: number } | null = null
      while (hasProgram(rawProposal)) {
        const program = (rawProposal as { program: string }).program
        let repair: string
        try {
          const { drawing, issues } = await runInk(program)
          trace('tool', `Ran Ink program (${program.length} chars) → ${drawing.shapes.length} shapes${issues.length ? `, ${issues.length} layout problem(s):\n- ${issues.join('\n- ')}` : ''}`)
          const { program: _p, ...rest } = rawProposal as Record<string, unknown>
          void _p
          const converted = { ...rest, drawing } as unknown as typeof rawProposal
          if (!issues.length) { rawProposal = converted; break }
          if (fallback && fallback.issues <= issues.length) { rawProposal = fallback.proposal as typeof rawProposal; break }
          if (revised) { rawProposal = converted; break }
          fallback = { proposal: converted, issues: issues.length }
          repair = `Your previous answer's Ink program ran, but its picture has layout problems (coordinates are the program's own, x y width×height):\n- ${issues.join('\n- ')}\nMove or resize things so nothing overlaps, keeping the same content. Here is the program:\n${program.slice(0, 4000)}`
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          trace('error', `Ink program failed: ${msg}\n${program}`)
          if (fallback) { rawProposal = fallback.proposal as typeof rawProposal; break }
          if (revised || !(err instanceof InkError)) throw new BoardError('INVALID_PROPOSAL')
          repair = `Your previous answer's Ink program failed with: ${msg}. Here it is:\n${program.slice(0, 4000)}`
        }
        if (clientGone || timedOut) break
        revised = true
        stats.providerCalls++
        trace('info', 'Asking for a revised program.')
        try {
          rawProposal = await proposeOnce({ ...ask, repair: repair.slice(0, 5000) })
        } catch (err) {
          if (!fallback) throw err
          rawProposal = fallback.proposal as typeof rawProposal
        }
      }

      if (clientGone) return finish('CANCELLED')
      if (timedOut) {
        finish('TIMEOUT')
        return sendError(res, 'TIMEOUT')
      }
      const check = checkProposal(rawProposal, new Set(ask.objects.map((o) => o.id)))
      if (!check.ok) {
        trace('error', `The answer broke a board rule: ${check.reason}\n${JSON.stringify(rawProposal, null, 2)}`)
        // The reason names a rule, never content.
        finish('INVALID_PROPOSAL', ` reason=${check.reason.replace(/\s+/g, '_')}`)
        return sendError(res, 'INVALID_PROPOSAL')
      }
      const body: AskResponse = {
        runId: ask.runId,
        boardId: ask.boardId,
        capturedRev: ask.capturedRev,
        proposal: check.proposal,
      }
      finish('OK', ` blocks=${check.proposal.blocks.length} links=${check.proposal.links.length}`)
      sendJson(res, 200, body)
    } catch (err) {
      if (clientGone) return finish('CANCELLED')
      let code: ErrorCode = 'PROVIDER'
      if (timedOut) code = 'TIMEOUT'
      else if (err instanceof BoardError && ErrorCodeSchema.safeParse(err.code).success) code = err.code
      if (!(err instanceof BoardError)) trace('error', err instanceof Error ? (err.stack ?? err.message) : String(err))
      finish(code)
      sendError(res, code)
    } finally {
      clearTimeout(timer)
      res.off('close', onClose)
      active = false
    }
  }

  async function handleTestFixture(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isJson(req)) {
      req.resume()
      return sendError(res, 'BAD_REQUEST')
    }
    const raw = await readBody(req, 4096)
    let body: unknown
    try {
      body = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new HttpError(400, 'BAD_REQUEST')
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'BAD_REQUEST')
    const b = body as Record<string, unknown>
    if (b.reset === true) {
      resetFixtureControl()
      stats.askCount = 0
      stats.providerCalls = 0
    }
    if ('sleepMs' in b) {
      if (typeof b.sleepMs !== 'number' || !(b.sleepMs >= 0) || b.sleepMs > 600_000) throw new HttpError(400, 'BAD_REQUEST')
      fixtureControl.sleepMs = b.sleepMs
    }
    if ('failCode' in b) {
      if (b.failCode === null) fixtureControl.failCode = null
      else {
        const code = ErrorCodeSchema.safeParse(b.failCode)
        if (!code.success) throw new HttpError(400, 'BAD_REQUEST')
        fixtureControl.failCode = code.data
      }
    }
    if ('malformed' in b) {
      if (typeof b.malformed !== 'boolean') throw new HttpError(400, 'BAD_REQUEST')
      fixtureControl.malformed = b.malformed
    }
    sendJson(res, 200, { ...fixtureControl })
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!hostAllowed(req) || !originAllowed(req)) {
      req.resume()
      return sendError(res, 'BAD_REQUEST', 403)
    }
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      return sendError(res, 'BAD_REQUEST')
    }
    if (pathname === '/api/status') {
      if (req.method !== 'GET') return sendError(res, 'BAD_REQUEST', 405, { Allow: 'GET' })
      return sendJson(res, 200, status)
    }
    if (pathname === '/api/ask') {
      if (req.method !== 'POST') return sendError(res, 'BAD_REQUEST', 405, { Allow: 'POST' })
      return handleAsk(req, res)
    }
    if (pathname === '/api/live') {
      if (req.method !== 'POST') return sendError(res, 'BAD_REQUEST', 405, { Allow: 'POST' })
      return handleLive(req, res)
    }
    if (devOn && pathname === '/api/dev/events' && req.method === 'GET') return handleDevEvents(req, res)
    if (hooksOn && pathname === '/api/test/fixture' && req.method === 'POST') return handleTestFixture(req, res)
    if (hooksOn && pathname === '/api/test/stats' && req.method === 'GET') return sendJson(res, 200, { ...stats })
    if (pathname === '/api' || pathname.startsWith('/api/')) return sendError(res, 'BAD_REQUEST', 404)
    if (distRoot) return serveStatic(req, res, distRoot, pathname)
    return sendError(res, 'BAD_REQUEST', 404)
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      if (err instanceof HttpError) {
        if (err.code === 'CANCELLED') return
        // An early rejection leaves an unread upload behind: do not reuse the socket.
        return sendError(res, err.code, err.status, err.status === 413 ? { Connection: 'close' } : {})
      }
      log('[server] status=INTERNAL')
      sendError(res, 'PROVIDER', 500)
    })
  })
  // Headers must arrive promptly. The run itself is bounded by timeoutMs.
  server.headersTimeout = 15_000
  server.requestTimeout = 0

  return {
    server,
    status,
    stats,
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, HOST, () => {
          server.off('error', reject)
          // Open the model connection now, so the first thing the person says is answered fast.
          if (live && opts.live === undefined) void live.warm((kind, text) => devTrace(null, kind, text))
          const addr = server.address()
          const actual = typeof addr === 'object' && addr ? addr.port : port
          resolve({ port: actual, url: `http://${HOST}:${actual}` })
        })
      })
    },
    close() {
      return new Promise((resolve) => {
        live?.close()
        sonnet?.close()
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

/** Start from the process environment and argv. */
export async function start(argv: readonly string[] = process.argv.slice(2), env: Env = process.env): Promise<BoardServer> {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const serveDist = argv.includes('--serve-dist') ? path.resolve(here, '..', 'dist') : false
  const portEnv = Number(env.BOARD_PORT)
  const port = Number.isInteger(portEnv) && portEnv > 0 && portEnv < 65536 ? portEnv : DEFAULT_PORT
  const board = createServer({ env, serveDist })
  const { url } = await board.listen(port)
  console.log(
    `[server] ${url} mode=${board.status.mode} provider=${board.status.providerLabel}${serveDist ? ' static=dist' : ''}`,
  )
  return board
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  start().catch((err: unknown) => {
    const code = (err as NodeJS.ErrnoException | null)?.code
    console.error(code === 'EADDRINUSE' ? '[server] The port is already in use. Set BOARD_PORT.' : '[server] Failed to start.')
    process.exit(1)
  })
}
