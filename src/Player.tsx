import { useEffect, useRef, useState } from 'react'
import type { Part } from './db'
import { clock, spoken } from './format'

/** Plays all parts of a recording as if they were one. */
export function Player({ parts }: { parts: Part[] }) {
  const audio = useRef<HTMLAudioElement>(null)
  const urls = useRef<string[]>([])
  const part = useRef(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [failed, setFailed] = useState(false)

  const total = parts.reduce((sum, { ms }) => sum + ms, 0)
  const startOf = (index: number) => parts.slice(0, index).reduce((sum, { ms }) => sum + ms, 0)

  useEffect(() => {
    urls.current = parts.map(({ blob }) => URL.createObjectURL(blob))
    part.current = 0
    if (audio.current) audio.current.src = urls.current[0]
    return () => urls.current.forEach((url) => URL.revokeObjectURL(url))
  }, [parts])

  function play() {
    setFailed(false)
    audio.current!.play().catch((error) => {
      if (error.name !== 'AbortError') {
        setIsPlaying(false)
        setFailed(true)
      }
    })
  }

  function open(index: number, seconds: number) {
    part.current = index
    audio.current!.src = urls.current[index]
    // Recorded files do not state their length, but seeking inside them works.
    if (seconds > 0) audio.current!.currentTime = seconds
  }

  function seek(ms: number) {
    const target = Math.min(Math.max(0, ms), Math.max(0, total - 500))
    let index = parts.length - 1
    while (index > 0 && startOf(index) > target) index--
    const seconds = (target - startOf(index)) / 1000
    if (index === part.current) audio.current!.currentTime = seconds
    else open(index, seconds)
    setPosition(target)
    if (isPlaying) play()
  }

  function ended() {
    if (part.current + 1 < parts.length) {
      open(part.current + 1, 0)
      play()
    } else {
      open(0, 0)
      setIsPlaying(false)
      setPosition(0)
    }
  }

  function toggle() {
    if (isPlaying) {
      setIsPlaying(false)
      audio.current!.pause()
    } else {
      setIsPlaying(true)
      play()
    }
  }

  return (
    <section className="player" aria-label="Listen">
      <audio
        ref={audio}
        preload="auto"
        onEnded={ended}
        onPause={() => {
          // Paused from outside, for example by a phone call.
          if (audio.current && !audio.current.ended && audio.current.readyState > 2) setIsPlaying(false)
        }}
        onTimeUpdate={() => {
          const { ms } = parts[part.current]
          setPosition(startOf(part.current) + Math.min(audio.current!.currentTime * 1000, ms))
        }}
      />
      <button className="huge play" onClick={toggle}>
        {isPlaying ? 'Pause' : 'Play'}
      </button>
      <input
        type="range"
        aria-label="Position"
        aria-valuetext={`${spoken(position)} of ${spoken(total)}`}
        min={0}
        max={Math.max(1, total)}
        step={1000}
        value={position}
        onChange={(event) => seek(Number(event.target.value))}
      />
      <p className="times">
        <span>{clock(position)}</span>
        <span>{clock(total)}</span>
      </p>
      <div className="pair">
        <button className="big" onClick={() => seek(position - 15000)}>
          Back 15 seconds
        </button>
        <button className="big" onClick={() => seek(position + 15000)}>
          Forward 15 seconds
        </button>
      </div>
      {failed && (
        <p className="notice warning" role="alert">
          This recording could not be played here. Try “Save a copy”.
        </p>
      )}
    </section>
  )
}
