import { describe, expect, it } from 'bun:test'

import { withPathLocks } from '../../plugins/hashline/lock.ts'

describe('withPathLocks', () => {
  it('never runs two holders of the same path at once', async () => {
    let active = 0
    let peak = 0
    const work = async () => {
      active++
      peak = Math.max(peak, active)
      await Bun.sleep(5)
      active--
    }
    await Promise.all([withPathLocks(['/tmp/x'], undefined, work), withPathLocks(['/tmp/x'], undefined, work)])
    expect(peak).toBe(1)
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
