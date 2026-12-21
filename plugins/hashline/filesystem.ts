import { resolve } from 'node:path'

import { NodeFilesystem } from '@oh-my-pi/hashline'

/** Strips the leading `@` models copy from file mentions. */
export const resolveToolPath = (path: string, cwd: string): string => resolve(cwd, path.startsWith('@') ? path.slice(1) : path)

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) {
    throw new Error('Hashline operation aborted')
  }
}

/** Roots every hashline path in the tool's cwd and checks the abort signal before each operation commits. */
export class CwdFilesystem extends NodeFilesystem {
  readonly #cwd: string

  readonly #signal: AbortSignal | undefined

  constructor(cwd: string, signal: AbortSignal | undefined) {
    super()
    this.#cwd = cwd
    this.#signal = signal
  }

  override async readText(path: string): Promise<string> {
    throwIfAborted(this.#signal)
    const text = await super.readText(resolveToolPath(path, this.#cwd))
    throwIfAborted(this.#signal)
    return text
  }

  override async readBinary(path: string): Promise<Uint8Array> {
    throwIfAborted(this.#signal)
    const bytes = await super.readBinary(resolveToolPath(path, this.#cwd))
    throwIfAborted(this.#signal)
    return bytes
  }

  // Mutations are checked only before they commit: aborting afterwards would report a failure for a change already on disk.
  override writeText(path: string, content: string) {
    throwIfAborted(this.#signal)
    return super.writeText(resolveToolPath(path, this.#cwd), content)
  }

  override delete(path: string): Promise<void> {
    throwIfAborted(this.#signal)
    return super.delete(resolveToolPath(path, this.#cwd))
  }

  override move(from: string, to: string, content?: string): Promise<void> {
    throwIfAborted(this.#signal)
    return super.move(resolveToolPath(from, this.#cwd), resolveToolPath(to, this.#cwd), content)
  }

  override canonicalPath(path: string): string {
    return resolveToolPath(path, this.#cwd)
  }

  override exists(path: string): Promise<boolean> {
    throwIfAborted(this.#signal)
    return super.exists(resolveToolPath(path, this.#cwd))
  }

  // Tag recovery can redirect a patch to a path missing from its headers, which would bypass the permission checks and locks.
  override allowTagPathRecovery(): boolean {
    return false
  }
}
