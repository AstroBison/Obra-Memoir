// One interview: what was asked, what was said, and where the audio is.
// Everything is written to disk as it happens, so a crash loses at most a second or two.
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const slug = (text) =>
  text.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40)

const pad = (n, size = 2) => String(n).padStart(size, '0')

function newFolder(root, name) {
  const d = new Date()
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
  const base = join(root, [stamp, slug(name)].filter(Boolean).join('-'))
  let folder = base
  for (let i = 2; existsSync(folder); i++) folder = `${base}-${i}`
  mkdirSync(join(folder, 'audio'), { recursive: true })
  return folder
}

export function writeSafely(file, text) {
  writeFileSync(`${file}.tmp`, text)
  renameSync(`${file}.tmp`, file)
}

/**
 * phase: consent → thinking ⇄ question → finished, or consent → declined.
 * 'change' fires on every change; the page and the waiting agent both listen to it.
 */
export class Session extends EventEmitter {
  phase = 'consent'
  closing = ''
  help = false
  turns = []
  consentAt = null

  constructor({ root, name, topic, transcribe }) {
    super()
    this.setMaxListeners(0)
    this.name = name
    this.topic = topic
    this.transcribe = transcribe
    this.startedAt = new Date().toISOString()
    this.folder = newFolder(root, name)
    this.save()
  }

  get turn() {
    return this.turns.at(-1)
  }

  /** Answers the agent has not been given yet. */
  get waiting() {
    return this.turns.filter((turn) => !turn.delivered)
  }

  consent(yes) {
    if (this.phase !== 'consent') return
    if (yes) this.consentAt = new Date().toISOString()
    this.phase = yes ? 'thinking' : 'declined'
    this.changed()
  }

  ask(question) {
    this.turns.push({ n: this.turns.length + 1, question, parts: [], outcome: null, text: '', ready: false, delivered: false })
    this.phase = 'question'
    this.changed()
  }

  /** The person had more to say after "I'm done". */
  addMore() {
    if (this.phase === 'thinking' && this.turns.length > 0) this.ask('')
  }

  /** A new piece of audio for this turn: the first, or one after a reload. */
  openPart(n, extension) {
    const turn = this.#open(n)
    const part = turn.parts.length + 1
    turn.parts.push({ file: `audio/${pad(n, 3)}-${part}.${extension}`, chunks: 0 })
    this.save()
    return part
  }

  /** Audio arrives in order. A repeated piece is ignored, so sending again is always safe. */
  addAudio(n, part, seq, data) {
    const entry = this.turns[n - 1]?.parts[part - 1]
    if (!entry || seq > entry.chunks) throw new Error('Audio arrived out of order')
    if (seq < entry.chunks) return
    appendFileSync(join(this.folder, entry.file), data)
    entry.chunks++
  }

  finish(n, outcome) {
    const turn = this.turns[n - 1]
    if (!turn || turn.outcome) return // a repeated tap or a repeated request
    this.#open(n)
    turn.outcome = outcome
    this.phase = outcome === 'stopped' ? 'finished' : 'thinking'
    this.changed()
    void this.#write(turn)
  }

  end(closing, help) {
    this.closing = closing
    this.help = help
    this.phase = 'finished'
    this.changed()
  }

  /** Deletes one answer for good, because the person asked for that. */
  remove(n) {
    const turn = this.turns[n - 1]
    if (!turn?.ready) throw new Error(`There is no finished answer ${n}`)
    for (const part of turn.parts) rmSync(join(this.folder, part.file), { force: true })
    Object.assign(turn, { parts: [], text: '', removed: true })
    this.changed()
  }

  async #write(turn) {
    try {
      const result = await this.transcribe(turn.parts.filter((p) => p.chunks).map((p) => join(this.folder, p.file)))
      turn.text = result.text
      turn.unclear = result.unclear
    } catch (error) {
      turn.failed = String(error.message ?? error)
    }
    turn.ready = true
    this.changed()
  }

  #open(n) {
    const turn = this.turns[n - 1]
    if (this.phase !== 'question' || turn !== this.turn) throw new Error('That question is over')
    return turn
  }

  changed() {
    this.save()
    this.emit('change')
  }

  save() {
    const { name, topic, startedAt, consentAt, folder } = this
    const turns = this.turns.map(({ delivered, ...turn }) => turn)
    writeSafely(join(folder, 'session.json'), JSON.stringify({ name, topic, startedAt, consentAt, turns }, null, 2))
    writeSafely(join(folder, 'transcript.md'), transcript({ name, topic, startedAt, turns }))
  }
}

export function transcript({ name, topic, startedAt, turns }) {
  const lines = [`# ${name || 'Interview'}${topic ? `: ${topic}` : ''}`, '', new Date(startedAt).toLocaleString(), '']
  for (const turn of turns) {
    lines.push(`## ${turn.n}. ${turn.question || '(kept talking)'}`, '')
    if (turn.removed) lines.push('_Removed at their request._')
    else if (turn.text) lines.push(...turn.text.split('\n').map((line) => `> ${line}`))
    else if (turn.failed) lines.push('_Not transcribed yet. The audio is saved._')
    else if (turn.ready) lines.push('_No words heard._')
    if (turn.unclear) lines.push('', '_Some of this was hard to hear. Check it against the audio._')
    if (turn.outcome === 'skipped') lines.push('', '_Skipped._')
    if (turn.parts.length) lines.push('', `Audio: ${turn.parts.map((p) => `[${p.file}](${p.file})`).join(', ')}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** Fills in answers that were saved but never transcribed, for example after a crash. */
export async function repair(root, transcribe, log = () => {}) {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root)) {
    const folder = join(root, entry)
    const file = join(folder, 'session.json')
    if (!existsSync(file)) continue
    const story = JSON.parse(readFileSync(file, 'utf8'))
    for (const turn of story.turns) {
      const audio = turn.parts.map((p) => join(folder, p.file)).filter(existsSync)
      if (turn.removed || !audio.length || (turn.ready && !turn.failed)) continue
      log(`${entry}, answer ${turn.n}`)
      Object.assign(turn, await transcribe(audio), { ready: true })
      delete turn.failed
      writeSafely(file, JSON.stringify(story, null, 2))
      writeSafely(join(folder, 'transcript.md'), transcript(story))
    }
  }
}
