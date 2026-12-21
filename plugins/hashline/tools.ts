import { stat } from 'node:fs/promises'
import { relative } from 'node:path'

import { computeFileHash, formatHashlineHeader, formatNumberedLines, InMemorySnapshotStore, normalizeToLF, Patch, Patcher } from '@oh-my-pi/hashline'
import type { Content, ToolContext } from '@zaly/ai'
import { toAttachment } from '@zaly/ai'
import { fileDetect } from '@zaly/shared/detect'

import { CwdFilesystem, resolveToolPath } from './filesystem.ts'
import { withPathLocks } from './lock.ts'

const MAX_LINES = 2000
const MAX_BYTES = 50 * 1024

export interface ReadParams {
  path: string
  offset?: number
  limit?: number
}

export interface WriteParams {
  patch: string
}

/** Mirrors the built-in read meta so zaly's masker can tell a later full read supersedes earlier ones. */
interface ReadMeta {
  kind: 'read'
  path: string
  mtime: number
  offset: number
  limit: number
  full: boolean
  hash?: string
  totalLines?: number
}

interface WriteSection {
  op: string
  path: string
  hash: string
  sourcePath?: string
}

const displayPath = (cwd: string, absolute: string): string => relative(cwd, absolute) || '.'

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) {
    throw new Error('Hashline operation aborted')
  }
}

interface Window {
  text: string
  shown: number
}

/** Keeps whole numbered lines, leaving room for the header and the continuation notice. */
const boundedWindow = (header: string, numbered: string[]): Window => {
  let bytes = Buffer.byteLength(header)
  let shown = 0
  for (const line of numbered) {
    const size = Buffer.byteLength(line) + 1
    if (shown >= MAX_LINES - 3 || bytes + size > MAX_BYTES - 1024) {
      break
    }
    bytes += size
    shown++
  }
  return { shown, text: [header, ...numbered.slice(0, shown)].join('\n') }
}

const readText = (cwd: string, absolute: string, text: string, params: ReadParams, mtime: number, snapshots: InMemorySnapshotStore) => {
  const normalized = normalizeToLF(text)
  const lines = normalized.split('\n')
  const start = params.offset ?? 1
  if (start > lines.length) {
    throw new Error(`Offset ${start} exceeds file length (${lines.length} lines)`)
  }
  const end = Math.min(lines.length, params.limit === undefined ? lines.length : start + params.limit - 1)
  const requested = lines.slice(start - 1, end)
  const hash = computeFileHash(normalized)
  const header = formatHashlineHeader(displayPath(cwd, absolute), hash)
  const numbered = formatNumberedLines(requested.join('\n'), start).split('\n')
  const window = boundedWindow(header, numbered)
  if (window.shown === 0) {
    throw new Error(`Line ${start} exceeds the hashline output limit; use another editing tool for this file`)
  }
  const truncated = window.shown < requested.length
  const output = truncated
    ? `${window.text}\n\n[Output truncated: showing ${window.shown} of ${requested.length} requested lines. Continue with offset=${start + window.shown}.]`
    : window.text
  snapshots.record(
    absolute,
    normalized,
    Array.from({ length: window.shown }, (_value, index) => start + index)
  )
  const meta: ReadMeta = {
    full: start === 1 && window.shown === lines.length,
    hash,
    kind: 'read',
    limit: window.shown,
    mtime,
    offset: start,
    path: absolute,
    totalLines: lines.length,
  }
  return { content: output, meta }
}

const affectedPaths = (patch: Patch, cwd: string): string[] =>
  patch.sections.flatMap((section) => [
    resolveToolPath(section.path, cwd),
    ...(section.fileOp?.kind === 'move' ? [resolveToolPath(section.fileOp.dest, cwd)] : []),
  ])

const preflightRead = async (params: ReadParams, ctx: ToolContext): Promise<void> => {
  await ctx.permissions?.read(resolveToolPath(params.path, ctx.cwd ?? process.cwd()))
}

const preflightWrite = async (params: WriteParams, ctx: ToolContext): Promise<void> => {
  const cwd = ctx.cwd ?? process.cwd()
  const paths = affectedPaths(Patch.parse(params.patch, { cwd }), cwd)
  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- each check may prompt the user
    await ctx.permissions?.write(path)
    // oxlint-disable-next-line no-await-in-loop -- patching inspects the original contents
    await ctx.permissions?.read(path)
  }
}

export const makeHashlineTools = () => {
  const snapshots = new InMemorySnapshotStore()

  const read = async (params: ReadParams, ctx: ToolContext): Promise<{ content: Content; meta: ReadMeta }> => {
    const cwd = ctx.cwd ?? process.cwd()
    const absolute = resolveToolPath(params.path, cwd)
    throwIfAborted(ctx.signal)
    const info = await stat(absolute).catch((error: unknown) => {
      throw new Error(`cannot read ${absolute}: file not found`, { cause: error })
    })
    if (!info.isFile()) {
      throw new Error(`${absolute} is not a regular file`)
    }
    const file = await fileDetect(absolute)
    if (file === undefined || file.type === 'binary') {
      throw new Error(`${absolute}: binary file; not displayable as text`)
    }
    const attachment = await toAttachment(file)
    if (attachment !== undefined) {
      return { content: [attachment], meta: { full: true, kind: 'read', limit: 0, mtime: info.mtimeMs, offset: 0, path: absolute } }
    }
    if (file.type !== 'text') {
      throw new Error(`${absolute}: unsupported file type ${file.type}`)
    }
    throwIfAborted(ctx.signal)
    return readText(cwd, absolute, new TextDecoder().decode(file.data), params, info.mtimeMs, snapshots)
  }

  const write = async (params: WriteParams, ctx: ToolContext): Promise<{ content: Content; meta: { sections: WriteSection[] } }> => {
    const cwd = ctx.cwd ?? process.cwd()
    throwIfAborted(ctx.signal)
    const patch = Patch.parse(params.patch, { cwd })
    const paths = affectedPaths(patch, cwd)
    if (paths.length === 0) {
      throw new Error('Hashline patch contains no file sections')
    }
    const applied = await withPathLocks(paths, ctx.signal, () => new Patcher({ fs: new CwdFilesystem(cwd, ctx.signal), snapshots }).apply(patch))
    const sections = applied.sections.map((section, index): WriteSection => {
      const result = { hash: section.fileHash, op: section.op, path: displayPath(cwd, section.canonicalPath) }
      const source = patch.sections[index]?.path
      return section.moveDest === undefined || source === undefined
        ? result
        : { ...result, sourcePath: displayPath(cwd, resolveToolPath(source, cwd)) }
    })
    return { content: sections.map((section) => `${section.op} ${section.path} [${section.hash}]`).join('\n'), meta: { sections } }
  }

  return { preflightRead, preflightWrite, read, write }
}
