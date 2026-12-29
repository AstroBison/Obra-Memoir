// The only thing the storyteller sees. The server decides which question is open;
// this page speaks it, records the answer, and sends the audio every second.

const screen = document.querySelector('#screen')
const trouble = document.querySelector('#trouble')
const key = new URLSearchParams(location.search).get('key') ?? ''
const client = crypto.randomUUID()

let state = { phase: 'none' }
let view = '' // what is on screen, so the same screen is not drawn twice
let begun = false // browsers allow sound and microphone only after a tap
let mic = null
let answer = null // the answer being recorded
let speech = 0
let replaced = false
let done = '' // the last question finished here, until the server says so too

// ---------- talking to the server ----------

const address = (path, query = {}) =>
  `/api/${path}?${new URLSearchParams({ key, session: state.session ?? '', ...query })}`

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Keeps trying while the server is away. A refusal is final. */
async function send(path, query, body) {
  const url = address(path, query)
  for (;;) {
    try {
      const response = await fetch(url, { method: 'POST', body })
      if (response.ok) return await response.json()
      throw Object.assign(new Error(await response.text()), { refused: true })
    } catch (error) {
      if (error.refused) throw error
      await pause(1000)
    }
  }
}

let awaySince = 0
const events = new EventSource(address('events', { client }))
events.onopen = () => (awaySince = 0)
events.onerror = () => (awaySince ||= Date.now())
events.onmessage = ({ data }) => {
  const next = JSON.parse(data)
  state = next
  draw()
}
events.addEventListener('replaced', () => {
  events.close()
  replaced = true
  answer?.stop()
  closeMic()
  hush()
  show('replaced', [title('This interview is open in another window.'), text('You can close this one.')])
})

setInterval(() => {
  const unsent = answer?.unsent ?? 0
  const away = !replaced && awaySince && Date.now() - awaySince > 4000 && !['finished', 'declined'].includes(state.phase)
  warn(
    away
      ? 'The interview program has stopped, but this page is still recording if you see the sound bar. Helper: check Claude Code, and save this answer before closing the page.'
      : unsent > 15
        ? 'This computer is slow to save the sound. Please keep this page open.'
        : '',
    away && answer ? answer : null,
  )
}, 1000)

let warned = ''
function warn(message, unsaved) {
  const next = message + Boolean(unsaved)
  if (next === warned) return
  warned = next
  trouble.replaceChildren(...(message ? [text(message)] : []))
  if (unsaved) trouble.append(button('Save this answer', 'big', () => unsaved.download()))
  trouble.hidden = !message
}

window.addEventListener('beforeunload', (event) => {
  if (answer?.unsent > 2) event.preventDefault()
})

// ---------- microphone ----------

async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      autoGainControl: true, // helps a quiet voice
      // These filters are made for calls and can swallow a soft or weak voice.
      noiseSuppression: false,
      echoCancellation: false,
    },
  })
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(stream).connect(analyser)
  void context.resume()
  mic = { stream, analyser, context }
  stream.getAudioTracks()[0].onended = () => {
    if (mic?.stream !== stream) return
    closeMic()
    if (answer) {
      answer.pause()
      drawPaused('The microphone was disconnected. Everything before that is saved.')
    }
  }
}

function closeMic() {
  for (const track of mic?.stream.getTracks() ?? []) {
    track.onended = null
    track.stop()
  }
  void mic?.context.close()
  mic = null
}

const mimeType = () =>
  ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) ?? ''

/** One answer. It can have several parts if the microphone was lost in between. */
class Answer {
  unsent = 0
  #turn
  #recorder
  #sending = Promise.resolve()
  #kept = []

  constructor(turn) {
    this.#turn = turn
  }

  get running() {
    return this.#recorder?.state === 'recording'
  }

  start() {
    const recorder = new MediaRecorder(mic.stream, { mimeType: mimeType(), audioBitsPerSecond: 96000 })
    const turn = this.#turn
    const chunks = []
    this.#kept.push(chunks)
    this.#recorder = recorder
    const type = recorder.mimeType.includes('mp4') ? 'mp4' : 'webm'
    const opened = this.#later(() => send('part', { turn, type }))
    let seq = 0
    recorder.ondataavailable = ({ data }) => {
      if (!data.size) return
      chunks.push(data)
      const n = seq++
      this.unsent++
      void this.#later(async () => {
        const { part } = await opened
        await send('audio', { turn, part, seq: n }, data)
        this.unsent--
      })
    }
    recorder.start(1000)
  }

  /** One at a time and in order. */
  #later(job) {
    const result = this.#sending.then(job)
    this.#sending = result.catch((error) => console.error(error))
    return result
  }

  pause() {
    if (this.#recorder?.state === 'recording') {
      this.#recorder.requestData()
      this.#recorder.pause()
    }
  }

  async resume() {
    if (!mic) {
      await this.stop()
      await openMic()
      this.start()
    } else if (this.#recorder?.state === 'paused') this.#recorder.resume()
    else if (!this.running) this.start()
  }

  /** Resolves once all audio has reached the disk. */
  async stop() {
    const recorder = this.#recorder
    if (recorder && recorder.state !== 'inactive') {
      await new Promise((resolve) => {
        recorder.addEventListener('stop', resolve, { once: true })
        setTimeout(resolve, 3000)
        recorder.stop()
      })
    }
    await this.#sending
  }

  download() {
    this.pause()
    drawPaused()
    this.#kept.forEach((chunks, i) => {
      if (!chunks.length) return
      const link = document.createElement('a')
      const type = chunks[0].type
      link.href = URL.createObjectURL(new Blob(chunks, { type }))
      link.download = `answer-${this.#turn}-${i + 1}.${type.includes('mp4') ? 'mp4' : 'webm'}`
      link.click()
    })
  }
}

// ---------- voice ----------

/** Only voices on this computer: some browser voices send the words to a server. */
function voice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.localService && v.lang.startsWith('en'))
  return (
    voices.find((v) => /premium|enhanced/i.test(v.name)) ??
    voices.find((v) => /^(Samantha|Karen|Daniel|Moira)\b/.test(v.name)) ??
    voices.find((v) => v.default) ??
    voices[0]
  )
}

function hush() {
  speech++
  window.speechSynthesis?.cancel()
}

/** Resolves true when the words were spoken, false when they were cut short. */
async function speak(words) {
  hush()
  const mine = speech
  const synth = window.speechSynthesis
  if (!synth) return true
  if (!synth.getVoices().length) {
    await Promise.race([new Promise((r) => synth.addEventListener('voiceschanged', r, { once: true })), pause(1000)])
  }
  const chosen = voice()
  if (!chosen || mine !== speech) return mine === speech
  const utterance = new SpeechSynthesisUtterance(words)
  utterance.voice = chosen
  utterance.lang = chosen.lang
  utterance.rate = 0.9
  await Promise.race([
    new Promise((resolve) => {
      utterance.onend = utterance.onerror = resolve
      synth.speak(utterance)
    }),
    pause(5000 + words.length * 130), // some browsers never say that they are done
  ])
  return mine === speech
}

// ---------- screens ----------

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const text = (words, className = '') => element('p', { className }, words)
const title = (words) =>
  element('h1', { className: `question${words.length > 160 ? ' long' : ''}`, tabIndex: -1 }, words)

let lastPress = 0
function button(label, className, action) {
  const node = element('button', { className, type: 'button' }, label)
  node.addEventListener('click', () => {
    // A shaky hand can press twice. The second press must not hit the next screen.
    if (Date.now() - lastPress < 700) return
    lastPress = Date.now()
    void action()
  })
  // Holding a key down, or resting on a large switch, counts as one press.
  node.addEventListener('keydown', (event) => event.repeat && event.preventDefault())
  return node
}

function show(name, words, controls = []) {
  view = name
  screen.replaceChildren(
    element('div', { className: 'words', ariaLive: 'polite' }, ...words),
    element('div', { className: 'controls' }, ...controls),
  )
  // The main button has the focus, so a space bar or a plug-in switch can press it.
  ;(screen.querySelector('.controls .huge') ?? screen.querySelector('h1'))?.focus({ preventScroll: true })
}

function draw() {
  if (replaced) return
  const { phase, turn, session } = state
  if (phase !== 'question' && answer?.running) return // our own tap is still on its way
  const next = `${session}/${phase}/${phase === 'question' ? turn.n : state.closing}`
  if (next === done) return
  if (phase === 'question' && !begun) return drawContinue()
  if (view.startsWith(next)) return
  if (phase === 'none') show(next, [title('Getting ready…')])
  if (phase === 'consent') drawConsent(next)
  if (phase === 'declined') {
    closeMic()
    show(next, [title('That’s fine. Nothing is being recorded.')])
  }
  if (phase === 'thinking') drawThinking(next)
  if (phase === 'question') void drawQuestion(next)
  if (phase === 'finished') drawFinished(next)
}

function drawConsent(name) {
  const words = [
    'May I record you, so your family can keep your story?',
    'Your voice stays on this computer.',
    `Your words are turned into text here, and the text is sent to ${state.service}, so it can ask the next question.`,
    'You can pause, skip or stop at any time.',
  ]
  show(
    name,
    [title(words[0]), ...words.slice(1).map((line) => text(line, 'hint'))],
    [
      button('Yes, record me', 'huge primary', async () => {
        try {
          await openMic()
        } catch (error) {
          return drawMicProblem(name, error)
        }
        hush()
        begun = true
        void navigator.wakeLock?.request('screen').catch(() => {})
        await send('consent', { yes: 1 })
      }),
      element(
        'div',
        { className: 'row' },
        button('No, thank you', 'big', () => {
          hush()
          return send('consent', { yes: 0 })
        }),
        button('Read this to me', 'big', () => speak(words.join(' '))),
      ),
    ],
  )
}

function drawMicProblem(name, error) {
  const reason =
    error.name === 'NotAllowedError'
      ? 'The browser is not allowed to use the microphone. Allow it next to the page’s address, then try again.'
      : error.name === 'NotFoundError'
        ? 'No microphone was found. Connect one, then try again.'
        : 'The microphone could not start. Close other programs that use it, then try again.'
  show(`${name}/microphone`, [title(reason)], [button('Try again', 'huge primary', () => { view = ''; draw() })])
}

/** After a reload: sound needs a fresh tap. */
function drawContinue() {
  if (view === 'continue') return
  show('continue', [title('Shall we carry on?')], [
    button('Continue', 'huge primary', async () => {
      try {
        if (!mic) await openMic()
      } catch (error) {
        return drawMicProblem('continue', error)
      }
      begun = true
      draw()
    }),
  ])
}

function drawThinking(name) {
  const controls = begun && state.turn ? [button('I have more to say', 'big', () => send('more'))] : []
  show(name, [title(state.turn ? 'Thank you.' : 'Thank you. We’re about to begin.'), text('One moment…', 'hint')], controls)
}

async function drawQuestion(name) {
  const { turn } = state
  answer = new Answer(turn.n)
  const mine = answer
  const more = turn.question === ''
  const words = more ? 'I’m listening.' : turn.question
  // Do not repeat a question they were already answering before a reload.
  if (!more && turn.parts === 0) {
    show(`${name}/speaking`, [title(words)], [button('Answer now', 'huge', hush)])
    await speak(words)
    if (answer !== mine) return
  }
  try {
    if (!mic) await openMic()
    if (answer !== mine) return
    mine.start()
    drawListening(name, words)
  } catch (error) {
    drawMicProblem(name, error)
  }
}

function drawListening(name = `${state.session}/question/${state.turn.n}`, words = state.turn.question || 'I’m listening.') {
  const bar = element('div')
  show(
    `${name}/listening`,
    [
      title(words),
      element('p', { className: 'hint' }, element('span', { className: 'dot', ariaHidden: 'true' }), 'Recording. Take all the time you need.'),
      element('div', { className: 'meter', ariaHidden: 'true' }, bar),
    ],
    [
      button('I’m done', 'huge primary', () => finish('answered')),
      element(
        'div',
        { className: 'row' },
        button('Pause', 'big', () => {
          answer.pause()
          drawPaused()
        }),
        state.turn.question &&
          button('Hear it again', 'big', async () => {
            answer.pause()
            const mine = answer
            show(`${name}/speaking`, [title(words)], [button('Answer now', 'huge', hush)])
            await speak(words)
            if (answer === mine) await carryOn()
          }),
        button('Skip', 'big', () => finish('skipped')),
        button('Stop', 'big danger', () => {
          answer.pause()
          drawStop()
        }),
      ),
    ],
  )
  meter(bar)
}

async function carryOn() {
  try {
    await answer.resume()
    drawListening()
  } catch (error) {
    drawPaused(error.name === 'NotAllowedError' ? 'The microphone is not allowed.' : 'The microphone could not start. Is it connected?')
  }
}

function drawPaused(problem = '') {
  const name = `${state.session}/question/${state.turn.n}/paused`
  show(
    name,
    [title(problem || 'Take a rest. Nothing is being recorded now.')],
    [button('Continue', 'huge primary', carryOn), button('Stop for today', 'big danger', drawStop)],
  )
}

function drawStop() {
  show(
    `${state.session}/question/${state.turn.n}/stop`,
    [title('Shall we stop for today?'), text('Everything you said is kept.', 'hint')],
    [button('Keep going', 'huge primary', carryOn), button('Yes, stop', 'big danger', () => finish('stopped'))],
  )
}

async function finish(outcome) {
  const mine = answer
  const { turn } = state
  done = `${state.session}/question/${turn.n}`
  show(`${state.session}/saving`, [title('Thank you.'), text('One moment…', 'hint')])
  await mine.stop()
  if (answer === mine) answer = null
  await send('finish', { turn: turn.n, outcome }).catch((error) => console.error(error))
}

function drawFinished(name) {
  void answer?.stop()
  answer = null
  closeMic()
  const words = state.closing || 'Thank you. That’s all for today.'
  const help = state.help
    ? [
        element(
          'div',
          { className: 'notice warning' },
          text('Please talk to someone now. This computer cannot keep you safe.'),
          text('In the United States, call or text 988 for the crisis line. In an emergency call 911.'),
          text('Elsewhere, call your local emergency number.'),
        ),
      ]
    : []
  show(name, [title(words), ...help, text('The recording has stopped, and everything is saved.', 'hint')])
  if (begun && state.closing) void speak(words)
}

function meter(bar) {
  const samples = new Float32Array(1024)
  let shown = 0
  const step = () => {
    if (!bar.isConnected) return
    let level = 0
    if (mic && answer?.running) {
      mic.analyser.getFloatTimeDomainData(samples)
      const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length)
      // -60 dB (a quiet room) is empty, -15 dB (a clear voice) is full.
      level = Math.min(1, Math.max(0, (20 * Math.log10(rms || 1e-9) + 60) / 45))
    }
    shown = Math.max(level, shown * 0.92)
    bar.style.transform = `scaleX(${shown})`
    requestAnimationFrame(step)
  }
  step()
}
