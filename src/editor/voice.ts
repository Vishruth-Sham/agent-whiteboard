/**
 * Hold-to-talk: hold M on the board, speak, release to ask. The words become a text on
 * the board under the pointer (or mid-view) and are asked exactly as if typed and sent
 * with ⌘/Ctrl Enter. Uses the browser's Web Speech API.
 */
import { invoke } from '../agent/run.ts'
import { liveAsk } from '../agent/live.ts'
import { toWorld } from '../board/geometry.ts'
import { DEFAULT_TEXT_WIDTH, setDraft, startTextAt } from './actions.ts'
import { getState, notify, setState, viewportWorld } from './store.ts'

export const TALK_KEY = 'm'

type Rec = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type RecCtor = new () => Rec

export function recognitionCtor(w: unknown = globalThis): RecCtor | null {
  const g = w as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null
}

let rec: Rec | null = null
let finalText = ''
let interimText = ''
let releasing = false
let stopping = false
let lastPointer: { x: number; y: number } | null = null

if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => { lastPointer = { x: e.clientX, y: e.clientY } }, { passive: true })
}

const spoken = () => `${finalText} ${interimText}`.replace(/\s+/g, ' ').trim()
/** True from key-down until the key is released or the take is cancelled. */
export const isListening = () => !!rec && !stopping

/** Where the spoken text goes: under the pointer if it is on the board, else mid-view. */
export function placeFor(pointer: { x: number; y: number } | null, boardRect: DOMRect | null): { x: number; y: number } {
  const s = getState()
  if (pointer && boardRect && pointer.x >= boardRect.left && pointer.x <= boardRect.right && pointer.y >= boardRect.top && pointer.y <= boardRect.bottom) {
    return toWorld(s.camera, { x: pointer.x - boardRect.left, y: pointer.y - boardRect.top })
  }
  const v = viewportWorld(s)
  return { x: v.x + v.w / 2 - DEFAULT_TEXT_WIDTH / 2, y: v.y + v.h / 2 - 20 }
}

export function startListening(): void {
  if (rec) return
  const Ctor = recognitionCtor()
  if (!Ctor) {
    notify({ tone: 'error', text: 'Speech input needs a browser with speech recognition, such as Chrome or Safari.', actions: ['dismiss'] })
    return
  }
  finalText = ''
  interimText = ''
  releasing = false
  stopping = false
  const r = new Ctor()
  r.continuous = true
  r.interimResults = true
  r.lang = navigator.language || 'en-US'
  r.onresult = (e) => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i]!
      if (res.isFinal) finalText += ` ${res[0]!.transcript}`
      else interim += res[0]!.transcript
    }
    interimText = interim
    setState({ listening: spoken() })
  }
  r.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      notify({ tone: 'error', text: 'Microphone access is blocked. Allow it for this page, then hold M again.', actions: ['dismiss'] })
    } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
      notify({ tone: 'error', text: "Couldn't hear that. Hold M and try again.", actions: ['dismiss'] })
    }
  }
  r.onend = () => {
    const text = spoken()
    const send = releasing
    rec = null
    setState({ listening: null })
    if (send && text) askSpoken(text)
  }
  rec = r
  setState({ listening: '' })
  try {
    r.start()
  } catch {
    rec = null
    setState({ listening: null })
  }
}

/** Release: stop listening; the final words are asked once the recognizer settles. */
export function stopListening(send = true): void {
  if (!rec || stopping) return
  stopping = true
  releasing = send
  if (send) rec.stop()
  else rec.abort()
}

export function askSpoken(text: string): void {
  // With the live collaborator, speech is just speech: nothing is typed onto the board.
  const st = getState().status
  let consent = false
  try { consent = localStorage.getItem('wb.liveConsent') === '1' } catch { /* storage may be unavailable */ }
  if (st?.realtime && (st.mode !== 'live' || consent)) return void liveAsk({ said: text, voice: true })
  const board = document.querySelector('.board')
  startTextAt(placeFor(lastPointer, board ? board.getBoundingClientRect() : null))
  setDraft(text)
  void invoke()
}
