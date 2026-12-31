// Turns audio into text on this computer, with whisper.cpp. No audio leaves it.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { LANGUAGE, SPEECH_MODELS, VOICE_MODEL, WHISPER_URL, speechModel } from './config.mjs'

const run = promisify(execFile)
/** Guess: below this average, whisper was unsure enough to warn the interviewer. */
const UNSURE = -0.7

/** The model named in OBRA_MODEL, or the best one that is downloaded. */
export function chosenModel() {
  const names = process.env.OBRA_MODEL ? [process.env.OBRA_MODEL] : Object.keys(SPEECH_MODELS)
  return names.find((name) => existsSync(speechModel(name)))
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

export class Whisper {
  #ready
  #child
  #queue = Promise.resolve()

  /** Loads the model once and keeps it in memory, so each answer is quick. */
  start() {
    this.#ready ??= this.#launch().catch((error) => {
      this.#ready = undefined // try again next time
      throw error
    })
    return this.#ready
  }

  stop() {
    this.#child?.kill()
  }

  /** One answer at a time. An answer can have several audio files. */
  transcribe = (files) => {
    const job = this.#queue.then(() => this.#transcribe(files))
    this.#queue = job.catch(() => {})
    return job
  }

  async #transcribe(files) {
    if (files.length === 0) return { text: '' }
    const url = await this.start()
    const texts = []
    let unclear = false
    for (const file of files) {
      const result = await this.#send(url, file)
      if (result.text) texts.push(result.text)
      unclear ||= result.unclear
    }
    return { text: texts.join('\n'), ...(unclear && { unclear }) }
  }

  async #send(url, file) {
    const folder = await mkdtemp(join(tmpdir(), 'obra-'))
    try {
      const wav = join(folder, 'audio.wav')
      await run('ffmpeg', ['-v', 'error', '-i', file, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav])
      const form = new FormData()
      form.set('file', new Blob([await readFile(wav)]), 'audio.wav')
      form.set('response_format', 'verbose_json')
      form.set('temperature', '0')
      const response = await fetch(`${url}/inference`, { method: 'POST', body: form })
      if (!response.ok) throw new Error(`Transcription failed (${response.status})`)
      return read(await response.json())
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  async #launch() {
    if (WHISPER_URL) return WHISPER_URL
    const model = chosenModel()
    if (!model || !existsSync(VOICE_MODEL)) throw new Error('The speech model is missing. Run: npm run setup')
    const port = await freePort()
    // --vad skips silence. Without it, whisper can make up words during long pauses.
    const child = spawn(
      'whisper-server',
      ['--host', '127.0.0.1', '--port', `${port}`, '-m', speechModel(model), '-l', LANGUAGE, '--vad', '-vm', VOICE_MODEL],
      { stdio: 'ignore' },
    )
    this.#child = child
    let gone
    child.once('error', () => (gone = 'whisper-server is not installed. Run: npm run setup'))
    child.once('exit', () => {
      gone ??= 'whisper-server stopped'
      this.#ready = undefined
    })
    const url = `http://127.0.0.1:${port}`
    for (let i = 0; i < 600; i++) {
      if (gone) throw new Error(gone)
      const response = await fetch(`${url}/health`).catch(() => null)
      if (response?.ok) return url
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    child.kill()
    throw new Error('whisper-server took too long to start')
  }
}

function read({ text = '', segments = [] }) {
  const clean = text
    .replace(/\[[A-Z_ ]+\]/g, '') // whisper's own marks, such as [BLANK_AUDIO]
    .replace(/\s+/g, ' ')
    .trim()
  const scores = segments.map((segment) => segment.avg_logprob).filter(Number.isFinite)
  const average = scores.reduce((sum, x) => sum + x, 0) / scores.length
  return { text: clean, unclear: clean !== '' && average < UNSURE }
}
