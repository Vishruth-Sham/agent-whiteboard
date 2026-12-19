/**
 * The collaborator's speaking voice. Left to itself the browser picks a voice per utterance
 * (often by guessing the text's language), so the accent drifted between turns. One voice is
 * pinned: the person's choice from settings, else the best American English female voice.
 */

const KEY = 'wb.voice'
/** American English female voices across macOS, Chrome and Windows, best first. */
const PREFERRED = ['Samantha', 'Ava', 'Allison', 'Susan', 'Zoe', 'Nicky', 'Joelle', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny', 'Microsoft Zira']

const synth = (): SpeechSynthesis | null => (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null)

export function voices(): SpeechSynthesisVoice[] {
  try { return synth()?.getVoices() ?? [] } catch { return [] }
}

export function getVoiceName(): string | null {
  try { return localStorage.getItem(KEY) } catch { return null }
}
export function setVoiceName(name: string | null): void {
  try { if (name) localStorage.setItem(KEY, name); else localStorage.removeItem(KEY) } catch { /* private mode */ }
}

const quality = (v: SpeechSynthesisVoice) => (/premium/i.test(v.name) ? 2 : /enhanced/i.test(v.name) ? 1 : 0)

/** The default: the first preferred name present (Premium, then Enhanced, then plain), then any en-US voice. */
export function defaultVoice(list = voices()): SpeechSynthesisVoice | null {
  for (const want of PREFERRED) {
    const hits = list.filter((v) => v.name === want || v.name.startsWith(`${want} (`)).sort((a, b) => quality(b) - quality(a))
    if (hits[0]) return hits[0]
  }
  return list.find((v) => v.lang === 'en-US' && v.localService) ?? list.find((v) => v.lang === 'en-US') ?? list.find((v) => v.lang.startsWith('en')) ?? null
}

export function pickVoice(list = voices()): SpeechSynthesisVoice | null {
  const name = getVoiceName()
  return (name && list.find((v) => v.name === name)) || defaultVoice(list)
}

/** Speaks `text` in the pinned voice, replacing anything still being said. */
export function speak(text: string, rate = 1.12): void {
  const s = synth()
  if (!s || typeof SpeechSynthesisUtterance === 'undefined') return
  try {
    s.cancel()
    const u = new SpeechSynthesisUtterance(text)
    const v = pickVoice()
    // Always set a language, so even before the voice list loads the browser doesn't guess one.
    u.lang = v?.lang ?? 'en-US'
    if (v) u.voice = v
    u.rate = rate
    s.speak(u)
  } catch { /* speech is a nicety */ }
}

// Chrome fills the voice list asynchronously: touch it early so the first turn already has it.
if (synth()) { voices(); try { synth()!.addEventListener?.('voiceschanged', () => voices()) } catch { /* ignore */ } }
