import { useCallback, useEffect, useRef, useState } from 'react'
import { listRecordings, type Recording } from './db'
import { explain } from './explain'
import { day, spoken } from './format'
import { Recorder } from './recorder'
import { RecordingScreen } from './RecordingScreen'
import { DetailScreen } from './DetailScreen'

type Screen =
  | { name: 'home' }
  | { name: 'recording'; recorder: Recorder }
  | { name: 'detail'; recording: Recording; justSaved: boolean; lostAudio?: boolean }

export function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'home' })
  const [recordings, setRecordings] = useState<Recording[]>()
  const [problem, setProblem] = useState('')
  const [starting, setStarting] = useState(false)
  const live = useRef<Recorder | undefined>(undefined)

  const refresh = useCallback(async () => {
    try {
      setRecordings(await listRecordings())
    } catch {
      setRecordings([])
      setProblem(
        'This browser cannot keep recordings. Private browsing may be on. Open this page in a normal window.',
      )
    }
  }, [])

  useEffect(() => void refresh(), [refresh])

  // The phone's Back button returns to the list, and never ends a recording.
  useEffect(() => {
    const back = () => {
      if (live.current) history.pushState(null, '')
      else {
        setScreen({ name: 'home' })
        void refresh()
      }
    }
    const leaving = (event: BeforeUnloadEvent) => {
      if (live.current) event.preventDefault()
    }
    window.addEventListener('popstate', back)
    window.addEventListener('beforeunload', leaving)
    return () => {
      window.removeEventListener('popstate', back)
      window.removeEventListener('beforeunload', leaving)
    }
  }, [refresh])

  async function record(carryOn?: Recording) {
    setProblem('')
    setStarting(true)
    try {
      const recorder = await (carryOn ? Recorder.carryOn(carryOn) : Recorder.start())
      live.current = recorder
      if (!carryOn) history.pushState(null, '')
      setScreen({ name: 'recording', recorder })
    } catch (error) {
      setProblem(explain(error))
    } finally {
      setStarting(false)
    }
  }

  async function finish(recorder: Recorder) {
    const recording = await recorder.stop()
    live.current = undefined
    setScreen({ name: 'detail', recording, justSaved: true, lostAudio: recorder.lostAudio })
  }

  if (screen.name === 'recording') {
    return <RecordingScreen recorder={screen.recorder} onFinish={() => finish(screen.recorder)} />
  }

  if (screen.name === 'detail') {
    return (
      <DetailScreen
        key={screen.recording.id}
        {...screen}
        problem={problem}
        busy={starting}
        onCarryOn={(recording) => record(recording)}
        onClose={() => history.back()}
      />
    )
  }

  return (
    <main>
      <h1 className="brand">Obra-Memoir</h1>
      {problem && (
        <p className="notice warning" role="alert">
          {problem}
        </p>
      )}
      <HomeScreenTip />
      <button className="huge record" disabled={starting} onClick={() => record()}>
        <span className="dot" aria-hidden="true" />
        {starting ? 'Getting ready…' : 'Start recording'}
      </button>
      <p>Recordings stay on this device. Nothing is sent anywhere.</p>

      <h2>Your recordings</h2>
      {recordings?.length === 0 && <p>Nothing here yet.</p>}
      <ul className="list">
        {recordings?.map((recording) => (
          <li key={recording.id}>
            <button
              className="item"
              onClick={() => {
                setProblem('')
                history.pushState(null, '')
                setScreen({ name: 'detail', recording, justSaved: false })
              }}
            >
              <strong>{recording.title}</strong>
              <span>
                {day(recording.createdAt)}, {spoken(recording.durationMs)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </main>
  )
}

/**
 * Safari can clear a website's storage after a week without use, but not a Home Screen app's.
 * It comes before Start because recordings made in Safari do not move to the Home Screen app.
 */
function HomeScreenTip() {
  const isIPhone =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isInstalled = matchMedia('(display-mode: standalone)').matches
  if (!isIPhone || isInstalled) return null
  return (
    <div className="notice">
      <h2>Do this before you record</h2>
      <p>
        Tap Share, then “Add to Home Screen”, and always open Obra-Memoir from there. Otherwise this
        phone may delete recordings when the page has not been opened for a week.
      </p>
    </div>
  )
}
