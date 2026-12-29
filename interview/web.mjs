// Serves the interview page to this computer only, and receives the audio.
import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { PORT, ROOT } from './config.mjs'

const FILES = {
  '/': ['interview/page/index.html', 'text/html; charset=utf-8'],
  '/page.js': ['interview/page/page.js', 'text/javascript; charset=utf-8'],
  '/page.css': ['interview/page/page.css', 'text/css; charset=utf-8'],
  '/styles.css': ['src/styles.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['public/icon.svg', 'image/svg+xml'],
}
const CSP = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const MAX_BODY = 20 * 1024 * 1024

export class Web {
  session = null
  /** Which AI service receives the text. Shown when asking for consent. */
  service = 'an AI service'
  #key = randomBytes(24).toString('hex')
  #client = null
  #server
  #port

  get pageOpen() {
    return this.#client !== null
  }

  get url() {
    return `http://localhost:${this.#port}/?key=${this.#key}`
  }

  async start() {
    if (this.#server) return
    const server = createServer((req, res) => {
      this.#handle(req, res).catch((error) => {
        if (!res.headersSent) res.writeHead(409, { 'Content-Type': 'text/plain' })
        res.end(String(error.message))
      })
    })
    await listen(server, PORT).catch((error) => {
      if (error.code !== 'EADDRINUSE') throw error
      return listen(server, 0)
    })
    this.#server = server
    this.#port = server.address().port
  }

  use(session) {
    this.session?.off('change', this.#push)
    this.session = session
    session.on('change', this.#push)
    this.#push()
  }

  /** Opens the page. Chrome comes first on a Mac because that is where it was tested. */
  open() {
    if (process.env.OBRA_NO_OPEN || this.pageOpen) return
    const launch = (command, args, fallback) => {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      child.once('error', () => fallback?.())
      child.once('exit', (code) => code && fallback?.())
      child.unref()
    }
    if (process.platform === 'darwin') {
      launch('open', ['-a', 'Google Chrome', this.url], () => launch('open', [this.url]))
    } else if (process.platform === 'win32') {
      launch('rundll32', ['url.dll,FileProtocolHandler', this.url])
    } else launch('xdg-open', [this.url])
  }

  #push = () => {
    this.#client?.res.write(`data: ${JSON.stringify(this.#state())}\n\n`)
  }

  #state() {
    const { session } = this
    if (!session) return { phase: 'none' }
    const { phase, closing, help, turn } = session
    return {
      session: session.startedAt,
      service: this.service,
      phase,
      closing,
      help,
      turn: turn && { n: turn.n, question: turn.question, parts: turn.parts.length },
    }
  }

  async #handle(req, res) {
    const url = new URL(req.url, 'http://localhost')
    // Another website must not be able to reach this server, even by pointing its name here.
    const host = `localhost:${this.#port}`
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      return void res.writeHead(403).end()
    }
    if (req.method === 'GET' && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname]
      const headers = {
        'Content-Type': type,
        'Content-Security-Policy': CSP,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      }
      const body = await readFile(join(ROOT, file))
      return void res.writeHead(200, headers).end(body)
    }
    if (!url.pathname.startsWith('/api/')) return void res.writeHead(404).end()
    if (!same(url.searchParams.get('key') ?? '', this.#key)) return void res.writeHead(403).end()
    if (req.method === 'GET' && url.pathname === '/api/events') return this.#events(url, res)
    if (req.method !== 'POST') return void res.writeHead(405).end()

    const body = await readBody(req)
    const { session } = this
    if (!session || url.searchParams.get('session') !== session.startedAt) throw new Error('This interview is over')
    const number = (name) => Number(url.searchParams.get(name))
    let reply = {}
    switch (url.pathname) {
      case '/api/consent':
        session.consent(url.searchParams.get('yes') === '1')
        break
      case '/api/part':
        reply = { part: session.openPart(number('turn'), url.searchParams.get('type') === 'mp4' ? 'mp4' : 'webm') }
        break
      case '/api/audio':
        session.addAudio(number('turn'), number('part'), number('seq'), body)
        break
      case '/api/finish': {
        const outcome = url.searchParams.get('outcome')
        if (!['answered', 'skipped', 'stopped'].includes(outcome)) throw new Error('Unknown outcome')
        session.finish(number('turn'), outcome)
        break
      }
      case '/api/more':
        session.addMore()
        break
      default:
        return void res.writeHead(404).end()
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
  }

  /** One page at a time: a second window takes over, so nothing is recorded twice. */
  #events(url, res) {
    const id = url.searchParams.get('client')
    if (this.#client && this.#client.id !== id) this.#client.res.write('event: replaced\ndata: 1\n\n')
    this.#client?.res.end()
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    res.write('retry: 1000\n\n')
    const client = { id, res }
    this.#client = client
    const beat = setInterval(() => res.write(': \n\n'), 15000)
    res.on('close', () => {
      clearInterval(beat)
      if (this.#client === client) this.#client = null
    })
    this.#push()
  }
}

const listen = (server, port) =>
  new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

function same(a, b) {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

async function readBody(req) {
  const pieces = []
  let size = 0
  for await (const piece of req) {
    size += piece.length
    if (size > MAX_BODY) throw new Error('Too much audio at once')
    pieces.push(piece)
  }
  return Buffer.concat(pieces)
}
