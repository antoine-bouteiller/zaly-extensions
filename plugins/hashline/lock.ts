import { realpath } from 'node:fs/promises'

const tails = new Map<string, Promise<void>>()

const lockKey = (path: string): Promise<string> => realpath(path).catch(() => path)

const acquire = async (key: string, signal: AbortSignal | undefined): Promise<() => void> => {
  const previous = tails.get(key) ?? Promise.resolve()
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  const tail = previous.then(() => held)
  tails.set(key, tail)
  const done = () => {
    release()
    if (tails.get(key) === tail) {
      tails.delete(key)
    }
  }
  await previous
  if (signal?.aborted === true) {
    done()
    throw new Error('Hashline operation aborted')
  }
  return done
}

/**
 * Runs `work` while holding a lock on every path. Keys are canonical so aliases share a lock, and
 * taken in sorted order so two patches over overlapping files cannot deadlock.
 */
export const withPathLocks = async <Result>(
  paths: readonly string[],
  signal: AbortSignal | undefined,
  work: () => Promise<Result>
): Promise<Result> => {
  const keys = [...new Set(await Promise.all(paths.map(lockKey)))].toSorted((left, right) => left.localeCompare(right))
  const releases: (() => void)[] = []
  try {
    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- locks must be taken one at a time, in order
      releases.push(await acquire(key, signal))
    }
    return await work()
  } finally {
    for (const release of releases.toReversed()) {
      release()
    }
  }
}
