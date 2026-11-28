export const sampleRate = 16000
export const maxSeconds = 15
export const maxPcmBytes = sampleRate * 2 * maxSeconds

export function makeWav(chunks) {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const buffer = new ArrayBuffer(44 + size)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const label = (offset, value) => bytes.set(new TextEncoder().encode(value), offset)
  label(0, 'RIFF')
  view.setUint32(4, size + 36, true)
  label(8, 'WAVE')
  label(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  label(36, 'data')
  view.setUint32(40, size, true)
  let offset = 44
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
