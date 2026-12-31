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
  FlowctlVersionOverview,
  FlowctlUpgradeResult,
  ProjectSection,
  StatusModel,
  StatusModelFn,
  StatusModelOptions,
  StatusIo,
  UpgradeTarget,
  UpgradeRunResult,
  VersionQueryResult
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
const FLOWCTL_COPY_DIRECTORY = '/fake/flowctl-copy'
const FLOWCTL_STATE_DIR = '/fake/flowctl-copy/state'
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
    upgrades: [],
    upgradeCheck: { checking: false, checkedAt: null },
    upgradeJob: null,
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

function versionOverview(overrides?: {
  workflow?: Partial<FlowctlVersionOverview['workflow']>
  plugin?: Partial<FlowctlVersionOverview['plugin']>
}): FlowctlVersionOverview {
  return {
    workflow: {
      current: 'v1.4.0',
      latest: 'v1.4.0',
      newer: [],
      upgradeCommand: null,
      note: null,
      checkedAt: 1_000,
      error: null,
      devCheckout: false,
      ...overrides?.workflow
    },
    plugin: {
      current: `v${PLUGIN_VERSION}`,
      latest: `v${PLUGIN_VERSION}`,
      newer: [],
      upgradeCommand: null,
      note: null,
      checkedAt: 1_000,
      error: null,
      installed: true,
      location: 'local',
      ...overrides?.plugin
    }
  }
}

function okVersionResult(overrides?: Parameters<typeof versionOverview>[0]): VersionQueryResult {
  return { status: 'ok', overview: versionOverview(overrides) }
}

function upgradeRow(
  snapshot: FlowPanelSnapshot,
  id: UpgradeTarget['id']
): UpgradeTarget | undefined {
  return snapshot.upgrades.find((target) => target.id === id)
}

interface FakeTimer {
  handle: unknown
  callback: () => void
  ms: number
}

interface WorkerHarness {
  worker: TestWorker
  host: MockHost
  loadStatusModelCalls: { value: number }
  statusModelCalls: StatusModelOptions[]
  ioPaths: string[]
  currentTime: { value: number }
  timers: FakeTimer[]
  modelsByPath: Map<string, () => StatusModel | Promise<StatusModel>>
  maxStatusModelConcurrency: { value: number }
  wslEnvironmentCalls: string[]
  wslStatusRequests: { distro: string; projectPath: string; flowctlPath: string }[]
  localVersionRequests: { flowctlPath: string | null; refresh: boolean }[]
  wslVersionRequests: { distro: string; flowctlPath: string; refresh: boolean }[]
  localUpgradeRequests: {
    flowctlPath: string | null
    target: 'workflow' | 'plugin'
    force?: boolean
  }[]
  wslUpgradeRequests: { distro: string; flowctlPath: string; force?: boolean }[]
}

interface HarnessOptions {
  storage?: Record<string, unknown>
  /** The fake clock's starting value; a second worker can start「later」than the first. */
  initialTime?: number
  /** The plugin version this worker reports; a second mount can simulate the reloaded plugin. */
  pluginVersion?: string
  /** Reuses a host (with its storage) so a second worker sees the first worker's writes. */
  host?: MockHost
  loadStatusModel?: () => Promise<LoadedFlowctl>
  /** When set, the default fake loader throws this error instead of returning flowctl. */
  loadStatusModelError?: () => Error | null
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
  localVersionResult?: () => VersionQueryResult | Promise<VersionQueryResult>
  wslVersionResult?: (request: { distro: string; refresh: boolean }) => VersionQueryResult
  localUpgradeResult?: (
    request: { flowctlPath: string | null; target: 'workflow' | 'plugin'; force?: boolean }
  ) => UpgradeRunResult | Promise<UpgradeRunResult>
  wslUpgradeResult?: (
    request: { distro: string; flowctlPath: string; force?: boolean }
  ) => UpgradeRunResult | Promise<UpgradeRunResult>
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

interface DeferredUpgrade {
  promise: Promise<UpgradeRunResult>
  resolve: (result: UpgradeRunResult) => void
}

function deferredUpgrade(): DeferredUpgrade {
  let resolve!: (result: UpgradeRunResult) => void
  const promise = new Promise<UpgradeRunResult>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

interface DeferredVersion {
  promise: Promise<VersionQueryResult>
  resolve: (result: VersionQueryResult) => void
}

function deferredVersion(): DeferredVersion {
  let resolve!: (result: VersionQueryResult) => void
  const promise = new Promise<VersionQueryResult>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function okUpgradeResult(overrides?: Partial<FlowctlUpgradeResult>): FlowctlUpgradeResult {
  return {
    status: 'upgraded',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: null,
    rollback: null,
    approval: null,
    ...overrides
  }
}

function okUpgradeRun(overrides?: Partial<FlowctlUpgradeResult>): UpgradeRunResult {
  return { status: 'ok', result: okUpgradeResult(overrides) }
}

function lastSnapshot(worker: TestWorker): FlowPanelSnapshot {
  const snapshot = postedSnapshots(worker).at(-1)
  if (snapshot === undefined) throw new Error('worker posted no snapshot')
  return snapshot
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
  const localVersionRequests: { flowctlPath: string | null; refresh: boolean }[] = []
  const wslVersionRequests: { distro: string; flowctlPath: string; refresh: boolean }[] = []
  const localUpgradeRequests: { flowctlPath: string | null; target: 'workflow' | 'plugin' }[] = []
  const wslUpgradeRequests: { distro: string; flowctlPath: string }[] = []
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
  const configuredLoadStatusModel =
    options.loadStatusModel ??
    (async (): Promise<LoadedFlowctl> => {
      const failure = options.loadStatusModelError?.()
      if (failure !== null && failure !== undefined) throw failure
      return {
        path: FLOWCTL_PATH,
        directory: FLOWCTL_COPY_DIRECTORY,
        stateDir: FLOWCTL_STATE_DIR,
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
        }
      }
    })
  const loadStatusModelCalls = { value: 0 }
  const loadStatusModel = async (): Promise<LoadedFlowctl> => {
    loadStatusModelCalls.value += 1
    return configuredLoadStatusModel()
  }
  const timers: FakeTimer[] = []
  const currentTime = { value: options.initialTime ?? 2_000 }
  main.setFlowWorkerDepsForTests({
    loadStatusModel,
    runIo,
    copyText: options.copyText ?? (async () => undefined),
    now: () => currentTime.value,
    pluginVersion: options.pluginVersion ?? PLUGIN_VERSION,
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
    },
    runLocalVersion: async (request) => {
      localVersionRequests.push(request)
      return await (options.localVersionResult?.() ?? okVersionResult())
    },
    runWslVersion: async (request) => {
      wslVersionRequests.push(request)
      return (
        options.wslVersionResult?.(request) ??
        okVersionResult({
          workflow: { current: 'v1.3.0-15-gabcdef1', latest: 'v1.4.0', newer: ['v1.4.0'], upgradeCommand: '/flow upgrade workflow' }
        })
      )
    },
    runLocalUpgrade: async (request) => {
      localUpgradeRequests.push(request)
      return (
        options.localUpgradeResult?.(request) ?? {
          status: 'error',
          message: 'upgrade not configured'
        }
      )
    },
    runWslUpgrade: async (request) => {
      wslUpgradeRequests.push(request)
      return (
        options.wslUpgradeResult?.(request) ?? {
          status: 'error',
          message: 'upgrade not configured'
        }
      )
    }
  })
  const host =
    options.host ??
    mockHost({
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
    loadStatusModelCalls,
    statusModelCalls,
    ioPaths,
    currentTime,
    timers,
    modelsByPath,
    maxStatusModelConcurrency,
    wslEnvironmentCalls,
    wslStatusRequests,
    localVersionRequests,
    wslVersionRequests,
    localUpgradeRequests,
    wslUpgradeRequests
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

test('replays a stored snapshot from an older plugin as not yet checked', async () => {
  const stored = storedSnapshot()
  const legacy = stored as unknown as Record<string, unknown>
  legacy.versions = { plugin: '0.1.0', workflow: 'orca-workflow v1.2.0 (0123456)' }
  const { worker } = await mountFlowWorker({ storage: { 'flow.lastSnapshot': stored } })

  const replayed = postedSnapshots(worker)[0]
  assert.deepEqual(replayed?.upgrades, [])
  assert.deepEqual(replayed?.upgradeCheck, { checking: false, checkedAt: null })
  await worker.deactivate()
})

test('drops a stored upgrade job when replaying, since its worker process is gone', async () => {
  const stored = storedSnapshot()
  stored.upgradeJob = { targetId: 'workflow:local', startedAt: 500 }
  const { worker } = await mountFlowWorker({ storage: { 'flow.lastSnapshot': stored } })

  const replayed = postedSnapshots(worker)[0]
  assert.deepEqual(replayed?.upgradeJob, null)
  await worker.deactivate()
})

test('queries local and WSL versions on startup and publishes upgrade rows', async () => {
  const { worker, localVersionRequests, wslVersionRequests, currentTime } = await mountFlowWorker({
    wslEnabled: true
  })

  assert.deepEqual(localVersionRequests, [{ flowctlPath: null, refresh: false }])
  assert.deepEqual(wslVersionRequests, [
    { distro: 'Ubuntu-24.04', flowctlPath: '~/.claude/skills/flow/flowctl.mjs', refresh: false }
  ])
  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(
    fresh.upgrades.map((target) => target.id),
    ['plugin', 'workflow:local', 'workflow:wsl:ubuntu-24.04']
  )
  assert.deepEqual(
    fresh.upgrades.map((target) => target.label),
    ['面板插件（本机）', 'orca-workflow（本机）', 'orca-workflow（WSL · Ubuntu-24.04）']
  )
  assert.deepEqual(upgradeRow(fresh, 'plugin'), {
    id: 'plugin',
    kind: 'plugin',
    hostId: null,
    label: '面板插件（本机）',
    current: `v${PLUGIN_VERSION}`,
    latest: `v${PLUGIN_VERSION}`,
    newer: [],
    upgradable: false,
    note: null,
    error: null,
    manualCommand: null,
    result: null
  })
  assert.deepEqual(upgradeRow(fresh, 'workflow:local'), {
    id: 'workflow:local',
    kind: 'workflow',
    hostId: null,
    label: 'orca-workflow（本机）',
    current: 'v1.4.0',
    latest: 'v1.4.0',
    newer: [],
    upgradable: false,
    note: null,
    error: null,
    manualCommand: null,
    result: null
  })
  assert.deepEqual(upgradeRow(fresh, 'workflow:wsl:ubuntu-24.04'), {
    id: 'workflow:wsl:ubuntu-24.04',
    kind: 'workflow',
    hostId: 'wsl:ubuntu-24.04',
    label: 'orca-workflow（WSL · Ubuntu-24.04）',
    current: 'v1.3.0-15-gabcdef1',
    latest: 'v1.4.0',
    newer: ['v1.4.0'],
    upgradable: true,
    note: null,
    error: null,
    manualCommand: null,
    result: null
  })
  assert.deepEqual(fresh.upgradeCheck, { checking: false, checkedAt: currentTime.value })
  await worker.deactivate()
})

test('marks rows upgradable from upgradeCommand and newer versions', async () => {
  const { worker } = await mountFlowWorker({
    localVersionResult: () =>
      okVersionResult({
        workflow: {
          current: 'v1.4.0',
          latest: 'v1.6.0',
          newer: ['v1.6.0', 'v1.5.1', 'v1.5.0'],
          upgradeCommand: '/flow upgrade workflow'
        },
        plugin: {
          latest: 'v0.6.0',
          newer: ['v0.6.0'],
          upgradeCommand: '/flow upgrade plugin'
        }
      })
  })

  const fresh = postedSnapshots(worker)[0]
  assert.equal(upgradeRow(fresh, 'plugin')?.upgradable, true)
  assert.equal(upgradeRow(fresh, 'workflow:local')?.upgradable, true)
  assert.deepEqual(upgradeRow(fresh, 'workflow:local')?.newer, ['v1.6.0', 'v1.5.1', 'v1.5.0'])
  await worker.deactivate()
})

test('maps dev checkout, old flowctl, and query failure notes per row', async () => {
  const { worker } = await mountFlowWorker({
    wslEnabled: true,
    localVersionResult: () =>
      okVersionResult({
        workflow: {
          current: 'v1.4.1-3-g9f2c1aa',
          devCheckout: true,
          note: '开发检出，请手动 git 管理'
        }
      }),
    wslVersionResult: () => ({ status: 'error', message: 'network unreachable' })
  })

  const fresh = postedSnapshots(worker)[0]
  const local = upgradeRow(fresh, 'workflow:local')
  assert.equal(local?.note, '开发检出，请手动 git 管理')
  assert.equal(local?.upgradable, false)
  assert.equal(upgradeRow(fresh, 'workflow:wsl:ubuntu-24.04')?.error, 'network unreachable')
  assert.equal(upgradeRow(fresh, 'workflow:wsl:ubuntu-24.04')?.upgradable, false)
  // One host failing does not take the other rows down.
  assert.equal(upgradeRow(fresh, 'plugin')?.current, `v${PLUGIN_VERSION}`)
  assert.equal(upgradeRow(fresh, 'workflow:local')?.current, 'v1.4.1-3-g9f2c1aa')
  await worker.deactivate()
})

test('marks flowctl without a version command as too old', async () => {
  const { worker } = await mountFlowWorker({
    localVersionResult: () => ({ status: 'unsupported' })
  })

  const fresh = postedSnapshots(worker)[0]
  const local = upgradeRow(fresh, 'workflow:local')
  assert.equal(local?.note, '需要 orca-workflow v1.4.0 以上才能在面板查询和升级')
  assert.equal(local?.error, null)
  assert.equal(local?.upgradable, false)
  assert.equal(
    upgradeRow(fresh, 'plugin')?.note,
    '需要 orca-workflow v1.4.0 以上才能在面板查询和升级'
  )
  await worker.deactivate()
})

test('re-queries versions after the six hour interval', async () => {
  const { worker, timers, currentTime, localVersionRequests } = await mountFlowWorker()
  assert.deepEqual(localVersionRequests, [{ flowctlPath: null, refresh: false }])

  currentTime.value = 62_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === 62_000))
  assert.equal(localVersionRequests.length, 1)

  currentTime.value = 62_000 + 6 * 60 * 60 * 1000 + 1_000
  timers[0]?.callback()
  await until(() =>
    postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === currentTime.value)
  )
  await until(() => localVersionRequests.length === 2)
  assert.deepEqual(localVersionRequests[1], { flowctlPath: null, refresh: false })
  await worker.deactivate()
})

test('flow.checkUpdates refreshes every host and answers checking until done', async () => {
  const { worker, currentTime, localVersionRequests } = await mountFlowWorker()

  const immediate = (await worker.request('flow.checkUpdates')) as FlowPanelSnapshot
  assert.equal(immediate.upgradeCheck.checking, true)
  assert.equal(immediate.upgradeCheck.checkedAt, currentTime.value)

  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeCheck.checking === false &&
        snapshot.upgradeCheck.checkedAt === currentTime.value
    )
  )
  assert.deepEqual(localVersionRequests, [
    { flowctlPath: null, refresh: false },
    { flowctlPath: null, refresh: true }
  ])
  const completed = postedSnapshots(worker).at(-1)
  assert.deepEqual(completed?.upgradeCheck, { checking: false, checkedAt: currentTime.value })
  await worker.deactivate()
})

test('queues a forced refresh when a version check is already running', async () => {
  const startupCheck = deferredVersion()
  let versionCalls = 0
  const { worker, localVersionRequests } = await mountFlowWorker({
    waitForInitialRefresh: false,
    localVersionResult: () => {
      versionCalls += 1
      return versionCalls === 1 ? startupCheck.promise : okVersionResult()
    }
  })
  await until(() => localVersionRequests.length === 1)
  assert.deepEqual(localVersionRequests[0], { flowctlPath: null, refresh: false })

  const immediate = (await worker.request('flow.checkUpdates')) as FlowPanelSnapshot
  assert.equal(immediate.upgradeCheck.checking, true)

  startupCheck.resolve(okVersionResult())
  await until(() => localVersionRequests.length === 2)
  assert.deepEqual(localVersionRequests[1], { flowctlPath: null, refresh: true })
  await until(() =>
    postedSnapshots(worker).some((snapshot) => snapshot.upgradeCheck.checking === false)
  )
  await worker.deactivate()
})

test('keeps the plugin row when Windows has no local flowctl', async () => {
  const { worker, localUpgradeRequests } = await mountFlowWorker({
    wslEnabled: true,
    loadStatusModelError: () => new Error('import failed: not a module'),
    wslVersionResult: (request) =>
      request.distro === 'Ubuntu-24.04'
        ? okVersionResult({
            workflow: { current: 'v1.3.0', latest: 'v1.4.0', newer: ['v1.4.0'], upgradeCommand: '/flow upgrade workflow' },
            plugin: { current: null, latest: 'v0.6.0', location: 'windows', note: '面板插件在 Windows 侧，无法读取' }
          })
        : { status: 'error', message: 'not queried' }
  })

  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(fresh.upgrades.map((target) => target.id), [
    'plugin',
    'workflow:wsl:ubuntu-24.04'
  ])
  assert.deepEqual(upgradeRow(fresh, 'plugin'), {
    id: 'plugin',
    kind: 'plugin',
    hostId: null,
    label: '面板插件（本机）',
    current: `v${PLUGIN_VERSION}`,
    latest: 'v0.6.0',
    newer: [],
    upgradable: true,
    note: null,
    error: null,
    manualCommand: 'orca plugin update allanpk716.flow',
    result: null
  })
  // The panel only offers the copyable manual command; the worker refuses a plugin upgrade too.
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: false,
    reason: '目标不可升级'
  })
  assert.deepEqual(localUpgradeRequests, [])
  await worker.deactivate()
})

test('keeps the plugin row when local flowctl is missing outside Windows', async () => {
  const { worker, localVersionRequests } = await mountFlowWorker({
    loadStatusModelError: () => new Error('import failed: not a module')
  })

  assert.deepEqual(localVersionRequests, [])
  const fresh = postedSnapshots(worker).at(-1)
  assert.deepEqual(fresh?.upgrades.map((target) => target.id), ['plugin'])
  const plugin = upgradeRow(fresh as FlowPanelSnapshot, 'plugin')
  assert.equal(plugin?.current, `v${PLUGIN_VERSION}`)
  assert.equal(plugin?.latest, null)
  assert.equal(plugin?.manualCommand, null)
  assert.equal(plugin?.error, null)
  await worker.deactivate()
})

test('skips the WSL version row when the environment has no projects', async () => {
  const { worker, wslVersionRequests } = await mountFlowWorker({
    wslEnabled: true,
    wslRepositoriesByHostId: new Map([['wsl:ubuntu-24.04', []]])
  })

  assert.deepEqual(wslVersionRequests, [])
  const fresh = postedSnapshots(worker)[0]
  assert.deepEqual(
    fresh.upgrades.map((target) => target.id),
    ['plugin', 'workflow:local']
  )
  await worker.deactivate()
})

test('runs a local workflow upgrade, re-reads its version, and refreshes its host', async () => {
  const localUpgradeRequests: { flowctlPath: string | null; target: 'workflow' | 'plugin' }[] = []
  let versionCalls = 0
  const { worker, localVersionRequests, statusModelCalls, currentTime } = await mountFlowWorker({
    localVersionResult: () => {
      versionCalls += 1
      return versionCalls === 1
        ? okVersionResult({
            workflow: {
              current: 'v1.4.0',
              latest: 'v1.6.0',
              newer: ['v1.6.0'],
              upgradeCommand: '/flow upgrade workflow'
            }
          })
        : okVersionResult({ workflow: { current: 'v1.6.0', latest: 'v1.6.0' } })
    },
    localUpgradeResult: (request) => {
      localUpgradeRequests.push(request)
      return okUpgradeRun({ from: 'v1.4.0', to: 'v1.6.0' })
    }
  })
  assert.equal(statusModelCalls.length, 2)

  currentTime.value = 3_000
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() => localUpgradeRequests.length === 1)
  assert.deepEqual(localUpgradeRequests, [{ flowctlPath: null, target: 'workflow' }])

  await until(() =>
    postedSnapshots(worker).some((snapshot) => snapshot.upgradeJob?.targetId === 'workflow:local')
  )
  const running = postedSnapshots(worker).find((snapshot) => snapshot.upgradeJob !== null)
  assert.deepEqual(running?.upgradeJob, {
    targetId: 'workflow:local',
    startedAt: currentTime.value
  })

  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null && upgradeRow(snapshot, 'workflow:local')?.result != null
    )
  )
  const done = lastSnapshot(worker)
  assert.deepEqual(upgradeRow(done, 'workflow:local')?.result, {
    status: 'upgraded',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: null,
    rollback: null,
    approval: null,
    at: currentTime.value
  })
  assert.equal(upgradeRow(done, 'workflow:local')?.current, 'v1.6.0')
  assert.equal(upgradeRow(done, 'workflow:local')?.upgradable, false)
  assert.deepEqual(localVersionRequests, [
    { flowctlPath: null, refresh: false },
    { flowctlPath: null, refresh: false }
  ])
  await until(() => statusModelCalls.length === 4)
  await worker.deactivate()
})

test('keeps the last loaded flowctl while a local workflow upgrade replaces its files', async () => {
  const upgrade = deferredUpgrade()
  let versionCalls = 0
  const { worker, currentTime, loadStatusModelCalls, statusModelCalls } = await mountFlowWorker({
    localVersionResult: () => {
      versionCalls += 1
      return versionCalls === 1
        ? okVersionResult({
            workflow: {
              current: 'v1.4.0',
              latest: 'v1.6.0',
              newer: ['v1.6.0'],
              upgradeCommand: '/flow upgrade workflow'
            }
          })
        : okVersionResult({ workflow: { current: 'v1.6.0', latest: 'v1.6.0' } })
    },
    localUpgradeResult: () => upgrade.promise
  })
  const loadsBeforeUpgrade = loadStatusModelCalls.value
  assert.equal(statusModelCalls.length, 2)

  currentTime.value = 3_000
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some((snapshot) => snapshot.upgradeJob?.targetId === 'workflow:local')
  )

  // checkout/install are replacing the very files the loader would import, so this round
  // must keep the last loaded module instead of reading a half-written flowctl.
  currentTime.value = 4_000
  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === 4_000))
  assert.equal(loadStatusModelCalls.value, loadsBeforeUpgrade)

  upgrade.resolve(okUpgradeRun({ from: 'v1.4.0', to: 'v1.6.0' }))
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null && upgradeRow(snapshot, 'workflow:local')?.result != null
    )
  )
  await until(() => statusModelCalls.length === 4)
  assert.equal(loadStatusModelCalls.value, loadsBeforeUpgrade + 1)
  await worker.deactivate()
})

test('a version check that finishes after an upgrade keeps the upgraded row', async () => {
  const staleCheck = deferredVersion()
  let versionCalls = 0
  const stale = okVersionResult({
    workflow: {
      current: 'v1.4.0',
      latest: 'v1.6.0',
      newer: ['v1.6.0'],
      upgradeCommand: '/flow upgrade workflow'
    }
  })
  const { worker, currentTime, localVersionRequests } = await mountFlowWorker({
    localVersionResult: () => {
      versionCalls += 1
      if (versionCalls === 1) return stale
      if (versionCalls === 2) return staleCheck.promise
      return okVersionResult({ workflow: { current: 'v1.6.0', latest: 'v1.6.0' } })
    },
    localUpgradeResult: () => okUpgradeRun({ from: 'v1.4.0', to: 'v1.6.0' })
  })

  currentTime.value = 3_000
  const immediate = (await worker.request('flow.checkUpdates')) as FlowPanelSnapshot
  assert.equal(immediate.upgradeCheck.checking, true)
  assert.equal(localVersionRequests.length, 2)

  // The check is still in flight when the upgrade finishes and re-queries the new version.
  currentTime.value = 4_000
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null && upgradeRow(snapshot, 'workflow:local')?.result != null
    )
  )
  assert.equal(localVersionRequests.length, 3)

  staleCheck.resolve(stale)
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeCheck.checking === false &&
        upgradeRow(snapshot, 'workflow:local')?.result != null
    )
  )
  const done = lastSnapshot(worker)
  assert.equal(upgradeRow(done, 'workflow:local')?.current, 'v1.6.0')
  assert.equal(upgradeRow(done, 'workflow:local')?.upgradable, false)
  await worker.deactivate()
})

test('runs and force-retries a WSL workflow upgrade in its distribution', async () => {
  const wslUpgradeRequests: { distro: string; flowctlPath: string; force?: boolean }[] = []
  let wslVersionCalls = 0
  let upgradeRuns = 0
  const { worker, wslVersionRequests, wslStatusRequests, statusModelCalls, currentTime } =
    await mountFlowWorker({
      wslEnabled: true,
      wslVersionResult: () => {
        wslVersionCalls += 1
        return wslVersionCalls <= 2
          ? okVersionResult({
              workflow: {
                current: 'v1.3.0',
                latest: 'v1.6.0',
                newer: ['v1.6.0'],
                upgradeCommand: '/flow upgrade workflow'
              }
            })
          : okVersionResult({ workflow: { current: 'v1.6.0', latest: 'v1.6.0' } })
      },
      wslUpgradeResult: (request) => {
        wslUpgradeRequests.push(request)
        upgradeRuns += 1
        return upgradeRuns === 1
          ? okUpgradeRun({
              status: 'refused',
              from: 'v1.3.0',
              to: 'v1.6.0',
              reason: '本机还有 Flow 在跑：#118；确认要升级请加 --force'
            })
          : okUpgradeRun({ from: 'v1.3.0', to: 'v1.6.0' })
      }
    })
  assert.equal(statusModelCalls.length, 2)
  assert.equal(wslStatusRequests.length, 1)

  currentTime.value = 3_000
  assert.deepEqual(
    await worker.request('flow.upgrade', { targetId: 'workflow:wsl:ubuntu-24.04' }),
    { accepted: true, reason: null }
  )
  await until(() => wslUpgradeRequests.length === 1)
  assert.deepEqual(wslUpgradeRequests, [
    { distro: 'Ubuntu-24.04', flowctlPath: '~/.claude/skills/flow/flowctl.mjs' }
  ])

  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null &&
        upgradeRow(snapshot, 'workflow:wsl:ubuntu-24.04')?.result?.forceable === true
    )
  )
  currentTime.value = 4_000
  assert.deepEqual(
    await worker.request('flow.upgrade', {
      targetId: 'workflow:wsl:ubuntu-24.04',
      force: true
    }),
    { accepted: true, reason: null }
  )
  await until(() => wslUpgradeRequests.length === 2)
  assert.deepEqual(wslUpgradeRequests, [
    { distro: 'Ubuntu-24.04', flowctlPath: '~/.claude/skills/flow/flowctl.mjs' },
    {
      distro: 'Ubuntu-24.04',
      flowctlPath: '~/.claude/skills/flow/flowctl.mjs',
      force: true
    }
  ])

  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null &&
        upgradeRow(snapshot, 'workflow:wsl:ubuntu-24.04')?.result?.status === 'upgraded'
    )
  )
  const done = lastSnapshot(worker)
  assert.deepEqual(upgradeRow(done, 'workflow:wsl:ubuntu-24.04')?.result, {
    status: 'upgraded',
    from: 'v1.3.0',
    to: 'v1.6.0',
    reason: null,
    rollback: null,
    approval: null,
    at: 4_000
  })
  assert.equal(upgradeRow(done, 'workflow:wsl:ubuntu-24.04')?.current, 'v1.6.0')
  assert.equal(upgradeRow(done, 'workflow:wsl:ubuntu-24.04')?.upgradable, false)
  assert.deepEqual(wslVersionRequests.map((request) => request.refresh), [false, false, false])
  await until(() => wslStatusRequests.length === 3)
  assert.equal(statusModelCalls.length, 2)
  await worker.deactivate()
})

test('pauses the upgrading host while other hosts keep refreshing', async () => {
  const upgrade = deferredUpgrade()
  let versionCalls = 0
  const {
    worker,
    timers,
    currentTime,
    statusModelCalls,
    wslStatusRequests,
    localVersionRequests,
    wslVersionRequests
  } = await mountFlowWorker({
    wslEnabled: true,
    localVersionResult: () => {
      versionCalls += 1
      return versionCalls === 1
        ? okVersionResult({
            workflow: {
              current: 'v1.4.0',
              latest: 'v1.6.0',
              newer: ['v1.6.0'],
              upgradeCommand: '/flow upgrade workflow'
            }
          })
        : okVersionResult({ workflow: { current: 'v1.6.0', latest: 'v1.6.0' } })
    },
    localUpgradeResult: () => upgrade.promise
  })
  assert.equal(statusModelCalls.length, 2)
  assert.equal(wslStatusRequests.length, 1)
  assert.deepEqual(localVersionRequests, [{ flowctlPath: null, refresh: false }])

  currentTime.value = 3_000
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some((snapshot) => snapshot.upgradeJob?.targetId === 'workflow:local')
  )

  // Manual refresh: the local projects stay out of the round, the WSL host refreshes.
  currentTime.value = 4_000
  await worker.request('flow.refresh')
  await until(() => postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === 4_000))
  assert.equal(statusModelCalls.length, 2)
  assert.equal(wslStatusRequests.length, 2)

  // Agent events for the paused host do not reach statusModel either.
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
  // The event is still inside the 15 second minimum interval, so it waits in its own timer.
  const eventTimer = timers.find((timer) => timer.ms === 11_000)
  assert.ok(eventTimer !== undefined)
  currentTime.value = 18_000
  eventTimer.callback()
  await until(() => postedSnapshots(worker).some((snapshot) => snapshot.refreshedAt === 18_000))
  assert.equal(statusModelCalls.length, 2)

  // A version check keeps the upgrading host's last known row instead of reading half-updated files.
  await worker.request('flow.checkUpdates')
  await until(() => wslVersionRequests.length === 2)
  assert.deepEqual(localVersionRequests, [{ flowctlPath: null, refresh: false }])

  currentTime.value = 8_000
  upgrade.resolve(okUpgradeRun({ from: 'v1.4.0', to: 'v1.6.0' }))
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null && upgradeRow(snapshot, 'workflow:local')?.result != null
    )
  )
  await until(() => statusModelCalls.length === 4)
  await worker.deactivate()
})

test('runs a plugin upgrade after recording pending state, then shows the result and clears it', async () => {
  const upgradablePlugin = () =>
    okVersionResult({
      plugin: {
        current: `v${PLUGIN_VERSION}`,
        latest: 'v0.6.0',
        newer: ['v0.6.0'],
        upgradeCommand: '/flow upgrade plugin'
      }
    })
  let recordWhenUpgradeRan: unknown
  let hostRef: MockHost | null = null
  const { worker, host, localUpgradeRequests, currentTime } = await mountFlowWorker({
    localVersionResult: upgradablePlugin,
    localUpgradeResult: () => {
      recordWhenUpgradeRan = hostRef?.data().storage['pendingPluginUpgrade']
      return okUpgradeRun({
        status: 'approval_required',
        from: `v${PLUGIN_VERSION}`,
        to: 'v0.6.0',
        reason: '新版本申请了新的权限',
        approval: {
          access: ['workspace:read', 'workspace:write'],
          command: 'orca plugin update allanpk716.flow --approve 8f3c9a21'
        }
      })
    }
  })
  hostRef = host

  currentTime.value = 3_000
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() => localUpgradeRequests.length === 1)
  assert.deepEqual(localUpgradeRequests, [{ flowctlPath: null, target: 'plugin' }])
  // The pending record is in storage before the upgrade command starts, so a reload can reconcile it.
  assert.deepEqual(recordWhenUpgradeRan, {
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    startedAt: 3_000
  })

  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => snapshot.upgradeJob === null && upgradeRow(snapshot, 'plugin')?.result != null
    )
  )
  const done = lastSnapshot(worker)
  assert.deepEqual(upgradeRow(done, 'plugin')?.result, {
    status: 'approval_required',
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    reason: '新版本申请了新的权限',
    rollback: null,
    approval: {
      access: ['workspace:read', 'workspace:write'],
      command: 'orca plugin update allanpk716.flow --approve 8f3c9a21'
    },
    at: 3_000
  })
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)
  await worker.deactivate()
})

test('clears the pending plugin record when the old worker sees results without a reload', async () => {
  const upgradablePlugin = () =>
    okVersionResult({
      plugin: {
        current: `v${PLUGIN_VERSION}`,
        latest: 'v0.6.0',
        newer: ['v0.6.0'],
        upgradeCommand: '/flow upgrade plugin'
      }
    })
  const runs: UpgradeRunResult[] = [
    { status: 'ok', result: okUpgradeResult({ status: 'up-to-date', from: `v${PLUGIN_VERSION}`, to: 'v0.6.0' }) },
    { status: 'error', message: '升级超时：10 分钟' },
    { status: 'ok', result: okUpgradeResult({ status: 'refused', from: `v${PLUGIN_VERSION}`, to: 'v0.6.0', reason: '面板插件未安装' }) }
  ]
  const { worker, host } = await mountFlowWorker({
    localVersionResult: upgradablePlugin,
    localUpgradeResult: () => runs.shift() ?? { status: 'error', message: 'no run left' }
  })

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'plugin')?.result?.status === 'up-to-date'
    )
  )
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'plugin')?.result?.status === 'failed'
    )
  )
  const done = lastSnapshot(worker)
  assert.equal(upgradeRow(done, 'plugin')?.result?.reason, '升级超时：10 分钟')
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'plugin')?.result?.status === 'refused'
    )
  )
  const refused = lastSnapshot(worker)
  assert.equal(upgradeRow(refused, 'plugin')?.result?.status, 'refused')
  assert.equal(upgradeRow(refused, 'plugin')?.result?.reason, '面板插件未安装')
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)
  await worker.deactivate()
})

test('a reloaded worker shows the plugin upgrade result from the shared pending record', async () => {
  const upgradablePlugin = () =>
    okVersionResult({
      plugin: {
        current: `v${PLUGIN_VERSION}`,
        latest: 'v0.6.0',
        newer: ['v0.6.0'],
        upgradeCommand: '/flow upgrade plugin'
      }
    })
  const first = await mountFlowWorker({
    localVersionResult: upgradablePlugin,
    localUpgradeResult: () => okUpgradeRun({ from: `v${PLUGIN_VERSION}`, to: 'v0.6.0' })
  })
  first.currentTime.value = 3_000
  assert.deepEqual(await first.worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(first.worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null && upgradeRow(snapshot, 'plugin')?.result != null
    )
  )
  // The old worker answered「upgraded」, but the record stays for the reloaded worker's display.
  assert.deepEqual(first.host.data().storage['pendingPluginUpgrade'], {
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    startedAt: 3_000
  })
  await first.worker.deactivate()

  const second = await mountFlowWorker({
    host: first.host,
    initialTime: 4_000,
    pluginVersion: '0.6.0',
    localVersionResult: () =>
      okVersionResult({ plugin: { current: 'v0.6.0', latest: 'v0.6.0', newer: [] } })
  })
  assert.equal(second.host.data().storage['pendingPluginUpgrade'], undefined)
  await until(() =>
    postedSnapshots(second.worker).some(
      (snapshot) => upgradeRow(snapshot, 'plugin')?.result?.status === 'upgraded'
    )
  )
  const done = lastSnapshot(second.worker)
  assert.deepEqual(upgradeRow(done, 'plugin')?.result, {
    status: 'upgraded',
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    reason: null,
    rollback: null,
    approval: null,
    at: 4_000
  })
  assert.equal(upgradeRow(done, 'plugin')?.current, 'v0.6.0')
  await second.worker.deactivate()
})

test('marks a pending plugin upgrade unknown when the reload deadline has passed', async () => {
  const startedAt = 2_000 - 11 * 60 * 1000
  const { worker, host } = await mountFlowWorker({
    storage: {
      pendingPluginUpgrade: { from: `v${PLUGIN_VERSION}`, to: 'v0.6.0', startedAt }
    }
  })
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)
  const done = lastSnapshot(worker)
  assert.deepEqual(upgradeRow(done, 'plugin')?.result, {
    status: 'unknown',
    from: null,
    to: null,
    reason: null,
    rollback: null,
    approval: null,
    at: 2_000
  })
  assert.equal(done.upgradeJob, null)
  await worker.deactivate()
})

test('keeps a pending plugin upgrade in progress until the ten minute deadline', async () => {
  const startedAt = 2_000 - 4 * 60 * 1000
  const { worker, host, timers, currentTime } = await mountFlowWorker({
    storage: {
      pendingPluginUpgrade: { from: `v${PLUGIN_VERSION}`, to: 'v0.6.0', startedAt }
    }
  })
  // Under ten minutes the row stays upgrading and the record stays for the reloaded worker.
  const running = lastSnapshot(worker)
  assert.deepEqual(running.upgradeJob, { targetId: 'plugin', startedAt })
  assert.deepEqual(host.data().storage['pendingPluginUpgrade'], {
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    startedAt
  })

  const deadline = timers.find((timer) => timer.ms === 6 * 60 * 1000)
  assert.ok(deadline !== undefined)
  currentTime.value = startedAt + 10 * 60 * 1000
  deadline.callback()
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        snapshot.upgradeJob === null &&
        upgradeRow(snapshot, 'plugin')?.result?.status === 'unknown'
    )
  )
  assert.equal(host.data().storage['pendingPluginUpgrade'], undefined)
  await worker.deactivate()
})

test('rejects upgrade requests for busy, missing, or non-upgradable targets', async () => {
  const upgrade = deferredUpgrade()
  const { worker } = await mountFlowWorker({
    localVersionResult: () =>
      okVersionResult({
        workflow: {
          current: 'v1.4.0',
          latest: 'v1.6.0',
          newer: ['v1.6.0'],
          upgradeCommand: '/flow upgrade workflow'
        }
      }),
    localUpgradeResult: () => upgrade.promise
  })

  // Missing and non-upgradable targets are refused before any job starts.
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:wsl:missing' }), {
    accepted: false,
    reason: '目标不可升级'
  })
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: false,
    reason: '目标不可升级'
  })
  assert.deepEqual(
    await worker.request('flow.upgrade', { targetId: 'workflow:local', force: true }),
    {
      accepted: false,
      reason: '当前状态不能强制升级'
    }
  )
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: false,
    reason: '已有升级任务在运行'
  })

  upgrade.resolve({ status: 'error', message: '升级超时：10 分钟' })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'workflow:local')?.result?.status === 'failed'
    )
  )
  const done = lastSnapshot(worker)
  assert.equal(upgradeRow(done, 'workflow:local')?.result?.reason, '升级超时：10 分钟')
  assert.equal(upgradeRow(done, 'workflow:local')?.result?.rollback, null)
  await worker.deactivate()
})

test('maps forceable refusals and accepts a forced workflow retry', async () => {
  const runs: UpgradeRunResult[] = [
    {
      status: 'ok',
      result: okUpgradeResult({
        status: 'refused',
        from: 'v1.4.0',
        to: 'v1.6.0',
        reason: '本机还有 Flow 在跑：#118（~/orca/flow-orca-plugin）；确认要升级请加 --force'
      })
    },
    {
      status: 'ok',
      result: okUpgradeResult({ status: 'up-to-date', from: 'v1.4.0', to: 'v1.6.0' })
    }
  ]
  const upgradable = () =>
    okVersionResult({
      workflow: {
        current: 'v1.4.0',
        latest: 'v1.6.0',
        newer: ['v1.6.0'],
        upgradeCommand: '/flow upgrade workflow'
      }
    })
  const { worker, localUpgradeRequests } = await mountFlowWorker({
    localVersionResult: upgradable,
    localUpgradeResult: () => runs.shift() ?? { status: 'error', message: 'no run left' }
  })

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'workflow:local')?.result?.status === 'refused'
    )
  )
  const refused = lastSnapshot(worker)
  assert.equal(
    upgradeRow(refused, 'workflow:local')?.result?.reason,
    '本机还有 Flow 在跑：#118（~/orca/flow-orca-plugin）；确认要升级请加 --force'
  )
  assert.equal(upgradeRow(refused, 'workflow:local')?.result?.forceable, true)
  assert.deepEqual(localUpgradeRequests, [{ flowctlPath: null, target: 'workflow' }])

  assert.deepEqual(
    await worker.request('flow.upgrade', { targetId: 'workflow:local', force: true }),
    {
      accepted: true,
      reason: null
    }
  )
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) => upgradeRow(snapshot, 'workflow:local')?.result?.status === 'up-to-date'
    )
  )
  assert.deepEqual(localUpgradeRequests, [
    { flowctlPath: null, target: 'workflow' },
    { flowctlPath: null, target: 'workflow', force: true }
  ])
  const upToDate = lastSnapshot(worker)
  assert.deepEqual(upgradeRow(upToDate, 'workflow:local')?.result?.to, 'v1.6.0')
  assert.equal('forceable' in (upgradeRow(upToDate, 'workflow:local')?.result ?? {}), false)

  assert.deepEqual(
    await worker.request('flow.upgrade', { targetId: 'workflow:local', force: true }),
    {
      accepted: false,
      reason: '当前状态不能强制升级'
    }
  )
  await worker.deactivate()
})

test('does not mark non-forceable refusals or plugin results as forceable', async () => {
  let workflowRefusals = 0
  const { worker, localUpgradeRequests } = await mountFlowWorker({
    localVersionResult: () =>
      okVersionResult({
        workflow: {
          current: 'v1.4.0',
          latest: 'v1.6.0',
          newer: ['v1.6.0'],
          upgradeCommand: '/flow upgrade workflow'
        },
        plugin: {
          current: `v${PLUGIN_VERSION}`,
          latest: 'v0.6.0',
          newer: ['v0.6.0'],
          upgradeCommand: '/flow upgrade plugin'
        }
      }),
    localUpgradeResult: (request) => {
      if (request.target === 'plugin') {
        return okUpgradeRun({
          status: 'refused',
          from: `v${PLUGIN_VERSION}`,
          to: 'v0.6.0',
          reason: '插件拒绝升级；确认要升级请加 --force'
        })
      }
      workflowRefusals += 1
      return workflowRefusals === 1
        ? okUpgradeRun({
            status: 'refused',
            from: 'v1.4.0',
            to: 'v1.6.0',
            reason: '工作区有未提交改动，不升级'
          })
        : okUpgradeRun({
            status: 'refused',
            from: 'v1.4.1-3-g9f2c1aa',
            to: 'v1.6.0',
            reason: '这是开发检出（HEAD 有未进入发布版本的提交），不升级；请手动 git checkout'
          })
    }
  })

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        upgradeRow(snapshot, 'workflow:local')?.result?.reason === '工作区有未提交改动，不升级'
    )
  )
  const workflowRefused = lastSnapshot(worker)
  assert.equal(
    'forceable' in (upgradeRow(workflowRefused, 'workflow:local')?.result ?? {}),
    false
  )

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'workflow:local' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        upgradeRow(snapshot, 'workflow:local')?.result?.reason ===
        '这是开发检出（HEAD 有未进入发布版本的提交），不升级；请手动 git checkout'
    )
  )
  const developmentRefused = lastSnapshot(worker)
  assert.equal(
    'forceable' in (upgradeRow(developmentRefused, 'workflow:local')?.result ?? {}),
    false
  )

  assert.deepEqual(await worker.request('flow.upgrade', { targetId: 'plugin' }), {
    accepted: true,
    reason: null
  })
  await until(() =>
    postedSnapshots(worker).some(
      (snapshot) =>
        upgradeRow(snapshot, 'plugin')?.result?.reason === '插件拒绝升级；确认要升级请加 --force'
    )
  )
  const pluginRefused = lastSnapshot(worker)
  assert.equal('forceable' in (upgradeRow(pluginRefused, 'plugin')?.result ?? {}), false)
  assert.deepEqual(
    await worker.request('flow.upgrade', { targetId: 'plugin', force: true }),
    {
      accepted: false,
      reason: '当前状态不能强制升级'
    }
  )
  assert.deepEqual(localUpgradeRequests, [
    { flowctlPath: null, target: 'workflow' },
    { flowctlPath: null, target: 'workflow' },
    { flowctlPath: null, target: 'plugin' }
  ])
  await worker.deactivate()
})

test('keeps the snapshot plugin version aligned with the manifest', async () => {
  const { worker } = await mountFlowWorker()
  const manifest = JSON.parse(
    await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8')
  ) as { version?: unknown }

  assert.equal(typeof manifest.version, 'string')
  const fresh = postedSnapshots(worker)[0]
  assert.equal(upgradeRow(fresh, 'plugin')?.current, `v${String(manifest.version)}`)
  await worker.deactivate()
})

test('answers the initial snapshot with no upgrade rows yet', async () => {
  const deferred = deferredModel()
  const { worker } = await mountFlowWorker({
    modelsByPath: new Map<string, () => StatusModel | Promise<StatusModel>>([
      ['/repos/alpha-repo', () => deferred.promise],
      ['/repos/beta-repo', emptyModel]
    ]),
    waitForInitialRefresh: false
  })

  const initial = (await worker.request('flow.getState')) as FlowPanelSnapshot
  assert.deepEqual(initial.upgrades, [])
  assert.deepEqual(initial.upgradeCheck, { checking: false, checkedAt: null })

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

test('passes the copied graph\'s private state dir so refreshes cannot write shared flowctl state', async () => {
  const { worker, statusModelCalls } = await mountFlowWorker()

  assert.equal(statusModelCalls.length, 2)
  for (const call of statusModelCalls) {
    assert.equal(call.stateDir, FLOWCTL_STATE_DIR)
  }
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
  assert.deepEqual(
    fresh.upgrades.map((target) => [target.id, target.current]),
    [
      ['plugin', `v${PLUGIN_VERSION}`],
      ['workflow:local', 'v1.4.0'],
      ['workflow:wsl:ubuntu-24.04', 'v1.3.0-15-gabcdef1']
    ]
  )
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
  assert.deepEqual(fresh.upgrades.map((target) => target.id), ['plugin'])
  assert.equal(upgradeRow(fresh, 'plugin')?.current, `v${PLUGIN_VERSION}`)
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
  assert.deepEqual(
    postedSnapshots(worker)[0]?.upgrades.map((target) => target.id),
    ['plugin', 'workflow:local']
  )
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
