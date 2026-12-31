import { useEffect, useReducer, useRef, useState } from 'react'
import { explain } from './explain'
import { clock } from './format'
import type { Recorder } from './recorder'

export function RecordingScreen({
  recorder,
  onFinish,
}: {
  recorder: Recorder
  onFinish: () => void
}) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [problem, setProblem] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    recorder.onchange = redraw
    redraw()
    heading.current?.focus()
    return () => void (recorder.onchange = () => {})
  }, [recorder])

  const { state, interruption } = recorder
  const isRecording = state === 'recording'
  const isBusy = state === 'starting' || state === 'stopping'
  const title = {
    starting: 'Getting ready…',
    recording: 'Recording',
    paused: 'Paused',
    interrupted: 'Recording has stopped',
    stopping: 'Saving…',
  }[state]

  async function carryOn() {
    setProblem('')
    try {
      await recorder.resume()
    } catch (error) {
      setProblem(explain(error))
    }
  }

  return (
    <main className={`recording ${state}`}>
      <div className="status">
        <div role="status">
          <h1 ref={heading} tabIndex={-1}>
            {isRecording && <span className="dot" aria-hidden="true" />}
            {title}
          </h1>
        </div>
        <p className="time" role="timer" aria-label="Recorded so far">
          {clock(recorder.elapsedMs)}
        </p>
        <LevelMeter recorder={recorder} />
        {state === 'interrupted' && !problem && (
          <p className="notice warning" role="alert">
            {interruption === 'storage'
              ? 'This device could not save any more. It may be full. What was saved before is safe. Free some space, then continue.'
              : 'The phone took the microphone away. A call or a locked screen can do this. Everything before that is saved.'}
          </p>
        )}
        {problem && (
          <p className="notice warning" role="alert">
            {problem}
          </p>
        )}
        {isRecording && <p>Saved as you speak. Keep the screen on.</p>}
      </div>

      <div className="controls">
        {isRecording ? (
          <button className="huge pause" onClick={() => recorder.pause()}>
            Pause
          </button>
        ) : (
          <button className="huge record" disabled={isBusy} onClick={carryOn}>
            Continue
          </button>
        )}
        <button className="big" disabled={isBusy} onClick={onFinish}>
          Stop and save
        </button>
      </div>
    </main>
  )
}

/** Shows that the phone can hear the person. */
function LevelMeter({ recorder }: { recorder: Recorder }) {
  const bar = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const samples = new Float32Array(1024)
    let frame = 0
    let shown = 0
    const draw = () => {
      let level = 0
      if (recorder.state === 'recording' && recorder.analyser) {
        recorder.analyser.getFloatTimeDomainData(samples)
        const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length)
        // -60 dB (a quiet room) is empty, -15 dB (a clear voice) is full.
        level = Math.min(1, Math.max(0, (20 * Math.log10(rms || 1e-9) + 60) / 45))
      }
      shown = Math.max(level, shown * 0.92)
      if (bar.current) bar.current.style.transform = `scaleX(${shown})`
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [recorder])

  return (
    <div className="meter" aria-hidden="true">
      <div ref={bar} />
    </div>
  )
}
