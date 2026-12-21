import { mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { loadStatusModel, runIo } from './flowctl'

async function fakeToolDir(tool: string, script: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `flow-${tool}-`))
  await writeFile(join(dir, tool), `#!${process.execPath}\n${script}`, { mode: 0o755 })
  return dir
}

test('joins child stdout split across UTF-8 chunk boundaries', async () => {
  const dir = await fakeToolDir(
    'gh',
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
  const dir = await fakeToolDir(
    'gh',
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

test('surfaces the orca JSON error message and code when the CLI exits non-zero', async () => {
  const dir = await fakeToolDir(
    'orca',
    `
process.stdout.write('{\\n  "ok": false,\\n  "error": {\\n    "code": "selector_not_found",\\n    "message": "未找到 worktree 对应的 workspace"\\n  }\\n}\\n')
process.exit(1)
`
  )
  const previousPath = process.env.PATH
  process.env.PATH = dir
  try {
    await assert.rejects(
      runIo(dir).orca('terminal', ['list', '--worktree', 'path:/nonexistent/xyz']),
      (error: unknown) => {
        const failure = error as Error & { code?: string }
        assert.equal(failure.message, '未找到 worktree 对应的 workspace')
        assert.equal(failure.code, 'selector_not_found')
        return true
      }
    )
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
