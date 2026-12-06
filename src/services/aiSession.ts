import type { ChatMessage } from './types'
import {
  getConfiguredProviders,
  type Provider,
  type ProviderId,
} from './aiProviders'
import { raceProviders } from './aiRace'

const PROBE_TIMEOUTS: Partial<Record<ProviderId, number>> = {
  gemini: 12_000,
  pollinations: 12_000,
  openrouter: 12_000,
}

const MESSAGE_TIMEOUTS: Partial<Record<ProviderId, number>> = {
  gemini: 30_000,
  pollinations: 60_000,
  openrouter: 45_000,
}

const HEDGE_DELAY_MS = 3_000
const PRIMARY_TIMEOUT_MS = 20_000
const MESSAGE_DEADLINE_MS = 60_000
const PROBE_TTL_MS = 10 * 60_000
const PROBE_GRACE_MS = 1_000
const PROBE_PROMPT = 'Reply with exactly the word: OK'
const PROBE_SYSTEM_PROMPT = 'Reply with exactly the word: OK.'

let selectedProvider: Provider | null = null
let probePromise: Promise<Provider | null> | null = null
let probeController: AbortController | null = null
let lastProbeAt = 0

export interface SendResult {
  reply: string
  updatedHistory: ChatMessage[]
  provider: Provider
}

export function getSelectedProvider(): Provider | null {
  return selectedProvider
}

/**
 * Starts the click-triggered provider race. Idempotent: repeated clicks reuse
 * the in-flight probe or the cached winner until the TTL expires.
 */
export function primeSession(force = false): Promise<Provider | null> {
  const now = Date.now()
  if (!force && selectedProvider && now - lastProbeAt < PROBE_TTL_MS) {
    return Promise.resolve(selectedProvider)
  }
  if (probePromise) return probePromise

  probeController = new AbortController()
  probePromise = runProbe(probeController.signal).finally(() => {
    probeController = null
    probePromise = null
    lastProbeAt = Date.now()
  })

  return probePromise
}

async function runProbe(signal: AbortSignal): Promise<Provider | null> {
  const providers = getConfiguredProviders()
  if (providers.length === 0) {
    console.error('[AI Session] no providers configured')
    return null
  }

  console.log(
    `[AI Session] probing: ${providers.map((p) => p.label).join(', ')}`
  )
  const startedAt = Date.now()

  try {
    const { winner } = await raceProviders(
      providers,
      PROBE_PROMPT,
      [],
      PROBE_SYSTEM_PROMPT,
      { timeouts: PROBE_TIMEOUTS, signal }
    )
    selectedProvider = winner
    console.log(
      `[AI Session] pool winner: ${winner.label} (${Date.now() - startedAt}ms)`
    )
    return winner
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      console.log('[AI Session] probe aborted')
    } else {
      console.warn(
        '[AI Session] probe failed:',
        (err as Error)?.message || err
      )
    }
    return null
  }
}

function abortProbe(): void {
  probeController?.abort(
    new DOMException('Probe superseded by a message', 'AbortError')
  )
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

/**
 * Sends a message using the click-race winner. If it fails or is still running
 * after HEDGE_DELAY_MS, the remaining providers race for the same message.
 * The first successful answer wins and becomes the sticky provider.
 */
export async function sendMessageWithHedge(
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string
): Promise<SendResult> {
  const configured = getConfiguredProviders()
  if (configured.length === 0) {
    throw new Error(
      'All AI providers are currently unavailable. Please try again in a moment.'
    )
  }

  // Give an in-flight click-probe a short grace period. If it doesn't finish,
  // abort it and use the cached provider (or race directly) instead of
  // stacking probe requests on top of the message requests.
  let primary = selectedProvider
  if (probePromise) {
    const probeResult = await withTimeout(probePromise, PROBE_GRACE_MS)
    if (probeResult) {
      primary = probeResult
    } else {
      abortProbe()
    }
  }

  if (!primary) {
    console.log(
      '[AI Session] no sticky provider, racing all providers for this message'
    )
    const result = await raceProviders(
      configured,
      userMessage,
      history,
      systemPrompt,
      { timeouts: MESSAGE_TIMEOUTS }
    )
    selectedProvider = result.winner
    return { ...result, provider: result.winner }
  }

  const messageStartedAt = Date.now()
  const primaryTimeout = Math.min(
    PRIMARY_TIMEOUT_MS,
    MESSAGE_TIMEOUTS[primary.id] ?? PRIMARY_TIMEOUT_MS
  )
  console.log(`[AI Session] primary: ${primary.label}`)

  const primaryController = new AbortController()
  let primaryWon = false
  let hedgeWon = false
  const hedge: { controller: AbortController | null } = { controller: null }
  let resolveHedgeStart: (() => void) | null = null
  const hedgeStart = new Promise<void>((resolve) => {
    resolveHedgeStart = resolve
  })
  const hedgeTimer = setTimeout(() => resolveHedgeStart?.(), HEDGE_DELAY_MS)
  const startHedgeNow = () => {
    clearTimeout(hedgeTimer)
    resolveHedgeStart?.()
  }

  const fallbackProviders = configured.filter(
    (provider) => provider.id !== primary!.id
  )

  const primaryTimer = setTimeout(() => {
    primaryController.abort(
      new DOMException(`${primary!.label} timed out`, 'TimeoutError')
    )
  }, primaryTimeout)

  const primaryAttempt = primary
    .call(userMessage, history, systemPrompt, primaryController.signal)
    .then((reply) => {
      primaryWon = true
      clearTimeout(primaryTimer)
      startHedgeNow()
      hedge.controller?.abort()
      console.log(
        `[AI Session] primary won (${Date.now() - messageStartedAt}ms), hedge aborted`
      )
      return { reply, winner: primary!, source: 'primary' as const }
    })
    .catch((err) => {
      clearTimeout(primaryTimer)
      if (!primaryWon && !hedgeWon) {
        const reason =
          (err as Error)?.name === 'TimeoutError'
            ? `timed out after ${primaryTimeout}ms`
            : (err as Error)?.message || String(err)
        console.warn(
          `[AI Session] primary failed: ${primary!.label} — ${reason}`
        )
        startHedgeNow()
      }
      throw err
    })

  const hedgeAttempt = (async () => {
    await hedgeStart
    if (primaryWon || fallbackProviders.length === 0) {
      throw new DOMException('Hedge not needed', 'AbortError')
    }

    const hedgeStartedAt = Date.now()
    console.log(
      `[AI Session] hedge started (${hedgeStartedAt - messageStartedAt}ms): ${fallbackProviders
        .map((p) => p.label)
        .join(', ')}`
    )

    hedge.controller = new AbortController()
    const result = await raceProviders(
      fallbackProviders,
      userMessage,
      history,
      systemPrompt,
      { timeouts: MESSAGE_TIMEOUTS, signal: hedge.controller.signal }
    )

    hedgeWon = true
    primaryController.abort(new DOMException('Hedge won', 'AbortError'))
    console.log(
      `[AI Session] hedge winner: ${result.winner.label} (${Date.now() - messageStartedAt}ms) → new sticky provider`
    )
    return {
      reply: result.reply,
      winner: result.winner,
      source: 'hedge' as const,
    }
  })()

  const deadlineTimer = setTimeout(() => {
    console.warn('[AI Session] message deadline exceeded')
    primaryController.abort(
      new DOMException('Message deadline exceeded', 'TimeoutError')
    )
    hedge.controller?.abort(
      new DOMException('Message deadline exceeded', 'TimeoutError')
    )
  }, MESSAGE_DEADLINE_MS)

  try {
    const result = await Promise.any([primaryAttempt, hedgeAttempt])
    selectedProvider = result.winner
    return {
      reply: result.reply,
      updatedHistory: [
        ...history,
        { role: 'user', content: userMessage },
        { role: 'assistant', content: result.reply },
      ],
      provider: result.winner,
    }
  } catch (err) {
    if (err instanceof AggregateError) {
      console.error(
        '[AI Session] primary and hedge both failed:',
        err.errors.map((e) => (e instanceof Error ? e.message : String(e)))
      )
    } else {
      console.error('[AI Session] primary and hedge both failed:', err)
    }
    throw new Error(
      'All AI providers are currently unavailable. Please try again in a moment.'
    )
  } finally {
    clearTimeout(primaryTimer)
    clearTimeout(hedgeTimer)
    clearTimeout(deadlineTimer)
    if (!hedgeWon) hedge.controller?.abort()
  }
}
