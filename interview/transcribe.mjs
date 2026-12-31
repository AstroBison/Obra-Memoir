// npm run transcribe                  finishes interviews that were cut off
// npm run transcribe -- story.m4a …   writes story.txt next to any recording
import { writeFileSync } from 'node:fs'
import { STORIES } from './config.mjs'
import { repair } from './session.mjs'
import { Whisper } from './whisper.mjs'

const whisper = new Whisper()
const files = process.argv.slice(2)
try {
  for (const file of files) {
    const { text } = await whisper.transcribe([file])
    const target = file.replace(/\.[^./\\]+$/, '') + '.txt'
    writeFileSync(target, `${text}\n`, { flag: 'wx' }) // never replaces a text someone corrected
    console.log(target)
  }
  if (!files.length) await repair(STORIES, whisper.transcribe, console.log)
} catch (error) {
  console.error(error.code === 'EEXIST' ? `${error.path} is already there` : error.message)
  process.exitCode = 1
}
whisper.stop()
