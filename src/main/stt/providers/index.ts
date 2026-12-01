import type { SttProviderId } from '@shared/stt'
import { StreamingSttProvider, type SttAdapter, type StreamingDeps } from '../streaming'
import type { SttProvider } from '../types'
import { AssemblyAiAdapter } from './assemblyai'
import { DeepgramAdapter } from './deepgram'
import { DeepgramFluxAdapter } from './deepgramFlux'
import { OpenAiTranscribeAdapter } from './openai'
import { SpeechmaticsAdapter } from './speechmatics'

export function createAdapter(id: SttProviderId): SttAdapter {
  switch (id) {
    case 'deepgram':
      return new DeepgramAdapter()
    case 'deepgram-flux':
      return new DeepgramFluxAdapter()
    case 'assemblyai':
      return new AssemblyAiAdapter()
    case 'speechmatics':
      return new SpeechmaticsAdapter()
    case 'openai':
      return new OpenAiTranscribeAdapter()
  }
}

/** One provider instance per audio source (each has its own connection and state). */
export function createSttProvider(
  id: SttProviderId,
  apiKey: string,
  deps: StreamingDeps = {}
): SttProvider {
  return new StreamingSttProvider(createAdapter(id), apiKey, deps)
}
