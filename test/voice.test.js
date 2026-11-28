import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { makeWav, maxPcmBytes } from '../src/audio.js'
import { answerCopilot, answerOpenAI, transcribeAzure, transcribeOpenAI } from '../server/providers.js'

test('WAV preserves PCM chunks and their 16 kHz mono format', () => {
  const wav = Buffer.from(makeWav([Uint8Array.of(1, 2), Uint8Array.of(3, 4)]))
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(4), 40)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), 4)
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4])
})

test('Copilot reads the documented response without an assistant-role field', async t => {
  const requests = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/chat')) {
      assert.equal(options.headers.Authorization, 'Bearer delegated-token')
      const body = JSON.parse(options.body)
      assert.match(body.message.text, /^What did we decide\?/)
      assert.equal(body.contextualResources.webContext.isWebEnabled, false)
      assert.equal(body.locationHint.timeZone, 'Europe/London')
      return Response.json({ messages: [
        { text: 'What did we decide?' },
        { text: 'Ship the pilot.', attributions: [
          { attributionType: 'citation', providerDisplayName: 'Decision notes', seeMoreWebUrl: 'https://example.com/notes' },
          { attributionType: 'citation', seeMoreWebUrl: 'javascript:alert(1)' }
        ] }
      ] })
    }
    assert.match(url, /\/beta\/copilot\/conversations$/)
    return Response.json({ id: 'conversation-id' })
  })
  assert.deepEqual(await answerCopilot('What did we decide?', 'delegated-token', 'Europe/London'), {
    answer: 'Ship the pilot.', sources: [{ label: 'Decision notes', url: 'https://example.com/notes' }]
  })
  assert.equal(requests.mock.callCount(), 2)
})

test('transcription routes send WAV to the selected provider', async t => {
  const wav = makeWav([Uint8Array.of(1, 2)])
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('speech.microsoft.com')) {
      assert.equal(options.headers['Ocp-Apim-Subscription-Key'], 'speech-key')
      assert.equal(url.searchParams.get('language'), 'en-US')
      assert.deepEqual(options.body, wav)
      return Response.json({ DisplayText: 'Work question' })
    }
    assert.equal(options.headers.Authorization, 'Bearer openai-key')
    assert.equal(options.body.get('model'), 'gpt-transcribe')
    assert.deepEqual(new Uint8Array(await options.body.get('file').arrayBuffer()), wav)
    return Response.json({ text: 'OpenAI question' })
  })
  assert.equal(await transcribeAzure(wav, { AZURE_SPEECH_REGION: 'eastus', AZURE_SPEECH_KEY: 'speech-key' }), 'Work question')
  assert.equal(await transcribeOpenAI(wav, { OPENAI_API_KEY: 'openai-key' }), 'OpenAI question')
})

test('OpenAI Responses extracts answer text and disables response storage', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /\/v1\/responses$/)
    const body = JSON.parse(options.body)
    assert.equal(body.input, 'OpenAI question')
    assert.equal(body.store, false)
    return Response.json({ output: [{ type: 'reasoning' }, {
      type: 'message', content: [{ type: 'output_text', text: 'Answer from OpenAI.' }]
    }] })
  })
  assert.equal((await answerOpenAI('OpenAI question', { OPENAI_API_KEY: 'test' })).answer, 'Answer from OpenAI.')
})

test('backend demo authenticates and handles WAV uploads for both providers', { timeout: 10000 }, async t => {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  const key = 'only-a-test-key-that-is-long-enough'
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', PILOT_KEY: key, DEMO_MODE: 'true' },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  child.on('error', () => {})
  t.after(() => child.kill())
  await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code]) => { throw new Error('Backend exited: ' + code) })
  ])
  const base = 'http://127.0.0.1:' + port + '/api/'
  assert.equal((await fetch(base + 'status')).status, 401)
  const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'audio/wav' }
  assert.equal((await (await fetch(base + 'status', { headers })).json()).demo, true)
  const post = (provider, body) => fetch(base + 'ask/' + provider, { method: 'POST', headers, body })
  for (const provider of ['openai', 'copilot']) {
    const response = await post(provider, makeWav([Uint8Array.of(1, 2)]))
    assert.equal(response.status, 200)
    assert.match((await response.json()).answer, new RegExp(provider, 'i'))
  }
  assert.equal((await post('openai', Uint8Array.of(1, 2))).status, 400)
  assert.equal((await post('openai', makeWav([new Uint8Array(maxPcmBytes + 2)]))).status, 413)
})
