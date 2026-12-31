import AxeBuilder from '@axe-core/playwright'
import { chromium, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name })

/** Presses like a person: the app ignores a second press within 0.7 seconds. */
async function press(page: Page, name: string | RegExp) {
  await page.waitForTimeout(750)
  await button(page, name).click()
}

async function start(page: Page) {
  await press(page, 'Start recording')
  await expect(page.getByRole('heading', { name: 'Recording' })).toBeVisible()
}

const seconds = async (page: Page) => {
  const [minutes, rest] = (await page.getByRole('timer').innerText()).split(':')
  return Number(minutes) * 60 + Number(rest)
}

/** Decodes the stored parts, to compare real audio length with what the app says. */
const decode = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('obra-memoir')
      request.onsuccess = () => resolve(request.result)
    })
    const all = (store: string) =>
      new Promise<any[]>((resolve) => {
        const request = db.transaction(store).objectStore(store).getAll()
        request.onsuccess = () => resolve(request.result)
      })
    const [recordings, chunks] = [await all('recordings'), await all('chunks')]
    db.close()
    const parts = new Map<string, any[]>()
    for (const chunk of chunks) {
      const key = `${chunk.recordingId}/${chunk.part}`
      parts.set(key, [...(parts.get(key) ?? []), chunk])
    }
    const lengths: number[] = []
    let loudest = 0
    for (const part of parts.values()) {
      const data = await new Blob(part.map((chunk) => chunk.data)).arrayBuffer()
      const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(data)
      lengths.push(audio.duration)
      for (const sample of audio.getChannelData(0)) loudest = Math.max(loudest, Math.abs(sample))
    }
    return { recordings, chunks: chunks.length, lengths, loudest }
  })

test('record, pause, resume, stop, name, find again and play', async ({ page }) => {
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(3000)

  await press(page, 'Pause')
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible()
  const atPause = await seconds(page)
  await page.waitForTimeout(2500)
  expect(await seconds(page)).toBe(atPause)

  await press(page, 'Continue')
  await page.waitForTimeout(3000)
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()

  await page.getByLabel('Name').fill('How we met')
  await press(page, 'Done')
  await page.reload()
  await press(page, /How we met/)

  const { recordings, lengths, loudest } = await decode(page)
  expect(lengths).toHaveLength(1)
  expect(loudest).toBeGreaterThan(0.01)
  // The length shown matches the audio, so the pause was left out of both.
  expect(Math.abs(lengths[0] - recordings[0].durationMs / 1000)).toBeLessThan(0.7)
  expect(lengths[0]).toBeGreaterThan(5)

  await press(page, 'Play')
  await expect
    .poll(() => page.locator('audio').evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeGreaterThan(1)
  await press(page, 'Forward 15 seconds')
  await expect(button(page, 'Play')).toBeVisible() // reached the end and stopped
})

test('audio said before the browser is killed is kept', async ({ baseURL }) => {
  const profile = mkdtempSync(join(tmpdir(), 'obra-'))
  const open = () =>
    chromium.launchPersistentContext(profile, {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--remote-debugging-port=0',
      ],
      permissions: ['microphone'],
      baseURL,
    })
  let context = await open()
  let page = await context.newPage()
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(7000)

  // Kill every process of this browser at once: nothing gets a chance to clean up.
  execFileSync('pkill', ['-9', '-f', '--', `--user-data-dir=${profile}`])
  await context.close().catch(() => {})
  rmSync(join(profile, 'SingletonLock'), { force: true })

  context = await open()
  page = await context.newPage()
  await page.goto('/')
  await page.locator('.item').click()
  await expect(page.getByText('closed before Stop was pressed')).toBeVisible()
  const { lengths } = await decode(page)
  expect(lengths).toHaveLength(1)
  expect(lengths[0]).toBeGreaterThan(4)

  await press(page, 'Play')
  await expect
    .poll(() => page.locator('audio').evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeGreaterThan(1)
  await context.close()
  rmSync(profile, { recursive: true, force: true })
})

/** Keeps hold of the microphone so a test can take it away, as a phone does. */
async function watchMicrophone(page: Page) {
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await original(options)
      ;(window as any).track = stream.getAudioTracks()[0]
      return stream
    }
  })
}
const takeMicrophone = (page: Page) =>
  page.evaluate(() => (window as any).track.dispatchEvent(new Event('mute')))

test('a call or locked screen: says so, keeps the audio, and continues in the same recording', async ({
  page,
}) => {
  await watchMicrophone(page)
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(3000)
  await takeMicrophone(page)
  await expect(page.getByRole('heading', { name: 'Recording has stopped' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Everything before that is saved')
  expect((await decode(page)).lengths[0]).toBeGreaterThan(2)

  await press(page, 'Continue')
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  await page.waitForTimeout(3000)
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
  const { recordings, lengths } = await decode(page)
  expect(recordings).toHaveLength(1)
  expect(lengths).toHaveLength(2)

  // Both parts play one after the other.
  await press(page, 'Play')
  await expect
    .poll(() => page.getByLabel('Position').inputValue().then(Number), { timeout: 15000 })
    .toBeGreaterThan(lengths[0] * 1000 + 500)
})

test('losing the microphone while paused does not alarm, and recording can continue', async ({
  page,
}) => {
  await watchMicrophone(page)
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(2500)
  await press(page, 'Pause')
  await takeMicrophone(page)
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible()
  await press(page, 'Continue')
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  await page.waitForTimeout(1500)
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
  expect((await decode(page)).lengths).toHaveLength(2)
})

test('a full device: warns, keeps what was saved, and recovers', async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: [any]) {
      if ((window as any).full && this.name === 'chunks')
        throw new DOMException('full', 'QuotaExceededError')
      return put.apply(this, args)
    }
  })
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(2500)
  await page.evaluate(() => ((window as any).full = true))
  await expect(page.getByRole('alert')).toContainText('could not save any more')
  await press(page, 'Continue')
  await expect(page.getByRole('alert')).toContainText('This device is full')

  await page.evaluate(() => ((window as any).full = false))
  await press(page, 'Continue')
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  await page.waitForTimeout(1500)
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  const { recordings, lengths } = await decode(page)
  const total = lengths.reduce((a, b) => a + b)
  // The seconds that first failed to save were written later.
  expect(Math.abs(total - recordings[0].durationMs / 1000)).toBeLessThan(1)
})

test('record more, save a copy, and delete only after confirming', async ({ page }) => {
  await page.addInitScript(() => (navigator.canShare = () => false))
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(1500)
  await press(page, 'Stop and save')
  await press(page, 'Record more')
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  await page.waitForTimeout(1500)
  await page.goBack() // the phone's Back button must not end a recording
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  await press(page, 'Stop and save')
  await page.getByLabel('Name').fill('Both parts')

  const downloads: string[] = []
  page.on('download', async (download) => {
    if (statSync(await download.path()).size > 1000) downloads.push(download.suggestedFilename())
  })
  await press(page, 'Save a copy')
  await expect.poll(() => downloads.length).toBe(2)
  expect(downloads.sort()[0]).toMatch(/Both parts.*part 1 of 2.*\.webm/)

  await press(page, 'Delete')
  await press(page, 'Keep it')
  await press(page, 'Delete')
  await press(page, 'Yes, delete it')
  await expect(page.getByText('Nothing here yet.')).toBeVisible()
  expect((await decode(page)).chunks).toBe(0)
})

test('a second tab does not touch a live recording', async ({ page, context }) => {
  await page.goto('/')
  await start(page)
  await page.waitForTimeout(2500)
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.getByText('Nothing here yet.')).toBeVisible()
  await page.bringToFront()
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
})

test('a shaky double tap on Start does not pause', async ({ page }) => {
  await page.goto('/')
  await button(page, 'Start recording').dblclick({ delay: 20 })
  await expect(page.getByRole('heading', { name: 'Recording', exact: true })).toBeVisible()
  const pause = (await button(page, 'Pause').boundingBox())!
  await page.waitForTimeout(800)
  await page.mouse.dblclick(pause.x + 50, pause.y + 50)
  await expect(page.getByRole('heading', { name: 'Paused' })).toBeVisible()
})

test('says what to do when the microphone is refused', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('no', 'NotAllowedError'))
  })
  await page.goto('/')
  await press(page, 'Start recording')
  await expect(page.getByRole('alert')).toContainText('Allow the microphone')
  await expect(button(page, 'Start recording')).toBeEnabled()
})

test('opens and records without internet', async ({ page, context }) => {
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await context.setOffline(true)
  await page.reload()
  await start(page)
})

test('accessible: contrast, names, button size and enlarged text', async ({ page }) => {
  const check = async () => {
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze()
    expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])
    for (const each of await page.getByRole('button').all()) {
      expect((await each.boundingBox())!.height).toBeGreaterThanOrEqual(80)
    }
    // Nothing runs off the side, even on a small phone with text at 150%.
    await page.setViewportSize({ width: 320, height: 640 })
    await page.evaluate(() => (document.documentElement.style.fontSize = '206%'))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await page.evaluate(() => (document.documentElement.style.fontSize = ''))
    await page.setViewportSize({ width: 390, height: 844 })
  }
  await page.goto('/')
  await check()
  await start(page)
  await check()
  await press(page, 'Pause')
  await check()
  await press(page, 'Stop and save')
  await expect(page.getByRole('heading', { name: 'Saved' })).toBeVisible()
  await press(page, 'Delete')
  await check()
})
