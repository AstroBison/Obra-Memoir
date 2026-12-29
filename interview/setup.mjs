// npm run setup [-- <model>]: checks the tools and downloads the speech model.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MODELS, SPEECH_MODELS, VOICE_MODEL, speechModel } from './config.mjs'
import { Whisper } from './whisper.mjs'

const name = process.argv[2] ?? 'large-v3'
const model = SPEECH_MODELS[name]
if (!model) {
  console.error(`Unknown model "${name}". Choose one of: ${Object.keys(SPEECH_MODELS).join(', ')}`)
  process.exit(1)
}

const missing = [
  ['ffmpeg', '-version', 'ffmpeg'],
  ['whisper-server', '--help', 'whisper-cpp'],
].filter(([command, flag]) => spawnSync(command, [flag], { stdio: 'ignore' }).error)
if (missing.length) {
  console.error(`Not installed yet: ${missing.map(([command]) => command).join(', ')}`)
  console.error(
    process.platform === 'darwin'
      ? `Run this, then npm run setup again:\n\n  brew install ${missing.map(([, , formula]) => formula).join(' ')}\n\nNo brew? Get it from https://brew.sh`
      : 'Install ffmpeg, and whisper-server from https://github.com/ggml-org/whisper.cpp, then run npm run setup again.',
  )
  process.exit(1)
}

mkdirSync(MODELS, { recursive: true })

async function download(url, file, sha1) {
  if (existsSync(file)) return
  const part = `${file}.part`
  const have = existsSync(part) ? statSync(part).size : 0
  const response = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {} })
  if (response.status !== 416) {
    if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`)
    const resumed = response.status === 206
    let done = resumed ? have : 0
    const total = done + Number(response.headers.get('content-length'))
    let shown = -1
    const body = Readable.fromWeb(response.body).on('data', (chunk) => {
      done += chunk.length
      const percent = Math.floor((done / total) * 100)
      if (percent !== shown) process.stdout.write(`\r  ${(shown = percent)}%`)
    })
    await pipeline(body, createWriteStream(part, { flags: resumed ? 'a' : 'w' }))
    console.log()
  }
  if (sha1) {
    const hash = createHash('sha1')
    await pipeline(createReadStream(part), hash)
    if (hash.digest('hex') !== sha1) {
      rmSync(part)
      throw new Error('The download was damaged. Run npm run setup again.')
    }
  }
  renameSync(part, file)
}

try {
  console.log(`Speech model ${name} (${model.size}, only the first time)`)
  await download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${name}.bin`, speechModel(name), model.sha1)
  await download('https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin', VOICE_MODEL)
  console.log('Checking that it starts…')
  process.env.OBRA_MODEL = name
  const whisper = new Whisper()
  await whisper.start()
  whisper.stop()
  console.log('\nReady. Start Claude Code in this folder and type /interview')
} catch (error) {
  console.error(`\n${error.message}`)
  process.exit(1)
}
