// Lets the app open without internet. It stores the app's own files, never recordings.
const CACHE = 'app-v1'

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(saveApp())
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return
  event.respondWith(answer(request))
})

async function answer(request) {
  const cache = await caches.open(CACHE)
  const saved = await cache.match(request, { ignoreVary: true })
  // Built files have a hash in their name, so a saved one never goes out of date.
  if (saved && new URL(request.url).pathname.includes('/assets/')) return saved
  try {
    const fresh = await fetch(request)
    if (fresh.ok) await cache.put(request, fresh.clone())
    return fresh
  } catch (error) {
    if (saved) return saved
    throw error
  }
}

/** Save the page and the files it names, so the very first visit already works offline. */
async function saveApp() {
  const cache = await caches.open(CACHE)
  const page = await fetch('./', { cache: 'no-cache' })
  const html = await page.clone().text()
  await cache.put('./', page)
  const files = [...html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)].map((match) => match[1])
  await cache.addAll(files)
}
