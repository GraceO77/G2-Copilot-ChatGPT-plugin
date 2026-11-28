import {
  AudioInputSource, CreateStartUpPageContainer, OsEventTypeList,
  TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge
} from '@evenrealities/even_hub_sdk'
import { makeWav, maxPcmBytes, maxSeconds } from './audio.js'
import './style.css'

const byId = id => document.getElementById(id)
const provider = byId('provider')
const backend = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '')
let key = ''
let configuration
let bridge
let phase = 'idle'
let recording
let renderQueue = Promise.resolve()
let exited = false

function display(text) {
  byId('status').textContent = text
  if (bridge && !exited) {
    renderQueue = renderQueue.then(async () => {
      if (exited) return
      const updated = await bridge.textContainerUpgrade(new TextContainerUpgrade({
        containerID: 1, containerName: 'assistant', content: text
      }))
      if (!updated) throw new Error('display update failed')
    }).catch(() => { byId('device').textContent = 'Could not update the glasses display.' })
  }
}

async function api(path, options = {}) {
  const response = await fetch(backend + '/api/' + path, {
    ...options,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, ...options.headers }
  })
  if (response.status === 204) return
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error || 'Request failed (' + response.status + ').')
  return payload
}

function showReady() {
  const copilot = provider.value === 'copilot'
  byId('sign-in').hidden = !copilot || !configuration?.copilot || configuration.demo
  byId('disconnect').hidden = !copilot || !configuration?.microsoftConnected || configuration.demo
  if (!configuration) return display('Connect on your phone.')
  if (!configuration[provider.value]) return display('This assistant is unavailable.')
  if (copilot && !configuration.microsoftConnected) return display('Connect Microsoft on your phone.')
  display((configuration.demo ? 'Demo · ' : '') + (copilot ? 'Copilot' : 'OpenAI') + '\nTap to ask.')
}

async function refresh() {
  configuration = await api('status')
  byId('settings').hidden = false
  if (!configuration.openai && configuration.copilot) provider.value = 'copilot'
  if (phase === 'idle') showReady()
}

byId('connection').addEventListener('submit', async event => {
  event.preventDefault()
  if (phase !== 'idle') return
  const field = byId('key')
  key = field.value.trim()
  try {
    await refresh()
    field.value = ''
    byId('connection').hidden = true
  } catch (error) {
    key = ''
    configuration = undefined
    display(error.message)
  }
})
provider.addEventListener('change', () => {
  byId('result').hidden = true
  byId('microsoft-link').hidden = true
  showReady()
})
byId('refresh').addEventListener('click', () => {
  if (phase === 'idle') refresh().catch(error => display(error.message))
})
byId('sign-in').addEventListener('click', async () => {
  if (phase !== 'idle') return
  try {
    const { url } = await api('microsoft/start', { method: 'POST' })
    const link = byId('microsoft-link')
    link.href = url
    link.hidden = false
    display('Open Microsoft sign-in on your phone.')
  } catch (error) { display(error.message) }
})
byId('disconnect').addEventListener('click', async () => {
  if (phase !== 'idle') return
  try {
    await api('microsoft/disconnect', { method: 'POST' })
    byId('microsoft-link').hidden = true
    byId('result').hidden = true
    await refresh()
  } catch (error) { display(error.message) }
})

function showAnswer(result) {
  byId('transcript').textContent = result.transcript
  byId('answer').textContent = result.answer
  byId('sources').replaceChildren()
  for (const source of result.sources ?? []) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    link.href = source.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.textContent = source.label
    item.append(link)
    byId('sources').append(item)
  }
  byId('result').hidden = false
  const text = result.answer.replace(/\[\^\d+\^\]|<\/?[A-Za-z]+>|\*\*|^#{1,6}\s*/gm, '').trim()
  const preview = [...text].slice(0, 200).join('')
  display(preview === text ? preview : preview + '…\nMore on phone.')
}

async function stopAndSend() {
  if (phase !== 'listening') return
  phase = 'processing'
  const turn = recording
  clearTimeout(turn.timer)
  try {
    display('Processing…')
    if (!await bridge.audioControl(false)) throw new Error('Could not stop the microphone.')
    if (exited) return
    if (!turn.size) throw new Error('No audio received. Tap to try again.')
    const result = await api('ask/' + turn.provider, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        'X-Time-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      },
      body: makeWav(turn.chunks),
      signal: turn.controller.signal
    })
    if (!exited) showAnswer(result)
  } catch (error) {
    if (!exited) display(error.message)
  } finally {
    if (!exited) {
      recording = undefined
      phase = 'idle'
      provider.disabled = false
    }
  }
}

async function tap() {
  if (phase === 'listening') return stopAndSend()
  if (phase !== 'idle' || exited) return
  const choice = provider.value
  if (!configuration?.[choice] || (choice === 'copilot' && !configuration.microsoftConnected)) {
    return showReady()
  }
  byId('result').hidden = true
  provider.disabled = true
  phase = 'starting'
  const turn = { provider: choice, chunks: [], size: 0, controller: new AbortController() }
  recording = turn
  try {
    if (!await bridge.audioControl(true, AudioInputSource.Glasses)) throw new Error('Could not start the G2 microphone.')
    if (exited) {
      await bridge.audioControl(false)
      return
    }
    phase = 'listening'
    display('Listening…\nTap to send.')
    turn.timer = setTimeout(() => void stopAndSend(), maxSeconds * 1000)
    if (turn.size >= maxPcmBytes) void stopAndSend()
  } catch (error) {
    if (exited) return
    phase = 'idle'
    provider.disabled = false
    recording = undefined
    display(error.message)
  }
}

function cleanup() {
  if (exited) return
  exited = true
  clearTimeout(recording?.timer)
  recording?.controller.abort()
  recording = undefined
  void bridge?.audioControl(false).catch(() => {})
  unsubscribe?.()
}

let unsubscribe
async function connectGlasses() {
  const candidate = await waitForEvenAppBridge()
  const result = await candidate.createStartUpPageContainer(new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [new TextContainerProperty({
      xPosition: 0, yPosition: 0, width: 576, height: 288, paddingLength: 4,
      containerID: 1, containerName: 'assistant', isEventCapture: 1,
      content: byId('status').textContent
    })]
  }))
  if (result !== 0) throw new Error('Open this app inside Even Hub or the simulator.')
  bridge = candidate
  byId('device').textContent = 'Glasses ready · tap to start and send.'
  unsubscribe = bridge.onEvenHubEvent(event => {
    if (exited) return
    const pcm = event.audioEvent?.audioPcm
    if (pcm && recording && (phase === 'listening' || phase === 'starting')) {
      const size = Math.min(pcm.byteLength, maxPcmBytes - recording.size)
      recording.chunks.push(pcm.slice(0, size))
      recording.size += size
      if (recording.size >= maxPcmBytes) void stopAndSend()
    }
    // A zero-valued tap type can be omitted, but only on a gesture envelope.
    const types = [event.sysEvent, event.textEvent].filter(Boolean)
      .map(item => item.eventType ?? OsEventTypeList.CLICK_EVENT)
    if (types.includes(OsEventTypeList.SYSTEM_EXIT_EVENT) || types.includes(OsEventTypeList.ABNORMAL_EXIT_EVENT)) {
      cleanup()
    } else if (types.includes(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      void bridge.shutDownPageContainer(1).catch(() => {})
    } else if (types.includes(OsEventTypeList.CLICK_EVENT)) {
      void tap()
    }
  })
  window.addEventListener('pagehide', cleanup, { once: true })
}

connectGlasses().catch(error => { byId('device').textContent = error.message })
