import AxeBuilder from '@axe-core/playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect, test as base, type Page } from '@playwright/test'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

type Reply = { status: string; answers?: any[]; url: string; folder: string; [key: string]: any }

/** Plays the part of Claude Code: starts the real program and calls its tools. */
class Agent {
  readonly stories = mkdtempSync(join(tmpdir(), 'obra-test-'))
  readonly client = new Client({ name: 'claude-code', version: '1' })
  transport!: StdioClientTransport
  constructor(readonly whisper: { url: string }, readonly wait = 20) {}

  async start() {
    this.transport = new StdioClientTransport({
      command: 'node',
      args: ['interview/mcp.mjs'],
      env: {
        PATH: process.env.PATH!,
        OBRA_STORIES: this.stories,
        OBRA_PORT: '0',
        OBRA_NO_OPEN: '1',
        OBRA_WAIT_SECONDS: String(this.wait),
        OBRA_WHISPER_URL: this.whisper.url,
      },
    })
    await this.client.connect(this.transport)
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<Reply> {
    const result: any = await this.client.callTool({ name, arguments: args })
    const words = result.content.map((c: any) => c.text)
    if (result.isError) throw new Error(words.join(' '))
    return {
      ...JSON.parse(words[0]),
      url: words[1]?.match(/Page: (\S+)/)?.[1],
      ...(words[1] && { folder: words[1].match(/session: (.+)/)[1] }),
    }
  }
}

type Fixtures = {
  whisper: { url: string; heard: string[]; fail: boolean; seconds: number[] }
  wait: number
  agent: Agent
}
const test = base.extend<Fixtures>({
  wait: [1, { option: true }],
  // Stands in for whisper-server, which needs a large model.
  whisper: async ({}, use) => {
    const whisper = { url: '', heard: [] as string[], fail: false, seconds: [] as number[] }
    const server = createServer(async (req, res) => {
      const body: Buffer[] = []
      for await (const piece of req) body.push(piece as Buffer)
      whisper.seconds.push(Buffer.concat(body).length / 32000) // 16 kHz, 16 bit
      if (whisper.fail) return void res.writeHead(500).end()
      const text = whisper.heard.shift() ?? 'Something else.'
      res.end(JSON.stringify({ text, segments: [{ avg_logprob: text.includes('mumble') ? -1.2 : -0.2 }] }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    whisper.url = `http://127.0.0.1:${(server.address() as any).port}`
    await use(whisper)
    server.close()
  },
  agent: async ({ whisper, wait }, use) => {
    const agent = new Agent(whisper, wait)
    await agent.start()
    await use(agent)
    await agent.client.close()
    rmSync(agent.stories, { recursive: true, force: true })
  },
})

const button = (page: Page, name: string) => page.getByRole('button', { name })
async function press(page: Page, name: string) {
  await expect(button(page, name)).toBeVisible()
  await page.waitForTimeout(750) // the page ignores a second press within 0.7 seconds
  await button(page, name).click()
}
const listening = (page: Page) => expect(page.getByText('Recording. Take all')).toBeVisible()

/** Opens the page and agrees to be recorded. */
async function begin(agent: Agent, page: Page) {
  const started = await agent.call('start_interview', { name: 'Rose', topic: 'Childhood' })
  expect(started.status).toBe('waiting_for_consent')
  await page.goto(started.url)
  const ready = agent.call('wait_for_answer')
  await press(page, 'Yes, record me')
  expect((await ready).status).toBe('ready')
  return started
}

/** Asks, and keeps waiting the way the guide tells the agent to. */
async function ask(agent: Agent, say: string) {
  let reply = await agent.call('ask', { say })
  while (['still_talking', 'transcribing'].includes(reply.status)) reply = await agent.call('wait_for_answer')
  return reply
}

const audioSeconds = (file: string) =>
  Number(
    execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-ar', '16000', '-ac', '1', '-'], {
      maxBuffer: 1e9,
    }).length / 32000,
  )

test('a whole interview: consent, questions, a long answer, skip, stop', async ({ agent, page, whisper }) => {
  whisper.heard = ['Call me Rose.', 'My grandmother had a green stove.', '', 'I am tired now.']
  const { folder } = await begin(agent, page)

  const first = ask(agent, 'What would you like me to call you?')
  await listening(page)
  await page.waitForTimeout(3500) // longer than one tool call may take
  await press(page, 'I’m done')
  expect(await first).toMatchObject({ status: 'answered', answers: [{ number: 1, heard: 'Call me Rose.' }] })

  const second = ask(agent, 'Take me to a place you knew well.')
  await listening(page)
  await expect(page.getByRole('heading')).toHaveText('Take me to a place you knew well.')
  await press(page, 'Pause')
  await page.waitForTimeout(2000)
  await press(page, 'Continue')
  await listening(page)
  await press(page, 'I’m done')
  expect((await second).answers![0].heard).toBe('My grandmother had a green stove.')

  const third = ask(agent, 'Who else was there?')
  await listening(page)
  await press(page, 'Skip')
  expect((await third).status).toBe('skipped')

  const fourth = ask(agent, 'What did it smell like?')
  await listening(page)
  await press(page, 'Stop')
  await press(page, 'Keep going')
  await listening(page)
  await press(page, 'Stop')
  await press(page, 'Yes, stop')
  expect(await fourth).toMatchObject({ status: 'stopped', answers: [{ heard: 'I am tired now.' }] })
  await expect(agent.call('ask', { say: 'One more?' })).rejects.toThrow('over')

  await agent.call('end_interview', { say: 'Thank you, Rose.' })
  await expect(page.getByRole('heading')).toHaveText('Thank you, Rose.')
  await expect(page.getByText('988')).toHaveCount(0)

  expect(readdirSync(join(folder, 'audio'))).toEqual(['001-1.webm', '002-1.webm', '003-1.webm', '004-1.webm'])
  expect(audioSeconds(join(folder, 'audio/001-1.webm'))).toBeGreaterThan(3.5)
  const transcript = readFileSync(join(folder, 'transcript.md'), 'utf8')
  expect(transcript).toContain('> My grandmother had a green stove.')
  expect(JSON.parse(readFileSync(join(folder, 'session.json'), 'utf8')).consentAt).toBeTruthy()
})

test('saying no records nothing', async ({ agent, page }) => {
  const { url, folder } = await agent.call('start_interview', { name: 'Rose' })
  await page.goto(url)
  await press(page, 'No, thank you')
  expect((await agent.call('wait_for_answer')).status).toBe('declined')
  await expect(page.getByText('Nothing is being recorded')).toBeVisible()
  expect(readdirSync(join(folder, 'audio'))).toEqual([])
  await expect(agent.call('ask', { say: 'Are you sure?' })).rejects.toThrow('over')
})

test('more to say after "I’m done" comes before the next question', async ({ agent, page, whisper }) => {
  whisper.heard = ['We had a dog.', 'His name was Biscuit.']
  await begin(agent, page)
  const first = ask(agent, 'Who lived with you?')
  await listening(page)
  await press(page, 'I’m done')
  await first
  await press(page, 'I have more to say')
  await listening(page)
  const next = ask(agent, 'What did you eat?')
  await press(page, 'I’m done')
  const reply = await next
  expect(reply.note).toContain('not asked')
  expect(reply.answers![0]).toMatchObject({ number: 2, heard: 'His name was Biscuit.' })
})

test('a reload in the middle of an answer keeps both halves', async ({ agent, page, whisper }) => {
  whisper.heard = ['First half.', 'Second half.']
  const { folder } = await begin(agent, page)
  const answer = ask(agent, 'Tell me about your work.')
  await listening(page)
  await page.waitForTimeout(3000)
  await page.reload()
  await press(page, 'Continue')
  await listening(page)
  await page.waitForTimeout(1500)
  await press(page, 'I’m done')
  expect((await answer).answers![0].heard).toBe('First half.\nSecond half.')
  expect(audioSeconds(join(folder, 'audio/001-1.webm'))).toBeGreaterThan(1.5)
  expect(existsSync(join(folder, 'audio/001-2.webm'))).toBe(true)
})

test('if the program is killed, the audio so far is on disk and can be transcribed later', async ({ agent, page, whisper }) => {
  const { folder } = await begin(agent, page)
  void ask(agent, 'Tell me a story.').catch(() => {})
  await listening(page)
  await page.waitForTimeout(3000)
  process.kill(agent.transport.pid!, 'SIGKILL')
  const file = join(folder, 'audio/001-1.webm')
  expect(audioSeconds(file)).toBeGreaterThan(1.5)

  // The page keeps recording, says so, and can hand over what never arrived.
  await expect(page.getByRole('alert')).toContainText('has stopped', { timeout: 10000 })
  const download = page.waitForEvent('download')
  await press(page, 'Save this answer')
  const saved = await (await download).path()
  expect(audioSeconds(saved)).toBeGreaterThan(audioSeconds(file) + 2)

  whisper.heard = ['Once upon a time.']
  // Not the blocking kind: the stand-in for whisper runs in this process.
  await promisify(execFile)('node', ['interview/transcribe.mjs'], {
    env: { ...process.env, OBRA_STORIES: agent.stories, OBRA_WHISPER_URL: whisper.url },
  })
  expect(readFileSync(join(folder, 'transcript.md'), 'utf8')).toContain('> Once upon a time.')
})

test('a failed or unclear transcript is reported, never guessed', async ({ agent, page, whisper }) => {
  const { folder } = await begin(agent, page)
  whisper.fail = true
  const first = ask(agent, 'One?')
  await listening(page)
  await press(page, 'I’m done')
  expect((await first).answers![0].problem).toContain('audio is saved')
  whisper.fail = false
  whisper.heard = ['mumble the lake']
  const second = ask(agent, 'Two?')
  await listening(page)
  await press(page, 'I’m done')
  expect((await second).answers![0].unclear).toContain('Do not guess')

  await agent.call('remove_answer', { number: 2 })
  expect(existsSync(join(folder, 'audio/002-1.webm'))).toBe(false)
  for (const file of ['transcript.md', 'session.json']) {
    expect(readFileSync(join(folder, file), 'utf8')).not.toContain('the lake')
  }
})

test('the question is spoken first and is not part of the recording', async ({ agent, page }) => {
  await page.addInitScript(() => {
    const said: string[] = ((window as any).said = [])
    const voice = { name: 'Samantha', lang: 'en-US', localService: true, default: true }
    const remote = { name: 'Google US English', lang: 'en-US', localService: false, default: false }
    class Utterance extends EventTarget {
      onend?: () => void
      voice: any
      constructor(readonly text: string) {
        super()
      }
    }
    let current: Utterance | undefined
    const synth = {
      getVoices: () => [remote, voice],
      speak: (u: Utterance) => {
        said.push(`${u.voice.name}: ${u.text}`)
        current = u
        setTimeout(() => u === current && u.onend?.(), 2000)
      },
      cancel: () => {
        const u = current
        current = undefined
        u?.onend?.()
      },
      addEventListener() {},
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synth })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance })
  })
  await begin(agent, page)
  const first = ask(agent, 'What makes you laugh?')
  await expect(button(page, 'Answer now')).toBeVisible()
  await expect(page.getByText('Recording. Take all')).toHaveCount(0)
  await listening(page) // begins by itself once the question has been read
  await press(page, 'Hear it again')
  await press(page, 'Answer now') // cuts the voice short
  await listening(page)
  await press(page, 'I’m done')
  await first
  const line = 'Samantha: What makes you laugh?'
  expect(await page.evaluate(() => (window as any).said)).toEqual([line, line])
})

test('only this page can reach the program, and a second window takes over', async ({ agent, page, context, request }) => {
  const { url } = await begin(agent, page)
  const { origin, port } = new URL(url)
  expect((await request.get(`${origin}/api/events?key=wrong&client=x`)).status()).toBe(403)
  expect((await request.get(url, { headers: { Origin: 'https://example.com' } })).status()).toBe(403)
  expect((await request.get(url, { headers: { Host: `evil.example:${port}` } })).status()).toBe(403)
  expect((await request.get(`${origin}/stories/`)).status()).toBe(404)

  const second = await context.newPage()
  await second.goto(url)
  await expect(page.getByText('open in another window')).toBeVisible()
  await expect(second.getByRole('heading')).toContainText('Thank you')
})

test('every screen is large, reachable by one key, and accessible', async ({ agent, page }) => {
  const check = async (primary?: string) => {
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(violations.map((v) => `${v.id}: ${v.nodes[0].html}`)).toEqual([])
    for (const node of await page.getByRole('button').all()) {
      const box = (await node.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(80)
      expect(box.width).toBeGreaterThanOrEqual(120)
    }
    if (primary) await expect(button(page, primary)).toBeFocused()
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  const { url } = await agent.call('start_interview', { name: 'Rose' })
  await page.goto(url)
  await expect(button(page, 'Yes, record me')).toBeVisible()
  await check('Yes, record me')
  await page.waitForTimeout(750)
  await page.keyboard.press('Space')
  await expect(page.getByText('about to begin')).toBeVisible()
  await check()
  const answer = ask(agent, 'What is something small that has always made you happy?')
  await listening(page)
  await check('I’m done')
  // Nothing may be pushed off a laptop screen.
  const fits = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)
  expect(fits).toBe(true)
  await press(page, 'Pause')
  await check('Continue')
  await press(page, 'Stop for today')
  await check('Keep going')
  await press(page, 'Yes, stop')
  await answer
  await agent.call('end_interview', { say: 'Thank you.', show_crisis_help: true })
  await expect(page.getByText('988')).toBeVisible()
  await check()
})
