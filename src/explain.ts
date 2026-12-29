/** Say in plain words why recording could not start. */
export function explain(error: unknown) {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError')
    return 'The microphone is not allowed yet. Allow the microphone for this page in the phone’s settings, then try again.'
  if (name === 'NotFoundError') return 'No microphone was found on this device.'
  if (name === 'NotReadableError')
    return 'Something else is using the microphone, such as a phone call. End it, then try again.'
  if (name === 'QuotaExceededError')
    return 'This device is full. Free some space, then try again.'
  if (!navigator.mediaDevices || !('MediaRecorder' in window))
    return 'This browser cannot record. Open the page in an up-to-date Safari or Chrome, at an address that starts with https.'
  return 'Recording could not start. Please try again.'
}
