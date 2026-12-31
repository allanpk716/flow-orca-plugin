import { assert, test } from 'orca/testing'
import type { ProjectRecord, WorkspaceRecord } from './aggregate'
import {
  mapWslWorkspaces,
  parseWslEnvironments,
  conciseError,
  parseWslStatusOutput,
  wslStatusScript,
  wslUpgradeScript,
  wslVersionScript
} from './wsl'

test('parses WSL environments and skips names that do not match their id', () => {
  const discovery = parseWslEnvironments({
    hosts: [
      { kind: 'local', id: 'local', name: 'this machine' },
      {
        kind: 'environment',
        id: 'wsl:Ubuntu-24.04',
        name: 'Ubuntu-24.04 (WSL)',
        selector: '--environment "Ubuntu-24.04 (WSL)"'
      },
      {
        kind: 'environment',
        id: 'wsl:not-ubuntu',
        name: 'Ubuntu-24.04 (WSL)',
        selector: '--environment "Ubuntu-24.04 (WSL)"'
      },
      { kind: 'environment', id: 'ssh:other', name: 'other' }
    ]
  })

  assert.deepEqual(discovery.environments, [
    {
      hostId: 'wsl:Ubuntu-24.04',
      hostLabel: 'Ubuntu-24.04 (WSL)',
      distro: 'Ubuntu-24.04',
      selector: '--environment "Ubuntu-24.04 (WSL)"'
    }
  ])
  assert.equal(discovery.diagnostics.length, 1)
  assert.match(discovery.diagnostics[0] ?? '', /id 不匹配/)
})

test('builds a safely quoted WSL flowctl script and expands tilde paths', () => {
  const script = wslStatusScript("~/'quoted path'/flow'ctl.mjs")

  assert.match(script, /\[ -s "\$HOME\/\.nvm\/nvm\.sh" \]/)
  assert.match(script, /export PATH="\$HOME\/\.orca\/cli\/bin:\$HOME\/\.local\/bin:\$HOME\/\.npm-global\/bin:\$PATH"/)
  assert.match(script, /flowctl="\$HOME"\/''\\''quoted path'\\''\/flow'\\''ctl\.mjs'/)
  assert.match(wslStatusScript('/opt/flow/flowctl.mjs'), /flowctl='\/opt\/flow\/flowctl\.mjs'/)
  assert.match(script, /exec node "\$flowctl" status --json/)
})

test('builds the WSL version script with and without refresh', () => {
  assert.match(wslVersionScript('~/.claude/skills/flow/flowctl.mjs', false), /exec node "\$flowctl" version --json$/)
  assert.match(wslVersionScript('~/.claude/skills/flow/flowctl.mjs', true), /exec node "\$flowctl" version --json --refresh$/)
  assert.equal(wslVersionScript('~/.claude/skills/flow/flowctl.mjs', false).includes('--refresh'), false)
})

test('builds the WSL upgrade script with and without a force flag', () => {
  const script = wslUpgradeScript('~/.claude/skills/flow/flowctl.mjs')
  assert.match(script, /exec node "\$flowctl" upgrade workflow --json$/)
  assert.equal(script.includes('--force'), false)
  assert.equal(script.includes('--refresh'), false)
  assert.match(
    wslUpgradeScript('~/.claude/skills/flow/flowctl.mjs', true),
    /exec node "\$flowctl" upgrade workflow --force --json$/
  )
})

test('parses status JSON and separates the flowctl version', () => {
  const model = {
    actions: [],
    running: [],
    unclaimed: { items: [], more: 0, mergeFirst: [], error: null },
    waiting: { items: [], more: 0, error: null },
    completed: []
  }
  const result = parseWslStatusOutput(
    JSON.stringify({ ...model, flowctlVersion: 'orca-workflow v1.3.0 (abc1234)' })
  )

  assert.deepEqual(result.model, model)
  assert.equal(result.flowctlVersion, 'orca-workflow v1.3.0 (abc1234)')
  assert.equal('flowctlVersion' in result.model, false)

  // A login profile may print before flowctl's indented JSON; that prefix is skipped.
  const noisy = parseWslStatusOutput(
    `Welcome to Ubuntu\n${JSON.stringify({ ...model, flowctlVersion: 'v' }, null, 2)}\n`
  )
  assert.deepEqual(noisy.model, model)
})

test('maps WSL worktree paths to qualified project ids and short branches', () => {
  const project: ProjectRecord = {
    projectId: 'wsl:ubuntu-24.04|repo-1',
    name: 'repo-1',
    path: '/home/demo/repo-1',
    kind: 'git',
    hostId: 'wsl:ubuntu-24.04',
    hostLabel: 'Ubuntu-24.04 (WSL)',
    distro: 'Ubuntu-24.04',
    hidden: false
  }
  const workspaces: WorkspaceRecord[] = [
    {
      id: 'ws-local',
      kind: 'folder',
      projectId: 'local-project',
      path: '/home/demo/repo-1',
      branch: null,
      hostId: 'local'
    },
    {
      id: 'ws-main',
      kind: 'worktree',
      projectId: 'repo-1',
      path: '/home/demo/repo-1',
      branch: 'master',
      hostId: 'wsl:ubuntu-24.04'
    },
    {
      id: 'ws-flow-11',
      kind: 'worktree',
      projectId: 'repo-1',
      path: '/home/demo/workspaces/repo-1/flow-11',
      branch: 'flow-11',
      hostId: 'wsl:ubuntu-24.04'
    }
  ]

  const mapped = mapWslWorkspaces(workspaces, project, [
    { repoId: 'repo-1', path: '/home/demo/repo-1', branch: 'refs/heads/master' },
    {
      repoId: 'repo-1',
      path: '/home/demo/workspaces/repo-1/flow-11',
      branch: 'refs/heads/flow-11'
    }
  ])

  assert.equal(mapped[0]?.projectId, 'local-project')
  assert.equal(mapped[1]?.projectId, project.projectId)
  assert.equal(mapped[1]?.branch, 'master')
  assert.equal(mapped[2]?.projectId, project.projectId)
  assert.equal(mapped[2]?.branch, 'flow-11')
})

test('shortens stack traces to the Error line', () => {
  const stack = [
    'node:internal/modules/cjs/loader:1587',
    '  throw err;',
    '  ^',
    "Error: Cannot find module 'C:\\orca\\host'",
    '    at Module._resolveFilename (node:internal/modules/cjs/loader:1584:15)'
  ].join('\n')
  assert.equal(conciseError(stack), "Error: Cannot find module 'C:\\orca\\host'")
  assert.equal(conciseError('GitHub cooldown until=1798000000'), 'GitHub cooldown until=1798000000')
})
