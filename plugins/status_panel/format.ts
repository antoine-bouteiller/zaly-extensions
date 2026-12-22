import type { ReasoningEffort } from '@zaly/ai'

/** The theme styles the footer uses. zaly's `ctx.style` provides all of them. */
export interface FooterStyle {
  dim: (text: string) => string
  error: (text: string) => string
  muted: (text: string) => string
  primary: (text: string) => string
  warn: (text: string) => string
}

type Tone = 'error' | 'muted' | 'warn'

/** The prompt side of a step's token usage, as reported by zaly's `TokenUsage`. */
export interface PromptUsage {
  cacheRead: number
  cacheWrite: number
  input: number
}

/** What the task timer needs from zaly's `TaskInfo`. */
export interface TaskSummary {
  elapsedMs: number
  type: string
}

const CONTEXT_BAR_WIDTH = 10
const METRIC_SEPARATOR = ' · '

/** @internal Exported for tests. */
export const formatTokens = (tokens: number): string => {
  if (tokens < 1000) {
    return `${tokens}`
  }
  if (tokens < 1_000_000) {
    return `${Math.round(tokens / 1000)}k`
  }
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

/** @internal Exported for tests. */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
  }
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

const contextTone = (percent: number): Tone => {
  if (percent >= 90) {
    return 'error'
  }
  if (percent >= 70) {
    return 'warn'
  }
  return 'muted'
}

const contextValues = (tokens: number | undefined, limit: number) => {
  const window = limit > 0 ? formatTokens(limit) : '—'
  const percent = tokens === undefined || limit <= 0 ? undefined : (tokens / limit) * 100
  const values = percent === undefined || tokens === undefined ? `— / ${window}` : `${percent.toFixed(1)}% · ${formatTokens(tokens)} / ${window}`
  return { percent, values }
}

/**
 * Columns `renderContextBar` needs: with the bar, or without it when `compact`.
 * Every glyph it draws is one column wide.
 */
export const contextBarWidth = (tokens: number | undefined, limit: number, compact = false): number => {
  const { values } = contextValues(tokens, limit)
  return 'Ctx '.length + (compact ? 0 : CONTEXT_BAR_WIDTH + 1) + values.length
}

/**
 * `Ctx ■■■■······ 44.8% · 448k / 1.0M`, coloured by how full the window is.
 * `tokens` is undefined before the first response, and `limit` is 0 when the model is unknown.
 * Drops the bar, keeping `Ctx 44.8% · 448k / 1.0M`, when the full line is wider than `width` columns.
 */
export const renderContextBar = (tokens: number | undefined, limit: number, style: FooterStyle, width = Infinity): string => {
  const { percent, values } = contextValues(tokens, limit)
  const paint = style[percent === undefined ? 'muted' : contextTone(percent)]
  if (width < contextBarWidth(tokens, limit)) {
    return `${paint('Ctx')} ${paint(values)}`
  }
  const filled = percent === undefined ? 0 : Math.round((Math.min(100, percent) / 100) * CONTEXT_BAR_WIDTH)
  const full = filled > 0 ? paint('■'.repeat(filled)) : ''
  const empty = filled < CONTEXT_BAR_WIDTH ? style.dim('·'.repeat(CONTEXT_BAR_WIDTH - filled)) : ''
  return `${paint('Ctx')} ${full}${empty} ${paint(values)}`
}

/** Share of the last step's prompt served from cache, or undefined before any prompt. */
export const cacheHitPercent = (usage: PromptUsage | undefined): number | undefined => {
  if (usage === undefined) {
    return undefined
  }
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite
  return promptTokens > 0 ? (usage.cacheRead / promptTokens) * 100 : undefined
}

export const tokensPerSecond = (outputTokens: number, elapsedMs: number): number | undefined =>
  elapsedMs > 0 && outputTokens > 0 ? outputTokens / (elapsedMs / 1000) : undefined

/** `Cache 100% · 54 tok/s`, leaving out whichever is unknown. */
export const renderTurnMetrics = (cacheHit: number | undefined, rate: number | undefined, style: FooterStyle): string => {
  const metrics = [
    cacheHit === undefined ? undefined : `Cache ${cacheHit.toFixed(0)}%`,
    rate === undefined ? undefined : `${Math.round(rate)} tok/s`,
  ].filter((metric) => metric !== undefined)
  return metrics.length === 0 ? '' : style.muted(metrics.join(METRIC_SEPARATOR))
}

/**
 * `1 bash (37m45s)`: the running tasks, named by tool when they share one, and how long the oldest has run.
 * `sinceSnapshotMs` is the time since zaly measured `elapsedMs`, so the clock keeps moving between task events.
 */
export const renderTasks = (tasks: readonly TaskSummary[], sinceSnapshotMs: number, style: FooterStyle): string => {
  if (tasks.length === 0) {
    return ''
  }
  const types = new Set(tasks.map((task) => task.type))
  const [onlyType] = types
  const label = types.size === 1 && onlyType !== undefined ? onlyType : 'tasks'
  const oldest = Math.max(...tasks.map((task) => task.elapsedMs)) + Math.max(0, sinceSnapshotMs)
  return style.muted(`${tasks.length} ${label} (${formatElapsed(oldest)})`)
}

const THINKING_LABELS = {
  high: 'High',
  low: 'Low',
  max: 'Max',
  medium: 'Medium',
  minimal: 'Minimal',
  off: 'Off',
  xhigh: 'XHigh',
} satisfies Record<ReasoningEffort, string>

/** `Claude Opus 5.6 ∴ High`: the model name, or `No model`, and the thinking level. */
export const renderModel = (name: string | undefined, thinking: ReasoningEffort, style: FooterStyle): string =>
  `${style.muted(name ?? 'No model')} ${style.dim('∴')} ${style.primary(THINKING_LABELS[thinking])}`
