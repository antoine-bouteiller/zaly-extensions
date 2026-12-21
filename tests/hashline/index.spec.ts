import { describe, expect, it } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import hashlinePlugin from '../../plugins/hashline/index.ts'
import type { ReadParams } from '../../plugins/hashline/tools.ts'
import { asResult } from '../utils/casts.ts'
import { createFakeApi } from '../utils/fake_api.ts'
import { workspace } from '../utils/workspace.ts'

interface ReadResult {
  content: string | { type: string }[]
  meta: { full: boolean; offset: number; limit: number; totalLines?: number }
}

interface WriteResult {
  content: string
  meta: { sections: { op: string; path: string; hash: string }[] }
}

const textOf = (content: ReadResult['content']): string => (typeof content === 'string' ? content : '')

const setup = async () => {
  const directory = await workspace('hashline-')
  const fake = createFakeApi(directory)
  hashlinePlugin(fake.api)
  const read = async (params: ReadParams) => asResult<ReadResult>(await fake.call('read', params))
  const write = async (patch: string, signal?: AbortSignal) => asResult<WriteResult>(await fake.call('write', { patch }, { signal }))
  const header = async (path: string) => {
    const { content } = await read({ path })
    return textOf(content).split('\n', 1)[0] ?? ''
  }
  return { directory, fake, header, read, write }
}

const put = (header: string, line: number, replacement: string): string => `${header}\nPUT ${line}.=${line}:\n+${replacement}`

describe('hashline', () => {
  it('replaces the built-in read and write tools', async () => {
    const { fake } = await setup()
    expect(fake.toolNames()).toEqual(['read', 'write'])
  })

  it('returns requested line ranges with their anchors and only accepts edits to seen lines', async () => {
    const { directory, read, write } = await setup()
    const path = join(directory, 'range.txt')
    await writeFile(path, 'one\ntwo\nthree\nfour\nfive\n')

    const output = await read({ limit: 2, offset: 3, path: 'range.txt' })
    expect(output.content).toMatch(/^\[range\.txt#[A-F0-9]+\]\n3:three\n4:four$/)
    expect(output.meta).toMatchObject({ full: false, limit: 2, offset: 3, totalLines: 6 })

    const [header = ''] = textOf(output.content).split('\n', 1)
    await expect(write(put(header, 1, 'ONE'))).rejects.toThrow()
    await write(put(header, 4, 'FOUR'))
    expect(await readFile(path, 'utf8')).toBe('one\ntwo\nthree\nFOUR\nfive\n')
  })

  it('bounds large reads and still accepts edits to the visible lines', async () => {
    const { directory, read, write } = await setup()
    const path = join(directory, 'large.txt')
    const lines = Array.from({ length: 3000 }, (_value, index) => `line-${index + 1}-${'x'.repeat(40)}`)
    await writeFile(path, `${lines.join('\n')}\n`)

    const output = await read({ path: 'large.txt' })
    const text = textOf(output.content)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(50 * 1024)
    expect(text).toContain(`Continue with offset=${output.meta.limit + 1}`)

    const [header = ''] = text.split('\n', 1)
    await write(put(header, output.meta.limit, 'changed'))
    const contents = await readFile(path, 'utf8')
    const written = contents.split('\n')
    expect(written[output.meta.limit - 1]).toBe('changed')
    expect(written[2999]).toBe(lines[2999])
  })

  it('sends images as attachments', async () => {
    const { directory, read } = await setup()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    await writeFile(join(directory, 'pixel.png'), png)
    const output = await read({ path: 'pixel.png' })
    expect(output.content).toEqual([expect.objectContaining({ type: 'image' })])
  })

  it('applies a current patch and rejects a stale one without overwriting', async () => {
    const { directory, header, write } = await setup()
    const path = join(directory, 'sample.txt')
    await writeFile(path, 'first\nsecond\n')
    const current = await header('sample.txt')

    const result = await write(put(current, 2, 'changed'))
    expect(result.content).toContain('update sample.txt')
    expect(result.meta.sections).toEqual([{ hash: expect.stringMatching(/^[A-F0-9]+$/), op: 'update', path: 'sample.txt' }])
    await expect(write(put(current, 1, 'stale'))).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('first\nchanged\n')
  })

  it('checks every patched file before a multi-file patch writes any of them', async () => {
    const { directory, header, write } = await setup()
    await writeFile(join(directory, 'first.txt'), 'one\n')
    await writeFile(join(directory, 'second.txt'), 'two\n')
    const first = await header('first.txt')
    const second = await header('second.txt')
    await writeFile(join(directory, 'second.txt'), 'external\n')

    await expect(write(`${put(first, 1, 'ONE')}\n${put(second, 1, 'TWO')}`)).rejects.toThrow()
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('one\n')
    expect(await readFile(join(directory, 'second.txt'), 'utf8')).toBe('external\n')
  })

  it('lets only one of two concurrent patches from the same snapshot land', async () => {
    const { directory, header, write } = await setup()
    await writeFile(join(directory, 'a.txt'), 'a\n')
    await writeFile(join(directory, 'b.txt'), 'b\n')
    const headerA = await header('a.txt')
    const headerB = await header('b.txt')

    const outcomes = await Promise.allSettled([
      write(`${put(headerA, 1, 'A1')}\n${put(headerB, 1, 'B1')}`),
      write(`${put(headerB, 1, 'B2')}\n${put(headerA, 1, 'A2')}`),
    ])
    expect(outcomes.map((outcome) => outcome.status).toSorted()).toEqual(['fulfilled', 'rejected'])
  })

  it('asks zaly for read and write permission on every patched path', async () => {
    const { directory, fake, header } = await setup()
    await writeFile(join(directory, 'guarded.txt'), 'x\n')
    const current = await header('guarded.txt')
    const checks: string[] = []
    const permissions = {
      read: (path: string) => {
        checks.push(`read ${path}`)
        return Promise.resolve()
      },
      write: (path: string) => {
        checks.push(`write ${path}`)
        return Promise.reject(new Error('denied'))
      },
    }

    await expect(fake.call('write', { patch: put(current, 1, 'y') }, asResult({ permissions }))).rejects.toThrow('denied')
    expect(checks).toEqual([`write ${join(directory, 'guarded.txt')}`])
    expect(await readFile(join(directory, 'guarded.txt'), 'utf8')).toBe('x\n')
  })
})
