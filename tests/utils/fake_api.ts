import type { ToolContext } from '@zaly/ai'
import type { PluginApi } from '@zaly/plugin'
import type { ArgsResult } from '@zaly/shared/args'

import { asPluginApi, asResult } from './casts.ts'

type Handler = (event: unknown) => unknown

interface RegisteredTool {
  name: string
  call: (params: unknown, ctx: ToolContext) => unknown
  preflight?: (params: unknown, ctx: ToolContext) => unknown
}

interface PromptCtx {
  cwd: string
  trusted: boolean
}

interface RegisteredPrompt {
  name: string
  text: string | ((ctx: PromptCtx) => Promise<string> | string)
}

interface ActionCtx {
  args?: ArgsResult
}

interface RegisteredAction {
  cmd: string
  desc?: string
  fn: (ctx: ActionCtx) => unknown
}

interface FakeUi {
  input: (opts: unknown) => Promise<string | undefined>
  interactive: boolean
  pick: (opts: unknown) => Promise<unknown>
}

export interface FakeApi {
  readonly actions: RegisteredAction[]
  readonly api: PluginApi
  readonly prompts: RegisteredPrompt[]
  readonly sent: unknown[]
  readonly state: { cwd: string; trusted: boolean }
  readonly ui: FakeUi
  call: (name: string, params: unknown, ctx?: Partial<ToolContext>) => Promise<unknown>
  emit: (type: string, event: unknown) => Promise<void>
  renderPrompt: (name: string) => Promise<string>
  toolNames: () => string[]
}

/** A recording stand-in for the parts of `PluginApi` these plugins touch. */
export const createFakeApi = (cwd = process.cwd()): FakeApi => {
  const actions: RegisteredAction[] = []
  const handlers = new Map<string, Handler[]>()
  const prompts: RegisteredPrompt[] = []
  const sent: unknown[] = []
  const tools: RegisteredTool[] = []
  const state = { cwd, trusted: true }
  const ui: FakeUi = {
    input: () => Promise.resolve(undefined),
    interactive: true,
    pick: () => Promise.resolve(undefined),
  }

  const api = asPluginApi({
    agent: {
      get cwd() {
        return state.cwd
      },
      send: (message: unknown) => sent.push(message),
    },
    events: {
      on: (type: string, handler: Handler) => {
        handlers.set(type, [...(handlers.get(type) ?? []), handler])
        return () => undefined
      },
    },
    prompts: { register: (prompt: RegisteredPrompt) => prompts.push(prompt) },
    tools: {
      register: (tool: RegisteredTool) => {
        tools.push(tool)
        return () => undefined
      },
    },
    get trusted() {
      return state.trusted
    },
    ui: {
      get input() {
        return ui.input
      },
      get interactive() {
        return ui.interactive
      },
      get pick() {
        return ui.pick
      },
      registerAction: (action: RegisteredAction) => {
        actions.push(action)
        return () => undefined
      },
    },
  })

  const findTool = (name: string): RegisteredTool => {
    const tool = tools.findLast((candidate) => candidate.name === name)
    if (tool === undefined) {
      throw new Error(`tool ${name} was not registered`)
    }
    return tool
  }

  return {
    actions,
    api,
    call: async (name, params, ctx = {}) => {
      const tool = findTool(name)
      const context: ToolContext = { cwd: state.cwd, ...ctx }
      await tool.preflight?.(params, context)
      return tool.call(params, context)
    },
    emit: async (type, event) => {
      for (const handler of handlers.get(type) ?? []) {
        // oxlint-disable-next-line no-await-in-loop -- zaly awaits mutable hooks serially
        await handler(event)
      }
    },
    prompts,
    renderPrompt: async (name) => {
      const prompt = prompts.find((candidate) => candidate.name === name)
      if (prompt === undefined) {
        throw new Error(`prompt ${name} was not registered`)
      }
      return typeof prompt.text === 'string' ? prompt.text : asResult<string>(await prompt.text({ cwd: state.cwd, trusted: state.trusted }))
    },
    sent,
    state,
    toolNames: () => tools.map((tool) => tool.name),
    ui,
  }
}
