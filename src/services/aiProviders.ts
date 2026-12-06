import type { ChatMessage } from './types'

export type ProviderId = 'gemini' | 'pollinations' | 'openrouter'

export type ProviderCall = (
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  signal: AbortSignal
) => Promise<string>

export interface Provider {
  id: ProviderId
  label: string
  call: ProviderCall
  isConfigured: () => boolean
}

function getChatApiUrl(): string | null {
  const url = import.meta.env.VITE_CHAT_API_URL?.trim()
  return url ? url.replace(/\/$/, '') : null
}

async function readErrorMessage(res: Response, label: string): Promise<Error> {
  const body = await res.text().catch(() => '')
  if (!body) return new Error(`${label} ${res.status}`)

  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return new Error(`${label} ${res.status}: ${parsed.error.slice(0, 200)}`)
    }
  } catch {
    // fall back to raw body
  }

  return new Error(`${label} ${res.status}: ${body.slice(0, 200)}`)
}

function buildMessages(userMessage: string, history: ChatMessage[]): ChatMessage[] {
  return [
    ...history.filter((message) => message.role !== 'system'),
    { role: 'user', content: userMessage },
  ]
}

async function callProxyProvider(
  provider: 'gemini' | 'openrouter',
  label: string,
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  signal: AbortSignal
): Promise<string> {
  const apiUrl = getChatApiUrl()
  if (!apiUrl) throw new Error(`${label} proxy is not configured`)

  const res = await fetch(`${apiUrl}/chat`, {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider,
      messages: buildMessages(userMessage, history),
      systemPrompt,
    }),
  })

  if (!res.ok) throw await readErrorMessage(res, label)

  const data = (await res.json()) as { text?: unknown; error?: unknown }
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text) {
    const reason = typeof data.error === 'string' ? data.error : 'empty response'
    throw new Error(`${label}: ${reason}`)
  }

  return text
}

// ─── Gemini (via server-side proxy) ───────────────────────────────────────────

export async function callGemini(
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  signal: AbortSignal
): Promise<string> {
  return callProxyProvider('gemini', 'Gemini', userMessage, history, systemPrompt, signal)
}

// ─── Pollinations ─────────────────────────────────────────────────────────────

async function providerError(res: Response, label: string): Promise<Error> {
  return readErrorMessage(res, label)
}

function emptyResponse(label: string, finishReason?: string | null): Error {
  return new Error(`${label}: empty response${finishReason ? ` (${finishReason})` : ''}`)
}

export async function callPollinations(
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  signal: AbortSignal
): Promise<string> {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      })),
    { role: 'user', content: userMessage },
  ]

  const res = await fetch('https://text.pollinations.ai/openai', {
    signal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'openai',
      messages,
      temperature: 0.7,
      max_tokens: 1024,
    }),
  })

  if (!res.ok) throw await providerError(res, 'Pollinations')

  const data = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string }
      finish_reason?: string
    }>
  }
  const choice = data.choices?.[0]
  const text = choice?.message?.content?.trim()

  if (!text) throw emptyResponse('Pollinations', choice?.finish_reason)
  return text
}

// ─── OpenRouter (via server-side proxy) ───────────────────────────────────────

export async function callOpenRouter(
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  signal: AbortSignal
): Promise<string> {
  return callProxyProvider('openrouter', 'OpenRouter', userMessage, history, systemPrompt, signal)
}

// ─── Provider registry ────────────────────────────────────────────────────────

export const AI_PROVIDERS: readonly Provider[] = [
  {
    id: 'gemini',
    label: 'Gemini',
    call: callGemini,
    isConfigured: () => Boolean(getChatApiUrl()),
  },
  {
    id: 'pollinations',
    label: 'Pollinations',
    call: callPollinations,
    // Pollinations is anonymous from the deployed origin; it may still fail
    // from localhost, which the race handles as a normal provider failure.
    isConfigured: () => true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    call: callOpenRouter,
    isConfigured: () => Boolean(getChatApiUrl()),
  },
]

export function getConfiguredProviders(): Provider[] {
  return AI_PROVIDERS.filter((provider) => provider.isConfigured())
}
