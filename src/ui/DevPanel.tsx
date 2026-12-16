/**
 * Developer panel: what the model is doing (its thinking, raw answer, tool use) and every
 * error, server- and browser-side, on the same screen. Toggle with ` (backtick) or the
 * small icon at bottom left. Server events need the bridge started with BOARD_DEV=1.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { TraceEvent, TraceKind } from '../../shared/contracts.ts'
import { subscribe as subscribeEditor, getState } from '../editor/store.ts'

type Entry = Omit<TraceEvent, 'seq'> & { id: string; source: 'server' | 'browser' }

let entries: Entry[] = []
let open = false
let unseenErrors = 0
type ServerState = 'connecting' | 'on' | 'off'
let serverState = 'connecting' as ServerState
let localSeq = 0
const listeners = new Set<() => void>()
let snapshot: { entries: Entry[]; open: boolean; unseenErrors: number; serverState: ServerState } = { entries, open, unseenErrors, serverState }
const emit = () => {
  snapshot = { entries, open, unseenErrors, serverState }
  for (const l of listeners) l()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function pushEntry(e: Omit<Entry, 'id'>): void {
  entries = [...entries.slice(-499), { ...e, id: `${e.source}-${e.t}-${++localSeq}` }]
  if (e.kind === 'error' && !open) unseenErrors++
  emit()
}
export function toggleDevPanel(force?: boolean): void {
  open = force ?? !open
  if (open) unseenErrors = 0
  emit()
}
export const isDevPanelOpen = () => open

let started = false
/** Start collecting: server event stream, browser errors and failed asks. */
export function startDevCapture(): void {
  if (started || typeof window === 'undefined') return
  started = true
  const browser = (kind: TraceKind, text: string) => pushEntry({ t: Date.now(), runId: getState().run.runId, kind, text, source: 'browser' })
  window.addEventListener('error', (e) => browser('error', e.error?.stack ?? `${e.message} (${e.filename}:${e.lineno})`))
  window.addEventListener('unhandledrejection', (e) => browser('error', e.reason?.stack ?? String(e.reason)))
  let lastNotice: number | null = null
  subscribeEditor(() => {
    const n = getState().notice
    if (n && n.id !== lastNotice && n.tone === 'error') browser('error', `Shown on screen: ${n.code ? `${n.code}: ` : ''}${n.text}`)
    lastNotice = n?.id ?? null
  })

  if (typeof EventSource === 'undefined') return
  const es = new EventSource('/api/dev/events')
  let lastSeq = 0
  es.onopen = () => {
    serverState = 'on'
    emit()
  }
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data as string) as TraceEvent
    if (ev.seq <= lastSeq) return // backlog replayed after a reconnect
    lastSeq = ev.seq
    pushEntry({ t: ev.t, runId: ev.runId, kind: ev.kind, text: ev.text, source: 'server' })
  }
  es.onerror = () => {
    if (serverState !== 'on') {
      // 404 (dev mode off) or bridge down: stop retrying, say so in the panel.
      serverState = 'off'
      es.close()
      emit()
    }
  }
}

const KIND_LABEL: Record<TraceKind, string> = { ask: 'Ask', thinking: 'Thinking', answer: 'Answer', tool: 'Tool', error: 'Error', info: 'Info' }
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function DevPanel() {
  const s = useSyncExternalStore(subscribe, () => snapshot)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [s.entries.length, s.open])

  if (!s.open) {
    return (
      <button className="dev-toggle" data-testid="dev-toggle" aria-label="Open developer panel (`)" title="Developer panel  `" onClick={() => toggleDevPanel(true)}>
        {'</>'}
        {s.unseenErrors > 0 && <span className="dev-badge" data-testid="dev-badge">{s.unseenErrors}</span>}
      </button>
    )
  }
  return (
    <aside className="dev-panel" data-testid="dev-panel" aria-label="Developer panel">
      <header>
        <strong>Developer</strong>
        <span className={`dev-conn ${s.serverState}`}>
          {s.serverState === 'on' ? 'Live' : s.serverState === 'off' ? 'Server trace off' : 'Connecting…'}
        </span>
        <button onClick={() => { entries = []; emit() }}>Clear</button>
        <button aria-label="Close developer panel" onClick={() => toggleDevPanel(false)}>×</button>
      </header>
      {s.serverState === 'off' && (
        <p className="dev-note">Showing browser errors only. Start the app with BOARD_DEV=1 to see the model's thinking and server errors.</p>
      )}
      <div className="dev-list" ref={list}>
        {s.entries.length === 0 && <p className="dev-note">Nothing yet. Ask something and the model's work shows up here.</p>}
        {s.entries.map((e) => (
          <div key={e.id} className={`dev-entry ${e.kind}`} data-kind={e.kind}>
            <div className="dev-meta">
              <span className="dev-kind">{KIND_LABEL[e.kind]}</span>
              <span>{time(e.t)}</span>
              {e.runId && <span>run {e.runId.slice(-5)}</span>}
              {e.source === 'browser' && <span>browser</span>}
            </div>
            <pre>{e.text}</pre>
          </div>
        ))}
      </div>
    </aside>
  )
}
