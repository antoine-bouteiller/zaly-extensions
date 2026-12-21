import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { parseRuleFrontmatter } from './frontmatter.ts'

const RULE_DIRECTORIES = ['.claude/rules', '.agents/rules'] as const
const RULE_EXTENSIONS = new Set(['.md', '.mdc'])
const EXCLUDED_DIRECTORIES = new Set(['.git', '.next', '.turbo', 'build', 'coverage', 'dist', 'node_modules'])
const MAX_SCAN_DEPTH = 10
const MAX_RULE_CHARS = 12_000
export const MAX_BLOCK_CHARS = 40_000

export interface Rule {
  realPath: string
  displayPath: string
  body: string
  paths: string[]
  alwaysApply: boolean
  contentHash: string
}

interface FormattedRules {
  block: string
  emitted: Rule[]
}

const normalizePath = (path: string): string => path.replaceAll('\\', '/').replace(/^\.\//, '')

const isWithin = (child: string, parent: string): boolean => {
  const fromParent = relative(parent, child)
  return fromParent === '' || (!fromParent.startsWith(`..${sep}`) && fromParent !== '..' && !isAbsolute(fromParent))
}

const orUndefined = <Value>(promise: Promise<Value>): Promise<Value | undefined> => promise.catch(() => undefined)

interface RuleFile {
  path: string
  realPath: string
  relativePath: string
}

/** Walks a rule directory, following symlinks but never escaping `boundary` or looping on a cycle. */
const discoverRuleFiles = async (root: string, boundary: string | undefined): Promise<RuleFile[]> => {
  const canonicalBoundary = boundary === undefined ? undefined : await orUndefined(realpath(boundary))
  const files: RuleFile[] = []
  const visited = new Set<string>()
  const inside = (path: string) => canonicalBoundary === undefined || isWithin(path, canonicalBoundary)

  const walk = async (directory: string, depth: number): Promise<void> => {
    const canonical = await orUndefined(realpath(directory))
    if (canonical === undefined || !inside(canonical) || visited.has(canonical)) {
      return
    }
    visited.add(canonical)
    const names = (await orUndefined(readdir(directory))) ?? []
    for (const name of names.toSorted((left, right) => left.localeCompare(right))) {
      const path = join(directory, name)
      // oxlint-disable-next-line no-await-in-loop -- sequential traversal keeps rule order deterministic
      const info = await orUndefined(stat(path))
      if (info?.isDirectory() === true && depth < MAX_SCAN_DEPTH && !EXCLUDED_DIRECTORIES.has(name)) {
        // oxlint-disable-next-line no-await-in-loop -- sequential traversal keeps rule order deterministic
        await walk(path, depth + 1)
      } else if (info?.isFile() === true && RULE_EXTENSIONS.has(extname(name))) {
        // oxlint-disable-next-line no-await-in-loop -- sequential traversal keeps rule order deterministic
        const realPath = await orUndefined(realpath(path))
        if (realPath !== undefined && inside(realPath)) {
          files.push({ path, realPath, relativePath: normalizePath(relative(root, path)) })
        }
      }
    }
  }

  await walk(root, 0)
  return files
}

const readRules = async (root: string, displayRoot: string, boundary?: string): Promise<Rule[]> => {
  const files = await discoverRuleFiles(root, boundary)
  const rules = await Promise.all(
    files.map(async (file): Promise<Rule | undefined> => {
      const content = await orUndefined(readFile(file.path, 'utf8'))
      if (content === undefined) {
        return undefined
      }
      const parsed = parseRuleFrontmatter(content)
      if (parsed.diagnostic !== undefined || parsed.body.trim() === '') {
        return undefined
      }
      return {
        alwaysApply: parsed.alwaysApply,
        body: parsed.body.trim(),
        contentHash: new Bun.CryptoHasher('sha256').update(content).digest('hex'),
        displayPath: `${displayRoot}/${file.relativePath}`,
        paths: parsed.paths,
        realPath: file.realPath,
      }
    })
  )
  return rules.filter((rule) => rule !== undefined)
}

/** Global rules come first so the shared prompt budget cannot starve them; project rules follow and can refine them. */
export const discoverRules = async (cwd: string, trusted: boolean, homeDirectory: string): Promise<Rule[]> => {
  const groups = await Promise.all([
    ...RULE_DIRECTORIES.map((directory) => readRules(join(homeDirectory, directory), `~/${directory}`)),
    ...(trusted ? RULE_DIRECTORIES.map((directory) => readRules(join(cwd, directory), directory, cwd)) : []),
  ])
  const seen = new Set<string>()
  return groups.flat().filter((rule) => {
    if (seen.has(rule.realPath)) {
      return false
    }
    seen.add(rule.realPath)
    return true
  })
}

export const isScoped = (rule: Rule): boolean => !rule.alwaysApply && rule.paths.length > 0

const truncationNotice = (rule: Rule) => `\n\n[Rule truncated. Read full rule: ${rule.displayPath}]`

const truncateBody = (rule: Rule): string => {
  if (rule.body.length <= MAX_RULE_CHARS) {
    return rule.body
  }
  const end = Math.max(0, MAX_RULE_CHARS - truncationNotice(rule).length)
  const safeEnd = /[\uD800-\uDBFF]/.test(rule.body.at(end - 1) ?? '') ? end - 1 : end
  return `${rule.body.slice(0, safeEnd)}${truncationNotice(rule)}`
}

/** Formats rules under `header` until the block budget runs out, truncating the rule that crosses it. */
export const formatRules = (rules: Rule[], header: string): FormattedRules => {
  let block = header
  const emitted: Rule[] = []
  for (const rule of rules) {
    const formatted = `${emitted.length === 0 ? '' : '\n\n'}Instructions from: ${rule.displayPath}\n${truncateBody(rule)}`
    const remaining = MAX_BLOCK_CHARS - block.length
    const notice = truncationNotice(rule)
    const fits = formatted.length <= remaining
    if (fits || remaining > notice.length) {
      block += fits ? formatted : `${formatted.slice(0, remaining - notice.length)}${notice}`
      emitted.push(rule)
    }
    if (!fits) {
      break
    }
  }
  return { block: emitted.length === 0 ? '' : block, emitted }
}

export const formatRulePointers = (rules: Rule[], maxChars: number): string => {
  const header =
    '\n\n## Path-scoped rules\n\nThese rules are injected automatically after a matching file tool result. Read one proactively when its scope covers work you are about to do:\n\n'
  if (rules.length === 0 || header.length >= maxChars) {
    return ''
  }
  let block = header
  let count = 0
  for (const rule of rules) {
    const line = `${count === 0 ? '' : '\n'}- ${rule.displayPath} — applies to: ${rule.paths.join(', ')}`
    if (block.length + line.length > maxChars) {
      break
    }
    block += line
    count++
  }
  return count === 0 ? '' : block
}

export const matchesRule = (rule: Rule, target: string, cwd: string): boolean => {
  if (!isScoped(rule)) {
    return true
  }
  const projectRelative = normalizePath(relative(cwd, resolve(cwd, target)))
  const candidates = [projectRelative, projectRelative.split('/').at(-1) ?? projectRelative]
  const matches = (pattern: string) => {
    const glob = new Bun.Glob(normalizePath(pattern).replace(/^\//, ''))
    return candidates.some((candidate) => glob.match(candidate))
  }
  const negatives = rule.paths.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1))
  const positives = rule.paths.filter((pattern) => !pattern.startsWith('!'))
  try {
    return !negatives.some(matches) && (positives.length === 0 || positives.some(matches))
  } catch {
    return false
  }
}
