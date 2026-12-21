import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

import type { PluginApi } from '@zaly/plugin'

import { discoverCommands, expandCommand, parseCommand } from './commands.ts'

/**
 * Turns Claude Code commands into zaly actions that send the expanded prompt as a user message.
 *
 * @internal Exported so tests can point it at a fixture home directory.
 */
export const makeClaudeCodePlugin =
  (homeDirectory: string) =>
  (api: PluginApi): void => {
    let unregister: (() => void)[] = []

    const refresh = async () => {
      const commands = await discoverCommands(homeDirectory, api.agent.cwd, api.trusted)
      const descriptions = await Promise.all(commands.map(async (command) => parseCommand(await readFile(command.file.path, 'utf8')).description))
      for (const remove of unregister) {
        remove()
      }
      unregister = commands.map((command, index) =>
        api.ui.registerAction({
          args: {},
          cmd: command.name,
          desc: descriptions[index],
          fn: async ({ args }) => {
            // Read at invocation so edits apply without a reload.
            const { body } = parseCommand(await readFile(command.file.path, 'utf8'))
            api.agent.send({
              content: expandCommand(body, args?.$ ?? '', args?._ ?? []),
              meta: { markdown: true, name: command.name, source: `command:${command.name}` },
              role: 'user',
            })
          },
          id: `claude-code.${command.name}`,
        })
      )
    }

    api.events.on('session:ready', refresh)
  }

/** @public zaly loads the default export as the plugin. */
export default makeClaudeCodePlugin(homedir())
