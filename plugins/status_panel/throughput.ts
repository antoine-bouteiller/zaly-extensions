import type { Message } from '@zaly/ai'
import type { Accessor } from '@zaly/tui'
import { signal } from '@zaly/tui'

import { tokensPerSecond } from './format.ts'

export interface Throughput {
  /** Output tokens per second of the last completed response, read reactively by the footer. */
  readonly rate: Accessor<number | undefined>
  end: (message: Message) => void
  reset: () => void
  start: (message: Readonly<Message>) => void
}

/**
 * Times each assistant response from `agent:message-start` to `agent:message-end`, like Pi's turn metrics.
 * Failed or cancelled streams have no end event, so the next start replaces their timestamp.
 */
export const createThroughput = (now: () => number): Throughput => {
  const rate = signal<number | undefined>(undefined)
  let startedAt: number | undefined = undefined
  return {
    end: (message) => {
      if (message.role !== 'assistant' || startedAt === undefined) {
        return
      }
      const elapsedMs = now() - startedAt
      startedAt = undefined
      rate.set(tokensPerSecond(message.meta?.usage?.output ?? 0, elapsedMs))
    },
    rate: rate.get,
    reset: () => {
      startedAt = undefined
      rate.set(undefined)
    },
    start: (message) => {
      if (message.role === 'assistant') {
        startedAt = now()
      }
    },
  }
}
