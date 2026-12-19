import { useEffect } from 'react'
import { previewRequest, refreshStatus } from './agent/run.ts'
import { getCollaborator, tidyBoard, liveAsk, setCollaborator } from './agent/live.ts'
import { env, fitAll, saver } from './editor/actions.ts'
import { arrowLabelBox, arrowPoints, boundsOf } from './board/geometry.ts'
import { onBlur, onKeyDown, onKeyUp } from './editor/keyboard.ts'
import { getState, notify, setState, subscribe, useEditor } from './editor/store.ts'
import type { Id, Rect } from './board/types.ts'
import { renderCrop } from './render/crop.ts'
import { bumpFonts, getFontVersion, onFontsChanged } from './render/measure.ts'
import { getMeta, loadCurrent, setMeta } from './storage/db.ts'
import { BoardView } from './ui/BoardView.tsx'
import { Dialogs } from './ui/Dialogs.tsx'
import { DevPanel, startDevCapture } from './ui/DevPanel.tsx'
import { DocMenu, Hint, InvokePanel, Listening, NoticeBar, Say, Toolbar, ZoomPanel } from './ui/Panels.tsx'

async function boot(): Promise<void> {
  try {
    const [loaded, note] = await Promise.all([loadCurrent(), getMeta<string>('note')])
    if (loaded.kind === 'ok') {
      saver.adopt(loaded.board, true)
      setState({ board: loaded.board, note: note ?? '', ...(loaded.view ? { camera: loaded.view } : {}) })
      if (!loaded.view) fitAll()
    } else {
      saver.adopt(getState().board, false)
      setState({ note: note ?? '' })
      // A stored board that fails validation is left untouched in the database.
      if (loaded.kind === 'damaged') notify({ tone: 'error', text: `The saved board couldn't be opened (${loaded.reason}) It is still stored; a new board was started.`, actions: ['dismiss'], sticky: true })
    }
  } catch {
    notify({ tone: 'error', text: "Local storage isn't available. Changes won't be saved. Export a copy.", actions: ['export', 'dismiss'], code: 'SAVE_FAILED', sticky: true })
  }
  setState({ ready: true })
  void refreshStatus()
}

export function App() {
  const announce = useEditor((s) => s.announce)
  useEffect(() => {
    startDevCapture()
    void boot()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    // The bridge may have restarted with new abilities (live drawing) while this page was in the background.
    const onFocus = () => void refreshStatus()
    window.addEventListener('focus', onFocus)
    const flush = () => { if (document.visibilityState === 'hidden') void saver.flush() }
    document.addEventListener('visibilitychange', flush)
    const offFonts = onFontsChanged(() => setState({ fontVersion: getFontVersion() }))
    void document.fonts?.ready.then(bumpFonts)
    document.fonts?.addEventListener?.('loadingdone', bumpFonts)
    // Persist the view separately from the document, debounced.
    // `cam` starts null so the first view is stored too: a board that was never panned reopens where it was left, not re-fitted.
    let cam: ReturnType<typeof getState>['camera'] | null = null, t: ReturnType<typeof setTimeout> | undefined
    const offView = subscribe(() => {
      const s = getState()
      if (s.camera === cam || !s.ready) return
      cam = s.camera
      clearTimeout(t)
      t = setTimeout(() => void setMeta(`view:${getState().board.id}`, getState().camera).catch(() => undefined), 400)
    })
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', flush)
      document.fonts?.removeEventListener?.('loadingdone', bumpFonts)
      offFonts()
      offView()
    }
  }, [])
  return (
    <>
      <BoardView />
      <Hint />
      <DocMenu />
      <Toolbar />
      <InvokePanel />
      <ZoomPanel />
      <Listening />
      <Say />
      <NoticeBar />
      <Dialogs />
      <DevPanel />
      <div className="sr-only" aria-live="polite" data-testid="announce">{announce}</div>
    </>
  )
}

/** Where everything on the board actually is, measured as rendered. For the eval harness's layout checks. */
function boardLayout() {
  const { board } = getState()
  return board.order.map((id) => {
    const it = board.items[id]!
    const line = it.kind === 'ink' ? it.points : it.kind === 'arrow' ? arrowPoints(it, board, env.measurer) : null
    const label = it.kind === 'arrow' && line ? arrowLabelBox(it, line, env.measurer) : null
    return {
      id, kind: it.kind, by: it.createdBy, group: it.groupId ?? null, b: boundsOf(it, board, env.measurer),
      ...(it.kind === 'text' ? { text: it.source } : {}), ...(line ? { line } : {}), ...(label ? { label } : {}),
      ...(it.kind === 'arrow' ? { ends: [it.from, it.to].map((e) => (e.type === 'point' ? null : e.itemId)) } : {}),
      ...(it.kind === 'ink' ? { filled: !!it.style.fill } : {}),
    }
  })
}

// Read-only hooks for browser tests and debugging. No credentials or model output live here.
;(window as unknown as { __wb: unknown }).__wb = { getState, previewRequest, liveAsk, setCollaborator, getCollaborator, tidyBoard, renderCrop: (ids: Id[], rect: Rect, annotate = true) => renderCrop(getState().board, ids, rect, { annotate }), layout: boardLayout }
