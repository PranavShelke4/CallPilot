import { describe, expect, it } from 'vitest'
import {
  DEFAULT_HINGLISH_PROVIDER,
  failoverOrder,
  HINGLISH_SUPPORT,
  primarySttProvider,
  STT_PROVIDERS
} from '@shared/stt'
import type { AdapterContext } from '../streaming'
import type { SttStartOptions } from '../types'
import { AssemblyAiAdapter } from './assemblyai'
import { buildListenUrl } from './deepgramProtocol'
import { buildFluxUrl, fluxModel } from './deepgramFlux'
import { FLUX_DEFAULTS } from '@shared/stt'
import { OpenAiTranscribeAdapter } from './openai'
import { startRecognition } from './speechmatics'

const opts = (language: string): SttStartOptions => ({ language, keywords: [], source: 'system' })
const ctx = (): AdapterContext & { sent: string[] } => {
  const sent: string[] = []
  return { sent, position: () => 0, send: (t) => sent.push(t) }
}

describe('Hinglish per provider', () => {
  it('Nova-3: multilingual code-switching hinted to English + Hindi, 100 ms endpointing', () => {
    const q = new URL(buildListenUrl({ language: 'hinglish', keyterms: [], sampleRate: 16_000 }))
      .searchParams
    expect(q.get('model')).toBe('nova-3')
    expect(q.get('language')).toBe('multi')
    expect(q.getAll('language_hint')).toEqual(['en', 'hi'])
    expect(q.get('endpointing')).toBe('100')
    // English stays as it was.
    const en = new URL(buildListenUrl({ language: 'en', keyterms: [], sampleRate: 16_000 }))
      .searchParams
    expect(en.get('language')).toBe('en')
    expect(en.getAll('language_hint')).toEqual([])
    expect(en.get('endpointing')).toBe('300')
  })

  it('Flux: the multilingual model for anything but English', () => {
    expect(fluxModel('en')).toEqual({ model: 'flux-general-en', hints: [] })
    expect(fluxModel('hinglish')).toEqual({ model: 'flux-general-multi', hints: ['en', 'hi'] })
    expect(fluxModel('es')).toEqual({ model: 'flux-general-multi', hints: ['es'] })
    expect(fluxModel('multi')).toEqual({ model: 'flux-general-multi', hints: [] })
    const q = new URL(buildFluxUrl({ keywords: [], language: 'hinglish' }, FLUX_DEFAULTS))
      .searchParams
    expect(q.get('model')).toBe('flux-general-multi')
    expect(q.getAll('language_hint')).toEqual(['en', 'hi'])
  })

  it('AssemblyAI: steers its code-switching to English + Hindi', () => {
    const a = new AssemblyAiAdapter()
    const c = ctx()
    a.onOpen(opts('hinglish'))
    a.handleMessage(JSON.stringify({ type: 'Begin', id: 's', expires_at: 0 }), c)
    expect(JSON.parse(c.sent[0]!)).toMatchObject({ language_codes: ['en', 'hi'] })
  })

  it('Speechmatics: no Hindi-English pack, so Hindi', () => {
    expect(startRecognition(opts('hinglish'))).toMatchObject({
      transcription_config: { language: 'hi' }
    })
  })

  it('OpenAI: Hindi and English', () => {
    const a = new OpenAiTranscribeAdapter()
    const c = ctx()
    a.onOpen(opts('hinglish'), c)
    const update = c.sent.map((t) => JSON.parse(t) as Record<string, unknown>)[0]!
    expect(JSON.stringify(update)).toContain('"languages":["hi","en"]')
  })
})

describe('provider choice', () => {
  it('uses the Hinglish provider (configurable) only for Hinglish', () => {
    expect(DEFAULT_HINGLISH_PROVIDER).toBe('deepgram')
    expect(primarySttProvider({ sttProvider: 'openai', transcriptionLanguage: 'hinglish' })).toBe(
      'deepgram'
    )
    expect(
      primarySttProvider({
        sttProvider: 'openai',
        transcriptionLanguage: 'hinglish',
        hinglishProvider: 'assemblyai'
      })
    ).toBe('assemblyai')
    expect(
      primarySttProvider({
        sttProvider: 'openai',
        transcriptionLanguage: 'en',
        hinglishProvider: 'assemblyai'
      })
    ).toBe('openai')
  })

  it('ranks every provider for Hinglish', () => {
    expect(Object.keys(HINGLISH_SUPPORT).sort()).toEqual([...STT_PROVIDERS].sort())
  })

  it('fails over to the other providers that have keys, primary first', () => {
    const all = () => true
    expect(failoverOrder('assemblyai', 'en', all)).toEqual([
      'assemblyai',
      'deepgram',
      'deepgram-flux',
      'speechmatics',
      'openai'
    ])
    const keys = new Set(['deepgram', 'openai'])
    expect(failoverOrder('openai', 'en', (id) => keys.has(id))).toEqual(['openai', 'deepgram'])
  })

  it('orders Hinglish fallbacks by how well they handle it', () => {
    expect(failoverOrder('deepgram', 'hinglish', () => true)).toEqual([
      'deepgram',
      'assemblyai',
      'deepgram-flux',
      'openai',
      'speechmatics'
    ])
  })

  it('skips Flux as a fallback for languages it does not cover', () => {
    expect(failoverOrder('deepgram', 'ko', () => true)).not.toContain('deepgram-flux')
    expect(failoverOrder('deepgram-flux', 'ko', () => true)[0]).toBe('deepgram-flux')
  })
})
