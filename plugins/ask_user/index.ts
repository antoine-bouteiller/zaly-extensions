import type { PluginApi } from '@zaly/plugin'

import { ASK_USER_DESCRIPTION, ASK_USER_GUIDELINES, askUser, AskUserParams } from './ask.ts'

/**
 * Lets the model ask one multiple-choice question with a free-form fallback.
 *
 * @public zaly loads the default export as the plugin.
 */
export default function askUserPlugin(api: PluginApi): void {
  api.prompts.register({ name: 'ask_user', text: ASK_USER_GUIDELINES })
  api.tools.register(
    {
      call: (params, ctx) => askUser(api.ui, params, ctx.signal),
      desc: ASK_USER_DESCRIPTION,
      name: 'ask_user',
      params: () => AskUserParams,
    },
    {
      call: {
        render: ({ params }, { style }) => {
          const options = (params.options ?? []).map((option, index) => `${index + 1}. ${option.label}`)
          return [style.accent(params.question ?? ''), ...(options.length > 0 ? [style.dim(`  ${options.join('  ')}`)] : [])].join('\n')
        },
      },
      result: {
        render: ({ result }, { style }) => {
          const meta = result?.meta
          if (result === undefined || meta === undefined || result.error !== undefined) {
            return ''
          }
          if (meta.answer === undefined) {
            return style.warn('✗ no answer')
          }
          return `${style.success('✓ ')}${meta.wasCustom ? style.dim('(wrote) ') : ''}${style.accent(meta.answer)}`
        },
      },
    }
  )
}
