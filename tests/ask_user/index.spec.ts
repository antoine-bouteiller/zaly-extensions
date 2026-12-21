import { describe, expect, it } from 'bun:test'

import askUserPlugin from '../../plugins/ask_user/index.ts'
import { asResult } from '../utils/casts.ts'
import { createFakeApi } from '../utils/fake_api.ts'

interface PickItem {
  text: string
  index?: number
}

interface PickOpts {
  items: PickItem[]
  signal?: AbortSignal
}

const OPTIONS = [{ description: 'the first', label: 'Alpha' }, { label: 'Beta' }]

const setup = () => {
  const fake = createFakeApi()
  askUserPlugin(fake.api)
  return fake
}

const pickByText =
  (text: string) =>
  (opts: unknown): Promise<unknown> =>
    Promise.resolve(asResult<PickOpts>(opts).items.find((item) => item.text === text))

describe('ask_user', () => {
  it('registers the tool and its prompt guidance', () => {
    const fake = setup()
    expect(fake.toolNames()).toEqual(['ask_user'])
    expect(fake.prompts.map((prompt) => prompt.name)).toEqual(['ask_user'])
  })

  it('returns the selected answer and its option number', async () => {
    const fake = setup()
    fake.ui.pick = pickByText('Beta')
    const result = await fake.call('ask_user', { options: OPTIONS, question: 'Which?' })
    expect(result).toEqual({
      content: 'User selected option 2: Beta',
      meta: { answer: 'Beta', options: ['Alpha', 'Beta'], question: 'Which?', wasCustom: false },
    })
  })

  it('reports dismissal without inventing an answer', async () => {
    const fake = setup()
    const result = await fake.call('ask_user', { options: OPTIONS, question: 'Which?' })
    expect(result).toMatchObject({ content: expect.stringContaining('dismissed'), meta: { answer: undefined } })
  })

  it('reports cancellation when the call aborts while the picker is open', async () => {
    const fake = setup()
    const controller = new AbortController()
    fake.ui.pick = (opts) => {
      controller.abort()
      expect(asResult<PickOpts>(opts).signal).toBe(controller.signal)
      return Promise.resolve(undefined)
    }
    const result = await fake.call('ask_user', { options: OPTIONS, question: 'Which?' }, { signal: controller.signal })
    expect(result).toMatchObject({ content: 'Cancelled' })
  })

  it('submits a trimmed free-form answer and returns to the options when it is empty', async () => {
    const fake = setup()
    const answers = ['  ', '  my own  ']
    let picks = 0
    fake.ui.pick = (opts) => {
      picks++
      return pickByText('Write my own answer…')(opts)
    }
    fake.ui.input = () => Promise.resolve(answers.shift())
    const result = await fake.call('ask_user', { options: OPTIONS, question: 'Which?' })
    expect(picks).toBe(2)
    expect(result).toMatchObject({ content: 'User wrote their own answer: my own', meta: { answer: 'my own', wasCustom: true } })
  })

  it('asks for a plain-text question without an interactive UI', async () => {
    const fake = setup()
    fake.ui.interactive = false
    const result = await fake.call('ask_user', { options: OPTIONS, question: 'Which?' })
    expect(result).toMatchObject({ content: expect.stringContaining('Ask the user in plain text') })
  })

  it('recovers options leaked into the question as XML tool-call syntax', async () => {
    const fake = setup()
    let shown: PickItem[] = []
    fake.ui.pick = (opts) => {
      shown = asResult<PickOpts>(opts).items
      return Promise.resolve(shown[0])
    }
    const question = `Which?</question><parameter name="options">${JSON.stringify(OPTIONS)}`
    const result = await fake.call('ask_user', { question })
    expect(shown.map((item) => item.text)).toEqual(['Alpha', 'Beta', 'Write my own answer…'])
    expect(result).toMatchObject({ meta: { question: 'Which?' } })
  })

  it('fails with retry guidance when options are missing', async () => {
    const fake = setup()
    await expect(fake.call('ask_user', { question: 'Which?' })).rejects.toThrow('`options` array was missing')
  })
})
