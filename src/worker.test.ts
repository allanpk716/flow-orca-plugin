import {
  afterEach,
  assert,
  hostError,
  mockHost,
  mountWorker,
  test,
  type MockHost,
  type TestWorker
} from 'orca/testing'
import { readFile } from 'node:fs/promises'
import type { LoadedFlowctl } from './flowctl'
import type {
  FlowPanelSnapshot,
  ProjectSection,
  StatusModel,
  StatusModelFn,
  StatusModelOptions,
  StatusIo
} from './protocol'
import { PLUGIN_VERSION } from './version'
import { wslProjectRecords, type WslEnvironment, type WslRepository, type WslWorktree } from './wsl'

interface PostedEvent {
  event: string
  payload?: { snapshot?: FlowPanelSnapshot }
}

function postedSnapshots(worker: TestWorker): FlowPanelSnapshot[] {
  return (worker.posts as readonly PostedEvent[])
    .filter((post) => post.event === 'flow.changed')
    .map((post) => post.payload?.snapshot)
    .filter((snapshot): snapshot is FlowPanelSnapshot => snapshot !== undefined)
}
import * as main from './worker'

const FLOWCTL_PATH = '/fake/flowctl.mjs'
const DEFAULT_FLOWCTL_PATH = '~/.claude/skills/flow/flowctl.mjs'

interface ProjectRow {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden?: boolean
}

interface WorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  projectId: string | null
  hostId: string | null
  path: string
  branch: string | null
}

function statusModelFixture(overrides?: Partial<StatusModel>): StatusModel {
  return {
    actions: [],
    running: [],
    unclaimed: { items: [], more: 0, mergeFirst: [], error: null },
    waiting: { items: [], more: 0, error: null },
    completed: [],
    cooldown: null,
    cache: null,
    throttle: null,
    ...overrides
  }
}

function activeModel(): StatusModel {
  return statusModelFixture({
    running: [
      {
        flowId: 7,
        title: '修复问候语输出',
        kind: 'fix',
        stage: 'implement',
        stageStartedAt: 500_000,
        tickets: { completed: 4, total: 14 },
        coordinator: 'online',
        hasAction: false
      },
      {
        flowId: 8,
        title: '增加导出按钮',
        kind: 'feature',
        stage: 'design',
        stageStartedAt: null,
        tickets: { completed: 0, total: 0 },
        coordinator: 'design',
        hasAction: true
      }
    ],
    actions: [
      {
        flowId: 8,
        tier: 1,
        status: 'pending_gate',
        text: '#8 增加导出按钮 → 到 Coordinator 标签页回答',
        label: '#8 增加导出按钮',
        action: '到 Coordinator 标签页回答',
        command: '/flow switch term_8',
        link: null,
        index: 1,
        progress: 'stage:design 票 0/0',
        active: true,
        hint: null
      }
    ]
  })
}

function wslActiveModel(): StatusModel {
  return statusModelFixture({
    running: [
      {
        flowId: 11,
        title: '修正 WSL 示例仓库构建',
        kind: 'fix',
        stage: 'review',
        stageStartedAt: 500_000,
        tickets: { completed: 2, total: 3 },
        coordinator: 'online',
        hasAction: false
      }
    ]
  })
}

function emptyModel(): StatusModel {
  return statusModelFixture()
}

function modelWithActionTier(tier: number): StatusModel {
  const base = activeModel()
  const action = base.actions[0] as StatusModel['actions'][number]
  return statusModelFixture({
    running: base.running,
    actions: [{ ...action, tier }]
  })
}

function runningOnlyModel(): StatusModel {
  const base = activeModel()
  return statusModelFixture({ running: base.running, actions: [] })
}

function storedSnapshot(): FlowPanelSnapshot {
  const section: ProjectSection = {
    projectId: 'p-alpha',
    name: 'alpha-repo',
    path: '/repos/alpha-repo',
    hostLabel: null,
    distro: null,
    mainWorkspaceId: 'ws-alpha-old',
    flowWorkspaces: {},
    activeCount: 1,
    error: null,
    model: statusModelFixture({
      running: [
        {
          flowId: 3,
          title: '旧 Flow',
          kind: 'fix',
          stage: 'review',
          stageStartedAt: null,
          tickets: { completed: 0, total: 0 },
          coordinator: 'online',
          hasAction: false
        }
      ]
    }),
    dataGeneratedAt: null
  }
  return {
    refreshedAt: 1_000,
    refreshing: false,
    error: null,
    flowctlPath: '/old/flowctl.mjs',
    totals: { projects: 1, actions: 0, running: 1 },
    github: { cooldownUntil: null, throttle: null },
    versions: { plugin: PLUGIN_VERSION, workflow: null },
    wslWorkflows: [],
    hostErrors: [],
    projects: [section]
  }
}

const PROJECTS: ProjectRow[] = [
  { id: 'p-beta', name: 'beta-repo', kind: 'git', hostId: 'local', path: '/repos/beta-repo' },
  { id: 'p-alpha', name: 'alpha-repo', kind: 'git', hostId: 'local', path: '/repos/alpha-repo' },
  { id: 'p-remote', name: 'remote-repo', kind: 'git', hostId: 'ssh:server', path: '/remote/remote-repo' },
  { id: 'p-folder', name: 'folder-proj', kind: 'folder', hostId: 'local', path: '/repos/folder-proj' },
  { id: 'p-hidden', name: 'hidden-repo', kind: 'git', hostId: 'local', path: '/repos/hidden-repo', hidden: true }
]

const WORKSPACES: WorkspaceRow[] = [
  {
    id: 'ws-alpha-main',
    kind: 'folder',
    name: 'alpha-repo',
    projectId: 'p-alpha',
    hostId: 'local',
    path: '/repos/alpha-repo',
    branch: null
  },
  {
    id: 'ws-alpha-flow-7',
    kind: 'worktree',
    name: 'flow-7',
    projectId: 'p-alpha',
    hostId: 'local',
    path: '/repos/worktrees/alpha-repo/flow-7',
    branch: 'flow-7'
  },
  {
    id: 'ws-alpha-flow-9',
    kind: 'worktree',
    name: 'flow-9',
    projectId: 'p-alpha',
    hostId: 'local',
    path: '/repos/worktrees/alpha-repo/flow-9',
    branch: 'flow-9'
  },
  {
    id: 'ws-beta-main',
    kind: 'folder',
    name: 'beta-repo',
    projectId: 'p-beta',
    hostId: 'local',
    path: '/repos/beta-repo',
    branch: null
  },
  {
    id: 'ws-elsewhere',
    kind: 'worktree',
    name: 'elsewhere-flow-7',
    projectId: 'p-other',
    hostId: 'local',
    path: '/repos/worktrees/other/flow-7',
    branch: 'flow-7'
  },
  {
    id: 'ws-wsl29-main',
    kind: 'worktree',
    name: 'flow-toy-wsl29',
    projectId: 'repo-wsl29',
    hostId: 'wsl:ubuntu-24.04',
    path: '/home/allan716/flow-toy-wsl29',
    branch: 'master'
  },
  {
    id: 'ws-wsl29-flow-11',
    kind: 'worktree',
    name: 'flow-11',
    projectId: 'repo-wsl29',
    hostId: 'wsl:ubuntu-24.04',
    path: '/home/allan716/orca/workspaces/flow-toy-wsl29/flow-11',
    branch: 'flow-11'
  }
]

const WSL_ENVIRONMENTS: WslEnvironment[] = [
  {
    hostId: 'wsl:ubuntu-24.04',
    hostLabel: 'Ubuntu-24.04 (WSL)',
    distro: 'Ubuntu-24.04',
    selector: '--environment "Ubuntu-24.04 (WSL)"'
  }
]

const WSL_REPOSITORIES: WslRepository[] = [
  {
    id: 'repo-wsl29',
    path: '/home/allan716/flow-toy-wsl29',
    displayName: 'flow-toy-wsl29'
  }
]

const WSL_WORKTREES: WslWorktree[] = [
  {
    repoId: 'repo-wsl29',
    path: '/home/allan716/flow-toy-wsl29',
    branch: 'refs/heads/master'
  },
  {
    repoId: 'repo-wsl29',
    path: '/home/allan716/orca/workspaces/flow-toy-wsl29/flow-11',
    branch: 'refs/heads/flow-11'
  }
]

interface FakeTimer {
  handle: unknown
  callback: () => void
  ms: number
}

interface WorkerHarness {
  worker: TestWorker
  host: MockHost
  statusModelCalls: StatusModelOptions[]
  ioPaths: string[]
  currentTime: { value: number }
  timers: FakeTimer[]
  modelsByPath: Map<string, () => StatusModel | Promise<StatusModel>>
  maxStatusModelConcurrency: { value: number }
  wslEnvironmentCalls: string[]
  wslStatusRequests: { distro: string; projectPath: string; flowctlPath: string }[]
}

interface HarnessOptions {
  storage?: Record<string, unknown>
  loadStatusModel?: () => Promise<LoadedFlowctl>
  /** When set, the default fake loader throws this error instead of returning flowctl. */
  loadStatusModelError?: () => Error | null
  /** What flowctl's optional `versionLabel` export answers; the default fake omits it. */
  versionLabel?: unknown
  copyText?: (text: string) => Promise<void>
  projects?: ProjectRow[]
  projectListResult?: () => { projects: ProjectRow[]; truncated: boolean }
  modelsByPath?: Map<string, () => StatusModel | Promise<StatusModel>>
  /** False for tests that need to observe activation before the first refresh settles. */
  waitForInitialRefresh?: boolean
  /** Enables the Windows-only WSL source in dependency-injected tests. */
  wslEnabled?: boolean
  wslEnvironments?: WslEnvironment[]
  wslRepositoriesByHostId?: Map<string, WslRepository[]>
  wslWorktreesByHostId?: Map<string, WslWorktree[]>
  wslModelsByPath?: Map<string, () => StatusModel | Promise<StatusModel>>
  wslStatusErrorsByPath?: Map<string, () => Error>
}

interface DeferredModel {
  promise: Promise<StatusModel>
  resolve: (model: StatusModel) => void
}

function deferredModel(): DeferredModel {
  let resolve!: (model: StatusModel) => void
  const promise = new Promise<StatusModel>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

async function mountFlowWorker(options: HarnessOptions = {}): Promise<WorkerHarness> {
  const statusModelCalls: StatusModelOptions[] = []
  const ioPaths: string[] = []
  const projectByGh = new Map<StatusIo['gh'], string>()
  const modelsByPath =
    options.modelsByPath ??
    new Map<string, () => StatusModel | Promise<StatusModel>>([
      ['/repos/alpha-repo', activeModel],
      ['/repos/beta-repo', emptyModel]
    ])
  const maxStatusModelConcurrency = { value: 0 }
  let statusModelInFlight = 0
  const wslEnvironmentCalls: string[] = []
  const wslStatusRequests: {
    distro: string
    projectPath: string
    flowctlPath: string
  }[] = []
  const wslEnvironments = options.wslEnvironments ?? WSL_ENVIRONMENTS
  const wslRepositoriesByHostId =
    options.wslRepositoriesByHostId ?? new Map([[WSL_ENVIRONMENTS[0]?.hostId ?? '', WSL_REPOSITORIES]])
  const wslWorktreesByHostId =
    options.wslWorktreesByHostId ?? new Map([[WSL_ENVIRONMENTS[0]?.hostId ?? '', WSL_WORKTREES]])
  const wslModelsByPath =
    options.wslModelsByPath ?? new Map([['/home/allan716/flow-toy-wsl29', wslActiveModel]])
  const runIo = (projectPath: string): StatusIo => {
    const gh = (async () => '') as StatusIo['gh']
    projectByGh.set(gh, projectPath)
    ioPaths.push(projectPath)
    return {
      gh,
      git: gh,
      orca: (async () => undefined) as StatusIo['orca']
    }
  }
  const loadStatusModel =
    options.loadStatusModel ??
    (async (): Promise<LoadedFlowctl> => {
      const failure = options.loadStatusModelError?.()
      if (failure !== null && failure !== undefined) throw failure
      return {
        path: FLOWCTL_PATH,
        statusModel: async (io: StatusModelOptions) => {
          statusModelCalls.push(io)
          statusModelInFlight++
          maxStatusModelConcurrency.value = Math.max(maxStatusModelConcurrency.value, statusModelInFlight)
          try {
            const projectPath = projectByGh.get(io.gh)
            const factory = modelsByPath.get(projectPath ?? '')
            if (factory === undefined) {
              throw new Error(`unexpected project path ${String(projectPath)}`)
            }
            return await factory()
          } finally {
            statusModelInFlight--
          }
        },
        versionLabel: options.versionLabel
        }
    })
  const timers: FakeTimer[] = []
  const currentTime = { value: 2_000 }
  main.setFlowWorkerDepsForTests({
    loadStatusModel,
    runIo,
    copyText: options.copyText ?? (async () => undefined),
    now: () => currentTime.value,
    setTimer: (callback: () => void, ms: number) => {
      const entry: FakeTimer = {
        handle: { id: timers.length + 1 },
        callback: () => {
          const index = timers.indexOf(entry)
          if (index !== -1) timers.splice(index, 1)
          callback()
        },
        ms
      }
      timers.push(entry)
      return entry.handle
    },
    clearTimer: (handle: unknown) => {
      const index = timers.findIndex((entry) => entry.handle === handle)
      if (index !== -1) timers.splice(index, 1)
    },
    wslEnabled: options.wslEnabled === true,
    listWslEnvironments: async () => ({ environments: wslEnvironments, diagnostics: [] }),
    listWslRepositories: async (environment) => {
      wslEnvironmentCalls.push(`repo:${environment.hostId}`)
      const repositories = wslRepositoriesByHostId.get(environment.hostId)
      if (repositories === undefined) {
        const error = new Error('repo list failed') as Error & { code?: string }
        error.code = 'remote_runtime_unavailable'
        throw error
      }
      return repositories
    },
    listWslWorktrees: async (environment) =>
      wslWorktreesByHostId.get(environment.hostId) ?? [],
    runWslStatusModel: async (request) => {
      wslStatusRequests.push(request)
      const failure = options.wslStatusErrorsByPath?.get(request.projectPath)?.()
      if (failure !== undefined) throw failure
      const factory = wslModelsByPath.get(request.projectPath)
      if (factory === undefined) throw new Error(`unexpected WSL project path ${request.projectPath}`)
      return {
        model: await factory(),
        flowctlVersion: 'orca-workflow v1.3.0-15-gabcdef1 (abcdef1)'
      }
    }
  })
  const host = mockHost({
    storage: options.storage as Record<string, never> | undefined,
    results: {
      'project.list':
        options.projectListResult ?? (() => ({ projects: options.projects ?? PROJECTS, truncated: false })),
      'workspace.list': () => ({ workspaces: WORKSPACES, truncated: false }),
      'statusBar.update': () => ({ ok: true })
    }
  })
  const worker = await mountWorker(main, { host })
  if (options.waitForInitialRefresh !== false) {
    await until(() => postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === currentTime.value))
  }
  return {
    worker,
    host,
    statusModelCalls,
    ioPaths,
    currentTime,
    timers,
    modelsByPath,
    maxStatusModelConcurrency
    ,
    wslEnvironmentCalls,
    wslStatusRequests
  }
}

test('worker activation does not wait for the first repository refresh', async () => {
  const deferred = deferredModel()
  const mounting = mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel | Promise<StatusModel>>([
      ['/repos/alpha-repo', () => deferred.promise],
      ['/repos/beta-repo', emptyModel]
    ]),
    waitForInitialRefresh: false
  })
  const activationTimeout = new Promise<'timeout'>((resolve) => {
    setTimeout(() => resolve('timeout'), 250)
  })

  try {
    const result = await Promise.race([mounting, activationTimeout])
    assert.notEqual(result, 'timeout')
  } finally {
    deferred.resolve(activeModel())
    const harness = await mounting
    await harness.worker.deactivate()
  }
})

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the worker')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

afterEach(() => {
  main.setFlowWorkerDepsForTests(null)
})

test('updates the status bar to danger when an urgent action exists', async () => {
  const { worker, host } = await mountFlowWorker()

  assert.deepEqual(host.callsOf('statusBar.update'), [
    { id: 'summary', text: 'Flow 1 待处理', tone: 'danger' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('updates the status bar to warning for actions that are not urgent', async () => {
  const { worker, host } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', () => modelWithActionTier(3)],
      ['/repos/beta-repo', emptyModel]
    ])
  })

  assert.deepEqual(host.callsOf('statusBar.update'), [
    { id: 'summary', text: 'Flow 1 待处理', tone: 'warning' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('updates the status bar to neutral running when there are no actions', async () => {
  const { worker, host } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', runningOnlyModel],
      ['/repos/beta-repo', emptyModel]
    ])
  })

  assert.deepEqual(host.callsOf('statusBar.update'), [
    { id: 'summary', text: 'Flow 2 运行中', tone: 'neutral' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('updates the status bar to idle when nothing is active', async () => {
  const { worker, host } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', emptyModel],
      ['/repos/beta-repo', emptyModel]
    ])
  })

  assert.deepEqual(host.callsOf('statusBar.update'), [
    { id: 'summary', text: 'Flow 空闲', tone: 'neutral' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('updates the status bar to not ready when flowctl is missing', async () => {
  const { worker, host } = await mountFlowWorker({
    loadStatusModel: async () => {
      throw new Error('import failed: not a module')
    }
  })

  assert.deepEqual(host.callsOf('statusBar.update'), [
    { id: 'summary', text: 'Flow 未就绪', tone: 'warning' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('replays the stored snapshot, then publishes the fresh aggregate', async () => {
  const stored = storedSnapshot()
  const { worker, host, currentTime } = await mountFlowWorker({
    storage: { 'flow.lastSnapshot': stored }
  })

  const snapshots = postedSnapshots(worker)
  assert.deepEqual(snapshots[0], stored)

  const fresh = snapshots[1]
  assert.equal(fresh.refreshedAt, currentTime.value)
  assert.equal(fresh.refreshing, false)
  assert.equal(fresh.error, null)
  assert.equal(fresh.flowctlPath, FLOWCTL_PATH)
  assert.deepEqual(fresh.totals, { projects: 1, actions: 1, running: 2 })
  assert.equal(fresh.projects.length, 1)
  const alpha = fresh.projects[0] as ProjectSection
  assert.equal(alpha.projectId, 'p-alpha')
  assert.equal(alpha.name, 'alpha-repo')
  assert.equal(alpha.path, '/repos/alpha-repo')
  assert.equal(alpha.mainWorkspaceId, 'ws-alpha-main')
  assert.deepEqual(alpha.flowWorkspaces, { '7': 'ws-alpha-flow-7', '9': 'ws-alpha-flow-9' })
  assert.equal(alpha.activeCount, 2)
  assert.equal(alpha.error, null)
  assert.deepEqual(alpha.model, activeModel())
  assert.deepEqual(host.data().storage['flow.lastSnapshot'], fresh)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('replays a stored snapshot from an older plugin with the current plugin version', async () => {
  const stored = storedSnapshot()
  stored.versions = { plugin: '0.1.0', workflow: 'orca-workflow v1.2.0 (0123456)' }
  const { worker } = await mountFlowWorker({ storage: { 'flow.lastSnapshot': stored } })

  const replayed = postedSnapshots(worker)[0]
  assert.equal(replayed?.versions.plugin, PLUGIN_VERSION)
  // The workflow version is the last one read, so the replay keeps it as-is.
  assert.equal(replayed?.versions.workflow, 'orca-workflow v1.2.0 (0123456)')
  await worker.deactivate()
})

test('publishes the plugin and workflow versions from flowctl', async () => {
  const { worker } = await mountFlowWorker({
    versionLabel: async () => 'orca-workflow v1.3.0-12-g298a749 (298a749)'
  })

  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(fresh.versions, {
    plugin: PLUGIN_VERSION,
    workflow: 'orca-workflow v1.3.0-12-g298a749 (298a749)'
  })
  await worker.deactivate()
})

test('treats unusable workflow version labels as unknown without breaking statusModel', async () => {
  const cases: [name: string, versionLabel: unknown][] = [
    ['not exported', undefined],
    ['not a function', 'orca-workflow v1.0.0'],
    ['throws', () => { throw new Error('git missing') }],
    ['empty string', () => ''],
    ['not a string', () => 42],
    ["orca-workflow unknown", () => 'orca-workflow unknown']
  ]

  for (const [name, versionLabel] of cases) {
    const { worker, statusModelCalls } = await mountFlowWorker({ versionLabel })
    const fresh = postedSnapshots(worker)[0]
    assert.equal(fresh.error, null, name)
    assert.deepEqual(fresh.versions, { plugin: PLUGIN_VERSION, workflow: null }, name)
    assert.equal(statusModelCalls.length, 2, name)
    await worker.deactivate()
  }
})

test('re-reads the workflow version on every full refresh', async () => {
  let label = 'orca-workflow v1.3.0-12-g298a749 (298a749)'
  const { worker } = await mountFlowWorker({
    versionLabel: () => label
  })
  assert.equal(postedSnapshots(worker)[0]?.versions.workflow, label)

  label = 'orca-workflow v1.4.0 (abcdef1)'
  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).length >= 2)
  assert.equal(postedSnapshots(worker).at(-1)?.versions.workflow, 'orca-workflow v1.4.0 (abcdef1)')
  await worker.deactivate()
})

test('re-reads the workflow version after a partial refresh recovers from a failed flowctl load', async () => {
  const loaderFailure: { error: Error | null } = { error: null }
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker({
    versionLabel: () => 'orca-workflow v1.3.0-12-g298a749 (298a749)',
    loadStatusModelError: () => loaderFailure.error
  })
  assert.equal(postedSnapshots(worker)[0]?.versions.workflow, 'orca-workflow v1.3.0-12-g298a749 (298a749)')

  loaderFailure.error = new Error('import failed: flowctl being replaced')
  currentTime.value = 62_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  const failed = postedSnapshots(worker)[1]
  assert.deepEqual(failed?.error, {
    kind: 'flowctl_missing',
    message: 'import failed: flowctl being replaced'
  })
  assert.equal(failed?.versions.workflow, null)

  loaderFailure.error = null
  await until(() => timers.length === 1)
  currentTime.value = 122_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 3)
  const recovered = postedSnapshots(worker)[2]
  assert.equal(recovered?.error, null)
  assert.equal(recovered?.versions.workflow, 'orca-workflow v1.3.0-12-g298a749 (298a749)')
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/alpha-repo'])
  await worker.deactivate()
})

test('keeps the snapshot plugin version aligned with the manifest', async () => {
  const { worker } = await mountFlowWorker()
  const manifest = JSON.parse(
    await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8')
  ) as { version?: unknown }

  assert.equal(typeof manifest.version, 'string')
  const fresh = postedSnapshots(worker)[0]
  assert.equal(fresh.versions?.plugin, manifest.version)
  await worker.deactivate()
})

test('answers the initial snapshot with the plugin version and an unknown workflow', async () => {
  const deferred = deferredModel()
  const { worker } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel | Promise<StatusModel>>([
      ['/repos/alpha-repo', () => deferred.promise],
      ['/repos/beta-repo', emptyModel]
    ]),
    waitForInitialRefresh: false
  })

  const initial = (await worker.request('flow.getState')) as FlowPanelSnapshot
  assert.deepEqual(initial.versions, { plugin: PLUGIN_VERSION, workflow: null })

  deferred.resolve(activeModel())
  await until(() => postedSnapshots(worker).some((snapshot) => snapshot.error === null))
  await worker.deactivate()
})

test('only counts local git projects and calls statusModel per project with cleanup:false', async () => {
  const { worker, statusModelCalls, ioPaths } = await mountFlowWorker()

  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])
  assert.equal(statusModelCalls.length, 2)
  assert.deepEqual(statusModelCalls.map((call) => call.cwd), ['/repos/alpha-repo', '/repos/beta-repo'])
  for (const call of statusModelCalls) {
    assert.equal(call.cleanup, false)
    assert.equal(typeof call.gh, 'function')
    assert.equal(typeof call.git, 'function')
    assert.equal(typeof call.orca, 'function')
  }
  assert.equal(worker.posts[0]?.event, 'flow.changed')
  await worker.deactivate()
})

test('adds WSL projects on Windows with host labels and workspace mappings', async () => {
  const { worker, host, wslStatusRequests } = await mountFlowWorker({ wslEnabled: true })

  const fresh = postedSnapshots(worker)[0]
  assert.equal(fresh.error, null)
  const wsl = fresh.projects.find((section) => section.projectId === 'wsl:ubuntu-24.04|repo-wsl29')
  assert.ok(wsl !== undefined)
  assert.equal(wsl.name, 'flow-toy-wsl29')
  assert.equal(wsl.hostLabel, 'Ubuntu-24.04 (WSL)')
  assert.equal(wsl.distro, 'Ubuntu-24.04')
  assert.equal(wsl.path, '/home/allan716/flow-toy-wsl29')
  assert.equal(wsl.mainWorkspaceId, 'ws-wsl29-main')
  assert.deepEqual(wsl.flowWorkspaces, { '11': 'ws-wsl29-flow-11' })
  assert.deepEqual(wsl.model, wslActiveModel())
  assert.deepEqual(fresh.wslWorkflows, [
    {
      hostId: 'wsl:ubuntu-24.04',
      hostLabel: 'Ubuntu-24.04 (WSL)',
      workflow: 'orca-workflow v1.3.0-15-gabcdef1 (abcdef1)'
    }
  ])
  assert.deepEqual(wslStatusRequests, [
    {
      distro: 'Ubuntu-24.04',
      projectPath: '/home/allan716/flow-toy-wsl29',
      flowctlPath: '~/.claude/skills/flow/flowctl.mjs'
    }
  ])

  const opened: { workspaceId: string }[] = []
  host.respond('workspace.open', (params: { workspaceId: string }) => {
    opened.push(params)
    return { opened: true }
  })
  assert.deepEqual(await worker.request('flow.open', { projectId: wsl.projectId, flowId: 11 }), {
    opened: true
  })
  assert.deepEqual(opened, [{ workspaceId: 'ws-wsl29-flow-11' }])
  await worker.deactivate()
})

test('reports flowctl_missing with the attempted path when the loader fails', async () => {
  const { worker, host } = await mountFlowWorker({
    loadStatusModel: async () => {
      throw new Error('import failed: not a module')
    }
  })

  const fresh = postedSnapshots(worker).at(-1)
  assert.ok(fresh !== undefined)
  assert.deepEqual(fresh.error, { kind: 'flowctl_missing', message: 'import failed: not a module' })
  assert.equal(fresh.flowctlPath, DEFAULT_FLOWCTL_PATH)
  assert.deepEqual(fresh.totals, { projects: 0, actions: 0, running: 0 })
  assert.deepEqual(fresh.projects, [])
  assert.equal(
    host.calls.some((call) => call.method === 'project.list'),
    false
  )
  assert.deepEqual(fresh.versions, { plugin: PLUGIN_VERSION, workflow: null })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('keeps WSL projects refreshing when Windows local flowctl is missing', async () => {
  const { worker, host, ioPaths, wslStatusRequests } = await mountFlowWorker({
    wslEnabled: true,
    loadStatusModelError: () => new Error('import failed: not a module')
  })

  const fresh = postedSnapshots(worker)[0]
  assert.equal(fresh.error, null)
  assert.equal(fresh.flowctlPath, DEFAULT_FLOWCTL_PATH)
  const wsl = fresh.projects.find((section) => section.hostLabel === 'Ubuntu-24.04 (WSL)')
  assert.ok(wsl !== undefined)
  assert.deepEqual(wsl.model, wslActiveModel())
  // Without a local flowctl, Windows projects stay out of the panel instead of erroring.
  assert.equal(
    fresh.projects.some((section) => section.projectId === 'p-alpha'),
    false
  )
  assert.deepEqual(ioPaths, [])
  assert.equal(wslStatusRequests.length, 1)
  assert.equal(
    host.calls.some((call) => call.method === 'project.list'),
    true
  )
  await worker.deactivate()
})

test('reports an unavailable WSL environment without blocking other projects', async () => {
  const disconnected = {
    hostId: 'wsl:ubuntu-24.04-2',
    hostLabel: 'Ubuntu-24.04-2 (WSL)',
    distro: 'Ubuntu-24.04-2',
    selector: '--environment "Ubuntu-24.04-2 (WSL)"'
  }
  const { worker, wslStatusRequests } = await mountFlowWorker({
    wslEnabled: true,
    wslEnvironments: [...WSL_ENVIRONMENTS, disconnected]
  })

  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(fresh.hostErrors, [
    {
      hostId: 'wsl:ubuntu-24.04-2',
      hostLabel: 'Ubuntu-24.04-2 (WSL)',
      message: '未连接：在 Orca 里连接该 WSL host 后自动恢复'
    }
  ])
  assert.equal(fresh.projects.some((section) => section.projectId === 'wsl:ubuntu-24.04|repo-wsl29'), true)
  assert.equal(fresh.projects.some((section) => section.projectId.startsWith('wsl:ubuntu-24.04-2|')), false)
  assert.equal(wslStatusRequests.length, 1)
  await worker.deactivate()
})

test('does not call WSL dependencies outside Windows', async () => {
  const { worker, wslEnvironmentCalls, wslStatusRequests } = await mountFlowWorker({
    wslEnabled: false
  })

  assert.deepEqual(wslEnvironmentCalls, [])
  assert.deepEqual(wslStatusRequests, [])
  assert.deepEqual(postedSnapshots(worker)[0]?.wslWorkflows, [])
  await worker.deactivate()
})

test('shows a WSL project error when flowctl is missing inside the distribution', async () => {
  const { worker } = await mountFlowWorker({
    wslEnabled: true,
    wslStatusErrorsByPath: new Map([
      ['/home/allan716/flow-toy-wsl29', () => new Error('WSL 里未找到 orca-workflow（路径 ~/.claude/skills/flow/flowctl.mjs）')]
    ])
  })

  const fresh = postedSnapshots(worker)[0]
  const wsl = fresh.projects.find((section) => section.projectId === 'wsl:ubuntu-24.04|repo-wsl29')
  assert.ok(wsl !== undefined)
  assert.equal(wsl.error, 'WSL 里未找到 orca-workflow（路径 ~/.claude/skills/flow/flowctl.mjs）')
  assert.equal(wsl.model, null)
  assert.equal(fresh.error, null)
  await worker.deactivate()
})

test('parses GitHub cooldown text from a failed WSL status call', async () => {
  const { worker } = await mountFlowWorker({
    wslEnabled: true,
    wslStatusErrorsByPath: new Map([
      ['/home/allan716/flow-toy-wsl29', () => new Error('github cooldown until 30000')]
    ])
  })

  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(fresh.github, { cooldownUntil: 30_000, throttle: null })
  assert.equal(
    fresh.projects.some((section) => section.projectId === 'wsl:ubuntu-24.04|repo-wsl29'),
    false
  )
  await worker.deactivate()
})

test('does not duplicate a WSL project that project.list also reports', async () => {
  const duplicated: ProjectRow = {
    id: 'repo-wsl29',
    name: 'flow-toy-wsl29',
    kind: 'git',
    hostId: 'wsl:ubuntu-24.04',
    path: '/home/allan716/flow-toy-wsl29'
  }
  const { worker } = await mountFlowWorker({
    wslEnabled: true,
    projects: [...PROJECTS, duplicated]
  })

  const fresh = postedSnapshots(worker)[0]
  assert.equal(
    fresh.projects.filter((section) => section.path === '/home/allan716/flow-toy-wsl29').length,
    1
  )
  assert.equal(
    fresh.projects.find((section) => section.path === '/home/allan716/flow-toy-wsl29')?.projectId,
    'wsl:ubuntu-24.04|repo-wsl29'
  )
  await worker.deactivate()
})

test('notifies instead of failing when a WSL project has no Orca workspace', async () => {
  const { worker, host } = await mountFlowWorker({
    wslEnabled: true,
    wslRepositoriesByHostId: new Map([
      [
        'wsl:ubuntu-24.04',
        [
          {
            id: 'repo-no-ws',
            path: '/home/allan716/flow-no-workspace',
            displayName: 'flow-no-workspace'
          }
        ]
      ]
    ]),
    wslWorktreesByHostId: new Map([['wsl:ubuntu-24.04', []]]),
    wslModelsByPath: new Map([['/home/allan716/flow-no-workspace', activeModel]])
  })
  const notifications: { title: string }[] = []
  host.respond('notifications.show', (params: { title: string }) => {
    notifications.push(params)
    return { delivered: true }
  })

  assert.deepEqual(
    await worker.request('flow.open', { projectId: 'wsl:ubuntu-24.04|repo-no-ws' }),
    { opened: false }
  )
  assert.deepEqual(notifications, [
    { title: '在 Orca 里打开 Ubuntu-24.04 (WSL) 的 flow-no-workspace' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('keeps the last model when one repository fails a later refresh', async () => {
  const { worker, modelsByPath } = await mountFlowWorker()
  const first = postedSnapshots(worker)[0]

  modelsByPath.set('/repos/alpha-repo', () => {
    throw new Error('gh timeout')
  })
  const immediate = (await worker.request('flow.refresh')) as FlowPanelSnapshot
  assert.equal(immediate.refreshing, true)
  assert.deepEqual(immediate.projects[0]?.model, activeModel())

  await until(() => postedSnapshots(worker).length >= 2)
  const second = postedSnapshots(worker)[1]
  assert.equal(second.projects[0]?.error, 'gh timeout')
  assert.deepEqual(second.projects[0]?.model, activeModel())
  assert.deepEqual(second.totals, first.totals)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('shows a repository whose first refresh fails, with no model', async () => {
  const { worker } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', () => {
        throw new Error('boom')
      }],
      ['/repos/beta-repo', emptyModel]
    ])
  })

  const fresh = postedSnapshots(worker)[0]
  assert.equal(fresh.projects.length, 1)
  const alpha = fresh.projects[0] as ProjectSection
  assert.equal(alpha.error, 'boom')
  assert.equal(alpha.model, null)
  assert.equal(alpha.activeCount, 0)
  assert.deepEqual(fresh.totals, { projects: 1, actions: 0, running: 0 })
  await worker.deactivate()
})

test('reports project_list_failed when project.list fails', async () => {
  const { worker } = await mountFlowWorker({
    projectListResult: () => {
      throw hostError('unavailable', '项目枚举失败')
    }
  })

  const fresh = postedSnapshots(worker)[0]
  assert.ok(fresh !== undefined)
  assert.deepEqual(fresh.error, { kind: 'project_list_failed', message: '项目枚举失败' })
  assert.equal(fresh.flowctlPath, FLOWCTL_PATH)
  assert.deepEqual(fresh.projects, [])
  await worker.deactivate()
})

test('opens the flow worktree, falls back to the main workspace, and refuses without one', async () => {
  const gamma: ProjectRow = {
    id: 'p-gamma',
    name: 'gamma-repo',
    kind: 'git',
    hostId: 'local',
    path: '/repos/gamma-repo'
  }
  const { worker, host } = await mountFlowWorker({
    projects: [...PROJECTS, gamma],
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', activeModel],
      ['/repos/beta-repo', emptyModel],
      ['/repos/gamma-repo', activeModel]
    ])
  })
  const opened: { workspaceId: string }[] = []
  host.respond('workspace.open', (params: { workspaceId: string }) => {
    opened.push(params)
    return { opened: true }
  })

  assert.deepEqual(
    await worker.request('flow.open', { projectId: 'p-alpha', flowId: 7 }),
    { opened: true }
  )
  assert.deepEqual(opened, [{ workspaceId: 'ws-alpha-flow-7' }])

  assert.deepEqual(
    await worker.request('flow.open', { projectId: 'p-alpha', flowId: 8 }),
    { opened: true }
  )
  assert.deepEqual(opened.at(-1), { workspaceId: 'ws-alpha-main' })

  // beta-repo is idle, so it has no section and cannot be opened.
  assert.deepEqual(await worker.request('flow.open', { projectId: 'p-beta' }), { opened: false })

  assert.deepEqual(
    await worker.request('flow.open', { projectId: 'p-gamma', flowId: 7 }),
    { opened: false }
  )
  assert.deepEqual(
    await worker.request('flow.open', { projectId: 'p-missing' }),
    { opened: false }
  )
  assert.equal(opened.length, 2)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('copies a command, then notifies with the copied text', async () => {
  const { worker, host } = await mountFlowWorker()
  host.respond('notifications.show', () => ({ delivered: true }))

  assert.deepEqual(await worker.request('flow.copy', { text: '/flow switch term_8' }), {
    copied: true
  })

  assert.deepEqual(host.callsOf('notifications.show'), [
    { title: '已复制 /flow switch term_8' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reports a failed copy with the command text', async () => {
  const { worker, host } = await mountFlowWorker({
    copyText: async () => {
      throw new Error('pbcopy unavailable')
    }
  })
  host.respond('notifications.show', () => ({ delivered: true }))

  assert.deepEqual(await worker.request('flow.copy', { text: '/flow merge 82' }), {
    copied: false
  })

  assert.deepEqual(host.callsOf('notifications.show'), [
    { title: '复制失败', body: '命令：/flow merge 82' }
  ])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('refreshes active repositories every 60 seconds and leaves idle ones alone', async () => {
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker()
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, 60_000)

  currentTime.value = 62_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  await until(() => timers.length === 1)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/alpha-repo'])
  assert.equal(timers[0]?.ms, 60_000)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('probes an idle repository every 5 minutes, then follows the 60 second cadence once active', async () => {
  const { worker, timers, currentTime, ioPaths, modelsByPath } = await mountFlowWorker({
    projects: [PROJECTS[0] as ProjectRow],
    modelsByPath: new Map<string, () => StatusModel>([['/repos/beta-repo', emptyModel]])
  })
  assert.deepEqual(ioPaths, ['/repos/beta-repo'])
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, 300_000)

  modelsByPath.set('/repos/beta-repo', activeModel)
  currentTime.value = 302_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  await until(() => timers.length === 1)
  assert.deepEqual(ioPaths, ['/repos/beta-repo', '/repos/beta-repo'])
  const active = postedSnapshots(worker)[1]
  assert.equal(active.projects.length, 1)
  assert.deepEqual(active.totals, { projects: 1, actions: 1, running: 2 })
  assert.equal(timers[0]?.ms, 60_000)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('uses flowctl throttle advice instead of the 60 second active cadence', async () => {
  const model = activeModel()
  model.throttle = {
    intervalMs: 180_000,
    bucket: 'core',
    percent: 12,
    resetAt: 30_000
  }
  const { worker, timers } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', () => model],
      ['/repos/beta-repo', emptyModel]
    ])
  })

  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, 180_000)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('holds scheduled, manual, and agent-triggered refreshes during GitHub cooldown', async () => {
  const model = activeModel()
  model.cooldown = { until: 30_000 }
  model.cache = { generatedAt: 1_000 }
  model.throttle = null
  const { worker, timers, currentTime, ioPaths, modelsByPath } = await mountFlowWorker({
    projects: [PROJECTS[1] as ProjectRow],
    modelsByPath: new Map<string, () => StatusModel>([['/repos/alpha-repo', () => model]])
  })
  assert.deepEqual(ioPaths, ['/repos/alpha-repo'])
  assert.deepEqual(postedSnapshots(worker)[0]?.github, { cooldownUntil: 30_000, throttle: null })

  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-main',
    paneKey: 'pane-alpha',
    state: 'working',
    receivedAt: 3_000
  })
  const debounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(debounce !== undefined)
  currentTime.value = 5_000
  debounce.callback()
  assert.deepEqual(ioPaths, ['/repos/alpha-repo'])

  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).length >= 2)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo'])

  model.cooldown = null
  model.cache = null
  modelsByPath.set('/repos/alpha-repo', () => model)
  await until(() => timers.length === 1)
  currentTime.value = 62_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 3)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/alpha-repo'])
  assert.deepEqual(postedSnapshots(worker)[2]?.github, { cooldownUntil: null, throttle: null })

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('keeps the last data when a cooldown model has no local snapshot', async () => {
  const { worker, modelsByPath } = await mountFlowWorker()
  modelsByPath.set('/repos/alpha-repo', () => statusModelFixture({ cooldown: { until: 30_000 } }))
  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).length >= 2)
  assert.equal(postedSnapshots(worker)[1]?.projects.find((s) => s.projectId === 'p-alpha')?.activeCount, 2)
  await worker.deactivate()
})
test('treats github_cooldown errors as cooldown instead of project failures', async () => {
  const { worker, timers, currentTime, statusModelCalls, modelsByPath } = await mountFlowWorker()
  assert.equal(statusModelCalls.length, 2)
  modelsByPath.set('/repos/alpha-repo', () => {
    throw { code: 'github_cooldown', until: 30_000 }
  })

  currentTime.value = 3_000
  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).length >= 2)
  assert.equal(statusModelCalls.length, 4)
  const cooling = postedSnapshots(worker)[1]
  assert.deepEqual(cooling?.github, { cooldownUntil: 30_000, throttle: null })
  assert.equal(cooling?.projects.find((section) => section.projectId === 'p-alpha')?.error, null)

  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-main',
    paneKey: 'pane-alpha',
    state: 'working',
    receivedAt: 4_000
  })
  const debounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(debounce !== undefined)
  currentTime.value = 6_000
  debounce.callback()
  assert.equal(statusModelCalls.length, 4)

  modelsByPath.set('/repos/alpha-repo', activeModel)
  currentTime.value = 31_000
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-main',
    paneKey: 'pane-alpha',
    state: 'working',
    receivedAt: 31_000
  })
  const recovered = timers.find((timer) => timer.ms === 2_000)
  assert.ok(recovered !== undefined)
  currentTime.value = 33_000
  recovered.callback()
  await until(() => postedSnapshots(worker).length >= 3)
  assert.equal(statusModelCalls.length, 5)
  assert.deepEqual(postedSnapshots(worker)[2]?.github, { cooldownUntil: null, throttle: null })

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('keeps ordinary errors on the cadence of the last successful model', async () => {
  const firstFailure = await mountFlowWorker({
    projects: [PROJECTS[0] as ProjectRow],
    modelsByPath: new Map<string, () => StatusModel>([
      ['/repos/beta-repo', () => {
        throw new Error('gh unavailable')
      }]
    ])
  })
  assert.equal(firstFailure.timers[0]?.ms, 300_000)
  await firstFailure.worker.deactivate()

  const laterFailure = await mountFlowWorker()
  laterFailure.modelsByPath.set('/repos/alpha-repo', () => {
    throw new Error('gh unavailable')
  })
  laterFailure.currentTime.value = 3_000
  await laterFailure.worker.request('flow.refresh')
  await until(() => postedSnapshots(laterFailure.worker).length >= 2)
  assert.equal(laterFailure.timers[0]?.ms, 60_000)
  await laterFailure.worker.deactivate()
})

test('refreshes only the project behind an agent status change after the debounce and minimum interval', async () => {
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker()
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])

  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 3_000
  })

  // Debounced: the burst must not refresh anything until the 2 second timer fires.
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])
  const debounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(debounce !== undefined)

  currentTime.value = 20_000
  debounce.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/beta-repo'])
  const refreshed = postedSnapshots(worker)[1]
  assert.equal(refreshed.refreshedAt, 20_000)
  assert.equal(refreshed.error, null)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('defers and collapses agent events inside the 15 second minimum interval', async () => {
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker()
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])

  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 3_000
  })
  const firstDebounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(firstDebounce !== undefined)
  currentTime.value = 5_000
  firstDebounce.callback()
  const deferred = timers.find((timer) => timer.ms === 12_000)
  assert.ok(deferred !== undefined)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])

  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 6_000
  })
  assert.equal(timers.filter((timer) => timer.ms === 2_000).length, 0)
  assert.equal(timers.filter((timer) => timer.ms === 12_000).length, 1)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])

  currentTime.value = 16_000
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 16_000
  })
  assert.equal(timers.filter((timer) => timer.ms === 2_000).length, 0)

  currentTime.value = 17_000
  deferred.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/beta-repo'])

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('maps agent status changes through workspaceId when workspaceListId is absent', async () => {
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker()

  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-main',
    paneKey: 'pane-alpha',
    state: 'blocked',
    receivedAt: 3_000
  })
  const debounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(debounce !== undefined)

  currentTime.value = 20_000
  debounce.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/alpha-repo'])

  await worker.deactivate()
})

test('collapses a burst of agent status changes into one refresh', async () => {
  const { worker, timers, currentTime, ioPaths } = await mountFlowWorker()
  const emit = (receivedAt: number) =>
    worker.emit('agent.status.changed', {
      workspaceId: null,
      workspaceListId: 'ws-beta-main',
      paneKey: 'pane-beta',
      state: 'working',
      receivedAt
    })

  await emit(3_000)
  const first = timers.find((timer) => timer.ms === 2_000)
  assert.ok(first !== undefined)
  currentTime.value = 4_000
  await emit(4_000)
  // The second event replaces the timer instead of stacking a second refresh.
  const remaining = timers.filter((timer) => timer.ms === 2_000)
  assert.equal(remaining.length, 1)
  const second = remaining[0]
  assert.ok(second !== undefined && second !== first)

  // A workspace that maps to no known project schedules nothing.
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-elsewhere',
    paneKey: 'pane-elsewhere',
    state: 'done',
    receivedAt: 4_500
  })
  assert.equal(timers.filter((timer) => timer.ms === 2_000).length, 1)

  currentTime.value = 20_000
  second.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo', '/repos/beta-repo'])

  await worker.deactivate()
})

test('stops pending event debounces on deactivate', async () => {
  const { worker, timers } = await mountFlowWorker()
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 3_000
  })
  assert.equal(timers.filter((timer) => timer.ms === 2_000).length, 1)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('retries in full every 60 seconds while flowctl is missing', async () => {
  const { worker, timers, currentTime } = await mountFlowWorker({
    loadStatusModel: async () => {
      throw new Error('import failed: not a module')
    }
  })
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, 60_000)

  currentTime.value = 62_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  assert.equal(postedSnapshots(worker)[1]?.error?.kind, 'flowctl_missing')
  await until(() => timers.length === 1)
  assert.equal(timers[0]?.ms, 60_000)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('merges triggers that arrive while a round is running into the next round', async () => {
  const { worker, timers, statusModelCalls, modelsByPath } = await mountFlowWorker()
  assert.equal(statusModelCalls.length, 2)

  const gatedAlpha = deferredModel()
  modelsByPath.set('/repos/alpha-repo', () => gatedAlpha.promise)

  const first = worker.request('flow.refresh')
  await until(() => statusModelCalls.length === 3)
  assert.equal((await first).refreshing, true)

  // A full refresh arrives while the round is running: it must merge into the next round.
  await worker.request('flow.refresh')
  assert.equal(statusModelCalls.length, 3)

  // So does an agent event whose 2 second debounce fires mid-round.
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    workspaceListId: 'ws-beta-main',
    paneKey: 'pane-beta',
    state: 'working',
    receivedAt: 2_500
  })
  const debounce = timers.find((timer) => timer.ms === 2_000)
  assert.ok(debounce !== undefined)
  debounce.callback()
  assert.equal(statusModelCalls.length, 3)

  gatedAlpha.resolve(activeModel())
  // Round 2 finishes (beta included), then the merged round runs without another trigger.
  await until(() => statusModelCalls.length === 6)
  assert.equal(postedSnapshots(worker).length, 3)

  await worker.deactivate()
})

test('refreshes repositories serially within a round', async () => {
  const { worker, statusModelCalls, maxStatusModelConcurrency, modelsByPath } = await mountFlowWorker()
  const gatedAlpha = deferredModel()
  const gatedBeta = deferredModel()
  modelsByPath.set('/repos/alpha-repo', () => gatedAlpha.promise)
  modelsByPath.set('/repos/beta-repo', () => gatedBeta.promise)

  await worker.request('flow.refresh')
  // alpha-repo is asked first; beta-repo waits for it to finish.
  await until(() => statusModelCalls.length === 3)
  assert.equal(statusModelCalls.length, 3)
  assert.equal(maxStatusModelConcurrency.value, 1)

  gatedAlpha.resolve(activeModel())
  await until(() => statusModelCalls.length === 4)
  assert.equal(maxStatusModelConcurrency.value, 1)

  gatedBeta.resolve(emptyModel())
  await until(() => postedSnapshots(worker).length >= 2)
  assert.equal(maxStatusModelConcurrency.value, 1)

  await worker.deactivate()
})

test('getState answers the current snapshot without refreshing', async () => {
  const { worker, statusModelCalls } = await mountFlowWorker()
  const current = (await worker.request('flow.getState')) as FlowPanelSnapshot
  assert.deepEqual(current, postedSnapshots(worker)[0])
  assert.equal(statusModelCalls.length, 2)
  await worker.deactivate()
})
