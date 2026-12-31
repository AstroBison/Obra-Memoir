// Everything is stored in this browser's IndexedDB. Audio is written as small
// chunks while the person speaks, so a crash costs at most the last few seconds.

export type Recording = {
  id: string
  title: string
  createdAt: number
  mimeType: string
  /** 'recording' until it is stopped properly. Left over after a crash. */
  status: 'recording' | 'done'
  durationMs: number
  /** True when the app closed before Stop was pressed. */
  recovered?: boolean
}

export type Chunk = {
  recordingId: string
  /** Each time the microphone is reopened a new part starts, which is a complete audio file. */
  part: number
  seq: number
  ms: number
  mimeType: string
  data: ArrayBuffer
}

export type Part = { blob: Blob; ms: number }

const chunkRange = (id: string) => IDBKeyRange.bound([id], [id, []])

let opening: Promise<IDBDatabase> | undefined

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('obra-memoir', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('recordings', { keyPath: 'id' })
      request.result.createObjectStore('chunks', { keyPath: ['recordingId', 'part', 'seq'] })
    }
    request.onsuccess = () => {
      // iPhones can drop the connection while the app is in the background: reopen next time.
      request.result.onclose = () => (opening = undefined)
      request.result.onversionchange = () => {
        request.result.close()
        opening = undefined
      }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    opening = undefined
    throw error
  })
  return opening
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => IDBRequest<T> | void,
  retry = true,
): Promise<T> {
  const db = await open()
  let tx: IDBTransaction
  try {
    // 'strict' waits until the data is really on disk, not only in memory.
    tx = db.transaction(['recordings', 'chunks'], mode, { durability: 'strict' })
  } catch (error) {
    opening = undefined
    if (retry) return run(mode, work, false)
    throw error
  }
  return new Promise((resolve, reject) => {
    const request = work(tx)
    tx.oncomplete = () => resolve(request?.result as T)
    tx.onabort = () => reject(tx.error ?? new Error('Saving was interrupted'))
  })
}

export const saveRecording = (recording: Recording) =>
  run('readwrite', (tx) => void tx.objectStore('recordings').put(recording))

export const saveChunk = (chunk: Chunk) =>
  run('readwrite', (tx) => void tx.objectStore('chunks').put(chunk))

export const getRecording = (id: string) =>
  run<Recording | undefined>('readonly', (tx) => tx.objectStore('recordings').get(id))

export const deleteRecording = (id: string) =>
  run('readwrite', (tx) => {
    tx.objectStore('recordings').delete(id)
    tx.objectStore('chunks').delete(chunkRange(id))
  })

export async function updateRecording(id: string, change: Partial<Recording>) {
  const recording = await getRecording(id)
  if (recording) await saveRecording({ ...recording, ...change })
}

const getChunks = (id: string) =>
  run<Chunk[]>('readonly', (tx) => tx.objectStore('chunks').getAll(chunkRange(id)))

/** The audio, as one complete file per part. */
export async function getParts(id: string): Promise<Part[]> {
  const parts = new Map<number, Chunk[]>()
  for (const chunk of await getChunks(id)) {
    parts.set(chunk.part, [...(parts.get(chunk.part) ?? []), chunk])
  }
  return [...parts.values()].map((chunks) => ({
    blob: new Blob(
      chunks.map((chunk) => chunk.data),
      { type: chunks[0].mimeType },
    ),
    ms: chunks.reduce((total, chunk) => total + chunk.ms, 0),
  }))
}

/** Length and next free part number, worked out from what is really on disk. */
export async function measure(id: string) {
  const chunks = await getChunks(id)
  return {
    chunks: chunks.length,
    ms: chunks.reduce((total, chunk) => total + chunk.ms, 0),
    nextPart: (chunks.at(-1)?.part ?? -1) + 1,
  }
}

export const lockName = (id: string) => `recording-${id}`

/** Newest first. Repairs recordings that a crash, a flat battery or a closed tab cut off. */
export async function listRecordings(): Promise<Recording[]> {
  // Look at the locks first: a recording that is live in another tab holds one.
  const locks = (await navigator.locks?.query())?.held?.map((lock) => lock.name) ?? []
  const all = await run<Recording[]>('readonly', (tx) => tx.objectStore('recordings').getAll())
  const list: Recording[] = []
  for (const recording of all) {
    if (recording.status === 'done') {
      list.push(recording)
      continue
    }
    if (locks.includes(lockName(recording.id))) continue
    const { chunks, ms } = await measure(recording.id)
    if (chunks === 0) {
      await deleteRecording(recording.id)
      continue
    }
    const repaired: Recording = { ...recording, status: 'done', durationMs: ms, recovered: true }
    await saveRecording(repaired)
    list.push(repaired)
  }
  return list.sort((a, b) => b.createdAt - a.createdAt)
}
