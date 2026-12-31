import {
  lockName,
  measure,
  saveChunk,
  saveRecording,
  updateRecording,
  type Chunk,
  type Recording,
} from './db'

/** How often audio is written to storage. Safari needs at least one second. */
const SLICE_MS = 2000
/** If no audio arrives for this long, the microphone has gone quiet without telling us. */
const STALL_MS = 12000

export type RecorderState = 'starting' | 'recording' | 'paused' | 'interrupted' | 'stopping'
/** Why recording stopped by itself. */
export type Interruption = 'microphone' | 'storage'

function pickMimeType() {
  // Apple devices: MP4, which plays everywhere. Elsewhere: WebM, which stays
  // playable when it is cut off (checked in Chrome by the crash test).
  const mp4 = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4']
  const webm = ['audio/webm;codecs=opus', 'audio/webm']
  const isApple = navigator.vendor.startsWith('Apple')
  return (isApple ? [...mp4, ...webm] : [...webm, ...mp4]).find((type) =>
    MediaRecorder.isTypeSupported(type),
  )
}

async function openMicrophone() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      autoGainControl: true, // helps a quiet voice
      // Guess: these filters are made for calls and can swallow a soft or weak voice.
      noiseSuppression: false,
      echoCancellation: false,
    },
  })
  // During a phone call the microphone can open but stay silent. Do not pretend to record.
  const track = stream.getAudioTracks()[0]
  for (let i = 0; track.muted && i < 10; i++) await new Promise((r) => setTimeout(r, 200))
  if (track.muted) {
    track.stop()
    throw new DOMException('The microphone is silent', 'NotReadableError')
  }
  return stream
}

/** One recording, from Start to Stop. It may span several parts (see db.ts). */
export class Recorder {
  state: RecorderState = 'starting'
  interruption?: Interruption
  /** Set if the last seconds could not be written, even on a second try. */
  lostAudio = false
  analyser?: AnalyserNode
  onchange = () => {}

  private media?: MediaRecorder
  private stream?: MediaStream
  private audioContext?: AudioContext
  private wakeLock?: WakeLockSentinel
  private releaseLock?: () => void
  private part = 0
  private seq = 0
  private savedMs = 0
  private runningSince?: number
  private unsavedMs = 0
  private carriedMs = 0
  private lastData = 0
  private lastTick = 0
  private ticker?: number
  private waiting: Chunk[] = []
  private closing: Promise<void> = Promise.resolve()
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(readonly recording: Recording) {}

  static async start(): Promise<Recorder> {
    // Ask the browser not to clear our storage. Not every browser agrees to.
    void navigator.storage?.persist?.().catch(() => {})
    const now = Date.now()
    const recorder = new Recorder({
      id: crypto.randomUUID(),
      title: defaultTitle(now),
      createdAt: now,
      mimeType: '',
      status: 'recording',
      durationMs: 0,
    })
    await recorder.begin()
    return recorder
  }

  /** Add more to a recording that was already stopped. */
  static async carryOn(recording: Recording): Promise<Recorder> {
    const recorder = new Recorder({ ...recording, status: 'recording' })
    const { ms, nextPart } = await measure(recording.id)
    recorder.savedMs = ms
    recorder.part = nextPart
    await recorder.begin()
    return recorder
  }

  private async begin() {
    try {
      const stream = await openMicrophone()
      this.stream = stream
      await this.holdLock()
      await saveRecording(this.recording)
      this.openPart(stream)
    } catch (error) {
      this.closeMicrophone()
      this.releaseLock?.()
      // A continued recording must not be left marked as live.
      if (this.savedMs > 0) {
        await updateRecording(this.recording.id, { status: 'done' }).catch(() => {})
      }
      throw error
    }
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('pagehide', this.flushNow)
    this.lastTick = Date.now()
    this.ticker = window.setInterval(this.tick, 1000)
  }

  get elapsedMs() {
    return this.savedMs + this.unsavedMs + this.currentRun()
  }

  pause() {
    if (this.state !== 'recording') return
    this.stopClock()
    this.flushNow()
    this.media?.pause()
    this.setState('paused')
  }

  async resume() {
    if (this.state !== 'paused' && this.state !== 'interrupted') return
    const before = this.state
    this.setState('starting')
    try {
      await this.writeWaiting()
      const track = this.stream?.getAudioTracks()[0]
      if (this.media?.state === 'paused' && track?.readyState === 'live' && !track.muted) {
        this.media.resume()
        this.startClock()
      } else {
        await this.closePart()
        this.openPart(await openMicrophone())
      }
      this.interruption = undefined
      this.setState('recording')
    } catch (error) {
      this.setState(before)
      throw error
    }
  }

  async stop(): Promise<Recording> {
    this.setState('stopping')
    window.clearInterval(this.ticker)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('pagehide', this.flushNow)
    await this.closePart()
    await this.writeWaiting().catch(() => (this.lostAudio = true))
    const done: Recording = { ...this.recording, status: 'done', durationMs: this.savedMs }
    // If this fails too, the list repairs the recording from its chunks.
    await saveRecording(done).catch(() => (this.lostAudio = true))
    this.releaseLock?.()
    return done
  }

  private setState(state: RecorderState) {
    this.state = state
    if (state === 'recording') void this.keepScreenOn()
    else void this.wakeLock?.release().catch(() => {})
    this.onchange()
  }

  private openPart(stream: MediaStream) {
    this.stream = stream
    const track = stream.getAudioTracks()[0]
    const media = new MediaRecorder(stream, {
      mimeType: pickMimeType(),
      audioBitsPerSecond: 96000,
    })
    const part = this.part++
    this.seq = 0
    this.media = media
    this.recording.mimeType ||= media.mimeType

    media.ondataavailable = ({ data }) => {
      if (data.size === 0) return
      this.lastData = Date.now()
      const ms = this.takeClock()
      const seq = this.seq++
      const mimeType = media.mimeType || data.type
      this.queue = this.queue.then(async () => {
        this.waiting.push({
          recordingId: this.recording.id,
          part,
          seq,
          ms,
          mimeType,
          data: await data.arrayBuffer(),
        })
        await this.writeWaiting().catch(() => void this.interrupt('storage'))
      })
    }
    // A phone call, a locked iPhone or an unplugged headset takes the microphone away.
    const lost = () => {
      if (this.media === media) void this.interrupt('microphone')
    }
    track.onmute = lost
    track.onended = lost
    media.onerror = lost

    media.start(SLICE_MS)
    this.lastData = Date.now()
    this.startClock()
    this.listenToLevel(stream)
    this.setState('recording')
  }

  /** End the current part so everything said so far is on disk. One at a time. */
  private closePart() {
    this.closing = this.closing.then(() => this.closePartNow())
    return this.closing
  }

  private async closePartNow() {
    const media = this.media
    this.media = undefined
    this.stopClock()
    if (media && media.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        media.addEventListener('stop', () => resolve(), { once: true })
        window.setTimeout(resolve, 3000) // never leave the person stuck
        media.stop()
      })
    }
    this.closeMicrophone()
    await this.queue
  }

  private async interrupt(reason: Interruption) {
    if (this.state !== 'recording' && this.state !== 'paused') return
    // While paused, losing the microphone changes nothing for the person.
    if (this.state === 'recording' || reason === 'storage') {
      this.interruption = reason
      this.setState('interrupted')
    }
    // Not awaited inside the queue: closePart waits for the queue itself.
    void this.closePart()
  }

  private async writeWaiting() {
    while (this.waiting.length > 0) {
      const chunk = this.waiting[0]
      await saveChunk(chunk)
      // Another caller may have written the same chunk: count it once.
      if (this.waiting[0] === chunk) {
        this.waiting.shift()
        this.unsavedMs -= chunk.ms
        this.savedMs += chunk.ms
      }
    }
  }

  private flushNow = () => {
    if (this.media?.state === 'recording') this.media.requestData()
  }

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.flushNow()
    else if (this.state === 'recording') void this.keepScreenOn()
  }

  private tick = () => {
    const now = Date.now()
    // The phone froze the page: give audio that is on its way time to arrive.
    if (now - this.lastTick > 5000) this.lastData = now
    this.lastTick = now
    if (this.state === 'recording' && now - this.lastData > STALL_MS) {
      void this.interrupt('microphone')
    }
    this.onchange()
  }

  // The clock counts speaking time. A run is capped, so time during which the
  // phone froze the page is not counted as recorded audio.
  private currentRun() {
    return this.runningSince === undefined
      ? 0
      : Math.min(Date.now() - this.runningSince, STALL_MS)
  }
  private startClock() {
    this.runningSince = Date.now()
  }
  private stopClock() {
    const run = this.currentRun()
    this.runningSince = undefined
    this.carriedMs += run
    this.unsavedMs += run
  }
  /** Speaking time since the last chunk. */
  private takeClock() {
    const run = this.currentRun()
    if (this.runningSince !== undefined) this.runningSince = Date.now()
    this.unsavedMs += run
    const ms = this.carriedMs + run
    this.carriedMs = 0
    return ms
  }

  private listenToLevel(stream: MediaStream) {
    try {
      this.audioContext = new AudioContext()
      this.analyser = this.audioContext.createAnalyser()
      this.analyser.fftSize = 1024
      this.audioContext.createMediaStreamSource(stream).connect(this.analyser)
      void this.audioContext.resume()
    } catch {
      this.analyser = undefined // only the sound meter is lost
    }
  }

  private closeMicrophone() {
    for (const track of this.stream?.getTracks() ?? []) {
      track.onmute = track.onended = null
      track.stop()
    }
    this.stream = undefined
    this.analyser = undefined
    void this.audioContext?.close().catch(() => {})
    this.audioContext = undefined
  }

  private async keepScreenOn() {
    try {
      if (this.wakeLock && !this.wakeLock.released) return
      this.wakeLock = await navigator.wakeLock?.request('screen')
      if (this.state !== 'recording') await this.wakeLock?.release()
    } catch {
      // Low battery mode can refuse. Recording still works.
    }
  }

  /** Tells other tabs that this recording is live, not left over from a crash. */
  private holdLock() {
    if (!navigator.locks) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      navigator.locks
        .request(lockName(this.recording.id), () => {
          resolve()
          return new Promise<void>((release) => (this.releaseLock = release))
        })
        .catch(reject)
    })
  }
}

function defaultTitle(when: number) {
  return new Date(when).toLocaleString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
  })
}
