// The tools the AI interviewer uses. Claude Code or Codex starts this program itself.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { STORIES, WAIT_MS } from './config.mjs'
import { Session } from './session.mjs'
import { Web } from './web.mjs'
import { Whisper } from './whisper.mjs'

const web = new Web()
const whisper = new Whisper()
const server = new McpServer({ name: 'obra', version: '0.1.0' })

const reply = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] })

function current() {
  if (!web.session) throw new Error('No interview is running. Call start_interview first.')
  return web.session
}

function serviceName() {
  const client = server.server.getClientVersion()?.name ?? ''
  if (/claude/i.test(client)) return 'Claude, an AI made by Anthropic'
  if (/codex|openai/i.test(client)) return 'an AI made by OpenAI'
  return 'an AI service'
}

/** Waits until there is something to tell the agent, or the call has to return. */
function settled(session, signal) {
  const done = () =>
    session.phase === 'declined' ||
    (session.waiting.length > 0 ? session.waiting.every((turn) => turn.ready) : session.phase !== 'consent')
  return new Promise((resolve) => {
    const check = () => {
      if (!done() && !signal.aborted && Date.now() < end) return
      clearTimeout(timer)
      session.off('change', check)
      signal.removeEventListener('abort', check)
      resolve(done() && !signal.aborted)
    }
    const end = Date.now() + WAIT_MS
    const timer = setTimeout(check, WAIT_MS + 5)
    session.on('change', check)
    signal.addEventListener('abort', check)
    check()
  })
}

async function hear(session, signal, extra = {}) {
  if (!(await settled(session, signal))) {
    return reply({
      status: session.phase === 'consent' ? 'waiting_for_consent' : session.phase === 'question' ? 'still_talking' : 'transcribing',
      ...(!web.pageOpen && { page: `The interview page is closed. Ask the helper to open ${web.url}` }),
      next: 'Call wait_for_answer now. Say nothing in the chat.',
    })
  }
  if (session.phase === 'declined') {
    return reply({ status: 'declined', next: 'They did not agree to be recorded. Do not ask again. Tell the helper kindly.' })
  }
  const turns = session.waiting
  if (turns.length === 0) {
    return reply({ status: session.phase === 'finished' ? 'finished' : 'ready', next: session.phase === 'finished' ? undefined : 'Call ask.' })
  }
  for (const turn of turns) turn.delivered = true
  return reply({
    status: turns.at(-1).outcome,
    ...extra,
    answers: turns.map((turn) => ({
      number: turn.n,
      question: turn.question || '(they kept talking after the last answer)',
      heard: turn.text,
      ...(turn.unclear && { unclear: 'Parts were hard to hear. Do not guess. Say back what you understood and ask if it is right.' }),
      ...(turn.failed && { problem: `The audio is saved but could not be turned into text: ${turn.failed}. Tell the helper in the chat.` }),
      ...(!turn.text && !turn.failed && { problem: 'No words were heard.' }),
    })),
  })
}

server.registerTool(
  'start_interview',
  {
    description:
      'Opens the large-button interview page and asks the storyteller for consent to record. Call once at the start of each session.',
    inputSchema: {
      name: z.string().describe('What the storyteller likes to be called'),
      topic: z.string().default('').describe('The topic, if one is chosen'),
    },
  },
  async ({ name, topic }, { signal }) => {
    if (web.session && !['finished', 'declined'].includes(web.session.phase)) {
      throw new Error('An interview is already running. Call wait_for_answer, or end_interview to finish it.')
    }
    await web.start()
    web.service = serviceName()
    void whisper.start().catch(() => {}) // loads the model while they read the consent page
    const session = new Session({ root: STORIES, name, topic, transcribe: whisper.transcribe })
    web.use(session)
    web.open()
    const result = await hear(session, signal)
    result.content.push({ type: 'text', text: `Page: ${web.url}\nFolder for this session: ${session.folder}` })
    return result
  },
)

server.registerTool(
  'ask',
  {
    description:
      'Shows one question in large text, reads it aloud, records the answer and returns what was said. Use it for everything you say to the storyteller, because they cannot see the chat.',
    inputSchema: {
      say: z.string().min(1).max(700).describe('Exactly what to say: plain spoken words, one question, no formatting'),
    },
  },
  async ({ say }, { signal }) => {
    const session = current()
    if (['finished', 'declined'].includes(session.phase) && session.waiting.length === 0) {
      throw new Error('This interview is over. Do not ask anything else.')
    }
    if (session.phase === 'thinking' && session.waiting.length === 0) {
      session.ask(say.trim())
      return hear(session, signal)
    }
    return hear(session, signal, { note: 'Your question was not asked, because they had more to say. Reply to this first.' })
  },
)

server.registerTool(
  'wait_for_answer',
  {
    description: 'Keeps waiting when a result says still_talking, transcribing or waiting_for_consent. Call it as often as needed.',
    inputSchema: {},
  },
  async (_, { signal }) => hear(current(), signal),
)

server.registerTool(
  'end_interview',
  {
    description: 'Says a closing line and ends the recording. Everything said so far is kept.',
    inputSchema: {
      say: z.string().max(700).describe('The closing words, read aloud. Not a question.'),
      show_crisis_help: z
        .boolean()
        .default(false)
        .describe('Also show emergency and crisis contacts. Only for the situation described in the interviewer guide.'),
    },
  },
  async ({ say, show_crisis_help }) => {
    const session = current()
    if (session.phase === 'question') throw new Error('They are still answering. Call wait_for_answer.')
    session.end(say.trim(), show_crisis_help)
    return reply({ status: 'finished', folder: session.folder, transcript: 'transcript.md' })
  },
)

server.registerTool(
  'remove_answer',
  {
    description:
      'Permanently deletes the audio and text of one answer from the current session. Only when the storyteller asked for it to be taken out.',
    inputSchema: { number: z.number().int().positive() },
    annotations: { destructiveHint: true },
  },
  async ({ number }) => {
    current().remove(number)
    return reply({ status: 'removed', number })
  },
)

// The agent has closed: finish writing down the last answer, then leave.
async function leave() {
  const session = web.session
  const end = Date.now() + 60000
  while (session?.turns.some((turn) => turn.outcome && !turn.ready) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  whisper.stop()
  process.exit(0)
}
process.stdin.once('end', leave)
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(name, leave)
process.once('exit', () => whisper.stop())

await server.connect(new StdioServerTransport())
