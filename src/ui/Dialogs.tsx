/** Settings, send preview, object list and first-live-use consent. Controls only. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AskRequest } from '../../shared/contracts.ts'
import { ERROR_COPY, LIMITS } from '../../shared/contracts.ts'
import { grantLiveConsent, previewRequest, refreshStatus } from '../agent/run.ts'
import { COLLABORATOR_LABEL, getCollaborator, getFallback, setCollaborator, setFallback } from '../agent/live.ts'
import { COLLABORATORS, type Collaborator } from '../../shared/live.ts'
import { defaultVoice, getVoiceName, setVoiceName, speak, voices } from '../agent/speech.ts'
import * as a from '../editor/actions.ts'
import { setState, useEditor } from '../editor/store.ts'

function Dialog({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('button,textarea,input'))?.focus()
    return () => prev?.focus?.()
  }, [])
  return (
    <div className="scrim" onPointerDown={(e) => { if (e.target === e.currentTarget) setState({ dialog: null }) }}>
      <div className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={() => setState({ dialog: null })}>×</button>
        </header>
        {children}
      </div>
    </div>
  )
}

const PRIVACY = 'Nothing leaves this computer until you press Ask. In Live mode, each Ask sends only the focused part of the board (its text, object outlines and a rendered image of that region) plus your starting-point note to the configured provider. Demo mode sends nothing off this machine.'

function Settings() {
  const note = useEditor((s) => s.note)
  const status = useEditor((s) => s.status)
  useEffect(() => { void refreshStatus() }, [])
  const mode = status?.mode
  return (
    <Dialog title="Settings">
      <section>
        <label htmlFor="note"><strong>Starting point</strong> <span className="muted">optional</span></label>
        <p className="muted">One short note about what you already know. It is a fallback: what you show on the board counts for more.</p>
        <textarea id="note" data-autofocus rows={3} maxLength={LIMITS.startingPointChars} value={note} placeholder="e.g. Comfortable with vectors, SQL and Python. Derive ML equations with small numbers." onChange={(e) => a.setNote(e.target.value)} />
        <div className="row"><span className="muted">{note.length}/{LIMITS.startingPointChars}</span>{note && <button className="link" onClick={() => a.setNote('')}>Remove note</button>}</div>
      </section>
      {status?.realtime && <ModelSettings />}
      <section>
        <strong>Provider</strong>
        <p data-testid="provider-detail">
          {!status && 'The local bridge is not reachable. Start the app with npm run dev.'}
          {mode === 'demo' && 'Demo. A deterministic fixture that only knows the Q/V attention walkthrough. It is not AI and is labelled Demo wherever it writes.'}
          {mode === 'live' && `Live. Answers come from ${status?.providerName}.`}
          {mode === 'unavailable' && 'Live AI is selected but not configured. No answers will be simulated.'}
        </p>
        {status?.detail && <p className="muted">{status.detail}</p>}
        {mode !== 'live' && <p className="muted">To use a live model, set <code>BOARD_PROVIDER=claude</code> and provider credentials in the server environment, then restart. See the README. Credentials never enter the browser.</p>}
        <p className="muted">{PRIVACY}</p>
      </section>
    </Dialog>
  )
}

/** Which model draws, and who takes over when it errors or hits its usage limit before drawing. */
function ModelSettings() {
  const [main, setMain] = useState<Collaborator>(getCollaborator)
  const [backup, setBackup] = useState<Collaborator | 'none'>(getFallback)
  const pickMain = (c: Collaborator) => {
    setCollaborator(c)
    setMain(c)
    if (backup === c) { const other = COLLABORATORS.find((x) => x !== c)!; setFallback(other); setBackup(other) }
  }
  return (
    <section>
      <strong>Models</strong>
      <p className="muted">The main model draws. If it fails or hits its usage limit before drawing anything, the backup takes the same turn, and a model at its limit is skipped for 10 minutes.</p>
      <div className="row">
        <label>Main <select aria-label="Main model" data-testid="main-model" value={main} onChange={(e) => pickMain(e.target.value as Collaborator)}>
          {COLLABORATORS.map((c) => <option key={c} value={c}>{COLLABORATOR_LABEL[c]}</option>)}
        </select></label>
        <label>Backup <select aria-label="Backup model" data-testid="backup-model" value={backup === main ? 'none' : backup} onChange={(e) => { const c = e.target.value as Collaborator | 'none'; setFallback(c); setBackup(c) }}>
          {COLLABORATORS.filter((c) => c !== main).map((c) => <option key={c} value={c}>{COLLABORATOR_LABEL[c]}</option>)}
          <option value="none">None</option>
        </select></label>
      </div>
      <VoiceSetting />
    </section>
  )
}

/** The one voice the collaborator speaks in, so its accent doesn't change from turn to turn. */
function VoiceSetting() {
  const [list, setList] = useState(voices)
  const [name, setName] = useState(getVoiceName)
  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return
    const on = () => setList(voices())
    speechSynthesis.addEventListener?.('voiceschanged', on)
    return () => speechSynthesis.removeEventListener?.('voiceschanged', on)
  }, [])
  const english = list.filter((v) => v.lang.startsWith('en'))
  if (!english.length) return null
  const def = defaultVoice(list)
  return (
    <div className="row">
      <label>Voice <select aria-label="Voice" data-testid="voice" value={name ?? ''} onChange={(e) => { const n = e.target.value || null; setVoiceName(n); setName(n); speak('Hi, this is how I sound.') }}>
        <option value="">Default{def ? ` (${def.name})` : ''}</option>
        {english.map((v) => <option key={v.voiceURI} value={v.name}>{v.name} · {v.lang}</option>)}
      </select></label>
    </div>
  )
}

function Consent() {
  const name = useEditor((s) => s.status?.providerName ?? 'the provider')
  return (
    <Dialog title="Send to a live model?">
      <p>This is the first Live request from this browser. {PRIVACY}</p>
      <p className="muted">Provider: {name}. You can inspect exactly what is sent with “Preview what is sent” in the document menu.</p>
      <div className="row end">
        <button className="btn" onClick={() => setState({ dialog: null })}>Cancel</button>
        <button className="btn primary" data-autofocus onClick={grantLiveConsent}>Send</button>
      </div>
    </Dialog>
  )
}

function Preview() {
  const note = useEditor((s) => s.note)
  const [res, setRes] = useState<{ request?: AskRequest; error?: string } | null>(null)
  useEffect(() => {
    let live = true
    void previewRequest().then((r) => { if (live) setRes(r.ok ? { request: r.request } : { error: ERROR_COPY[r.code] }) })
    return () => { live = false }
  }, [])
  const req = res?.request
  return (
    <Dialog title="What would be sent" wide>
      {!res && <p className="muted">Building the snapshot…</p>}
      {res?.error && <p data-testid="preview-error">{res.error}</p>}
      {req && (
        <div data-testid="preview">
          <p className="muted">Built by the same code as a real Ask, from the current selection and recent work. Nothing has been sent.</p>
          <p>Focus: <strong>{req.focus.mode}</strong> · {req.focus.primaryIds.length} primary · {req.objects.length} objects · {req.crops.length} image{req.crops.length > 1 ? 's' : ''}{req.omittedSupportCount ? ` · ${req.omittedSupportCount} supporting objects omitted` : ''}</p>
          <div className="crops">
            {req.crops.map((c, i) => <img key={i} alt={`Image ${i + 1} sent to the model`} src={`data:image/png;base64,${c.pngBase64}`} style={{ aspectRatio: `${c.width}/${c.height}` }} data-testid="preview-crop" />)}
          </div>
          <p><strong>Starting-point note:</strong> {note.trim() ? note : <span className="muted">none</span>}</p>
          <details open>
            <summary>Objects ({req.objects.length})</summary>
            <ul className="objs" data-testid="preview-objects">
              {req.objects.map((o) => <li key={o.id}><code>{o.kind}</code> {req.focus.primaryIds.includes(o.id) ? <em>focus</em> : null} {o.source ?? <span className="muted">(pixels only)</span>}</li>)}
            </ul>
          </details>
          <details>
            <summary>Full scene JSON (images omitted)</summary>
            <pre data-testid="preview-json">{JSON.stringify({ ...req, crops: req.crops.map((c) => ({ ...c, pngBase64: `<${c.pngBase64.length} base64 chars>` })) }, null, 2)}</pre>
          </details>
        </div>
      )}
    </Dialog>
  )
}

function Objects() {
  const board = useEditor((s) => s.board)
  const rows = board.order.map((id) => board.items[id]!).map((it) => ({
    id: it.id,
    label: it.kind === 'text' ? it.source.replace(/\s+/g, ' ').slice(0, 80) : it.kind === 'arrow' ? `Arrow${it.label ? `: ${it.label}` : ''}` : it.kind === 'ink' ? 'Freehand stroke' : it.kind === 'rect' ? 'Rectangle' : 'Ellipse',
    by: it.createdBy === 'agent' ? (it.attribution.origin.providerLabel ?? 'Claude') : 'you',
  }))
  return (
    <Dialog title="Objects on this board">
      {!rows.length && <p className="muted">The board is empty.</p>}
      <ul className="objlist">
        {rows.map((r) => (
          <li key={r.id}>
            <button onClick={() => { a.select([r.id], true); a.fitIds([r.id]); setState({ dialog: null }); document.querySelector<HTMLElement>('.board')?.focus() }}>
              <span>{r.label}</span><span className="muted">by {r.by}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}

export function Dialogs() {
  const d = useEditor((s) => s.dialog)
  if (d === 'settings') return <Settings />
  if (d === 'preview') return <Preview />
  if (d === 'objects') return <Objects />
  if (d === 'consent') return <Consent />
  return null
}
