/**
 * Board commands said or typed in plain words ("clear the screen", "new note called Physics").
 * They run locally and instantly when asked, instead of going to the model. The command text
 * itself is removed from the board. Everything is undoable or keeps a recovery copy.
 */
import * as cmd from '../board/commands.ts'
import { emptyBoard, type Id } from '../board/types.ts'
import { commit, env, fitAll, renameBoard, replaceBoard, undoAction } from './actions.ts'
import { getState, notify, setState } from './store.ts'

export type BoardCommand =
  | { type: 'clear' }
  | { type: 'newBoard'; title: string | null }
  | { type: 'rename'; title: string }
  | { type: 'undo' }
  | { type: 'fit' }

const PLEASE = String.raw`(?:(?:please|pls|hey|ok|okay|can you|could you)\s+)*`
const THE = String.raw`(?:the|this|my|a|an)\s+`
const SURFACE = String.raw`(?:screen|board|canvas|whiteboard|page|note|everything|all)`
const DOC = String.raw`(?:note|board|page|canvas|whiteboard|doc|document|file|sheet)`
const NAMED = String.raw`(?:\s+(?:called|named|titled|with\s+(?:the\s+)?(?:name|title))\s*:?\s*(.+))?`

const RULES: [RegExp, (m: RegExpMatchArray) => BoardCommand][] = [
  [new RegExp(String.raw`^${PLEASE}(?:clear|wipe|erase|empty|reset|clean)(?:\s+(?:out|up))?(?:\s+(?:${THE})?${SURFACE})?(?:\s+(?:out|up))?$`, 'i'), () => ({ type: 'clear' })],
  [new RegExp(String.raw`^${PLEASE}(?:delete|remove)\s+(?:everything|all)(?:\s+on\s+(?:${THE})?${SURFACE})?$`, 'i'), () => ({ type: 'clear' })],
  [new RegExp(String.raw`^${PLEASE}(?:start|create|make|open|begin|new)(?:\s+(?:a|an))?(?:\s+new)?\s+${DOC}${NAMED}$`, 'i'), (m) => ({ type: 'newBoard', title: clean(m[1]) })],
  [new RegExp(String.raw`^${PLEASE}(?:rename|retitle|call)\s+(?:${THE})?${DOC}\s+(?:to\s+|as\s+)?(.+)$`, 'i'), (m) => ({ type: 'rename', title: clean(m[1])! })],
  [new RegExp(String.raw`^${PLEASE}(?:undo|undo that|go back|take that back)$`, 'i'), () => ({ type: 'undo' })],
  [new RegExp(String.raw`^${PLEASE}(?:fit|zoom to fit|show everything|zoom out to fit|fit all)(?:\s+(?:${THE})?${SURFACE})?$`, 'i'), () => ({ type: 'fit' })],
]

function clean(s: string | undefined): string | null {
  const t = (s ?? '').trim().replace(/^["'“‘]+|["'”’.!?]+$/g, '').trim()
  return t ? t.slice(0, 200) : null
}

/** Match a whole short instruction. Anything longer or unmatched goes to the model. */
export function parseCommand(text: string): BoardCommand | null {
  const t = text.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ')
  if (!t || t.length > 120 || t.includes('\n')) return null
  for (const [re, make] of RULES) {
    const m = t.match(re)
    if (m) return make(m)
  }
  return null
}

const DESCRIBE: Record<BoardCommand['type'], (c: BoardCommand) => string> = {
  clear: () => 'Cleared the board. Press ⌘Z to bring it back.',
  newBoard: (c) => `Started a new board${c.type === 'newBoard' && c.title ? `: ${c.title}` : ''}. The previous one is kept as a recovery copy.`,
  rename: (c) => `Renamed the board to ${c.type === 'rename' ? c.title : ''}.`,
  undo: () => 'Undone.',
  fit: () => 'Showing everything.',
}

/** Run a command. `sourceId` is the text that held the command; it never stays on the board. */
export async function runCommand(c: BoardCommand, sourceId: Id | null): Promise<void> {
  const dropSource = () => {
    const b = getState().board
    if (sourceId && b.items[sourceId]) commit(cmd.remove(b, [sourceId], env.measurer), { label: 'Remove command text' })
  }
  switch (c.type) {
    case 'clear': {
      dropSource() // first, so ⌘Z brings back the board without the command line
      const b = getState().board
      if (b.order.length) commit(cmd.remove(b, [...b.order], env.measurer), { label: 'Clear board' })
      setState({ selection: [], selectionDeliberate: false })
      break
    }
    case 'newBoard': {
      dropSource()
      const next = emptyBoard()
      if (c.title) next.title = c.title
      await replaceBoard(next, 'New board')
      setState({ camera: { pan: { x: 0, y: 0 }, zoom: 1 } })
      break
    }
    case 'rename':
      dropSource()
      renameBoard(c.title)
      break
    case 'undo':
      if (sourceId) undoAction() // takes the command text back off the board
      undoAction()
      break
    case 'fit':
      dropSource()
      fitAll()
      break
  }
  notify({ tone: 'info', text: DESCRIBE[c.type](c), actions: ['dismiss'] })
}
