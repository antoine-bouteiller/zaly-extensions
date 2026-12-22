import { afterEach, describe, expect, it } from 'bun:test'

import { createCtx, createRender } from '@zaly/tui'
import { box } from '@zaly/tui/widgets/box'
import { text } from '@zaly/tui/widgets/text'

import type { FooterStyle } from '../../plugins/status_panel/format.ts'
import { makeStatusPanelPlugin } from '../../plugins/status_panel/index.ts'
import type { FakeApi, RegisteredWidget } from '../utils/fake_api.ts'
import { createFakeApi } from '../utils/fake_api.ts'

const identity = (value: string) => value
const plain: FooterStyle = { dim: identity, error: identity, muted: identity, primary: identity, warn: identity }

interface Usage {
  cacheRead: number
  cacheWrite: number
  contextSize: number
  input: number
  output: number
}

interface Props {
  model?: { spec: { contextSize?: number; name?: string; reasoning?: boolean } }
  reasoning?: string
  status?: string
  tasks?: { elapsedMs: number; type: string }[]
  usage?: Usage
}

const usage = (input: number, cacheRead: number, cacheWrite = 0): Usage => ({
  cacheRead,
  cacheWrite,
  contextSize: input + cacheRead + cacheWrite,
  input,
  output: 0,
})

const active: FakeApi[] = []

const setup = () => {
  const clock = { now: 1_000_000 }
  const fake = createFakeApi()
  makeStatusPanelPlugin(() => clock.now)(fake.api)
  active.push(fake)
  const widget = (kind: string): RegisteredWidget => {
    const found = fake.widgets.find((candidate) => candidate.kind === kind)
    if (found === undefined) {
      throw new Error(`footer widget ${kind} was not registered`)
    }
    return found
  }
  const render = (kind: string, props: Props) => widget(kind).render?.(props, { style: plain })
  /** Lays the widget out after `before` in a row shaped like zaly's footer: one visible line, overflow wrapped away. */
  const renderInFooter = async (kind: string, props: Props, before: string, width: number) => {
    const factory = widget(kind).widget
    if (factory === undefined) {
      throw new Error(`footer widget ${kind} does not build a node`)
    }
    const footer = () => box({ flexDirection: 'row', flexWrap: 'wrap', gap: 1, height: 1, rowGap: 0 }, text(before), factory(props))
    const [line = ''] = await createRender(footer, await createCtx({ width }))
    return Bun.stripANSI(line).trimEnd()
  }
  const visible = (kind: string, props: Props) => widget(kind).visible?.(props) ?? true
  const respond = async (output: number, elapsedMs: number) => {
    await fake.emit('agent:message-start', { message: { content: [], role: 'assistant' } })
    clock.now += elapsedMs
    await fake.emit('agent:message-end', { message: { content: 'done', meta: { usage: { input: 0, output } }, role: 'assistant' } })
  }
  return { clock, fake, render, renderInFooter, respond, visible }
}

afterEach(async () => {
  await Promise.all(active.splice(0).map((fake) => fake.dispose()))
})

describe('status_panel', () => {
  it('registers the four footer widgets', () => {
    const { fake } = setup()
    expect(fake.widgets.map((widget) => [widget.type, widget.kind])).toEqual([
      ['footer', 'ctx_bar'],
      ['footer', 'turn_metrics'],
      ['footer', 'task_timer'],
      ['footer', 'model_info'],
    ])
    expect(fake.widgets.every((widget) => typeof widget.desc === 'string')).toBe(true)
  })

  it('shows the last request against the model context window', async () => {
    const { renderInFooter } = setup()
    const model = { spec: { contextSize: 1_000_000 } }
    expect(await renderInFooter('ctx_bar', { model, usage: usage(1000, 447_000) }, 'ready', 80)).toBe('ready Ctx ■■■■······ 44.8% · 448k / 1.0M')
    expect(await renderInFooter('ctx_bar', { model, usage: usage(0, 0) }, 'ready', 80)).toBe('ready Ctx ·········· — / 1.0M')
    expect(await renderInFooter('ctx_bar', {}, 'ready', 80)).toBe('ready Ctx ·········· — / —')
  })

  it('drops the bar before dropping the context bar from a narrow footer', async () => {
    const { renderInFooter } = setup()
    const props = { model: { spec: { contextSize: 1_000_000 } }, usage: usage(1000, 447_000) }
    // 'streaming ' takes 10 columns; the full bar needs 34 and the values alone 23.
    expect(await renderInFooter('ctx_bar', props, 'streaming', 44)).toBe('streaming Ctx ■■■■······ 44.8% · 448k / 1.0M')
    expect(await renderInFooter('ctx_bar', props, 'streaming', 43)).toBe('streaming Ctx 44.8% · 448k / 1.0M')
    expect(await renderInFooter('ctx_bar', props, 'streaming', 33)).toBe('streaming Ctx 44.8% · 448k / 1.0M')
    expect(await renderInFooter('ctx_bar', props, 'streaming', 32)).toBe('streaming')
  })

  it('times assistant responses and reports cache hits from the last step', async () => {
    const { render, respond, visible } = setup()
    expect(visible('turn_metrics', {})).toBe(false)
    expect(visible('turn_metrics', { usage: usage(0, 5000) })).toBe(true)
    await respond(108, 2000)
    expect(visible('turn_metrics', {})).toBe(true)
    expect(render('turn_metrics', { usage: usage(0, 5000) })).toBe('Cache 100% · 54 tok/s')
  })

  it('ignores other messages, responses without a start, and clears on a new session', async () => {
    const { fake, render, respond } = setup()
    await fake.emit('agent:message-start', { message: { content: 'hi', role: 'user' } })
    await fake.emit('agent:message-end', { message: { content: 'done', meta: { usage: { input: 0, output: 50 } }, role: 'assistant' } })
    expect(render('turn_metrics', {})).toBe('')
    await respond(100, 4000)
    expect(render('turn_metrics', {})).toBe('25 tok/s')
    await respond(0, 1000)
    expect(render('turn_metrics', {})).toBe('')
    await respond(100, 4000)
    await fake.emit('session:ready', { trigger: 'switch' })
    expect(render('turn_metrics', {})).toBe('')
  })

  it('shows the model name and thinking level, with Off for models that do not reason', () => {
    const { render, visible } = setup()
    const opus = { spec: { name: 'Claude Opus 5.6', reasoning: true } }
    expect(visible('model_info', { status: 'loading' })).toBe(false)
    expect(visible('model_info', { status: 'ready' })).toBe(true)
    expect(render('model_info', { model: opus, reasoning: 'high' })).toBe('Claude Opus 5.6 ∴ High')
    expect(render('model_info', { model: { spec: { name: 'GPT-4o' } }, reasoning: 'high' })).toBe('GPT-4o ∴ Off')
    expect(render('model_info', { model: opus })).toBe('Claude Opus 5.6 ∴ Off')
  })

  it('keeps the task clock moving between task snapshots', () => {
    const { clock, render, visible } = setup()
    const tasks = [{ elapsedMs: 5000, type: 'bash' }]
    expect(visible('task_timer', {})).toBe(false)
    expect(visible('task_timer', { tasks })).toBe(true)
    expect(render('task_timer', { tasks })).toBe('1 bash (5s)')
    clock.now += 60_000
    expect(render('task_timer', { tasks })).toBe('1 bash (1m05s)')
    const next = [
      { elapsedMs: 70_000, type: 'bash' },
      { elapsedMs: 1000, type: 'fetch' },
    ]
    expect(render('task_timer', { tasks: next })).toBe('2 tasks (1m10s)')
    expect(render('task_timer', { tasks: [] })).toBe('')
  })
})
