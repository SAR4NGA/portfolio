import type { ChatMessage } from './types'
import {
  getConfiguredProviders,
  type Provider,
  type ProviderId,
} from './aiProviders'

const DEFAULT_PROVIDER_TIMEOUT_MS = 45_000

export interface RaceOptions {
  /** Per-provider timeout overrides in milliseconds. */
  timeouts?: Partial<Record<ProviderId, number>>
  /** Abort the whole race (used when a probe is superseded). */
  signal?: AbortSignal
}

export interface RaceResult {
  reply: string
  winner: Provider
  updatedHistory: ChatMessage[]
}

/**
 * Races a specific set of providers. Uses Promise.any() — ignores rejections,
 * resolves on the FIRST successful reply, then aborts the remaining requests.
 * Each provider gets its own timeout so a slow provider can't hang the race.
 */
export async function raceProviders(
  providers: Provider[],
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string,
  options: RaceOptions = {}
): Promise<RaceResult> {
  if (providers.length === 0) {
    throw new Error(
      'All AI providers are currently unavailable. Please try again in a moment.'
    )
  }

  const { timeouts = {}, signal } = options
  if (signal?.aborted) {
    throw new DOMException('Race aborted', 'AbortError')
  }

  // One AbortController per provider.
  const controllers = providers.map(() => new AbortController())
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const abortListeners: Array<() => void> = []
  let settled = false

  const racers = providers.map((provider, index) => {
    const ctrl = controllers[index]
    const timeoutMs = timeouts[provider.id] ?? DEFAULT_PROVIDER_TIMEOUT_MS

    timers[index] = setTimeout(() => {
      ctrl.abort(new DOMException(`${provider.label} timed out`, 'TimeoutError'))
    }, timeoutMs)

    const onAbort = () => ctrl.abort(signal?.reason)
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      abortListeners[index] = onAbort
    }

    return provider
      .call(userMessage, history, systemPrompt, ctrl.signal)
      .then((reply) => {
        settled = true
        console.log(`[AI Session] ${provider.label} won the race`)
        // Winner found — abort the other providers.
        controllers.forEach((c, i) => {
          if (i !== index) c.abort()
        })
        return { reply, winner: provider }
      })
      .catch((err) => {
        // Only log failures that happen before a winner is chosen; the losers
        // are aborted on purpose and shouldn't look like errors.
        if (!settled && !signal?.aborted) {
          const reason =
            err?.name === 'TimeoutError'
              ? `timed out after ${timeoutMs}ms`
              : err?.message || String(err)
          console.warn(`[AI Session] ${provider.label} failed: ${reason}`)
        }
        throw err
      })
      .finally(() => {
        clearTimeout(timers[index])
        if (signal && abortListeners[index]) {
          signal.removeEventListener('abort', abortListeners[index])
        }
      })
  })

  try {
    const { reply, winner } = await Promise.any(racers)
    return {
      reply,
      winner,
      updatedHistory: [
        ...history,
        { role: 'user', content: userMessage },
        { role: 'assistant', content: reply },
      ],
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('Race aborted', 'AbortError')
    }

    if (err instanceof AggregateError) {
      console.error(
        '[AI Session] All providers failed:',
        err.errors.map((e) => (e instanceof Error ? e.message : String(e)))
      )
    } else {
      console.error('[AI Session] All providers failed:', err)
    }
    throw new Error(
      'All AI providers are currently unavailable. Please try again in a moment.'
    )
  } finally {
    timers.forEach(clearTimeout)
  }
}

/**
 * Race every configured provider. Kept as a convenience wrapper for callers
 * that don't need a custom provider subset.
 */
export async function raceAIs(
  userMessage: string,
  history: ChatMessage[],
  systemPrompt: string
): Promise<RaceResult> {
  return raceProviders(
    getConfiguredProviders(),
    userMessage,
    history,
    systemPrompt
  )
}
