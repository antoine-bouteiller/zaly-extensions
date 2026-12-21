import { readdir, realpath, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'

const MAX_NAME_LENGTH = 64

interface CommandFile {
  path: string
  /** Path below the commands directory, without `.md` and with `/` separators. */
  logicalName: string
}

export interface Command {
  name: string
  file: CommandFile
}

export interface ParsedCommand {
  body: string
  description: string
}

const orUndefined = <Value>(promise: Promise<Value>): Promise<Value | undefined> => promise.catch(() => undefined)

/** Lists Markdown commands below `root`, following symlinks without looping on a cycle or failing on a broken link. */
const listCommandFiles = async (root: string): Promise<CommandFile[]> => {
  const files: CommandFile[] = []
  const visited = new Set<string>()
  const walk = async (directory: string): Promise<void> => {
    const canonical = await orUndefined(realpath(directory))
    if (canonical === undefined || visited.has(canonical)) {
      return
    }
    visited.add(canonical)
    const names = (await orUndefined(readdir(directory))) ?? []
    for (const name of names.toSorted((left, right) => left.localeCompare(right))) {
      const path = join(directory, name)
      // oxlint-disable-next-line no-await-in-loop -- sequential traversal keeps command order deterministic
      const info = await orUndefined(stat(path))
      if (info?.isDirectory() === true) {
        // oxlint-disable-next-line no-await-in-loop -- sequential traversal keeps command order deterministic
        await walk(path)
      } else if (info?.isFile() === true && extname(name) === '.md') {
        files.push({ logicalName: relative(root, path).slice(0, -'.md'.length).split(sep).join('/'), path })
      }
    }
  }
  await walk(root)
  return files
}

const baseName = (logicalName: string): string =>
  logicalName
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_LENGTH)
    .replaceAll(/-+$/g, '') || 'claude-command'

const withSuffix = (name: string, suffix: number): string => {
  const ending = `-${suffix}`
  return `${name.slice(0, MAX_NAME_LENGTH - ending.length).replaceAll(/-+$/g, '')}${ending}`
}

/** Gives each command a unique action name; a name another command already normalizes to is never taken by a suffix. */
const nameCommands = (files: CommandFile[]): Command[] => {
  const sorted = files.toSorted((left, right) => (left.logicalName < right.logicalName ? -1 : Number(left.logicalName > right.logicalName)))
  const reserved = new Set(sorted.map((file) => baseName(file.logicalName)))
  const claimed = new Set<string>()
  const used = new Set<string>()
  return sorted.map((file) => {
    const base = baseName(file.logicalName)
    let name = base
    if (claimed.has(base)) {
      let suffix = 2
      do {
        name = withSuffix(base, suffix++)
      } while (reserved.has(name) || used.has(name))
    }
    claimed.add(base)
    used.add(name)
    return { file, name }
  })
}

/** User commands from `~/.claude/commands`; in a trusted project, `.claude/commands` replaces any user command at the same path. */
export const discoverCommands = async (homeDirectory: string, cwd: string, trusted: boolean): Promise<Command[]> => {
  const byLogicalName = new Map<string, CommandFile>()
  const roots = [join(homeDirectory, '.claude', 'commands'), ...(trusted ? [join(cwd, '.claude', 'commands')] : [])]
  for (const root of roots) {
    // oxlint-disable-next-line no-await-in-loop -- project commands must override user commands
    for (const file of await listCommandFiles(root)) {
      byLogicalName.set(file.logicalName, file)
    }
  }
  return nameCommands([...byLogicalName.values()])
}

const unquote = (value: string): string => value.replaceAll(/^["']|["']$/g, '')

export const parseCommand = (content: string): ParsedCommand => {
  const match = /^---\r?\n(?<frontmatter>[\s\S]*?)\r?\n---\r?\n?/.exec(content)
  const body = match === null ? content : content.slice(match[0].length)
  const declared = match?.groups?.frontmatter.match(/^\s*description\s*:\s*(?<description>.*?)\s*$/m)?.groups?.description
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
    ?.replace(/^#+\s*/, '')
  return { body, description: (unquote(declared ?? '') || firstLine || 'Claude Code command').slice(0, 1024) }
}

/** Claude Code's substitution: `$ARGUMENTS` takes the raw text and `$1`… the words; without placeholders, the arguments are appended. */
export const expandCommand = (body: string, raw: string, positional: readonly string[]): string => {
  const placeholder = /\$(?:ARGUMENTS\b|(?<index>[1-9]\d*))/
  if (!placeholder.test(body)) {
    return raw.trim() === '' ? body : `${body.trimEnd()}\n\nARGUMENTS: ${raw.trim()}`
  }
  return body.replaceAll(new RegExp(placeholder, 'g'), (_match, index?: string) =>
    index === undefined ? raw.trim() : (positional[Number(index) - 1] ?? '')
  )
}
