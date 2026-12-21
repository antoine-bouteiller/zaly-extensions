import type { PluginApi } from '@zaly/plugin'
import { signal } from '@zaly/tui'

import { cacheHitPercent, renderContextBar, renderTasks, renderTurnMetrics } from './format.ts'
import { createThroughput } from './throughput.ts'

const CLOCK_TICK_MS = 1000

/**
 * Ports the footer line of Pi's status panel as zaly footer widgets: `ctx_bar`, `turn_metrics`, and `task_timer`.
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
      render: (props, { style }) => {
        const tokens = props.usage === undefined || props.usage.contextSize === 0 ? undefined : props.usage.contextSize
        return renderContextBar(tokens, props.model?.spec.contextSize ?? 0, style)
      },
      type: 'footer',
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
  }

/** @public zaly loads the default export as the plugin. */
export default makeStatusPanelPlugin(Date.now)
