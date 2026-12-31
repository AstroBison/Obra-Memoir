export function clock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

/** For reading, and for screen readers: "1 hour 5 minutes", "40 seconds". */
export function spoken(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (seconds < 60) return say(seconds, 'second')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return say(minutes, 'minute')
  const rest = minutes % 60
  return say(Math.floor(minutes / 60), 'hour') + (rest ? ` ${say(rest, 'minute')}` : '')
}

export const day = (when: number) =>
  new Date(when).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
