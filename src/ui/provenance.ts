/** Human-readable attribution for the "Who changed this?" popover (brief §8.1). */
import { HUMAN, type Item, type Stamp } from '../board/types.ts'

const who = (s: Stamp) => (s.actorId === HUMAN ? 'you' : (s.providerLabel ?? 'Claude'))

export function describeItem(it: Item): string[] {
  const a = it.attribution
  const out: string[] = []
  if (a.origin.action === 'duplicate') out.push(`Copied by ${who(a.origin)}`)
  else out.push(`Created by ${who(a.origin)}`)
  if (a.geometry.revision !== a.origin.revision) out.push(`${a.geometry.action === 'resize' ? 'Resized' : a.geometry.action === 'bind' ? 'Reconnected' : 'Moved'} by ${who(a.geometry)}`)
  const hasWords = it.kind === 'text' || (it.kind === 'arrow' && !!it.label)
  if (hasWords) {
    if (a.content.action === 'editContent') out.push(`Text edited by ${who(a.content)}`)
    else if (a.origin.action === 'duplicate' && a.content.actorId !== a.origin.actorId) out.push(`Wording by ${who(a.content)}`)
    else out.push('Text unchanged')
  }
  if (a.style.revision !== a.origin.revision && a.style.action === 'restyle') out.push(`Restyled by ${who(a.style)}`)
  return out
}

export function describeSelection(items: Item[]): { title: string; lines: string[]; detail: string[] } {
  if (items.length === 1) {
    const it = items[0]!
    const la = it.attribution.lastAction
    return { title: describeItem(it).join(' · '), lines: [], detail: [`Latest action: ${la.action} by ${who(la)} at revision ${la.revision}`] }
  }
  const creators = new Map<string, number>()
  let edited = 0, moved = 0
  for (const it of items) {
    const k = who(it.attribution.origin)
    creators.set(k, (creators.get(k) ?? 0) + 1)
    if (it.attribution.content.action === 'editContent') edited++
    if (it.attribution.geometry.revision !== it.attribution.origin.revision) moved++
  }
  const parts = [...creators.entries()].map(([k, n]) => `${n} by ${k}`)
  return {
    title: creators.size > 1 ? `Mixed authors · ${parts.join(', ')}` : `${items.length} items created by ${[...creators.keys()][0]}`,
    lines: [],
    detail: [`${edited} with edited text`, `${moved} moved or resized since creation`],
  }
}
