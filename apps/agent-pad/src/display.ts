export function limitLabel(text: string, maxLabel: number): string {
  return maxLabel > 0 ? text.slice(0, maxLabel) : text
}

const MIC_PREFIX = 'mic unavailable: '

/**
 * The machine reason code of a status line ("mic unavailable: permission_denied"), or '' when it carries none. It stays
 * in logs (clientEvent) and in a data attribute, never in the words a person reads or the host speaks.
 */
export function statusCode(status: string): string {
  return status.startsWith(MIC_PREFIX) ? status.slice(MIC_PREFIX.length).trim() : ''
}

/** The words for a status line: raw reason codes become plain text, every other status passes through unchanged. */
export function humanStatus(status: string): string {
  if (!status.startsWith(MIC_PREFIX)) return status
  const code = statusCode(status)
  // Another permission dialog is still open: an unanswered question, not a refusal (the native cue says the same, F-Q7).
  if (code === 'permission_pending_retry') return 'Microphone permission is awaiting an answer. Retry after it closes.'
  if (code.startsWith('permission')) return 'Microphone not allowed. Use the microphone access action, then record again.'
  if (code === 'NotAllowedError' || code === 'SecurityError') return 'Microphone not allowed. Allow microphone access, then record again.'
  if (code === 'NotFoundError') return 'No microphone found.'
  if (code === 'Timeout') return 'The microphone did not answer in time.'
  return 'Microphone unavailable. Nothing recorded.'
}

export function displayStatus(recording: boolean, selectedName: string | undefined, status: string, maxLabel: number): string {
  return limitLabel(recording ? `Recording for ${selectedName ?? ''}…` : humanStatus(status), maxLabel)
}
