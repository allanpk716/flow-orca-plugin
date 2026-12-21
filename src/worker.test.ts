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
import type {
  FlowPanelSnapshot,
  ProjectSection,
  StatusModel,
  StatusModelFn,
  StatusModelOptions,
  StatusIo
} from './protocol'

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

function emptyModel(): StatusModel {
  return statusModelFixture()
}

function storedSnapshot(): FlowPanelSnapshot {
  const section: ProjectSection = {
    projectId: 'p-alpha',
    name: 'alpha-repo',
    path: '/repos/alpha-repo',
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
    })
  }
  return {
    refreshedAt: 1_000,
    refreshing: false,
    error: null,
    flowctlPath: '/old/flowctl.mjs',
    totals: { projects: 1, actions: 0, running: 1 },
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
  modelsByPath: Map<string, () => StatusModel>
}

interface HarnessOptions {
  storage?: Record<string, unknown>
  loadStatusModel?: () => Promise<{ path: string; statusModel: StatusModelFn }>
  copyText?: (text: string) => Promise<void>
  projects?: ProjectRow[]
  projectListResult?: () => { projects: ProjectRow[]; truncated: boolean }
  modelsByPath?: Map<string, () => StatusModel>
}

async function mountFlowWorker(options: HarnessOptions = {}): Promise<WorkerHarness> {
  const statusModelCalls: StatusModelOptions[] = []
  const ioPaths: string[] = []
  const projectByGh = new Map<StatusIo['gh'], string>()
  const modelsByPath =
    options.modelsByPath ??
    new Map<string, () => StatusModel>([
      ['/repos/alpha-repo', activeModel],
      ['/repos/beta-repo', emptyModel]
    ])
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
    (async () => ({
      path: FLOWCTL_PATH,
      statusModel: async (io: StatusModelOptions) => {
        statusModelCalls.push(io)
        const projectPath = projectByGh.get(io.gh)
        const factory = modelsByPath.get(projectPath ?? '')
        if (factory === undefined) {
          throw new Error(`unexpected project path ${String(projectPath)}`)
        }
        return factory()
      }
    }))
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
    }
  })
  const host = mockHost({
    storage: options.storage as Record<string, never> | undefined,
    results: {
      'project.list':
        options.projectListResult ?? (() => ({ projects: options.projects ?? PROJECTS, truncated: false })),
      'workspace.list': () => ({ workspaces: WORKSPACES, truncated: false })
    }
  })
  const worker = await mountWorker(main, { host })
  return { worker, host, statusModelCalls, ioPaths, currentTime, timers, modelsByPath }
}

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

test('only counts local git projects and calls statusModel per project with cleanup:false', async () => {
  const { worker, statusModelCalls, ioPaths } = await mountFlowWorker()

  assert.deepEqual(ioPaths, ['/repos/alpha-repo', '/repos/beta-repo'])
  assert.equal(statusModelCalls.length, 2)
  for (const call of statusModelCalls) {
    assert.equal(call.cleanup, false)
    assert.equal(typeof call.gh, 'function')
    assert.equal(typeof call.git, 'function')
    assert.equal(typeof call.orca, 'function')
  }
  assert.equal(worker.posts[0]?.event, 'flow.changed')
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

test('refreshes on a 30 second timer and stops it on deactivate', async () => {
  const { worker, timers, currentTime, statusModelCalls } = await mountFlowWorker()
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, 30_000)

  currentTime.value = 32_000
  timers[0]?.callback()
  await until(() => postedSnapshots(worker).length >= 2)
  const ticked = postedSnapshots(worker)[1]
  assert.equal(ticked.refreshedAt, 32_000)
  assert.equal(statusModelCalls.length, 4)
  await until(() => timers.length === 1)
  assert.equal(timers[0]?.ms, 30_000)

  await worker.deactivate()
  assert.equal(timers.length, 0)
})

test('getState answers the current snapshot without refreshing', async () => {
  const { worker, statusModelCalls } = await mountFlowWorker()
  const current = (await worker.request('flow.getState')) as FlowPanelSnapshot
  assert.deepEqual(current, postedSnapshots(worker)[0])
  assert.equal(statusModelCalls.length, 2)
  await worker.deactivate()
})
