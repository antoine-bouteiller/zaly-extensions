import { describe, expect, it } from 'bun:test'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { expandCommand, parseCommand } from '../../plugins/claude_code/commands.ts'
import { makeClaudeCodePlugin } from '../../plugins/claude_code/index.ts'
import { createFakeApi } from '../utils/fake_api.ts'
import { workspace } from '../utils/workspace.ts'

// Keep in sync with `actionRe` in zaly's composer: a typed `/name` outside this set is not run as a command.
const TYPED_ACTION = /^(?<slash>\/)(?<name>[a-zA-Z_:-]+)(?:\s+(?<args>.*))?$/

const write = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

const setup = async () => {
  const root = await workspace('claude-code-')
  const home = join(root, 'home')
  const project = join(root, 'project')
  await mkdir(project, { recursive: true })
  const fake = createFakeApi(project)
  makeClaudeCodePlugin(home)(fake.api)
  const ready = async () => {
    fake.actions.splice(0)
    await fake.emit('session:ready', { trigger: 'startup' })
    return fake.actions
  }
  const run = async (cmd: string, raw = '') => {
    const action = fake.actions.find((candidate) => candidate.cmd === cmd)
    // oxlint-disable-next-line id-length -- zaly's parsed action arguments name the raw text `$` and the words `_`
    await action?.fn({ args: { $: raw, _: raw.split(' ').filter(Boolean) } })
    return fake.sent.at(-1)
  }
  return { fake, home, project, ready, run }
}

describe('claude_code commands', () => {
  it('reads the declared description or falls back to the first line', () => {
    expect(parseCommand("---\ndescription: 'Review this diff'\n---\nDo it")).toEqual({ body: 'Do it', description: 'Review this diff' })
    expect(parseCommand('# Deploy safely\n\nRun checks.').description).toBe('Deploy safely')
  })

  it('substitutes arguments the way Claude Code does', () => {
    expect(expandCommand('Fix issue $1 in $2: $ARGUMENTS', '42 api', ['42', 'api'])).toBe('Fix issue 42 in api: 42 api')
    expect(expandCommand('Review the diff.\n', 'carefully', ['carefully'])).toBe('Review the diff.\n\nARGUMENTS: carefully')
    expect(expandCommand('Review the diff.', '', [])).toBe('Review the diff.')
  })

  it('loads project commands only in trusted projects, overriding user commands at the same path', async () => {
    const { fake, home, project, ready } = await setup()
    await write(join(home, '.claude/commands/deploy.md'), 'User deploy')
    await write(join(project, '.claude/commands/deploy.md'), '---\ndescription: Project deploy\n---\nProject deploy')
    await write(join(project, '.claude/commands/project-only.md'), 'Project only')

    fake.state.trusted = false
    const untrusted = await ready()
    expect(untrusted.map((action) => [action.cmd, action.desc])).toEqual([['deploy', 'User deploy']])

    fake.state.trusted = true
    const trusted = await ready()
    expect(trusted.map((action) => [action.cmd, action.desc])).toEqual([
      ['deploy', 'Project deploy'],
      ['project-only', 'Project only'],
    ])
  })

  it('sends the current file contents with arguments as a user message', async () => {
    const { home, ready, run } = await setup()
    const path = join(home, '.claude/commands/frontend/fix.md')
    await write(path, 'Old $ARGUMENTS')
    await ready()
    await write(path, 'Fix $1 then $ARGUMENTS')
    expect(await run('frontend:fix', 'header nav')).toEqual({
      content: 'Fix header then header nav',
      meta: { markdown: true, name: 'frontend:fix', source: 'command:frontend:fix' },
      role: 'user',
    })
  })

  it('gives colliding names distinct suffixes without taking a name another command owns', async () => {
    const { home, ready } = await setup()
    const commands = join(home, '.claude/commands')
    await Promise.all([
      write(join(commands, 'foo-bar.md'), 'Hyphen'),
      write(join(commands, 'foo-bar-2.md'), 'Reserved suffix'),
      write(join(commands, 'foo_bar.md'), 'Underscore'),
    ])
    const actions = await ready()
    expect(actions.map((action) => [action.cmd, action.desc])).toEqual([
      ['foo-bar', 'Hyphen'],
      ['foo-bar-two', 'Reserved suffix'],
      ['foo-bar-three', 'Underscore'],
    ])
  })

  it('names nested commands folder:command, spells out digits, and keeps every name typeable', async () => {
    const { home, ready } = await setup()
    const commands = join(home, '.claude/commands')
    await Promise.all([
      write(join(commands, 'frontend/fix.md'), 'Fix'),
      write(join(commands, 'db/v2/migrate-3.md'), 'Migrate'),
      write(join(commands, '123.md'), 'Digits'),
    ])
    const actions = await ready()
    const names = actions.map((action) => action.cmd)
    expect(names).toEqual(['one-two-three', 'db:v-two:migrate-three', 'frontend:fix'])
    for (const name of names) {
      expect(TYPED_ACTION.exec(`/${name} some args`)?.groups?.name).toBe(name)
    }
  })

  it('follows symlinks without looping on a cycle or failing on a broken link', async () => {
    const { home, ready } = await setup()
    const commands = join(home, '.claude/commands')
    await write(join(commands, 'safe.md'), 'Safe command')
    await symlink(join(commands, 'safe.md'), join(commands, 'alias.md'))
    await symlink(commands, join(commands, 'cycle'))
    await symlink(join(commands, 'missing.md'), join(commands, 'broken.md'))
    const actions = await ready()
    expect(actions.map((action) => action.cmd)).toEqual(['alias', 'safe'])
  })
})
