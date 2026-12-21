import type { PluginApi } from '@zaly/plugin'
import type { Static } from 'typebox'
import { Type } from 'typebox'
import { Check } from 'typebox/value'

const MIN_OPTIONS = 2
const MAX_OPTIONS = 5
const OTHER_LABEL = 'Write my own answer…'

const OptionsSchema = Type.Array(
  Type.Object({
    description: Type.Optional(Type.String({ description: 'Optional one-line description shown below the label' })),
    label: Type.String({ description: 'Short display label for this option' }),
  }),
  {
    description:
      "Required. Between 2 and 5 answer options, as a JSON array. A free-form 'write my own answer' option is always appended automatically - never include one yourself.",
    maxItems: MAX_OPTIONS,
    minItems: MIN_OPTIONS,
  }
)

export const AskUserParams = Type.Object({
  options: Type.Optional(OptionsSchema),
  question: Type.String({ description: 'The question to ask the user' }),
})

export type AskUserInput = Static<typeof AskUserParams>

export const ASK_USER_DESCRIPTION =
  "Ask the user a single multiple-choice question (2-5 options). A free-form 'write my own answer' option is always added automatically, and the user may dismiss the question without answering. Ask exactly one question per call."

export const ASK_USER_GUIDELINES = [
  'When asking the user a question whose likely answers can be enumerated, use the ask_user tool instead of asking in plain text.',
  'Ask one question per ask_user call; ask follow-up questions in subsequent calls.',
].join('\n')

const MALFORMED_CALL_MESSAGE =
  'The `options` array was missing from the call. Retry with `question` and `options` as separate JSON fields; keep the question to one short line and move any detail into the option descriptions.'

interface AskUserMeta {
  question: string
  options: string[]
  answer?: string
  wasCustom: boolean
}

export type AskUi = Pick<PluginApi['ui'], 'input' | 'interactive' | 'pick'>

interface Choice {
  text: string
  name: string
  desc?: string
  index?: number
}

/*
 * Models sometimes emit XML tool-call syntax inside the JSON arguments, which drops `options`
 * and appends `</question><parameter name="options">[...]` to the question instead.
 */
const LEAKED_OPTIONS_PATTERN = /<parameter\s+name="options"\s*>\s*(?<options>\[[\s\S]*])/
const TRAILING_TAG_PATTERN = /\s*<\/(?:question|parameter)>\s*$/

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const recoverParams = (params: AskUserInput): AskUserInput => {
  if (params.options !== undefined) {
    return params
  }
  const match = LEAKED_OPTIONS_PATTERN.exec(params.question)
  if (match?.groups?.options === undefined) {
    return params
  }
  const parsed = parseJson(match.groups.options)
  if (!Check(OptionsSchema, parsed)) {
    return params
  }
  return { options: parsed, question: params.question.slice(0, match.index).replace(TRAILING_TAG_PATTERN, '') }
}

type Outcome =
  | { kind: 'no-ui' }
  | { kind: 'cancelled' }
  | { kind: 'dismissed' }
  | { kind: 'custom'; answer: string }
  | { kind: 'selected'; answer: string; index: number }

const outcomeMessage = (outcome: Outcome): string => {
  switch (outcome.kind) {
    case 'no-ui': {
      return 'No interactive UI is available, so the question could not be shown. Ask the user in plain text instead.'
    }
    case 'cancelled': {
      return 'Cancelled'
    }
    case 'dismissed': {
      return 'User dismissed the question without answering. Do not assume an answer; proceed accordingly or ask differently.'
    }
    case 'custom': {
      return `User wrote their own answer: ${outcome.answer}`
    }
    default: {
      return `User selected option ${outcome.index}: ${outcome.answer}`
    }
  }
}

const prompt = async (ui: AskUi, question: string, choices: Choice[], signal: AbortSignal | undefined): Promise<Outcome> => {
  const picked = await ui.pick({ items: choices, signal, title: question })
  if (picked === undefined) {
    return { kind: signal?.aborted === true ? 'cancelled' : 'dismissed' }
  }
  if (picked.index !== undefined) {
    return { answer: picked.text, index: picked.index, kind: 'selected' }
  }
  const input = await ui.input({ placeholder: 'Your answer', prompt: question })
  const written = input?.trim()
  if (signal?.aborted === true) {
    return { kind: 'cancelled' }
  }
  if (written === undefined || written === '') {
    return prompt(ui, question, choices, signal)
  }
  return { answer: written, kind: 'custom' }
}

const show = (ui: AskUi, question: string, choices: Choice[], signal: AbortSignal | undefined): Promise<Outcome> | Outcome => {
  if (!ui.interactive) {
    return { kind: 'no-ui' }
  }
  if (signal?.aborted === true) {
    return { kind: 'cancelled' }
  }
  return prompt(ui, question, choices, signal)
}

/** Shows the question and returns the model-facing outcome. Dismissing the free-form editor returns to the options. */
export const askUser = async (ui: AskUi, rawParams: AskUserInput, signal: AbortSignal | undefined) => {
  const params = recoverParams(rawParams)
  const { options, question } = params
  if (options === undefined) {
    throw new Error(MALFORMED_CALL_MESSAGE)
  }
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
    throw new Error(
      `ask_user requires between ${MIN_OPTIONS} and ${MAX_OPTIONS} options (got ${options.length}). Retry with a valid number of options.`
    )
  }

  const choices: Choice[] = [
    ...options.map((option, index) => ({ desc: option.description, index: index + 1, name: `${index + 1}. ${option.label}`, text: option.label })),
    { name: `✎ ${OTHER_LABEL}`, text: OTHER_LABEL },
  ]
  const outcome = await show(ui, question, choices, signal)

  const meta: AskUserMeta = {
    answer: outcome.kind === 'custom' || outcome.kind === 'selected' ? outcome.answer : undefined,
    options: options.map((option) => option.label),
    question,
    wasCustom: outcome.kind === 'custom',
  }
  return { content: outcomeMessage(outcome), meta }
}
