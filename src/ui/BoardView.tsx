/** The canvas: one transformed world (SVG vectors + HTML text) and screen-space chrome above it. */
import { ink, tint } from '../render/theme.ts'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { translateItem } from '../board/commands.ts'
import { arrowLabelBox, arrowPoints, boundsOf, intersects, pad, toScreen, union, type Camera } from '../board/geometry.ts'
import { AGENT, type Board, type Id, type Item, type Rect, type TextItem } from '../board/types.ts'
import { commitEditing, cancelEditing, env, getDraft, setDraft, setEditingRectProvider } from '../editor/actions.ts'
import { HANDLE_PX, handlesFor, onPointerCancel, onPointerDown, onPointerMove, onPointerUp, onWheel } from '../editor/pointer.ts'
import { getState, setState, useEditor, viewportWorld, type Preview } from '../editor/store.ts'
import { invoke, showResult } from '../agent/run.ts'
import { textClass, textInnerHtml } from '../render/measure.ts'
import { FONT_STACK } from '../render/styles.ts'
import { arrowSvg, inkPath, itemSvg } from '../render/svg.ts'
import { freehandPath, getLook } from '../render/sketch.ts'
import { describeSelection } from './provenance.ts'

const svgCache = new WeakMap<Item, string>()
function vectorMarkup(it: Item, board: Board): string {
  if (it.kind === 'arrow') return itemSvg(it, board, env.measurer)
  let s = svgCache.get(it)
  if (s === undefined) {
    s = itemSvg(it, board, env.measurer)
    svgCache.set(it, s)
  }
  return s
}

// A mark the live collaborator is drawing right now strokes itself in: pathLength lets one CSS rule animate any shape.
const Vector = memo(function Vector({ markup, fresh }: { markup: string; fresh?: boolean }) {
  return <g className={fresh ? 'draw-in' : undefined} dangerouslySetInnerHTML={{ __html: fresh ? markup.replace(/<(path|rect|ellipse) /g, '<$1 pathLength="1" ') : markup }} />
})

const TextNode = memo(function TextNode({ it, x, fresh }: { it: TextItem; x: number; v: number; fresh?: boolean }) {
  return (
    <div
      className={fresh ? `${textClass(it)} write-in` : textClass(it)}
      data-role={it.role}
      data-item={it.id}
      style={{ left: x, top: it.at.y, fontSize: it.fontSize, maxWidth: it.width, color: ink(it.style.ink), background: it.style.fill ? tint(it.style.fill) : undefined }}
      dangerouslySetInnerHTML={{ __html: textInnerHtml(it) }}
    />
  )
})

/** The board as it should be drawn right now: the document plus the uncommitted gesture preview. */
function withPreview(board: Board, pv: Preview | null): Board {
  if (!pv) return board
  if (pv.kind === 'move') {
    const items = { ...board.items }
    for (const id of pv.ids) if (items[id]) items[id] = translateItem(items[id]!, pv.dx, pv.dy)
    return { ...board, items }
  }
  if (pv.kind === 'resize') {
    const it = board.items[pv.id]
    if (!it) return board
    const next: Item = it.kind === 'rect' || it.kind === 'ellipse' ? { ...it, box: pv.box } : it.kind === 'text' ? { ...it, at: { x: pv.box.x, y: it.at.y }, width: Math.max(40, pv.box.w) } : it
    return { ...board, items: { ...board.items, [pv.id]: next } }
  }
  return board
}

let humanPointer = { x: -1000, y: -1000 }

function TextEditor() {
  const e = useEditor((s) => s.editing)!
  const ref = useRef<HTMLTextAreaElement>(null)
  const grow = () => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${el.scrollHeight}px`
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.value = getDraft()
    grow()
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
    setEditingRectProvider(() => (ref.current ? { x: e.at.x, y: e.at.y, w: e.width, h: ref.current.offsetHeight } : null))
    return () => setEditingRectProvider(() => null)
  }, [e.id]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <textarea
      ref={ref}
      className="wb-editor"
      aria-label={e.kind === 'label' ? 'Arrow label' : 'Board text'}
      spellCheck={false}
      rows={1}
      style={{ left: e.at.x, top: e.at.y, width: e.width, fontSize: e.fontSize, fontFamily: FONT_STACK }}
      onInput={(ev) => {
        setDraft(ev.currentTarget.value)
        grow()
      }}
      onKeyDown={(ev) => {
        // IME composition owns its keys.
        if (ev.nativeEvent.isComposing || ev.keyCode === 229) return
        ev.stopPropagation()
        if (ev.key === 'Escape') {
          ev.preventDefault()
          cancelEditing()
          document.querySelector<HTMLElement>('.board')?.focus()
        } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault()
          setDraft(ev.currentTarget.value)
          if (!ev.repeat) void invoke()
          document.querySelector<HTMLElement>('.board')?.focus()
        } else if (ev.key === 'Enter' && e.kind === 'label') {
          ev.preventDefault()
          commitEditing()
        }
      }}
      onBlur={() => {
        if (getState().editing?.id === e.id) commitEditing()
      }}
    />
  )
}

function rectStyle(r: Rect, cam: Camera) {
  const p = toScreen(cam, { x: r.x, y: r.y })
  return { x: p.x, y: p.y, width: r.w * cam.zoom, height: r.h * cam.zoom }
}

function Chrome({ board }: { board: Board }) {
  const s = useEditor((x) => x)
  const cam = s.camera
  const pv = s.preview
  const selected = (pv?.kind === 'marquee' ? pv.ids : s.selection).filter((id) => board.items[id])
  const boxes = selected.map((id) => ({ id, r: pad(boundsOf(board.items[id]!, board, env.measurer), 4 / cam.zoom) }))
  const all = union(boxes.map((b) => b.r))
  const hs = pv?.kind === 'marquee' || s.editing ? null : handlesFor(board, s.selection)
  const snap = pv?.kind === 'arrow' && pv.snapId && board.items[pv.snapId] ? pad(boundsOf(board.items[pv.snapId]!, board, env.measurer), 5 / cam.zoom) : null
  const hi = s.highlightIds.filter((id) => board.items[id]).map((id) => pad(boundsOf(board.items[id]!, board, env.measurer), 5 / cam.zoom))
  const whoAt = all && !pv && !s.editing ? toScreen(cam, { x: all.x + all.w, y: all.y }) : null
  const info = s.who && selected.length ? describeSelection(selected.map((id) => board.items[id]!)) : null
  return (
    <>
      <svg className="chrome" aria-hidden="true">
        {s.run.focusRects.map((r, i) => <rect key={`f${i}`} className="focus-outline" rx={8} {...rectStyle(r, cam)} />)}
        {hi.map((r, i) => <rect key={`h${i}`} className="flash" rx={5} {...rectStyle(r, cam)} />)}
        {boxes.map((b) => (
          <g key={b.id}>
            <rect className="sel" {...rectStyle(b.r, cam)} />
            {board.items[b.id]!.createdBy === 'agent' && <circle className="origin-mark" cx={toScreen(cam, b.r).x} cy={toScreen(cam, b.r).y} r={3} />}
          </g>
        ))}
        {all && boxes.length > 1 && <rect className="sel group" {...rectStyle(pad(all, 3 / cam.zoom), cam)} />}
        {snap && <rect className="snap" rx={6} {...rectStyle(snap, cam)} />}
        {pv?.kind === 'marquee' && <rect className="marquee" {...rectStyle(pv.box, cam)} />}
        {hs?.handles.map((h) => {
          const p = toScreen(cam, h.p)
          return <rect key={h.h} className="handle" x={p.x - HANDLE_PX / 2} y={p.y - HANDLE_PX / 2} width={HANDLE_PX} height={HANDLE_PX} />
        })}
      </svg>
      {whoAt && (
        <div className="who" style={{ left: Math.min(whoAt.x + 6, s.viewport.w - 40), top: Math.max(whoAt.y - 26, 56) }} onPointerDown={(e) => e.stopPropagation()}>
          <button className="who-btn" aria-label="Who changed this?" title="Who changed this?" aria-expanded={s.who} onClick={() => setState({ who: !s.who })}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.2" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M3 13.5c.6-2.6 2.5-3.8 5-3.8s4.4 1.2 5 3.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
          {info && (
            <div className="who-pop" role="status">
              <div className="who-title">{info.title}</div>
              <details>
                <summary>Recent actions</summary>
                {info.detail.map((d) => <div key={d}>{d}</div>)}
              </details>
            </div>
          )}
        </div>
      )}
    </>
  )
}

function AgentCursor() {
  const p = useEditor((s) => s.presence)
  const cam = useEditor((s) => s.camera)
  const vp = useEditor((s) => s.viewport)
  const [travel, setTravel] = useState(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const phase = p?.phase
  const at = p ? toScreen(cam, p.worldPoint) : null
  useEffect(() => {
    if (phase !== 'placing' || !at) return
    const from = last.current
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    // Short hops glide; long distances and reduced motion snap.
    if (from && !reduce && Math.hypot(from.x - at.x, from.y - at.y) < 900) {
      setTravel(true)
      const t = setTimeout(() => setTravel(false), 220)
      return () => clearTimeout(t)
    }
  }, [phase]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (at && phase !== 'placing') last.current = at
  })
  if (!p || !at) return null
  if (at.x < -20 || at.y < -20 || at.x > vp.w + 20 || at.y > vp.h + 20) return null
  const near = Math.hypot(humanPointer.x - (at.x + 60), humanPointer.y - (at.y + 24)) < 90
  return (
    <div className={`agent-cursor${p.phase === 'drawing' ? ' live' : ''}${p.phase === 'placing' ? ' mirror' : ''}${travel ? ' travel' : ''}${p.fading ? ' fading' : ''}${p.phase === 'waiting' ? ' waiting' : ''}`} style={{ transform: `translate(${at.x}px,${at.y}px)` }} aria-hidden="true" data-testid="agent-cursor" data-phase={p.phase}>
      <svg width="18" height="20" viewBox="0 0 18 20"><path d="M2 2l5.2 15 2.3-6.2 6.3-2.1z" fill="#fff" stroke="#234D86" strokeWidth="1.8" strokeLinejoin="round" /></svg>
      <span className={near ? 'flip' : ''}>{p.label}</span>
    </div>
  )
}

function EdgeIndicator({ board }: { board: Board }) {
  const s = useEditor((x) => x)
  const ids = s.resultIds.filter((id) => board.items[id])
  if (!ids.length) return null
  const b = union(ids.map((id) => boundsOf(board.items[id]!, board, env.measurer)))!
  const view = viewportWorld(s)
  if (intersects(pad(b, -Math.min(b.w, b.h) * 0.3), view)) return null
  const c = toScreen(s.camera, { x: b.x + b.w / 2, y: b.y + b.h / 2 })
  const x = Math.min(Math.max(c.x, 90), s.viewport.w - 90), y = Math.min(Math.max(c.y, 70), s.viewport.h - 60)
  return (
    <button className="edge" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()} onClick={() => showResult()}>
      Show result
    </button>
  )
}

export function BoardView() {
  const ref = useRef<HTMLDivElement>(null)
  const board0 = useEditor((s) => s.board)
  const preview = useEditor((s) => s.preview)
  const cam = useEditor((s) => s.camera)
  const vp = useEditor((s) => s.viewport)
  const tool = useEditor((s) => s.tool)
  const space = useEditor((s) => s.spaceHeld)
  const editing = useEditor((s) => s.editing)
  const fontVersion = useEditor((s) => s.fontVersion)
  const running = useEditor((s) => s.run.phase !== 'idle')
  const drawIds = useEditor((s) => s.drawIds)
  const liveGhost = useEditor((s) => s.liveGhost)
  const board = useMemo(() => withPreview(board0, preview), [board0, preview])

  useEffect(() => {
    const el = ref.current!
    const skip = (e: Event) => !!(e.target as HTMLElement).closest?.('.wb-editor,.who,.edge')
    const down = (e: PointerEvent) => { if (!skip(e)) { el.focus({ preventScroll: true }); onPointerDown(e, el) } }
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); humanPointer = { x: e.clientX - r.left, y: e.clientY - r.top }; onPointerMove(e, el) }
    const up = (e: PointerEvent) => onPointerUp(e, el)
    const cancel = (e: PointerEvent) => onPointerCancel(e)
    const wheel = (e: WheelEvent) => { if (!skip(e)) onWheel(e, el) }
    const ctx = (e: Event) => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    el.addEventListener('lostpointercapture', cancel)
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('contextmenu', ctx)
    const ro = new ResizeObserver(() => setState({ viewport: { w: el.clientWidth, h: el.clientHeight } }))
    ro.observe(el)
    setState({ viewport: { w: el.clientWidth, h: el.clientHeight } })
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      el.removeEventListener('lostpointercapture', cancel)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('contextmenu', ctx)
      ro.disconnect()
    }
  }, [])

  // Shallow viewport cull.
  const view = pad({ x: -cam.pan.x / cam.zoom, y: -cam.pan.y / cam.zoom, w: vp.w / cam.zoom, h: vp.h / cam.zoom }, 200 / cam.zoom)
  const vectors: Array<{ id: Id; markup: string }> = []
  const texts: Array<{ it: TextItem; x: number }> = []
  const labels: Array<{ id: Id; r: Rect; text: string; ink: string }> = []
  for (const id of board.order) {
    const it = board.items[id]!
    if (editing && !editing.isNew && editing.id === id && it.kind === 'text') continue
    const b = boundsOf(it, board, env.measurer)
    if (!intersects(b, view)) continue
    if (it.kind === 'text') texts.push({ it, x: b.x })
    else {
      vectors.push({ id, markup: vectorMarkup(it, board) })
      if (it.kind === 'arrow' && it.label && !(editing?.kind === 'label' && editing.id === id)) {
        const lb = arrowLabelBox(it, arrowPoints(it, board, env.measurer), env.measurer)
        if (lb) labels.push({ id, r: lb, text: it.label, ink: it.style.ink })
      }
    }
  }
  let ghost = ''
  if (preview?.kind === 'ink') {
    const d = getLook() === 'sketch' && preview.points.length > 1 ? freehandPath(preview.points, 2.2, false) : ''
    ghost = d ? `<path d="${d}" fill="${ink('#23282D')}" stroke="none"/>` : `<path d="${inkPath(preview.points)}" fill="none" stroke="${ink('#23282D')}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
  }
  else if (preview?.kind === 'shape') {
    const b = preview.box
    ghost = preview.shape === 'rect'
      ? `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="none" stroke="#23282D" stroke-width="2.2"/>`
      : `<ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 2}" ry="${b.h / 2}" fill="none" stroke="#23282D" stroke-width="2.2"/>`
  } else if (preview?.kind === 'arrow') {
    const a = { id: 'ghost', kind: 'arrow' as const, from: preview.from, to: preview.to, bends: [], style: { ink: '#23282D', strokeWidth: 2.2 } }
    ghost = arrowSvg(a as never, arrowPoints(a as never, board, env.measurer))
  }
  if (liveGhost) for (const line of liveGhost.lines) if (line.length) ghost += `<path d="${inkPath(line)}" fill="none" stroke="${ink(liveGhost.ink)}" stroke-width="${liveGhost.width}" stroke-linecap="round" stroke-linejoin="round"/>`
  const cursor = space ? 'grab' : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair'
  return (
    <div
      ref={ref}
      className={`board${running ? ' running' : ''}`}
      tabIndex={0}
      role="application"
      aria-label="Whiteboard canvas. Double-click or press T to type, P to draw."
      style={{ cursor }}
    >
      <div className="world" style={{ transform: `translate(${cam.pan.x}px,${cam.pan.y}px) scale(${cam.zoom})` }}>
        <svg className="vectors" width="1" height="1">
          {vectors.map((v) => <Vector key={v.id} markup={v.markup} fresh={drawIds.includes(v.id)} />)}
          {ghost && <g dangerouslySetInnerHTML={{ __html: ghost }} />}
        </svg>
        <div className="texts">
          {texts.map(({ it, x }) => <TextNode key={it.id} it={it} x={x} v={fontVersion} fresh={drawIds.includes(it.id)} />)}
          {labels.map((l) => <div key={l.id} className="wb-label" style={{ left: l.r.x, top: l.r.y, color: ink(l.ink) }}>{l.text}</div>)}
        </div>
        {editing && <TextEditor key={editing.id} />}
      </div>
      <Chrome board={board} />
      <EdgeIndicator board={board} />
      <AgentCursor />
    </div>
  )
}

export const AGENT_ACTOR = AGENT
