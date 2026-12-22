import { describe, expect, it } from 'bun:test'

import type { FooterStyle } from '../../plugins/status_panel/format.ts'
import {
  cacheHitPercent,
  formatElapsed,
  formatTokens,
  contextBarWidth,
  renderContextBar,
  renderModel,
  renderTasks,
  renderTurnMetrics,
  tokensPerSecond,
} from '../../plugins/status_panel/format.ts'

const identity = (text: string) => text
const plain: FooterStyle = { dim: identity, error: identity, muted: identity, primary: identity, warn: identity }
const tagged: FooterStyle = {
  dim: (text) => `<dim>${text}`,
  error: (text) => `<error>${text}`,
  muted: (text) => `<muted>${text}`,
  primary: (text) => `<primary>${text}`,
  warn: (text) => `<warn>${text}`,
}

describe('formatTokens', () => {
  it('abbreviates thousands and millions like Pi', () => {
    expect([formatTokens(999), formatTokens(1499), formatTokens(448_000), formatTokens(1_000_000), formatTokens(1_250_000)]).toEqual([
      '999',
      '1k',
      '448k',
      '1.0M',
      '1.3M',
    ])
  })
})

describe('formatElapsed', () => {
  it('shows seconds, then minutes and seconds, then hours and minutes', () => {
    expect([formatElapsed(45_900), formatElapsed(2_265_000), formatElapsed(3_723_000), formatElapsed(-5)]).toEqual(['45s', '37m45s', '1h02m', '0s'])
  })
})

describe('renderContextBar', () => {
  it('draws a ten-cell bar with the share and the token counts', () => {
    expect(renderContextBar(448_000, 1_000_000, plain)).toBe('Ctx ■■■■······ 44.8% · 448k / 1.0M')
    expect(renderContextBar(1_200_000, 1_000_000, plain)).toBe('Ctx ■■■■■■■■■■ 120.0% · 1.2M / 1.0M')
  })

  it('drops the bar when the full line is wider than the given width', () => {
    expect(contextBarWidth(448_000, 1_000_000)).toBe(34)
    expect(contextBarWidth(448_000, 1_000_000, true)).toBe(23)
    expect(renderContextBar(448_000, 1_000_000, plain, 34)).toBe('Ctx ■■■■······ 44.8% · 448k / 1.0M')
    expect(renderContextBar(448_000, 1_000_000, plain, 33)).toBe('Ctx 44.8% · 448k / 1.0M')
    expect(renderContextBar(90_000, 100_000, tagged, 20)).toBe('<error>Ctx <error>90.0% · 90k / 100k')
    expect(renderContextBar(undefined, 0, plain, 10)).toBe('Ctx — / —')
  })

  it('marks unknown usage and an unknown window', () => {
    expect(renderContextBar(undefined, 272_000, plain)).toBe('Ctx ·········· — / 272k')
    expect(renderContextBar(34_000, 0, plain)).toBe('Ctx ·········· — / —')
  })

  it('escalates the colour as the window fills and keeps the empty cells dim', () => {
    expect(renderContextBar(69_000, 100_000, tagged)).toBe('<muted>Ctx <muted>■■■■■■■<dim>··· <muted>69.0% · 69k / 100k')
    expect(renderContextBar(70_000, 100_000, tagged)).toStartWith('<warn>Ctx <warn>■■■■■■■<dim>···')
    expect(renderContextBar(90_000, 100_000, tagged)).toBe('<error>Ctx <error>■■■■■■■■■<dim>· <error>90.0% · 90k / 100k')
    expect(renderContextBar(100_000, 100_000, tagged)).toBe('<error>Ctx <error>■■■■■■■■■■ <error>100.0% · 100k / 100k')
  })
})

describe('turn metrics', () => {
  it('computes the cache hit share of the whole prompt', () => {
    expect(cacheHitPercent({ cacheRead: 900, cacheWrite: 50, input: 50 })).toBe(90)
    expect(cacheHitPercent({ cacheRead: 0, cacheWrite: 0, input: 0 })).toBeUndefined()
    expect(cacheHitPercent(undefined)).toBeUndefined()
  })

  it('computes output tokens per second only when both are positive', () => {
    expect(tokensPerSecond(108, 2000)).toBe(54)
    expect(tokensPerSecond(0, 2000)).toBeUndefined()
    expect(tokensPerSecond(108, 0)).toBeUndefined()
  })

  it('joins the known metrics in muted', () => {
    expect(renderTurnMetrics(100, 54.4, tagged)).toBe('<muted>Cache 100% · 54 tok/s')
    expect(renderTurnMetrics(87.4, undefined, plain)).toBe('Cache 87%')
    expect(renderTurnMetrics(undefined, 41.6, plain)).toBe('42 tok/s')
    expect(renderTurnMetrics(undefined, undefined, plain)).toBe('')
  })
})

describe('renderTasks', () => {
  it('names a single tool and times the oldest task, moving the clock since the snapshot', () => {
    expect(renderTasks([{ elapsedMs: 2_000_000, type: 'bash' }], 265_000, tagged)).toBe('<muted>1 bash (37m45s)')
    expect(
      renderTasks(
        [
          { elapsedMs: 1000, type: 'bash' },
          { elapsedMs: 70_000, type: 'fetch' },
        ],
        0,
        plain
      )
    ).toBe('2 tasks (1m10s)')
    expect(renderTasks([], 0, plain)).toBe('')
  })
})

describe('renderModel', () => {
  it('shows the model name and the capitalised thinking level like Pi', () => {
    expect(renderModel('Claude Opus 5.6', 'xhigh', tagged)).toBe('<muted>Claude Opus 5.6 <dim>∴ <primary>XHigh')
    expect(renderModel('GPT-6.2 Sol', 'medium', plain)).toBe('GPT-6.2 Sol ∴ Medium')
    expect(renderModel(undefined, 'off', plain)).toBe('No model ∴ Off')
  })
})
