export const graphScopes = [
  'User.Read', 'Sites.Read.All', 'Mail.Read', 'People.Read.All',
  'OnlineMeetingTranscript.Read.All', 'Chat.Read', 'ChannelMessage.Read.All', 'ExternalItem.Read.All'
].map(scope => 'https://graph.microsoft.com/' + scope).join(' ')

export class ProviderError extends Error {
  constructor(service, status) {
    super(status === 408 ? service + ' timed out. Try again.' :
      service + ' returned HTTP ' + status + '. Check service configuration or try again.')
    this.status = status
  }
}

export async function providerJson(service, url, options) {
  let response
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(45000) })
  } catch (error) {
    throw new ProviderError(service, error.name === 'TimeoutError' ? 408 : 502)
  }
  if (!response.ok) throw new ProviderError(service, response.status)
  return response.json()
}

const openAI = 'https://api.openai.com/v1'
const graph = 'https://graph.microsoft.com/beta/copilot/conversations'
const bearer = token => ({ Authorization: 'Bearer ' + token })

function postJson(token, body) {
  return {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }
}

export async function transcribeOpenAI(wav, env) {
  const body = new FormData()
  body.append('file', new Blob([wav], { type: 'audio/wav' }), 'question.wav')
  body.append('model', 'gpt-transcribe')
  const result = await providerJson('OpenAI transcription', openAI + '/audio/transcriptions', {
    method: 'POST', headers: bearer(env.OPENAI_API_KEY), body
  })
  return result.text
}

export async function answerOpenAI(transcript, env) {
  const result = await providerJson('OpenAI Responses', openAI + '/responses', postJson(env.OPENAI_API_KEY, {
    model: env.OPENAI_MODEL || 'gpt-5-mini',
    instructions: 'Answer the spoken question concisely. Lead with the answer. Use short plain-text sentences suitable for smart glasses.',
    input: transcript,
    store: false
  }))
  return {
    answer: result.output?.flatMap(item => item.content ?? [])
      .filter(item => item.type === 'output_text').map(item => item.text).join('\n'),
    sources: []
  }
}

export async function transcribeAzure(wav, env) {
  const url = new URL('https://' + env.AZURE_SPEECH_REGION + '.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1')
  url.searchParams.set('language', env.AZURE_SPEECH_LANGUAGE || 'en-US')
  const result = await providerJson('Azure Speech', url, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
      'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000'
    },
    body: wav
  })
  return result.DisplayText
}

export async function answerCopilot(transcript, token, timeZone) {
  const created = await providerJson('Copilot Graph', graph, {
    method: 'POST', headers: bearer(token)
  })
  if (!created.id) throw new Error('Copilot did not return a conversation ID.')
  const result = await providerJson('Copilot Graph', graph + '/' + encodeURIComponent(created.id) + '/chat',
    postJson(token, {
      message: { text: transcript + '\n\nPlease answer concisely in plain text for a small glasses display.' },
      locationHint: { timeZone },
      contextualResources: { webContext: { isWebEnabled: false } }
    }))
  const messages = result.messages ?? []
  const reply = messages.findLast(item => item.role === 'assistant' || item.author === 'copilot') ?? (messages.length >= 2 ? messages.at(-1) : undefined)
  return {
    answer: reply?.text,
    sources: (reply?.attributions ?? []).filter(item =>
      item.attributionType === 'citation' && /^https:\/\//i.test(item.seeMoreWebUrl ?? '')
    ).map(item => ({ label: item.providerDisplayName || 'Source', url: item.seeMoreWebUrl }))
  }
}
