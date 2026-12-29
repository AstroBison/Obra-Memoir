# Obra-Memoir

Record a person telling their life story, and keep it for their family.

This first version is a plain recorder that runs as a website on a phone: start, pause, continue, stop, name, and play back. Buttons and text are large, nothing needs a precise touch, and a second tap from a shaky hand is ignored.

## Where recordings are kept

Recordings stay in the browser of the device they were made on. The app has no server and sends nothing. **Save a copy** hands the audio to the phone's own share menu or downloads, and is the only backup: clearing the browser's data, or losing the phone, loses recordings that were not copied.

- **iPhone:** add the page to the Home Screen before recording, and open it from there. Safari can delete a website's data after a week without use.
- Recordings belong to the web address they were made on. Moving the app to another address leaves them behind, so save copies first.

Audio is written to storage every two seconds while the person speaks. If the app is closed or crashes, the recording is repaired the next time it is opened. If the phone takes the microphone away (a call, or an iPhone's locked screen), the app says so and waits for **Continue**. Audio during that time is not recorded.

After such a break, or after **Record more**, a recording has more than one part. They play as one, but **Save a copy** gives one file per part.

## Run it

Needs Node 22.12 or newer.

```sh
npm install
npm run dev     # http://localhost:5173
npm test        # builds the app, then tests it in Chromium with a made-up microphone
```

The tests need Chromium once: `npx playwright install chromium`.

Phones only allow the microphone on `https` addresses, so trying it on a real phone needs a published copy. `.github/workflows/pages.yml` publishes to GitHub Pages from `main`, once Pages is set to "GitHub Actions" in the repository settings.

## This repository is public

Never commit real recordings, transcripts or keys. `.gitignore` blocks common audio files as a safety net.
