import { mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { loadStatusModel, runIo } from './flowctl'

async function fakeGhDir(script: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'flow-gh-'))
  await writeFile(join(dir, 'gh'), `#!${process.execPath}\n${script}`, { mode: 0o755 })
  return dir
}

test('joins child stdout split across UTF-8 chunk boundaries', async () => {
  const dir = await fakeGhDir(
    `
process.stdout.write(Buffer.from([0xe4, 0xb8]))
setTimeout(() => process.stdout.write(Buffer.from([0xad])), 20)
`
  )
  const previousPath = process.env.PATH
  process.env.PATH = dir
  try {
    const output = await runIo(dir).gh([])
    assert.equal(output, '中')
  } finally {
    process.env.PATH = previousPath
  }
})

test('joins child stderr split across UTF-8 chunk boundaries', async () => {
  const dir = await fakeGhDir(
    `
process.stderr.write(Buffer.from([0xe6, 0x96]))
setTimeout(() => {
  process.stderr.write(Buffer.from([0x87]))
  process.exit(1)
}, 20)
`
  )
  const previousPath = process.env.PATH
  process.env.PATH = dir
  try {
    await assert.rejects(runIo(dir).gh([]), /文/)
  } finally {
    process.env.PATH = previousPath
  }
})

test('reloads flowctl when the file changes on disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)

  await writeFile(flowctl, 'export async function statusModel() { return 2 }\n')
  await utimes(flowctl, new Date(2_000), new Date(2_000))
  const second = await loadStatusModel(flowctl)

  assert.equal(second.path, first.path)
  assert.notEqual(second.statusModel, first.statusModel)
})
