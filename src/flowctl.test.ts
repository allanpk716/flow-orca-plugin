import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  electronMacOSDirFrom,
  loadStatusModel,
  NO_NODE_MESSAGE,
  parseUpgradeResult,
  parseVersionOverview,
  resetNodeCommandCache,
  resolveNodeCommand,
  runFlowctlUpgrade,
  runFlowctlVersion,
  runIo,
  upgradeRunResult,
  UPGRADE_TIMEOUT_MESSAGE
} from './flowctl'

/** The copies each test leaves behind; the last one per graph is not replaced, so tests remove it. */
async function cleanupModuleCopies(directories: string[]): Promise<void> {
  for (const directory of new Set(directories)) {
    await rm(directory, { recursive: true, force: true })
  }
}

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

test('reloads flowctl with its whole directory when the entry file changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(join(dir, 'dep.mjs'), 'export async function statusModel() { return 1 }\n')
  await writeFile(flowctl, 'export { statusModel } from "./dep.mjs"\n')
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    assert.equal(await (first.statusModel as unknown as () => Promise<number>)(), 1)

    // The new entry imports a new dependency export. A stale ESM cache of dep.mjs cannot
    // provide it, so reloading only flowctl.mjs fails at link time.
    await writeFile(
      join(dir, 'dep.mjs'),
      'export async function statusModel() { return 2 }\nexport const marker = 2\n'
    )
    await writeFile(
      flowctl,
      'import { marker, statusModel } from "./dep.mjs"\nexport { statusModel }\n'
    )
    await utimes(flowctl, new Date(2_000), new Date(2_000))
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)

    assert.equal(second.path, first.path)
    assert.notEqual(second.statusModel, first.statusModel)
    assert.equal(await (second.statusModel as unknown as () => Promise<number>)(), 2)

    // An unchanged entry reuses the same copied module, so refresh rounds do not re-import it.
    const unchanged = await loadStatusModel(flowctl)
    copies.push(unchanged.directory)
    assert.equal(unchanged.statusModel, second.statusModel)
    assert.equal(unchanged.directory, second.directory)
  } finally {
    await cleanupModuleCopies(copies)
  }
})

test('reloads the copied graph when only a sibling module changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  const dep = join(dir, 'dep.mjs')
  await writeFile(dep, 'export async function statusModel() { return 1 }\n')
  await writeFile(flowctl, 'export { statusModel } from "./dep.mjs"\n')
  await utimes(dep, new Date(1_000), new Date(1_000))
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    assert.equal(await (first.statusModel as unknown as () => Promise<number>)(), 1)

    // The entry file keeps its mtime and size; only dep.mjs changes, like a release that
    // touches doctor.mjs while flowctl.mjs itself is byte-identical.
    await writeFile(dep, 'export async function statusModel() { return 3 }\n')
    await utimes(dep, new Date(2_000), new Date(2_000))
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)

    assert.notEqual(second.statusModel, first.statusModel)
    assert.equal(await (second.statusModel as unknown as () => Promise<number>)(), 3)
  } finally {
    await cleanupModuleCopies(copies)
  }
})

test('reloads the copied graph when only a nested file changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  const nested = join(dir, 'stages', 'ticket.md')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  await mkdir(dirname(nested), { recursive: true })
  await writeFile(nested, '# ticket\n')
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  await utimes(nested, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    await writeFile(nested, '# ticket\n\nchanged\n')
    await utimes(nested, new Date(2_000), new Date(2_000))
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)
    assert.notEqual(second.statusModel, first.statusModel)
  } finally {
    await cleanupModuleCopies(copies)
  }
})

test('answers a plugin-private state dir that follows the copied graph', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    // The copy must never write the shared state dir that terminal flowctl commands use.
    const sharedStateDir = join(homedir(), '.local', 'state', 'orca-workflow')
    assert.notEqual(first.stateDir, sharedStateDir)
    const info = await stat(first.stateDir).catch(() => null)
    assert.ok(info !== null && info.isDirectory())

    // An unchanged graph keeps the same copy and state dir.
    const unchanged = await loadStatusModel(flowctl)
    copies.push(unchanged.directory)
    assert.equal(unchanged.stateDir, first.stateDir)

    await writeFile(flowctl, 'export async function statusModel() { return 2 }\n')
    await utimes(flowctl, new Date(2_000), new Date(2_000))
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)
    assert.notEqual(second.stateDir, first.stateDir)
  } finally {
    await cleanupModuleCopies(copies)
  }
})

test('removes the previous copy when the graph changes while the old module keeps working', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  await utimes(flowctl, new Date(1_000), new Date(1_000))
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    await writeFile(flowctl, 'export async function statusModel() { return 2 }\n')
    await utimes(flowctl, new Date(2_000), new Date(2_000))
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)

    assert.notEqual(second.directory, first.directory)
    const previous = await stat(first.directory).catch(() => null)
    assert.equal(previous, null)

    // The old module stays in the ESM cache, so deleting its files cannot break it.
    assert.equal(await (first.statusModel as unknown as () => Promise<number>)(), 1)
    assert.equal(await (second.statusModel as unknown as () => Promise<number>)(), 2)
  } finally {
    await cleanupModuleCopies(copies)
  }
})

test('sweeps copies abandoned by previous worker processes when loading a fresh one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  // A dead worker's leftover: same tmpdir prefix, old mtime, unknown to this process.
  const stale = await mkdtemp(join(tmpdir(), 'flow-orca-plugin-flowctl-0000000000000000-'))
  await writeFile(join(stale, 'flowctl.mjs'), 'export async function statusModel() { return 0 }\n')
  await utimes(stale, new Date(1_000), new Date(1_000))
  // A copy young enough to belong to a worker that is starting or upgrading right now.
  const starting = await mkdtemp(join(tmpdir(), 'flow-orca-plugin-flowctl-0000000000000001-'))
  const copies = [starting]
  try {
    const loaded = await loadStatusModel(flowctl)
    copies.push(loaded.directory)

    const staleInfo = await stat(stale).catch(() => null)
    assert.equal(staleInfo, null)
    const startingInfo = await stat(starting).catch(() => null)
    assert.ok(startingInfo !== null && startingInfo.isDirectory())
    const loadedInfo = await stat(loaded.directory).catch(() => null)
    assert.ok(loadedInfo !== null && loadedInfo.isDirectory())
  } finally {
    await cleanupModuleCopies(copies)
    await rm(dir, { recursive: true, force: true })
  }
})

test('touches a reused copy so another worker keeps it while this one runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-flowctl-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, 'export async function statusModel() { return 1 }\n')
  const first = await loadStatusModel(flowctl)
  const copies = [first.directory]
  try {
    // A long-lived copy must not look like a dead worker's leftover when another process
    // loads a fresh copy and sweeps the tmpdir.
    const backdated = new Date(1_000)
    await utimes(first.directory, backdated, backdated)
    const second = await loadStatusModel(flowctl)
    copies.push(second.directory)

    assert.equal(second.directory, first.directory)
    const info = await stat(second.directory)
    assert.ok(info.mtimeMs > backdated.getTime())
  } finally {
    await cleanupModuleCopies(copies)
    await rm(dir, { recursive: true, force: true })
  }
})

const VERSION_OVERVIEW = `{
  "workflow": {
    "current": "v1.4.0",
    "latest": "v1.4.0",
    "newer": [],
    "devCheckout": false,
    "upgradeCommand": null,
    "note": null,
    "checkedAt": 1798087766954,
    "error": null
  },
  "plugin": {
    "installed": true,
    "location": "local",
    "current": "v0.4.0",
    "latest": "v0.6.0",
    "newer": ["v0.6.0"],
    "upgradeCommand": "/flow upgrade plugin",
    "note": null,
    "checkedAt": 1798087768359,
    "error": null
  }
}`

test('parses flowctl version JSON and keeps optional plugin fields', () => {
  const overview = parseVersionOverview(VERSION_OVERVIEW)
  assert.ok(overview !== null)
  assert.equal(overview.workflow.current, 'v1.4.0')
  assert.equal(overview.workflow.devCheckout, false)
  assert.equal(overview.plugin.location, 'local')
  assert.equal(overview.plugin.installed, true)
  assert.deepEqual(overview.plugin.newer, ['v0.6.0'])
})

test('rejects version output that is not the JSON contract', () => {
  assert.equal(parseVersionOverview('not json'), null)
  assert.equal(parseVersionOverview('{"workflow": {}}'), null)
})

test('runs flowctl version as a subprocess with the refresh flag', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-version-'))
  const flowctl = join(dir, 'flowctl.mjs')
  const requestedPath = join(dir, 'requested.json')
  await writeFile(
    flowctl,
    `import fs from 'node:fs'
import process from 'node:process'
const args = process.argv.slice(2)
fs.writeFileSync(process.env.FLOW_VERSION_ARGS_FILE ?? '', JSON.stringify(args))
process.stdout.write('${VERSION_OVERVIEW.replace(/\n/g, '\\n')}')
`
  )

  const previous = process.env.FLOW_VERSION_ARGS_FILE
  process.env.FLOW_VERSION_ARGS_FILE = requestedPath
  let result: Awaited<ReturnType<typeof runFlowctlVersion>>
  try {
    result = await runFlowctlVersion({ flowctlPath: flowctl, refresh: true })
  } finally {
    if (previous === undefined) delete process.env.FLOW_VERSION_ARGS_FILE
    else process.env.FLOW_VERSION_ARGS_FILE = previous
  }
  assert.deepEqual(JSON.parse(await readFile(requestedPath, 'utf8')), [
    'version',
    '--json',
    '--refresh'
  ])
  assert.equal(result.status, 'ok')
  assert.equal(result.status === 'ok' ? result.overview.plugin.latest : null, 'v0.6.0')
})

test('detects flowctl that predates the version command', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-version-old-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(
    flowctl,
    `import process from 'node:process'
process.stderr.write('not implemented: version\\nusage: flowctl <...>')
process.exit(2)
`
  )

  assert.deepEqual(await runFlowctlVersion({ flowctlPath: flowctl, refresh: false }), {
    status: 'unsupported'
  })
})

test('reports subprocess and JSON failures as version errors', async () => {
  const missing = await runFlowctlVersion({ flowctlPath: '/nonexistent/flowctl.mjs', refresh: false })
  assert.equal(missing.status, 'error')
  if (missing.status === 'error') {
    assert.match(missing.message, /无法读取/)
  }

  const dir = await mkdtemp(join(tmpdir(), 'flow-version-bad-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, `process.stdout.write('{"workflow": 1}')\n`)
  const malformed = await runFlowctlVersion({ flowctlPath: flowctl, refresh: false })
  assert.equal(malformed.status, 'error')
  if (malformed.status === 'error') {
    assert.equal(malformed.message, 'version --json 输出不是 JSON 对象')
  }
})

test('derives the macOS app bundle binary directory from a runtime path', () => {
  assert.equal(
    electronMacOSDirFrom('/Applications/Orca.app/Contents/Resources/runtime/bun-aot/orca-runtime'),
    '/Applications/Orca.app/Contents/MacOS'
  )
  assert.equal(electronMacOSDirFrom('/usr/local/bin/node'), null)
  assert.equal(electronMacOSDirFrom('/opt/Support/Contents/Resources/runtime/orca-runtime'), null)
})

test('resolves node from PATH when the worker runtime is bun', async () => {
  resetNodeCommandCache()
  const versions = process.versions as Record<string, string | undefined>
  const previous = versions.bun
  versions.bun = '1.1.0'
  try {
    const resolved = await resolveNodeCommand()
    // The test runner's own node is on PATH, so the PATH fallback must find it.
    assert.notEqual(resolved, null)
    assert.equal(resolved?.file, 'node')
    assert.equal(resolved?.electron, false)
    // A successful resolution is cached.
    assert.equal(await resolveNodeCommand(), resolved)
  } finally {
    if (previous === undefined) delete versions.bun
    else versions.bun = previous
    resetNodeCommandCache()
  }
})

test('surfaces the missing-node error for version and upgrade runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-nonode-'))
  const flowctl = join(dir, 'flowctl.mjs')
  await writeFile(flowctl, `process.stdout.write('{}')\n`)
  const none = async () => null

  const version = await runFlowctlVersion({ flowctlPath: flowctl, refresh: false }, none)
  assert.equal(version.status, 'error')
  if (version.status === 'error') {
    assert.equal(version.message, NO_NODE_MESSAGE)
  }

  const upgrade = await runFlowctlUpgrade({ flowctlPath: flowctl, target: 'workflow' }, none)
  assert.equal(upgrade.status, 'error')
  if (upgrade.status === 'error') {
    assert.equal(upgrade.message, NO_NODE_MESSAGE)
  }
})

test('parses upgrade result JSON and rejects malformed output', () => {
  const refused = parseUpgradeResult(
    JSON.stringify({
      target: 'workflow',
      status: 'refused',
      from: 'v1.4.0',
      to: 'v1.6.0',
      reason: '本机还有 Flow 在跑',
      approval: null,
      rollback: null
    })
  )
  assert.deepEqual(refused, {
    status: 'refused',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: '本机还有 Flow 在跑',
    rollback: null,
    approval: null
  })
  assert.equal(parseUpgradeResult('not json'), null)
  assert.equal(parseUpgradeResult('{"status": "weird"}'), null)
  assert.equal(
    parseUpgradeResult(JSON.stringify({ status: 'failed', approval: { access: 1 } })),
    null
  )
})

test('maps upgrade runs: JSON beats a non-zero exit and timeouts name the timeout', () => {
  const refused = upgradeRunResult(
    {
      stdout: JSON.stringify({ status: 'refused', from: 'v1.4.0', to: 'v1.6.0', reason: 'busy' }),
      stderr: '',
      code: 1,
      error: null
    },
    'fallback'
  )
  assert.deepEqual(refused, {
    status: 'ok',
    result: {
      status: 'refused',
      from: 'v1.4.0',
      to: 'v1.6.0',
      reason: 'busy',
      rollback: null,
      approval: null
    }
  })

  const timedOut = upgradeRunResult(
    { stdout: '', stderr: '', code: null, error: new Error('timed out after 600000 ms') },
    'fallback'
  )
  assert.deepEqual(timedOut, { status: 'error', message: UPGRADE_TIMEOUT_MESSAGE })

  const garbage = upgradeRunResult(
    { stdout: 'boom', stderr: 'details', code: 2, error: null },
    'fallback'
  )
  assert.deepEqual(garbage, { status: 'error', message: 'fallback' })
})

test('runs flowctl upgrade workflow as a subprocess and keeps exit-1 JSON results', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-upgrade-'))
  const flowctl = join(dir, 'flowctl.mjs')
  const requestedPath = join(dir, 'requested.json')
  const upgradeResult = JSON.stringify({
    target: 'workflow',
    status: 'refused',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: '本机还有 Flow 在跑：#118',
    approval: null,
    rollback: null
  })
  await writeFile(
    flowctl,
    `import fs from 'node:fs'
import process from 'node:process'
const args = process.argv.slice(2)
fs.writeFileSync(process.env.FLOW_UPGRADE_ARGS_FILE ?? '', JSON.stringify(args))
process.stdout.write('${upgradeResult.replace(/\n/g, '\\n')}')
process.exit(1)
`
  )

  const previous = process.env.FLOW_UPGRADE_ARGS_FILE
  process.env.FLOW_UPGRADE_ARGS_FILE = requestedPath
  let result: Awaited<ReturnType<typeof runFlowctlUpgrade>>
  try {
    result = await runFlowctlUpgrade({ flowctlPath: flowctl, target: 'workflow' })
  } finally {
    if (previous === undefined) delete process.env.FLOW_UPGRADE_ARGS_FILE
    else process.env.FLOW_UPGRADE_ARGS_FILE = previous
  }
  assert.deepEqual(JSON.parse(await readFile(requestedPath, 'utf8')), [
    'upgrade',
    'workflow',
    '--json'
  ])
  assert.equal(result.status, 'ok')
  if (result.status === 'ok') {
    assert.equal(result.result.status, 'refused')
    assert.equal(result.result.reason, '本机还有 Flow 在跑：#118')
  }

  process.env.FLOW_UPGRADE_ARGS_FILE = requestedPath
  try {
    result = await runFlowctlUpgrade({ flowctlPath: flowctl, target: 'workflow', force: true })
  } finally {
    if (previous === undefined) delete process.env.FLOW_UPGRADE_ARGS_FILE
    else process.env.FLOW_UPGRADE_ARGS_FILE = previous
  }
  assert.equal(result.status, 'ok')
  assert.deepEqual(JSON.parse(await readFile(requestedPath, 'utf8')), [
    'upgrade',
    'workflow',
    '--force',
    '--json'
  ])

  // The plugin upgrade runs the plugin command without a version and without --approve.
  let pluginRun: Awaited<ReturnType<typeof runFlowctlUpgrade>>
  process.env.FLOW_UPGRADE_ARGS_FILE = requestedPath
  try {
    pluginRun = await runFlowctlUpgrade({ flowctlPath: flowctl, target: 'plugin', force: true })
  } finally {
    if (previous === undefined) delete process.env.FLOW_UPGRADE_ARGS_FILE
    else process.env.FLOW_UPGRADE_ARGS_FILE = previous
  }
  assert.equal(pluginRun.status, 'ok')
  assert.deepEqual(JSON.parse(await readFile(requestedPath, 'utf8')), [
    'upgrade',
    'plugin',
    '--json'
  ])

  const missing = await runFlowctlUpgrade({
    flowctlPath: '/nonexistent/flowctl.mjs',
    target: 'workflow'
  })
  assert.equal(missing.status, 'error')
  if (missing.status === 'error') {
    assert.match(missing.message, /无法读取/)
  }

  const badOutput = join(dir, 'bad-flowctl.mjs')
  await writeFile(badOutput, "process.stdout.write('refused but not JSON')\nprocess.exit(1)\n")
  const malformed = await runFlowctlUpgrade({ flowctlPath: badOutput, target: 'plugin' })
  assert.equal(malformed.status, 'error')
  if (malformed.status === 'error') {
    assert.match(malformed.message, /refused but not JSON/)
  }
})
