/** Board keyboard shortcuts (brief §4.2). Never fires while typing in a field. */
import { cancelRun, invoke, isRunning } from '../agent/run.ts'
import * as a from './actions.ts'
import { cancelGesture, hasGesture } from './pointer.ts'
import { getState, setState, type Tool } from './store.ts'
import { toggleDevPanel } from '../ui/DevPanel.tsx'
import { TALK_KEY, isListening, startListening, stopListening } from './voice.ts'

const TOOLS: Record<string, Tool> = { v: 'select', p: 'pen', s: 'shape', t: 'text', r: 'rect', o: 'ellipse', a: 'arrow' }

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || !el.tagName) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

export function onKeyDown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  const s = getState()
  if (s.dialog) {
    if (e.key === 'Escape') setState({ dialog: null })
    return
  }
  if (isTyping(e.target)) return // the board's own text editor handles its keys itself
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const done = () => e.preventDefault()

  if (mod && key === 'Enter') {
    done()
    if (!e.repeat) void invoke()
    return
  }
  if (key === 'Escape') {
    if (isListening()) { stopListening(false); return done() }
    if (cancelGesture()) return done()
    if (isRunning()) { cancelRun(); return done() }
    if (s.who) return setState({ who: false })
    if (s.tool !== 'select') return setState({ tool: 'select' })
    if (s.selection.length) return a.select([], false)
    return
  }
  if (hasGesture()) return
  if (mod) {
    if (key === 'z') { done(); return e.shiftKey ? a.redoAction() : a.undoAction() }
    if (key === 'y') { done(); return a.redoAction() }
    if (key === 'g') { done(); return e.shiftKey ? a.ungroupSelection() : a.groupSelection() }
    if (key === 'd') { done(); return a.duplicateSelection() }
    if (key === 'a') { done(); return a.selectAll() }
    if (key === '=' || key === '+') { done(); return a.zoomBy(1.2) }
    if (key === '-') { done(); return a.zoomBy(1 / 1.2) }
    if (key === '0') { done(); return setState({ camera: { ...s.camera, zoom: 1 } }) }
    return
  }
  if (e.altKey) return
  if (e.shiftKey && e.code === 'Digit1') { done(); return a.fitAll() }
  if (e.shiftKey && e.code === 'Digit2') { done(); return a.fitSelection() }
  if (key === '`') { done(); return toggleDevPanel() }
  if (key === TALK_KEY && !e.shiftKey) { done(); if (!e.repeat) startListening(); return }
  if (key === ' ') { done(); if (!s.spaceHeld) setState({ spaceHeld: true }); return }
  if (key === 'Delete' || key === 'Backspace') { done(); return a.deleteSelection() }
  if (key === '+' || key === '=') return a.zoomBy(1.2)
  if (key === '-' || key === '_') return a.zoomBy(1 / 1.2)
  if (key.startsWith('Arrow') && s.selection.length) {
    done()
    const d = e.shiftKey ? 16 : 2
    return a.nudge(key === 'ArrowLeft' ? -d : key === 'ArrowRight' ? d : 0, key === 'ArrowUp' ? -d : key === 'ArrowDown' ? d : 0)
  }
  if (key === 'Enter' && s.selection.length === 1 && s.board.items[s.selection[0]!]?.kind === 'text') { done(); return a.startEditItem(s.selection[0]!) }
  const tool = e.shiftKey ? undefined : TOOLS[key]
  if (tool) { done(); a.setTool(tool) }
}

export function onKeyUp(e: KeyboardEvent): void {
  if (e.key.toLowerCase() === TALK_KEY && isListening()) stopListening(true)
  if (e.key === ' ' && getState().spaceHeld) setState({ spaceHeld: false })
}
export function onBlur(): void {
  // Modifier state is unknowable after focus loss.
  cancelGesture()
  if (isListening()) stopListening(false)
  if (getState().spaceHeld) setState({ spaceHeld: false })
}
