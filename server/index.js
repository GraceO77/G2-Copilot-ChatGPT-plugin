import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { maxPcmBytes, sampleRate } from '../src/audio.js'
import {
  answerCopilot, answerOpenAI, graphScopes, providerJson, transcribeAzure, transcribeOpenAI
} from './providers.js'

const env = process.env
const demo = env.DEMO_MODE === 'true'
const pilotKey = env.PILOT_KEY
if (!pilotKey || pilotKey.length < 32) throw new Error('Set PILOT_KEY to a random value of at least 32 characters.')

const app = express()
app.disable('x-powered-by')
app.disable('etag')
const allowedOrigins = new Set((env.ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean))
const hash = value => createHash('sha256').update(value).digest()
const pilotHash = hash('Bearer ' + pilotKey)
const msConfigured = [env.MS_TENANT_ID, env.MS_CLIENT_ID, env.MS_CLIENT_SECRET,
  env.MS_USER_OBJECT_ID, env.MS_REDIRECT_URI, env.AZURE_SPEECH_REGION, env.AZURE_SPEECH_KEY].every(Boolean)
if (msConfigured && !/^[a-z0-9-]+$/i.test(env.AZURE_SPEECH_REGION)) throw new Error('Invalid Azure Speech region.')
const authority = 'https://login.microsoftonline.com/' + encodeURIComponent(env.MS_TENANT_ID ?? '') + '/oauth2/v2.0'
let login
let microsoft
let busy = false

app.use((_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' })
  next()
})

app.use('/api', (req, res, next) => {
  const origin = req.get('origin')
  if (origin && allowedOrigins.has(origin)) {
    res.vary('Origin')
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Time-Zone',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    })
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  if (!timingSafeEqual(pilotHash, hash(req.get('authorization') ?? ''))) {
    return res.status(401).json({ error: 'Enter the pilot key to connect.' })
  }
  next()
})

const connected = () => Boolean(microsoft && Date.now() < microsoft.expires)
app.get('/api/status', (_req, res) => res.json({
  demo, openai: demo || Boolean(env.OPENAI_API_KEY), copilot: demo || msConfigured,
  microsoftConnected: demo || connected()
}))

app.post('/api/microsoft/start', (_req, res) => {
  if (demo || !msConfigured) return res.status(503).json({ error: 'Live Copilot is not configured.' })
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  login = { state, verifier, expires: Date.now() + 5 * 60000 }
  const url = new URL(authority + '/authorize')
  url.search = new URLSearchParams({
    client_id: env.MS_CLIENT_ID, response_type: 'code', redirect_uri: env.MS_REDIRECT_URI,
    scope: graphScopes, state, code_challenge: hash(verifier).toString('base64url'),
    code_challenge_method: 'S256', prompt: 'select_account'
  })
  res.json({ url: url.href })
})

app.post('/api/microsoft/disconnect', (_req, res) => {
  login = undefined
  microsoft = undefined
  res.sendStatus(204)
})

app.get('/auth/microsoft/callback', async (req, res) => {
  if (!login || req.query.state !== login.state || Date.now() >= login.expires) {
    return res.status(400).type('text').send('Sign-in expired. Start again from the plugin.')
  }
  const attempt = login
  login = { ...attempt, state: null }
  if (typeof req.query.code !== 'string') {
    login = undefined
    return res.status(400).type('text').send('Microsoft sign-in was declined or could not complete.')
  }
  try {
    const token = await providerJson('Microsoft sign-in', authority + '/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: req.query.code, code_verifier: attempt.verifier,
        client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET,
        redirect_uri: env.MS_REDIRECT_URI, scope: graphScopes
      })
    })
    const user = await providerJson('Microsoft user check', 'https://graph.microsoft.com/v1.0/me?$select=id', {
      headers: { Authorization: 'Bearer ' + token.access_token }
    })
    if (user.id?.toLowerCase() !== env.MS_USER_OBJECT_ID.toLowerCase()) {
      return res.status(403).type('text').send('This Microsoft account is not enabled for the pilot.')
    }
    if (login?.verifier !== attempt.verifier) {
      return res.status(400).type('text').send('Sign-in was canceled or replaced. Start again from the plugin.')
    }
    microsoft = { token: token.access_token, expires: Date.now() + (Number(token.expires_in) - 60) * 1000 }
    res.type('text').send('Copilot connected. Return to the Even Hub plugin and check connection.')
  } catch {
    res.status(502).type('text').send('Microsoft sign-in failed. Check your app registration and granted permissions.')
  } finally {
    if (login?.verifier === attempt.verifier) login = undefined
  }
})

function validWav(wav) {
  return Buffer.isBuffer(wav) && wav.length > 44 && wav.length % 2 === 0 &&
    wav.toString('ascii', 0, 4) === 'RIFF' && wav.readUInt32LE(4) === wav.length - 8 &&
    wav.toString('ascii', 8, 16) === 'WAVEfmt ' && wav.readUInt32LE(16) === 16 &&
    wav.readUInt16LE(20) === 1 && wav.readUInt16LE(22) === 1 && wav.readUInt32LE(24) === sampleRate &&
    wav.readUInt32LE(28) === sampleRate * 2 && wav.readUInt16LE(32) === 2 && wav.readUInt16LE(34) === 16 &&
    wav.toString('ascii', 36, 40) === 'data' && wav.readUInt32LE(40) === wav.length - 44
}

app.post('/api/ask/:provider', express.raw({ type: 'audio/wav', limit: maxPcmBytes + 44, inflate: false }), async (req, res) => {
  const { provider } = req.params
  if (!['openai', 'copilot'].includes(provider)) return res.sendStatus(404)
  if (!validWav(req.body)) return res.status(400).json({ error: 'Expected nonempty 16 kHz, mono PCM WAV.' })
  if (demo) return res.json({
    transcript: 'Demo recording received.',
    answer: 'This is a sample answer from ' + (provider === 'copilot' ? 'Copilot' : 'OpenAI') + ' mode.',
    sources: []
  })
  if (provider === 'copilot' && (!msConfigured || !connected())) {
    return res.status(401).json({ error: 'Connect your Microsoft work account first.' })
  }
  if (provider === 'openai' && !env.OPENAI_API_KEY) return res.status(503).json({ error: 'OpenAI is not configured.' })
  if (busy) return res.status(429).json({ error: 'Another question is processing. Try again shortly.' })
  busy = true
  try {
    const session = microsoft
    const transcript = (await (provider === 'copilot'
      ? transcribeAzure(req.body, env) : transcribeOpenAI(req.body, env)))?.trim()
    if (!transcript) return res.status(422).json({ error: 'No speech was recognized. Try again.' })
    let timeZone = req.get('x-time-zone') || 'UTC'
    try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }
    if (provider === 'copilot' && (session !== microsoft || !connected())) {
      return res.status(401).json({ error: 'Microsoft session expired or disconnected. Reconnect and try again.' })
    }
    const result = await (provider === 'copilot'
      ? answerCopilot(transcript, session.token, timeZone) : answerOpenAI(transcript, env))
    if (provider === 'copilot' && session !== microsoft) return res.sendStatus(401)
    if (!result.answer?.trim()) return res.status(502).json({ error: 'The provider returned no answer.' })
    res.json({ ...result, transcript })
  } catch (error) {
    if (provider === 'copilot' && error.status === 401 && error.message.startsWith('Copilot Graph')) {
      microsoft = undefined
    }
    res.status(error.status === 429 ? 429 : 502).json({
      error: error.status ? error.message : 'The provider request could not be completed.'
    })
  } finally {
    busy = false
  }
})

app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))))
app.use((error, _req, res, _next) => {
  res.status(error.status === 413 ? 413 : 400).json({ error: 'Invalid or oversized request.' })
})
app.listen(Number(env.PORT || 8787), env.HOST || '127.0.0.1', () => console.log('G2 backend listening on port ' + (env.PORT || 8787)))
