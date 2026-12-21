import { describe, expect, it } from 'bun:test'

import { withPathLocks } from '../../plugins/hashline/lock.ts'

describe('withPathLocks', () => {
  it('runs work on the same path one at a time', async () => {
    const order: string[] = []
    const gate = Promise.withResolvers<void>()
    const first = withPathLocks(['/tmp/x'], undefined, async () => {
      order.push('first:start')
      await gate.promise
      order.push('first:end')
    })
    const second = withPathLocks(['/tmp/x'], undefined, () => {
      order.push('second')
      return Promise.resolve()
    })
    await Bun.sleep(0)
    gate.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(['first:start', 'first:end', 'second'])
  })

  it('gives up without running work when cancelled while waiting', async () => {
    const gate = Promise.withResolvers<void>()
    const holding = withPathLocks(['/tmp/y'], undefined, () => gate.promise)
    const controller = new AbortController()
    let ran = false
    const waiting = withPathLocks(['/tmp/y'], controller.signal, () => {
      ran = true
      return Promise.resolve()
    })
    controller.abort()
    gate.resolve()
    await holding
    await expect(waiting).rejects.toThrow('aborted')
    expect(ran).toBe(false)
    await withPathLocks(['/tmp/y'], undefined, () => Promise.resolve())
  })
})
