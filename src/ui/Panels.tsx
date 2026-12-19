/** Floating controls. None of these is a surface for answers: answers only ever land on the board. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cancelRun, invoke, showResult } from '../agent/run.ts'
import { getCollaborator, setCollaborator } from '../agent/live.ts'
import { getTheme, setTheme } from '../render/theme.ts'
import { getLook, setLook } from '../render/sketch.ts'
import type { Collaborator } from '../../shared/live.ts'
import * as a from '../editor/actions.ts'
import { notify, setState, useEditor, type NoticeAction, type Tool } from '../editor/store.ts'

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const MOD = isMac ? '⌘' : 'Ctrl'

const I = ({ children }: { children: ReactNode }) => (
  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const TOOLS: Array<{ tool: Tool; name: string; key: string; icon: ReactNode }> = [
  { tool: 'select', name: 'Select', key: 'V', icon: <I><path d="M4 3l4.6 13 2-5.3 5.4-2z" /></I> },
  { tool: 'pen', name: 'Draw', key: 'P', icon: <I><path d="M3 17l1-4L14 3l3 3L7 16z" /><path d="M12.5 4.5l3 3" /></I> },
  { tool: 'shape', name: 'Shape pen', key: 'S', icon: <I><path d="M3.5 9.5c0-3 2-5 5.2-5s5.3 1.6 5.3 4.6" /><rect x="9" y="10" width="7.5" height="6" rx="1" /><path d="M3 14l2.5 2.5L9 12" /></I> },
  { tool: 'text', name: 'Text', key: 'T', icon: <I><path d="M4 5V4h12v1M10 4v12M8 16h4" /></I> },
  { tool: 'rect', name: 'Rectangle', key: 'R', icon: <I><rect x="3.5" y="5" width="13" height="10" rx="1.5" /></I> },
  { tool: 'ellipse', name: 'Ellipse', key: 'O', icon: <I><ellipse cx="10" cy="10" rx="6.8" ry="5.2" /></I> },
  { tool: 'arrow', name: 'Arrow', key: 'A', icon: <I><path d="M4 16L16 4M9 4h7v7" /></I> },
]

export function Toolbar() {
  const tool = useEditor((s) => s.tool)
  return (
    <div className="panel toolbar" role="toolbar" aria-label="Tools">
      {TOOLS.map((t) => (
        <button key={t.tool} className="icon" aria-label={`${t.name} (${t.key})`} aria-pressed={tool === t.tool} data-tip={`${t.name} · ${t.key}`} onClick={() => a.setTool(t.tool)}>
          {t.icon}
        </button>
      ))}
    </div>
  )
}

const PHASE: Record<string, string> = { preparing: 'Preparing', requesting: 'Asking', validating: 'Checking', placing: 'Placing', done: 'Done', stopped: 'Stopped' }

export function InvokePanel() {
  const run = useEditor((s) => s.run)
  const status = useEditor((s) => s.status)
  const busy = run.phase !== 'idle' && run.phase !== 'done' && run.phase !== 'stopped'
  const mode = status?.mode ?? 'unavailable'
  const agentLabel = useEditor((s) => s.agentLabel)
  const label = (status?.realtime && agentLabel) || (status?.providerLabel ?? 'AI')
  const chip = mode === 'demo' ? 'Demo' : mode === 'live' ? 'Live' : 'Unavailable'
  const phaseText = run.phase === 'requesting' ? `Asking ${label}` : status?.realtime && run.phase === 'placing' ? 'Drawing' : PHASE[run.phase]
  return (
    <div className="panel invoke">
      <button className={`chip ${mode}`} onClick={() => setState({ dialog: 'settings' })} aria-label={`Provider: ${chip}. Open settings`} data-testid="provider-chip">
        {chip}
      </button>
      {status?.realtime && <CollaboratorPicker />}
      {run.phase !== 'idle' && <span className="phase" role="status" data-testid="run-phase">{phaseText}</span>}
      {busy ? (
        <button className="btn stop" onClick={() => cancelRun()} aria-label="Stop (Escape)">Stop <kbd>Esc</kbd></button>
      ) : (
        <button className="btn primary" onClick={() => void invoke()} aria-label={`Ask about the board (${MOD}+Enter)`} data-testid="invoke">
          Ask <kbd>{MOD} ↵</kbd>
        </button>
      )}
    </div>
  )
}

/** Which model draws: Codex, or Sonnet through the Claude Code login. */
function CollaboratorPicker() {
  const [who, set] = useState<Collaborator>(getCollaborator)
  useEffect(() => {
    const sync = () => set(getCollaborator())
    window.addEventListener('wb-collaborator', sync)
    return () => window.removeEventListener('wb-collaborator', sync)
  }, [])
  return (
    <select className="chip collaborator" aria-label="Collaborator" value={who} data-testid="collaborator" onChange={(e) => { const c = e.target.value as Collaborator; setCollaborator(c); set(c) }}>
      <option value="codex">Codex</option>
      <option value="sonnet">Sonnet</option>
    </select>
  )
}

export function ZoomPanel() {
  const zoom = useEditor((s) => s.camera.zoom)
  return (
    <div className="panel zoom" role="group" aria-label="Zoom">
      <button className="icon" aria-label="Zoom out" onClick={() => a.zoomBy(1 / 1.2)}>−</button>
      <button className="pct" aria-label="Reset zoom to 100%" onClick={() => a.zoomBy(1 / zoom)}>{Math.round(zoom * 100)}%</button>
      <button className="icon" aria-label="Zoom in" onClick={() => a.zoomBy(1.2)}>+</button>
      <button className="pct" aria-label="Fit all (Shift+1)" onClick={() => a.fitAll()}>Fit</button>
    </div>
  )
}

const SAVE_TEXT = { saved: 'Saved', saving: 'Saving…', dirty: 'Saving…', failed: 'Not saved', conflict: 'Changed elsewhere' } as const

export function DocMenu() {
  const [open, setOpen] = useState(false)
  const title = useEditor((s) => s.board.title)
  const save = useEditor((s) => s.save)
  const canUndo = useEditor((s) => s.history.undo.length > 0)
  const canRedo = useEditor((s) => s.history.redo.length > 0)
  const file = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', esc) }
  }, [open])
  const item = (label: string, fn: () => void, extra?: { disabled?: boolean; hint?: string }) => (
    <button role="menuitem" disabled={extra?.disabled} onClick={() => { setOpen(false); fn() }}>
      <span>{label}</span>{extra?.hint && <kbd>{extra.hint}</kbd>}
    </button>
  )
  return (
    <div className="panel doc" ref={root}>
      <button className="doc-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Document menu" onClick={() => setOpen(!open)} data-testid="doc-menu">
        <I><path d="M4 6h12M4 10h12M4 14h12" /></I>
        <span className="title">{title}</span>
        <span className={`save ${save}`} data-testid="save-state" data-state={save}>{SAVE_TEXT[save]}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          {item('Rename…', () => { const t = window.prompt('Board title', title); if (t !== null) a.renameBoard(t) })}
          {item('New board', () => void a.newBoard())}
          {item(getTheme() === 'dark' ? 'Light board' : 'Dark board', () => setTheme(getTheme() === 'dark' ? 'light' : 'dark'))}
          {item(getLook() === 'sketch' ? 'Clean lines' : 'Hand-drawn lines', () => setLook(getLook() === 'sketch' ? 'clean' : 'sketch'))}
          <hr />
          {item('Undo', a.undoAction, { disabled: !canUndo, hint: `${MOD} Z` })}
          {item('Redo', a.redoAction, { disabled: !canRedo, hint: `${MOD} ⇧ Z` })}
          <hr />
          {item('Export JSON', a.exportBoard)}
          {item('Import JSON…', () => file.current?.click())}
          <hr />
          {item('Preview what is sent', () => setState({ dialog: 'preview' }))}
          {item('Object list', () => setState({ dialog: 'objects' }))}
          {item('Settings', () => setState({ dialog: 'settings' }))}
        </div>
      )}
      <input ref={file} type="file" accept="application/json,.json" hidden data-testid="import-input" onChange={async (e) => {
        const f = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (f) await a.importText(await f.text())
      }} />
    </div>
  )
}

const ACTION_LABEL: Record<NoticeAction, string> = { retry: 'Retry', settings: 'Open settings', export: 'Export JSON', show: 'Show result', reload: 'Reload', dismiss: 'Dismiss' }

export function NoticeBar() {
  const n = useEditor((s) => s.notice)
  useEffect(() => {
    if (!n || n.sticky || n.tone === 'error') return
    const t = setTimeout(() => notify(null), n.actions.includes('show') ? 12000 : 4500)
    return () => clearTimeout(t)
  }, [n])
  if (!n) return null
  const act = (x: NoticeAction) => {
    if (x === 'retry') { notify(null); if (n.code === 'SAVE_FAILED') a.saver.retry(); else void invoke() }
    else if (x === 'settings') { notify(null); setState({ dialog: 'settings' }) }
    else if (x === 'export') a.exportBoard()
    else if (x === 'show') showResult()
    else if (x === 'reload') location.reload()
    else notify(null)
  }
  return (
    <div className={`notice ${n.tone}`} role={n.tone === 'error' ? 'alert' : 'status'} data-testid="notice" data-code={n.code}>
      <span>{n.text}</span>
      {n.actions.map((x) => <button key={x} onClick={() => act(x)}>{ACTION_LABEL[x]}</button>)}
    </div>
  )
}

export function Hint() {
  const empty = useEditor((s) => s.board.order.length === 0 && !s.editing && !s.preview && s.ready)
  if (!empty) return null
  return <div className="hint" data-testid="hint">Draw or type anywhere. Press {MOD === '⌘' ? '⌘ Enter' : 'Ctrl Enter'} to ask, or hold M to speak.</div>
}

/** What the live collaborator says out loud, and what it heard: a quiet line, never a chat panel. */
export function Say() {
  const say = useEditor((s) => s.say)
  const heard = useEditor((s) => s.heard)
  const listening = useEditor((s) => s.listening)
  const label = useEditor((s) => (s.status?.realtime && s.agentLabel) || (s.status?.providerLabel ?? 'AI'))
  if (listening !== null || (!say && !heard)) return null
  return (
    <div className={`listening say${say ? '' : ' heard'}`} data-testid="say" role="status">
      <span className="say-who">{say ? label : 'You'}</span>
      <span className="say-text">{say ?? heard}</span>
    </div>
  )
}

export function Listening() {
  const text = useEditor((s) => s.listening)
  if (text === null) return null
  return (
    <div className="listening" data-testid="listening" role="status">
      <span className="listening-dot" aria-hidden="true" />
      <span className="listening-text">{text || 'Listening… release M to ask'}</span>
    </div>
  )
}
