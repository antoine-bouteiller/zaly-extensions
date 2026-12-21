import { describe, expect, it } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { ToolCallPart, ToolResult } from '@zaly/ai'

import { parseRuleFrontmatter } from '../../plugins/rules/frontmatter.ts'
import { makeRulesPlugin, toolPaths } from '../../plugins/rules/index.ts'
import { createFakeApi } from '../utils/fake_api.ts'
import { workspace } from '../utils/workspace.ts'

interface ToolResultEvent {
  call: ToolCallPart
  result: ToolResult
}

const write = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

interface WriteMeta {
  sections: { path: string; sourcePath?: string }[]
}

const toolResult = (name: string, params: unknown, meta?: WriteMeta): ToolResultEvent => ({
  call: { id: 'call', name, params, type: 'tool-call' },
  result: { content: 'file body', meta },
})

const setup = async () => {
  const root = await workspace('rules-')
  const home = join(root, 'home')
  const project = join(root, 'project')
  await mkdir(project, { recursive: true })
  const fake = createFakeApi(project)
  makeRulesPlugin(home)(fake.api)
  const read = async (path: string): Promise<string | undefined> => {
    const event = toolResult('read', { path })
    await fake.emit('agent:tool-result', event)
    const { content } = event.result
    return content === 'file body' || typeof content !== 'string' ? undefined : content
  }
  return { fake, home, project, prompt: () => fake.renderPrompt('rules'), read, root }
}

describe('rule frontmatter', () => {
  it('parses Claude paths, generic globs, comments, CRLF, and alwaysApply', () => {
    expect(
      parseRuleFrontmatter('\uFEFF---\r\npaths: ["src/a,b.ts", src/**] # comment\r\nglobs:\r\n  - "test/**"\r\nalwaysApply: true\r\n---\r\nRule')
    ).toEqual({
      alwaysApply: true,
      body: 'Rule',
      paths: ['src/a,b.ts', 'src/**', 'test/**'],
    })
  })

  it('keeps plain rules and diagnoses malformed frontmatter', () => {
    expect(parseRuleFrontmatter('Always test changes.')).toEqual({ alwaysApply: false, body: 'Always test changes.', paths: [] })
    expect(parseRuleFrontmatter('---\npaths: [src/**\n---\nRule').diagnostic).toContain('Malformed frontmatter')
    expect(parseRuleFrontmatter('---\npaths: src/**').diagnostic).toContain('Missing closing frontmatter')
  })
})

describe('rule loading', () => {
  it('puts global rules before project rules and loads project rules only when trusted', async () => {
    const { fake, home, project, prompt } = await setup()
    await write(join(home, '.claude/rules/global.md'), 'Global Claude')
    await write(join(home, '.agents/rules/nested/global.mdc'), 'Global agents')
    await write(join(project, '.claude/rules/project.md'), 'Project Claude')
    await write(join(project, '.agents/rules/project.md'), 'Project agents')

    fake.state.trusted = false
    const untrusted = await prompt()
    expect(untrusted).toContain('Global Claude')
    expect(untrusted).toContain('Global agents')
    expect(untrusted).not.toContain('Project')

    fake.state.trusted = true
    const trusted = await prompt()
    expect(trusted).toContain('Instructions from: ~/.agents/rules/nested/global.mdc')
    expect(trusted).toContain('Instructions from: .claude/rules/project.md')
    expect(trusted.indexOf('Global Claude')).toBeLessThan(trusted.indexOf('Project Claude'))
  })

  it('skips malformed, escaping, and duplicate symlinked rules without following cycles', async () => {
    const { project, prompt, root } = await setup()
    const rules = join(project, '.agents/rules')
    await write(join(rules, 'safe.md'), 'Safe rule')
    await write(join(rules, 'malformed.md'), '---\npaths: [src/**\n---\nUnsafe')
    await write(join(root, 'outside.md'), 'Escaped rule')
    await write(join(root, 'outside-rules/escape.md'), 'Directory escaped rule')
    await symlink(join(rules, 'safe.md'), join(rules, 'alias.md'))
    await symlink(rules, join(rules, 'cycle'))
    await symlink(join(root, 'outside.md'), join(rules, 'escape.md'))
    await symlink(join(root, 'outside-rules'), join(rules, 'escape-directory'))

    const text = await prompt()
    expect(text.match(/Safe rule/g)).toHaveLength(1)
    expect(text).not.toContain('Unsafe')
    expect(text).not.toContain('scaped rule')
  })

  it('truncates oversized rules with a pointer to the source', async () => {
    const { project, prompt } = await setup()
    await write(join(project, '.agents/rules/large.md'), 'x'.repeat(13_000))
    const text = await prompt()
    expect(text).toContain('[Rule truncated. Read full rule: .agents/rules/large.md]')
    expect(text.length).toBeLessThan(13_000)
  })
})

describe('path-scoped injection', () => {
  it('injects a matching rule once per target and content, and again after a session change', async () => {
    const { fake, project, prompt, read } = await setup()
    const rule = join(project, '.agents/rules/typescript.md')
    await write(rule, "---\npaths: [src/**/*.ts, '!src/generated/**']\n---\nUse strict TypeScript.")

    const text = await prompt()
    expect(text).toContain('- .agents/rules/typescript.md — applies to: src/**/*.ts, !src/generated/**')
    expect(text).not.toContain('Use strict TypeScript.')

    const matched = await read('src/lib/main.ts')
    expect(matched).toContain('file body\n\nAdditional rules matched for src/lib/main.ts:')
    expect(matched).toContain('Use strict TypeScript.')
    expect(await read('src/lib/main.ts')).toBeUndefined()
    expect(await read('src/generated/types.ts')).toBeUndefined()
    expect(await read('README.md')).toBeUndefined()

    await fake.emit('session:compact', {})
    expect(await read('src/lib/main.ts')).toContain('Use strict TypeScript.')

    await write(rule, '---\npaths: src/**/*.ts\n---\nUse even stricter TypeScript.')
    expect(await read('src/lib/main.ts')).toContain('Use even stricter TypeScript.')
  })

  it('injects a rule only once for concurrent matching results', async () => {
    const { project, read } = await setup()
    await write(join(project, '.agents/rules/concurrent.md'), '---\npaths: src/**\n---\nConcurrent rule.')
    const results = await Promise.all([read('src/main.ts'), read('src/main.ts')])
    expect(results.filter((result) => result !== undefined)).toHaveLength(1)
  })

  it('injects rules left out by the size budget on the next match', async () => {
    const { project, read } = await setup()
    await Promise.all(
      [1, 2, 3, 4, 5].map((number) =>
        write(join(project, `.agents/rules/${number}.md`), `---\npaths: src/**\n---\nRule ${number}: ${'x'.repeat(11_900)}`)
      )
    )
    expect(await read('src/main.ts')).not.toContain('Rule 5:')
    expect(await read('src/main.ts')).toContain('Rule 5:')
  })

  it('applies global scoped rules but not project ones in an untrusted project', async () => {
    const { fake, home, project, read } = await setup()
    await write(join(home, '.claude/rules/global.md'), '---\npaths: src/**\n---\nGlobal scope')
    await write(join(project, '.claude/rules/local.md'), '---\npaths: src/**\n---\nLocal scope')
    fake.state.trusted = false
    const text = await read('src/main.ts')
    expect(text).toContain('Global scope')
    expect(text).not.toContain('Local scope')
  })

  it('extracts paths from file tools and hashline patches, and ignores failures', () => {
    expect(toolPaths(toolResult('read', { path: 'src/main.ts' }), '/project')).toEqual(['/project/src/main.ts'])
    expect(toolPaths(toolResult('edit', { path: '/outside/main.ts' }), '/project')).toEqual(['/outside/main.ts'])
    expect(
      toolPaths(
        toolResult(
          'write',
          { patch: '[src/one.ts#ABCD]\nPUT 1.=1:\n+one\n[src/two.ts#EFGH]\nPUT 1.=1:\n+two' },
          { sections: [{ path: 'src/moved.ts', sourcePath: 'src/one.ts' }] }
        ),
        '/project'
      )
    ).toEqual(['/project/src/one.ts', '/project/src/two.ts', '/project/src/moved.ts'])
    expect(toolPaths({ ...toolResult('read', { path: 'a.ts' }), result: { content: 'x', isError: true } }, '/project')).toEqual([])
    expect(toolPaths(toolResult('bash', { path: 'a.ts' }), '/project')).toEqual([])
  })
})
