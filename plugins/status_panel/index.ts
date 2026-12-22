import type { AppState, PluginApi } from '@zaly/plugin'
import type { Layout } from '@zaly/tui'
import { signal } from '@zaly/tui'
import type { TextCtx } from '@zaly/tui/widgets/text'
import { Text } from '@zaly/tui/widgets/text'

import { cacheHitPercent, contextBarWidth, renderContextBar, renderModel, renderTasks, renderTurnMetrics } from './format.ts'
import { createThroughput } from './throughput.ts'

const CLOCK_TICK_MS = 1000

/**
 * Footer text that asks the layout for its compact width only, so zaly's wrapping footer row keeps it on the
 * visible line instead of pushing it to the clipped one, then grows into the row's free space.
 * `content` sees the width it was given and picks the form that fits.
 */
class ShrinkingText extends Text {
  readonly #compactWidth: () => number

  constructor(content: (ctx: TextCtx) => string, compactWidth: () => number) {
    super({ content, flexGrow: 1, wrap: 'none' })
    this.#compactWidth = compactWidth
  }

  override layout(): Layout {
    const width = this.#compactWidth()
    return { minWidth: width, width }
  }
}

const contextUsage = (props: Readonly<AppState>): [tokens: number | undefined, limit: number] => {
  const tokens = props.usage === undefined || props.usage.contextSize === 0 ? undefined : props.usage.contextSize
  return [tokens, props.model?.spec.contextSize ?? 0]
}

/**
 * Ports the footer line of Pi's status panel as zaly footer widgets: `ctx_bar`, `turn_metrics`, `task_timer`, and
 * `model_info`.
 *
 * @internal Exported so tests can drive the clock.
 */
export const makeStatusPanelPlugin =
  (now: () => number) =>
  (api: PluginApi): void => {
    const throughput = createThroughput(now)
    // Only the task timer reads the clock, and only while tasks run, so idle ticks re-render nothing.
    const clock = signal(now())
    const timer = setInterval(() => clock.set(now()), CLOCK_TICK_MS)
    timer.unref()
    api.onDispose(() => clearInterval(timer))
    // Each task snapshot carries `elapsedMs` as of its publication; remember when it first rendered.
    const snapshotAt = new WeakMap<object, number>()

    api.events.on('agent:message-start', ({ message }) => throughput.start(message))
    api.events.on('agent:message-end', ({ message }) => throughput.end(message))
    api.events.on('session:ready', () => throughput.reset())

    api.ui.registerWidget({
      desc: 'Context bar: share of the model context window used by the last request',
      kind: 'ctx_bar',
      type: 'footer',
      widget: (props) =>
        new ShrinkingText(
          ({ style, width }) => renderContextBar(...contextUsage(props), style, width),
          () => contextBarWidth(...contextUsage(props), true)
        ),
    })

    api.ui.registerWidget({
      desc: 'Cache hit rate of the last request and output tokens per second of the last response',
      kind: 'turn_metrics',
      render: (props, { style }) => renderTurnMetrics(cacheHitPercent(props.usage), throughput.rate(), style),
      type: 'footer',
      visible: (props) => cacheHitPercent(props.usage) !== undefined || throughput.rate() !== undefined,
    })

    api.ui.registerWidget({
      desc: 'Running tasks and how long the oldest has been running',
      kind: 'task_timer',
      render: (props, { style }) => {
        const tasks = props.tasks ?? []
        if (tasks.length === 0) {
          return ''
        }
        clock.get()
        const current = now()
        const seen = snapshotAt.get(tasks) ?? current
        snapshotAt.set(tasks, seen)
        return renderTasks(tasks, current - seen, style)
      },
      type: 'footer',
      visible: (props) => (props.tasks?.length ?? 0) > 0,
    })

    api.ui.registerWidget({
      desc: 'Active model name and thinking level, Off when the model does not reason',
      kind: 'model_info',
      render: (props, { style }) =>
        renderModel(props.model?.spec.name, props.model?.spec.reasoning === true ? (props.reasoning ?? 'off') : 'off', style),
      type: 'footer',
      visible: (props) => props.model !== undefined || props.status !== 'loading',
    })
  }

/** @public zaly loads the default export as the plugin. */
export default makeStatusPanelPlugin(Date.now)
