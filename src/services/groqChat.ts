import type { ChatMessage } from './types'
import { getSystemPrompt } from './systemPrompt'
import { sendMessageWithHedge } from './aiSession'

export type { ChatMessage } from './types'
export { getSystemPrompt } from './systemPrompt'

/**
 * Send a message and get a reply.
 * Delegates to the hedged AI session: the click-race winner answers first,
 * and a backup race starts automatically if it is slow or fails.
 */
export async function sendMessage(
  userMessage: string,
  history: ChatMessage[]
): Promise<{ reply: string; updatedHistory: ChatMessage[] }> {
  return sendMessageWithHedge(userMessage, history, getSystemPrompt())
}
