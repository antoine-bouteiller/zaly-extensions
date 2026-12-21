export interface RuleFrontmatter {
  body: string
  paths: string[]
  alwaysApply: boolean
  diagnostic?: string
}

const stripComment = (value: string): string => {
  let quote: '"' | "'" | undefined = undefined
  let escaped = false
  for (let index = 0; index < value.length; index++) {
    const character = value[index]
    if (escaped) {
      escaped = false
    } else if (quote === '"' && character === '\\') {
      escaped = true
    } else if (character === '"' || character === "'") {
      if (quote === character) {
        quote = undefined
      } else if (quote === undefined) {
        quote = character
      }
    } else if (character === '#' && quote === undefined) {
      return value.slice(0, index)
    }
  }
  return value
}

const parseString = (value: string): string => {
  const trimmed = value.trim()
  if (trimmed.startsWith('"')) {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== 'string') {
      throw new TypeError('expected a string')
    }
    return parsed
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length === 1) {
      throw new Error('unclosed quote')
    }
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  return trimmed
}

const splitInlineList = (value: string): string[] => {
  if (!value.endsWith(']')) {
    throw new Error('unclosed inline list')
  }
  const entries: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined = undefined
  let escaped = false
  for (const character of value.slice(1, -1)) {
    if (escaped) {
      escaped = false
    } else if (quote === '"' && character === '\\') {
      escaped = true
    } else if (character === '"' || character === "'") {
      if (quote === character) {
        quote = undefined
      } else if (quote === undefined) {
        quote = character
      }
    }
    if (character === ',' && quote === undefined && !escaped) {
      entries.push(parseString(current))
      current = ''
    } else {
      current += character
    }
  }
  if (quote !== undefined) {
    throw new Error('unclosed quote')
  }
  entries.push(parseString(current))
  return entries.filter(Boolean)
}

interface PathValue {
  consumed: number
  paths: string[]
}

const parsePathValue = (rawValue: string, lines: string[], lineIndex: number): PathValue => {
  if (rawValue.startsWith('[')) {
    return { consumed: 1, paths: splitInlineList(rawValue) }
  }
  if (rawValue !== '') {
    return {
      consumed: 1,
      paths: parseString(rawValue)
        .split(',')
        .map((path) => path.trim())
        .filter(Boolean),
    }
  }
  const paths: string[] = []
  let consumed = 1
  for (const raw of lines.slice(lineIndex + 1)) {
    const line = stripComment(raw)
    if (line.trim() !== '') {
      const match = /^\s+-\s*(?<item>.*)$/.exec(line)
      if (match === null) {
        break
      }
      paths.push(parseString(match.groups?.item ?? ''))
    }
    consumed++
  }
  return { consumed, paths: paths.filter(Boolean) }
}

interface LineResult {
  consumed: number
  paths?: string[]
  alwaysApply?: boolean
}

const parseLine = (lines: string[], index: number): LineResult => {
  const line = stripComment(lines[index] ?? '').trim()
  if (line === '') {
    return { consumed: 1 }
  }
  const separator = line.indexOf(':')
  if (separator === -1) {
    throw new Error(`expected key-value pair on line ${index + 1}`)
  }
  const key = line.slice(0, separator).trim()
  const value = line.slice(separator + 1).trim()
  if (key === 'paths' || key === 'globs') {
    return parsePathValue(value, lines, index)
  }
  if (key === 'alwaysApply') {
    if (value !== 'true' && value !== 'false') {
      throw new Error('alwaysApply must be boolean')
    }
    return { alwaysApply: value === 'true', consumed: 1 }
  }
  return { consumed: 1 }
}

/** Parses the Claude-style rule frontmatter keys (`paths`, `globs`, `alwaysApply`) without a YAML dependency. */
export const parseRuleFrontmatter = (content: string): RuleFrontmatter => {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content
  if (!/^---\r?\n/.test(normalized)) {
    return { alwaysApply: false, body: normalized, paths: [] }
  }
  const match = /^---\r?\n(?<frontmatter>[\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized)
  if (match === null) {
    return { alwaysApply: false, body: normalized, diagnostic: 'Missing closing frontmatter delimiter', paths: [] }
  }
  try {
    const lines = (match.groups?.frontmatter ?? '').replaceAll('\r\n', '\n').split('\n')
    const paths: string[] = []
    let alwaysApply = false
    for (let index = 0; index < lines.length;) {
      const result = parseLine(lines, index)
      for (const path of result.paths ?? []) {
        if (!paths.includes(path)) {
          paths.push(path)
        }
      }
      alwaysApply = result.alwaysApply ?? alwaysApply
      index += result.consumed
    }
    return { alwaysApply, body: normalized.slice(match[0].length), paths }
  } catch (error) {
    return {
      alwaysApply: false,
      body: normalized,
      diagnostic: error instanceof Error ? `Malformed frontmatter: ${error.message}` : 'Malformed frontmatter',
      paths: [],
    }
  }
}
