# Obra-Memoir

Record a person telling their life story, and keep it for their family.

There are two parts: a plain recorder for phones, and [live interviews with an AI](#live-interviews-with-an-ai) on a computer.

The recorder is a website: start, pause, continue, stop, name, and play back. Buttons and text are large, nothing needs a precise touch, and a second tap from a shaky hand is ignored.

## Where phone recordings are kept

Recordings stay in the browser of the device they were made on. The app has no server and sends nothing. **Save a copy** hands the audio to the phone's own share menu or downloads, and is the only backup: clearing the browser's data, or losing the phone, loses recordings that were not copied.

- **iPhone:** add the page to the Home Screen before recording, and open it from there. Safari can delete a website's data after a week without use.
- Recordings belong to the web address they were made on. Moving the app to another address leaves them behind, so save copies first.

Audio is written to storage every two seconds while the person speaks. If the app is closed or crashes, the recording is repaired the next time it is opened. If the phone takes the microphone away (a call, or an iPhone's locked screen), the app says so and waits for **Continue**. Audio during that time is not recorded.

After such a break, or after **Record more**, a recording has more than one part. They play as one, but **Save a copy** gives one file per part.

## Run the phone recorder

Needs Node 22.12 or newer.

```sh
npm install
npm run dev     # http://localhost:5173
npm test        # builds the app, then tests it in Chromium with a made-up microphone
```

The tests need Chromium once: `npx playwright install chromium`.

Phones only allow the microphone on `https` addresses, so using it on a real phone needs a published copy:

- **On your own server:** a Docker image is published on every change to `main`. [Host it yourself](docs/self-hosting.md) has the steps, including Unraid.
- **Without a server:** set Pages to "GitHub Actions" in the repository settings, then run "Publish website" from the Actions tab.

## Live interviews with an AI

An AI interviewer asks a question aloud, listens for as long as the person wants to talk, and asks a fitting follow-up. It runs inside [Claude Code](https://code.claude.com/docs/en/overview) on a computer, with a helper nearby. The storyteller only sees a page with one question and large buttons.

The voice stays on the computer: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) turns it into text there. **The text is sent to the AI service**, and the page asks the storyteller for consent at the start of every session.

### Set it up on a Mac

An Apple silicon Mac with 16 GB of memory is a good guess for comfortable speed. You need [Homebrew](https://brew.sh) and Claude Code.

```sh
brew install node ffmpeg whisper-cpp
git clone https://github.com/AstroBison/Obra-Memoir
cd Obra-Memoir
npm install
npm run setup    # downloads the speech model, 2.9 GB, once
```

Before using a real story, turn off model training in [your Claude privacy settings](https://claude.ai/settings/data-privacy-controls). [What Claude Code keeps](https://code.claude.com/docs/en/data-usage) depends on your plan.

### Run an interview

```sh
claude
```

Trust the folder and allow the `obra` server when asked, then type `/interview`, or for example `/interview Rose childhood`. The page opens by itself. Try it yourself first: check the sound bar moves, the voice is loud enough, and the wait between questions is bearable.

- The space bar presses the main button, so a large plug-in switch that acts as a space bar works too.
- For a more natural voice, download a Premium or Enhanced one in System Settings > Accessibility > Spoken Content.
- If the wait is too long, run `npm run setup -- large-v3-turbo` and start Claude Code with `OBRA_MODEL=large-v3-turbo claude`. It is faster and can make more mistakes.

### What is kept

Each session is a folder in `stories/`, which is never committed: the audio of every answer, `transcript.md`, and a `summary.md` that quotes the person's own words. **There is no other copy, so back this folder up.** The text can be wrong, and the audio is the original.

Audio reaches the disk about every second. If something crashes, `npm run transcribe` finishes the text later. `npm run transcribe -- story.m4a` turns any other recording into text, such as one from the phone recorder.

### Limits

- The interviewer is not a counselor. The crisis part of [its guide](interview/GUIDE.md) has not been reviewed by a professional yet.
- English only for now. Tested with Chrome's engine, not Safari.
- [Codex](https://developers.openai.com/codex) settings are included but untested.

## This repository is public

Never commit real recordings, transcripts or keys. `.gitignore` blocks `stories/` and common audio files as a safety net.
