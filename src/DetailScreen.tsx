import { useEffect, useRef, useState } from 'react'
import { deleteRecording, getParts, updateRecording, type Part, type Recording } from './db'
import { day, spoken } from './format'
import { Player } from './Player'

export function DetailScreen(props: {
  recording: Recording
  justSaved: boolean
  lostAudio?: boolean
  problem: string
  busy: boolean
  onCarryOn: (recording: Recording) => void
  onClose: () => void
}) {
  const { recording, justSaved } = props
  const [title, setTitle] = useState(recording.title)
  const [parts, setParts] = useState<Part[]>()
  const [message, setMessage] = useState('')
  const [isDeleting, setIsDeleting] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    heading.current?.focus()
    getParts(recording.id).then(setParts, () => setMessage('This recording could not be opened.'))
  }, [recording.id])

  useEffect(() => {
    if (isDeleting) keepButton.current?.focus()
  }, [isDeleting])

  function rename(name: string) {
    setTitle(name)
    // An empty name would leave nothing to tap in the list, so the old one stays.
    if (name.trim()) {
      updateRecording(recording.id, { title: name.trim() }).then(
        () => setMessage(''),
        () => setMessage('The new name could not be saved.'),
      )
    }
  }

  async function saveCopy() {
    if (!parts) return
    setMessage('')
    const files = parts.map((part, i) => {
      const end = part.blob.type.includes('mp4') ? 'm4a' : 'webm'
      const name = (title.trim() || recording.title).replace(/[\\/:*?"<>|]/g, '-')
      const suffix = parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : ''
      return new File([part.blob], `${name}${suffix}.${end}`, { type: part.blob.type.split(';')[0] })
    })
    if (navigator.canShare?.({ files })) {
      try {
        await navigator.share({ files })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    for (const file of files) {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    setMessage('A copy is in your downloads.')
  }

  async function remove() {
    try {
      await deleteRecording(recording.id)
      props.onClose()
    } catch {
      setMessage('This recording could not be deleted.')
    }
  }

  return (
    <main>
      <h1 ref={heading} tabIndex={-1}>
        {justSaved ? 'Saved' : 'Recording'}
      </h1>
      <p>
        {day(recording.createdAt)}, {spoken(recording.durationMs)}
      </p>
      {recording.recovered && !justSaved && (
        <p className="notice">
          Obra-Memoir closed before Stop was pressed. Everything saved up to then is here.
        </p>
      )}
      {props.lostAudio && (
        <p className="notice warning" role="alert">
          The last few seconds could not be saved. This device may be full.
        </p>
      )}

      <label htmlFor="title">Name</label>
      <input
        id="title"
        value={title}
        maxLength={120}
        autoComplete="off"
        enterKeyHint="done"
        onChange={(event) => rename(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        onBlur={() => title.trim() || setTitle(recording.title)}
      />

      {parts && <Player parts={parts} />}
      <p role="status" className="message">
        {message}
      </p>
      {props.problem && (
        <p className="notice warning" role="alert">
          {props.problem}
        </p>
      )}

      <div className="stack">
        <button className="big primary" onClick={props.onClose}>
          {justSaved ? 'Done' : 'Back to all recordings'}
        </button>
        <button
          className="big"
          disabled={props.busy}
          onClick={() =>
            props.onCarryOn({ ...recording, title: title.trim() || recording.title })
          }
        >
          Record more
        </button>
        <button className="big" disabled={!parts} onClick={saveCopy}>
          Save a copy
        </button>
        {isDeleting ? (
          <div className="notice warning stack" role="group" aria-labelledby="sure">
            <p id="sure">Delete this recording? It cannot be brought back.</p>
            <button ref={keepButton} className="big primary" onClick={() => setIsDeleting(false)}>
              Keep it
            </button>
            <button className="big danger" onClick={remove}>
              Yes, delete it
            </button>
          </div>
        ) : (
          <button className="big danger apart" onClick={() => setIsDeleting(true)}>
            Delete
          </button>
        )}
      </div>
    </main>
  )
}
