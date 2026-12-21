import { homedir } from 'node:os'
import { relative, resolve } from 'node:path'

import type { ToolCallPart, ToolResult } from '@zaly/ai'
import type { PluginApi } from '@zaly/plugin'

import type { Rule } from './rules.ts'
import { discoverRules, formatRulePointers, formatRules, isScoped, MAX_BLOCK_CHARS, matchesRule } from './rules.ts'

const FILE_TOOLS = new Set(['edit', 'read', 'write'])
const PATCH_HEADER = /^\[(?<path>[^\]#]+)#[^\]]+\]/gm

interface ToolResultEvent {
  call: ToolCallPart
  result: ToolResult
}

const stringField = (value: unknown, key: string): string | undefined => {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    return undefined
  }
  const field: unknown = Reflect.get(value, key)
  return typeof field === 'string' && field !== '' ? field : undefined
}

/** @internal Files a successful read, edit, or write touched, including every section of a hashline patch. */
export const toolPaths = ({ call, result }: ToolResultEvent, cwd: string): string[] => {
  if (result.error !== undefined || result.isError === true || result.partial === true || !FILE_TOOLS.has(call.name)) {
    return []
  }
  const candidates = [stringField(call.params, 'path'), stringField(result.meta, 'path')]
  const patch = stringField(call.params, 'patch')
  for (const match of patch?.matchAll(PATCH_HEADER) ?? []) {
    candidates.push(match.groups?.path)
  }
  const sections: unknown = result.meta === undefined ? undefined : Reflect.get(result.meta, 'sections')
  for (const section of Array.isArray(sections) ? sections : []) {
    candidates.push(stringField(section, 'path'), stringField(section, 'sourcePath'))
  }
  const paths = candidates.filter((path) => path !== undefined).map((path) => resolve(cwd, path.startsWith('@') ? path.slice(1) : path))
  return [...new Set(paths)]
}

const appendText = (result: ToolResult, text: string): void => {
  result.content = typeof result.content === 'string' ? `${result.content}${text}` : [...result.content, { text, type: 'text' }]
}

const injectionKey = (target: string, rule: Rule) => `${target}\0${rule.realPath}\0${rule.contentHash}`

/**
 * Loads `.claude/rules` and `.agents/rules`: unscoped rules go into the system prompt, path-scoped rules follow the file tools that touch them.
 *
 * @internal Exported so tests can point it at a fixture home directory.
 */
export const makeRulesPlugin =
  (homeDirectory: string) =>
  (api: PluginApi): void => {
    const scans = new Map<string, Promise<Rule[]>>()
    // Rescanning on every use makes an edited rule eligible again under its new content hash.
    const scan = (cwd: string, trusted: boolean): Promise<Rule[]> => {
      const key = `${cwd}\0${trusted}`
      const pending = scans.get(key) ?? discoverRules(cwd, trusted, homeDirectory).finally(() => scans.delete(key))
      scans.set(key, pending)
      return pending
    }
    let injected = new Set<string>()
    const reset = () => {
      injected = new Set()
    }

    api.prompts.register({
      name: 'rules',
      text: async ({ cwd, trusted }) => {
        const rules = await scan(cwd, trusted)
        const always = formatRules(
          rules.filter((rule) => !isScoped(rule)),
          '## Rules\n\n'
        ).block
        return always + formatRulePointers(rules.filter(isScoped), MAX_BLOCK_CHARS - always.length)
      },
    })

    api.events.on('session:ready', reset)
    api.events.on('session:compact', reset)
    api.events.on('agent:tool-result', async (event) => {
      const { cwd } = api.agent
      const targets = toolPaths(event, cwd)
      if (targets.length === 0) {
        return
      }
      const rules = await scan(cwd, api.trusted)
      const pending = new Map<Rule, string[]>()
      for (const rule of rules.filter(isScoped)) {
        const matched = targets.filter((target) => matchesRule(rule, target, cwd) && !injected.has(injectionKey(target, rule)))
        if (matched.length > 0) {
          pending.set(rule, matched)
        }
      }
      const display = relative(cwd, targets[0] ?? cwd).replaceAll('\\', '/')
      const formatted = formatRules([...pending.keys()], `\n\nAdditional rules matched for ${display}:\n\n`)
      for (const rule of formatted.emitted) {
        for (const target of pending.get(rule) ?? []) {
          injected.add(injectionKey(target, rule))
        }
      }
      if (formatted.block !== '') {
        appendText(event.result, formatted.block)
      }
    })
  }

/** @public zaly loads the default export as the plugin. */
export default makeRulesPlugin(homedir())
