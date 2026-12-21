import type { PluginApi } from '@zaly/plugin'
import { Type } from 'typebox'

import { makeHashlineTools } from './tools.ts'

const READ_DESCRIPTION =
  'Read a file with stable line anchors and a content hash for write. Supports text files and images. Images are sent as attachments. Text output is bounded; use offset and limit for large files.'

const WRITE_DESCRIPTION =
  'Apply a hashline patch produced from read. Use hashline operations (PUT, CUT, MV, or REM), not unified-diff @@ hunks. Patches are content-hash anchored and reject stale edits.'

const GUIDELINES = [
  'Use read before write so every section has a current [path#TAG] anchor.',
  'In write, replace lines with `PUT N.=M:` followed by `+` body rows; never use unified-diff @@ headers.',
].join('\n')

const readParams = () =>
  Type.Object({
    limit: Type.Optional(Type.Integer({ description: 'Maximum number of lines to return.', minimum: 1 })),
    offset: Type.Optional(Type.Integer({ description: 'First 1-indexed line to return.', minimum: 1 })),
    path: Type.String({ description: 'Path to the file to read.' }),
  })

const writeParams = () =>
  Type.Object({
    patch: Type.String({
      description:
        'A hashline patch. Start with [path#TAG], then use PUT N.=M: with +replacement rows, CUT N.=M, or PUT <N:/PUT >N: with +inserted rows. Unified-diff @@ hunks are invalid.',
    }),
  })

const PATCH_HEADER = /^\[(?<path>[^\]#]+)#[^\]]+\]/gm

/**
 * Replaces the built-in read and write tools with hash-anchored versions that reject stale edits.
 *
 * @public zaly loads the default export as the plugin.
 */
export default function hashlinePlugin(api: PluginApi): void {
  const tools = makeHashlineTools()
  api.prompts.register({ name: 'hashline', text: GUIDELINES })

  api.tools.register(
    { call: tools.read, desc: READ_DESCRIPTION, name: 'read', parallel: true, params: readParams, preflight: tools.preflightRead },
    {
      call: { render: ({ params }, { style }) => style.accent(params.path ?? '') },
      result: {
        render: ({ result }, { style }) => {
          const meta = result?.meta
          if (meta === undefined || meta.totalLines === undefined) {
            return ''
          }
          return style.dim(meta.full ? `${meta.totalLines} lines` : `lines ${meta.offset}–${meta.offset + meta.limit - 1} of ${meta.totalLines}`)
        },
      },
    }
  )

  api.tools.register(
    { call: tools.write, desc: WRITE_DESCRIPTION, name: 'write', params: writeParams, preflight: tools.preflightWrite },
    {
      call: {
        render: ({ params }, { style }) =>
          style.accent([...(params.patch ?? '').matchAll(PATCH_HEADER)].map((match) => match.groups?.path).join(', ')),
      },
      result: {
        render: ({ result }, { style }) =>
          (result?.meta?.sections ?? [])
            .map((section) => `${style.success(section.op)} ${section.path} ${style.dim(`[${section.hash}]`)}`)
            .join('\n'),
      },
    }
  )
}
