import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('..', import.meta.url))
const env = process.env

export const STORIES = env.OBRA_STORIES || join(ROOT, 'stories')
export const MODELS = join(ROOT, 'models')
/** Browsers remember the microphone permission per address, so the port stays the same. */
export const PORT = Number(env.OBRA_PORT ?? 4810)
/**
 * How long one tool call may wait for an answer. The agent then simply asks again, so a
 * long story is never cut off. Codex allows 60 seconds a call by default, and Claude Code
 * moves calls over two minutes to the background.
 */
export const WAIT_MS = Number(env.OBRA_WAIT_SECONDS ?? 50) * 1000
export const LANGUAGE = env.OBRA_LANGUAGE || 'en'
/** An already running whisper-server to use instead of starting one. */
export const WHISPER_URL = env.OBRA_WHISPER_URL

// Checksums from the whisper.cpp model list.
export const SPEECH_MODELS = {
  'large-v3': { size: '2.9 GB', sha1: 'ad82bf6a9043ceed055076d0fd39f5f186ff8062' },
  'large-v3-turbo': { size: '1.5 GB', sha1: '4af2b29d7ec73d781377bfd1758ca957a807e941' },
  'base.en': { size: '142 MB', sha1: '137c40403d78fd54d454da0f9bd998f78703390c' },
}
export const VOICE_MODEL = join(MODELS, 'ggml-silero-v6.2.0.bin')
export const speechModel = (name) => join(MODELS, `ggml-${name}.bin`)
