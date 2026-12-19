import { describe, expect, it } from 'vitest'
import { defaultVoice } from '../../../src/agent/speech.ts'

const v = (name: string, lang = 'en-US', localService = true) => ({ name, lang, localService, voiceURI: name, default: false }) as SpeechSynthesisVoice

describe('defaultVoice', () => {
  it('prefers the best American English female voice, Premium first', () => {
    expect(defaultVoice([v('Daniel', 'en-GB'), v('Samantha'), v('Samantha (Enhanced)'), v('Ava (Premium)')])?.name).toBe('Samantha (Enhanced)')
    expect(defaultVoice([v('Daniel', 'en-GB'), v('Ava (Premium)'), v('Fred')])?.name).toBe('Ava (Premium)')
  })
  it('falls back to any en-US voice, then any English one', () => {
    expect(defaultVoice([v('Amélie', 'fr-CA'), v('Fred'), v('Daniel', 'en-GB')])?.name).toBe('Fred')
    expect(defaultVoice([v('Amélie', 'fr-CA'), v('Daniel', 'en-GB')])?.name).toBe('Daniel')
    expect(defaultVoice([v('Amélie', 'fr-CA')])).toBeNull()
  })
})
