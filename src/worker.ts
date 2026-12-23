import type { JsonValue } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  aggregateSnapshot,
  localGitProjects,
  parseSnapshot,
  workspaceRecords,
  type ProjectRecord,
  type ProjectRefreshInput,
  type WorkspaceRecord
} from './aggregate'
import { copyText as defaultCopyText } from './clipboard'
import {
  DEFAULT_FLOWCTL_PATH,
  loadStatusModel as defaultLoadStatusModel,
  runIo as defaultRunIo,
  type LoadedFlowctl
} from './flowctl'
import './protocol'
import type {
  FlowPanelSnapshot,
  GithubThrottle,
  HostError,
  SnapshotVersions,
  StatusIo,
  StatusModel,
  StatusModelFn,
  WslWorkflowVersion
} from './protocol'
import {
  ACTIVE_REFRESH_INTERVAL_MS,
  IDLE_PROBE_INTERVAL_MS,
  RefreshScheduler,
  type ProjectScheduleState,
  type RefreshSelection
} from './scheduler'
import { PLUGIN_VERSION } from './version'
import {
  DEFAULT_WSL_FLOWCTL_PATH,
  listWslEnvironments as defaultListWslEnvironments,
  listWslRepositories as defaultListWslRepositories,
  listWslWorktrees as defaultListWslWorktrees,
  conciseError,
  mapWslWorkspaces,
  runWslStatusModel as defaultRunWslStatusModel,
  wslProjectRecords,
  type WslEnvironment,
  type WslEnvironmentDiscovery,
  type WslRepository,
  type WslStatusRequest,
  type WslStatusResult,
  type WslWorktree
} from './wsl'

const STORAGE_KEY = 'flow.lastSnapshot'

/** Injectable worker dependencies; tests replace them through `setFlowWorkerDepsForTests`. */
export interface FlowWorkerDeps {
  loadStatusModel: (flowctlPath: string | null) => Promise<LoadedFlowctl>
  runIo: (projectPath: string) => StatusIo
  now: () => number
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  copyText: (text: string) => Promise<void>
  /** Only Windows discovers WSL sources; tests enable this on other platforms. */
  wslEnabled: boolean
  listWslEnvironments: () => Promise<WslEnvironmentDiscovery>
  listWslRepositories: (environment: WslEnvironment) => Promise<WslRepository[]>
  listWslWorktrees: (environment: WslEnvironment) => Promise<WslWorktree[]>
  runWslStatusModel: (request: WslStatusRequest) => Promise<WslStatusResult>
}

const defaultFlowWorkerDeps: FlowWorkerDeps = {
  loadStatusModel: defaultLoadStatusModel,
  runIo: defaultRunIo,
  now: () => Date.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
  copyText: defaultCopyText,
  wslEnabled: process.platform === 'win32',
  listWslEnvironments: defaultListWslEnvironments,
  listWslRepositories: defaultListWslRepositories,
  listWslWorktrees: defaultListWslWorktrees,
  runWslStatusModel: defaultRunWslStatusModel
}

export interface FlowWorker {
  /** Replays the stored snapshot, runs one full refresh, then starts polling. */
  start(): Promise<void>
  stop(): Promise<void>
}

/** Per-project state the scheduler and the aggregate are built from. */
interface ProjectState {
  project: ProjectRecord
  model: StatusModel | null
  error: string | null
  /** When the last round that selected this project completed; null before the first attempt. */
  lastAttemptAt: number | null
  /** The latest GitHub cooldown recovery time from a successful model or cooldown error. */
  cooldownUntil: number | null
  /** flowctl's latest low-quota refresh advice. */
  throttle: GithubThrottle | null
  /** The latest cached GitHub snapshot generation time. */
  dataGeneratedAt: number | null
}

/** Activity comes only from the most recent successful model; refresh errors cannot activate it. */
function isProjectActive(state: ProjectState): boolean {
  return state.model !== null && (state.model.running.length > 0 || state.model.actions.length > 0)
}

function refreshIntervalMs(state: ProjectState): number {
  if (!isProjectActive(state)) return IDLE_PROBE_INTERVAL_MS
  const suggestedMs = state.throttle?.intervalMs ?? 0
  return Math.max(ACTIVE_REFRESH_INTERVAL_MS, suggestedMs)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function githubCooldownUntil(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null
  const candidate = error as { code?: unknown; until?: unknown }
  if (candidate.code === 'github_cooldown' && typeof candidate.until === 'number') {
    return candidate.until
  }
  // WSL flowctl failures arrive as stderr text, so recover the two useful fields from prose.
  const message = errorMessage(error)
  if (!/github[_\s-]?cooldown/i.test(message)) return null
  const untilMatch = /\buntil[=: ]+(\d+)\b/i.exec(message)
  if (untilMatch !== null) {
    const value = Number(untilMatch[1])
    // A ten-digit value is a Unix timestamp in seconds; shorter values are already ms.
    return value >= 1_000_000_000 && value < 100_000_000_000 ? value * 1_000 : value
  }
  const isoMatch = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/i.exec(message)
  return isoMatch === null ? null : Date.parse(isoMatch[0])
}

/** flowctl's failure answer for a version it cannot determine. */
const WORKFLOW_UNKNOWN_LABEL = 'orca-workflow unknown'

/** Reads flowctl's `versionLabel` export; every unusable answer means「版本未知」. */
async function workflowVersionOf(loaded: LoadedFlowctl): Promise<string | null> {
  if (typeof loaded.versionLabel !== 'function') return null
  try {
    const label = await (loaded.versionLabel as () => unknown)()
    if (typeof label !== 'string' || label === '' || label === WORKFLOW_UNKNOWN_LABEL) return null
    return label
  } catch {
    return null
  }
}

const EMPTY_SNAPSHOT: FlowPanelSnapshot = {
  refreshedAt: null,
  refreshing: false,
  error: null,
  flowctlPath: null,
  totals: { projects: 0, actions: 0, running: 0 },
  github: { cooldownUntil: null, throttle: null },
  versions: { plugin: PLUGIN_VERSION, workflow: null },
  wslWorkflows: [],
  hostErrors: [],
  projects: []
}

function statusBarFor(
  snapshot: FlowPanelSnapshot
): { text: string; tone: 'danger' | 'warning' | 'neutral' } {
  if (snapshot.error !== null) return { text: 'Flow 未就绪', tone: 'warning' }
  const urgent = snapshot.projects.some((section) =>
    (section.model?.actions ?? []).some((action) => action.tier <= 1)
  )
  if (snapshot.totals.actions > 0) {
    return { text: `Flow ${snapshot.totals.actions} 待处理`, tone: urgent ? 'danger' : 'warning' }
  }
  if (snapshot.totals.running > 0) return { text: `Flow ${snapshot.totals.running} 运行中`, tone: 'neutral' }
  return { text: 'Flow 空闲', tone: 'neutral' }
}

let testDeps: Partial<FlowWorkerDeps> | null = null

/** Test-only injection point; production always uses `defaultFlowWorkerDeps`. */
export function setFlowWorkerDepsForTests(overrides: Partial<FlowWorkerDeps> | null): void {
  testDeps = overrides
}

export function createFlowWorker(orca: OrcaWorkerApi, deps: FlowWorkerDeps): FlowWorker {
  let current: FlowPanelSnapshot = EMPTY_SNAPSHOT
  let closed = false
  /** flowctl's latest `versionLabel()` answer; null when unknown. */
  let workflowVersion: string | null = null
  /** A load failure cleared the version; the next successful load must read it again. */
  let workflowVersionNeedsReread = false
  /** The latest flowctl version per WSL environment, including `null` when unknown. */
  const wslWorkflowVersions = new Map<string, WslWorkflowVersion>()
  const projectStates = new Map<string, ProjectState>()
  const projectByWorkspaceId = new Map<string, string>()
  let eventSubscription: { dispose(): void } | null = null

  async function publish(next: FlowPanelSnapshot): Promise<void> {
    current = next
    orca.panels.post('flow.changed', { snapshot: next })
    try {
      await orca.storage.set(STORAGE_KEY, next as unknown as JsonValue)
    } catch {
      // Storage is a cache for the next start; a failed write must not fail the refresh.
    }
    await updateStatusBar(next)
  }

  async function updateStatusBar(snapshot: FlowPanelSnapshot): Promise<void> {
    try {
      await orca.host.call('statusBar.update', { id: 'summary', ...statusBarFor(snapshot) })
    } catch {
      // The status bar is best-effort; a failed update must not fail the refresh.
    }
  }

  async function readConfiguredFlowctlPath(): Promise<string | null> {
    try {
      const settings = await orca.settings.get()
      const value = settings.flowctlPath
      return typeof value === 'string' && value !== '' ? value : null
    } catch {
      return null
    }
  }

  async function readConfiguredWslFlowctlPath(): Promise<string | null> {
    try {
      const settings = await orca.settings.get()
      const value = settings.wslFlowctlPath
      return typeof value === 'string' && value !== '' ? value : null
    } catch {
      return null
    }
  }

  function syncScheduler(): void {
    const states: ProjectScheduleState[] = []
    for (const state of projectStates.values()) {
      states.push({
        projectId: state.project.projectId,
        lastAttemptAt: state.lastAttemptAt,
        intervalMs: refreshIntervalMs(state),
        holdUntil: state.cooldownUntil
      })
    }
    scheduler.syncProjects(states)
  }

  function markAttempted(projectIds: Iterable<string>, at: number): void {
    for (const projectId of projectIds) {
      const state = projectStates.get(projectId)
      if (state !== undefined) state.lastAttemptAt = at
    }
  }

  function snapshotInputs(): ProjectRefreshInput[] {
    return [...projectStates.values()].map((state) => ({
      project: state.project,
      model: state.model,
      error: state.error,
      cooldownUntil: state.cooldownUntil,
      throttle: state.throttle,
      dataGeneratedAt: state.dataGeneratedAt
    }))
  }

  function snapshotVersions(): SnapshotVersions {
    return { plugin: PLUGIN_VERSION, workflow: workflowVersion }
  }

  function snapshotWslWorkflows(): WslWorkflowVersion[] {
    return [...wslWorkflowVersions.values()].sort((left, right) =>
      left.hostLabel.localeCompare(right.hostLabel, 'zh-Hans-CN')
    )
  }

  function applyRefreshFailure(state: ProjectState, error: unknown): void {
    const cooldownUntil = githubCooldownUntil(error)
    if (cooldownUntil === null) {
      state.error = conciseError(errorMessage(error))
      state.cooldownUntil = null
      state.dataGeneratedAt = null
      return
    }
    state.error = null
    state.cooldownUntil = cooldownUntil
    state.throttle = null
  }

  async function runRound(selection: RefreshSelection): Promise<void> {
    if (closed) return
    try {
      const configured = await readConfiguredFlowctlPath()
      const configuredWslFlowctlPath = await readConfiguredWslFlowctlPath()
      let loaded: LoadedFlowctl | null = null
      let localFlowctlError: string | null = null
      try {
        loaded = await deps.loadStatusModel(configured)
        // Full refreshes re-read the version every time; a partial round only does so to
        // recover from an earlier flowctl load failure.
        if (selection === 'all' || workflowVersionNeedsReread) {
          workflowVersion = await workflowVersionOf(loaded)
          workflowVersionNeedsReread = false
        }
      } catch (error) {
        workflowVersion = null
        workflowVersionNeedsReread = true
        localFlowctlError = errorMessage(error)
      }

      // Non-Windows keeps the v0.3 behavior. Windows continues because each WSL
      // distribution has its own flowctl.
      if (localFlowctlError !== null && !deps.wslEnabled) {
        await publish(
          aggregateSnapshot({
            refreshedAt: deps.now(),
            error: { kind: 'flowctl_missing', message: localFlowctlError },
            flowctlPath: configured ?? DEFAULT_FLOWCTL_PATH,
            versions: snapshotVersions(),
            wslWorkflows: [],
            hostErrors: [],
            projects: [],
            workspaces: [],
            previous: current.projects
          })
        )
        markAttempted(selection === 'all' ? [...projectStates.keys()] : selection, deps.now())
        return
      }
      let projectList: Awaited<ReturnType<typeof orca.host.call<'project.list'>>> | null = null
      let workspaceList: Awaited<ReturnType<typeof orca.host.call<'workspace.list'>>> | null = null
      const listErrors: string[] = []
      try {
        projectList = await orca.host.call('project.list')
      } catch (error) {
        listErrors.push(errorMessage(error))
      }
      try {
        workspaceList = await orca.host.call('workspace.list')
      } catch (error) {
        listErrors.push(`workspace.list：${errorMessage(error)}`)
      }

      const localListed = localGitProjects(projectList?.projects ?? [])
      let mappedWorkspaces: WorkspaceRecord[] = workspaceRecords(workspaceList?.workspaces ?? [])
      const wslListed: ProjectRecord[] = []
      const hostErrors: HostError[] = []
      if (deps.wslEnabled) {
        try {
          const discovery = await deps.listWslEnvironments()
          for (const diagnostic of discovery.diagnostics) orca.log(`flow wsl: ${diagnostic}`)
          for (const environment of discovery.environments) {
            let repositories: WslRepository[]
            try {
              repositories = await deps.listWslRepositories(environment)
            } catch (error) {
              const code = (error as { code?: unknown }).code
              hostErrors.push({
                hostId: environment.hostId,
                hostLabel: environment.hostLabel,
                message:
                  code === 'remote_runtime_unavailable'
                    ? '未连接：在 Orca 里连接该 WSL host 后自动恢复'
                    : `读取项目失败：${conciseError(errorMessage(error))}`
              })
              wslWorkflowVersions.delete(environment.hostId)
              continue
            }

            const projects = wslProjectRecords(environment, repositories)
            wslListed.push(...projects)
            if (projects.length === 0) {
              wslWorkflowVersions.delete(environment.hostId)
              continue
            }
            wslWorkflowVersions.set(environment.hostId, {
              hostId: environment.hostId,
              hostLabel: environment.hostLabel,
              workflow: wslWorkflowVersions.get(environment.hostId)?.workflow ?? null
            })

            let worktrees: WslWorktree[]
            try {
              worktrees = await deps.listWslWorktrees(environment)
            } catch (error) {
              hostErrors.push({
                hostId: environment.hostId,
                hostLabel: environment.hostLabel,
                message: `读取 worktree 列表失败：${conciseError(errorMessage(error))}`
              })
              worktrees = []
            }
            for (const project of projects) {
              mappedWorkspaces = mapWslWorkspaces(mappedWorkspaces, project, worktrees)
            }
          }
        } catch (error) {
          hostErrors.push({
            hostId: 'wsl',
            hostLabel: 'WSL',
            message: `读取 environment 列表失败：${conciseError(errorMessage(error))}`
          })
        }
      } else {
        wslWorkflowVersions.clear()
      }

      // `project.list` may also describe the same WSL repository on a non-local host. The
      // local source keeps only `hostId === 'local'`, so these qualified WSL rows are the
      // only representation and cannot render twice. Without a local flowctl, Windows
      // projects are left out instead of each showing the same error (WSL-only setups).
      const listed: ProjectRecord[] = [...(loaded === null ? [] : localListed), ...wslListed]
      const targets =
        selection === 'all' ? listed : listed.filter((project) => selection.has(project.projectId))
      const nextStates = new Map<string, ProjectState>()
      for (const project of listed) {
        const previous = projectStates.get(project.projectId)
        nextStates.set(project.projectId, {
          project,
          model: previous?.model ?? null,
          error: previous?.error ?? null,
          lastAttemptAt: previous?.lastAttemptAt ?? null,
          cooldownUntil: previous?.cooldownUntil ?? null,
          throttle: previous?.throttle ?? null,
          dataGeneratedAt: previous?.dataGeneratedAt ?? null
        })
      }
      for (const project of targets) {
        const state = nextStates.get(project.projectId)
        if (state === undefined) continue
        // flowctl already serves the local snapshot during cooldown. Calling it again adds
        // no information, so hold the last data until the shared cooldown recovers.
        if (state.cooldownUntil !== null && state.cooldownUntil > deps.now()) continue
        if (project.hostId !== null && project.hostId.startsWith('wsl:')) {
          try {
            const result = await deps.runWslStatusModel({
              distro: project.distro ?? '',
              projectPath: project.path,
              flowctlPath: configuredWslFlowctlPath ?? DEFAULT_WSL_FLOWCTL_PATH
            })
            // A cooldown without a local snapshot is an empty model; keep the last data.
            const emptyCooldown =
              result.model.cooldown != null && result.model.cache == null
            if (!emptyCooldown || state.model === null) state.model = result.model
            state.error = null
            state.cooldownUntil = result.model.cooldown?.until ?? null
            state.throttle = result.model.throttle ?? null
            state.dataGeneratedAt = result.model.cache?.generatedAt ?? null
            if (project.hostId !== null) {
              const existing = wslWorkflowVersions.get(project.hostId)
              wslWorkflowVersions.set(project.hostId, {
                hostId: project.hostId,
                hostLabel: project.hostLabel ?? existing?.hostLabel ?? project.hostId,
                workflow: result.flowctlVersion
              })
            }
          } catch (refreshError) {
            applyRefreshFailure(state, refreshError)
          }
        } else if (loaded !== null) {
          try {
            const io = deps.runIo(project.path)
            const model = await loaded.statusModel({
              gh: io.gh,
              git: io.git,
              orca: io.orca,
              cwd: project.path,
              cleanup: false
            })
            // A cooldown without a local snapshot is an empty model; keep the last data.
            const emptyCooldown = model.cooldown != null && model.cache == null
            if (!emptyCooldown || state.model === null) state.model = model
            state.error = null
            state.cooldownUntil = model.cooldown?.until ?? null
            state.throttle = model.throttle ?? null
            state.dataGeneratedAt = model.cache?.generatedAt ?? null
          } catch (refreshError) {
            applyRefreshFailure(state, refreshError)
          }
        }
        state.lastAttemptAt = deps.now()
      }
      projectStates.clear()
      for (const [projectId, state] of nextStates) projectStates.set(projectId, state)
      projectByWorkspaceId.clear()
      for (const workspace of mappedWorkspaces) {
        if (workspace.projectId !== null && workspace.projectId !== undefined) {
          projectByWorkspaceId.set(workspace.id, workspace.projectId)
        }
      }
      const hasWslProjects = wslListed.length > 0
      const flowctlMissing = localFlowctlError !== null && !hasWslProjects
      const listError =
        listErrors.length === 0
          ? null
          : { kind: 'project_list_failed' as const, message: listErrors.join('；') }
      await publish(
        aggregateSnapshot({
          refreshedAt: deps.now(),
          error: flowctlMissing
            ? { kind: 'flowctl_missing', message: localFlowctlError ?? '' }
            : listError,
          flowctlPath: loaded?.path ?? configured ?? DEFAULT_FLOWCTL_PATH,
          versions: snapshotVersions(),
          wslWorkflows: snapshotWslWorkflows(),
          hostErrors,
          projects: flowctlMissing ? [] : snapshotInputs(),
          workspaces: mappedWorkspaces,
          previous: current.projects
        })
      )
    } catch (error) {
      // The defined error kinds are handled above; anything else only lands in the log.
      orca.log(`flow refresh failed: ${errorMessage(error)}`)
    } finally {
      syncScheduler()
    }
  }

  const scheduler = new RefreshScheduler({
    now: deps.now,
    setTimer: deps.setTimer,
    clearTimer: deps.clearTimer,
    refresh: (selection) => runRound(selection)
  })

  eventSubscription = orca.events.on('agent.status.changed', (payload) => {
    const workspaceId = payload.workspaceListId ?? payload.workspaceId
    if (typeof workspaceId !== 'string') return
    const projectId = projectByWorkspaceId.get(workspaceId)
    if (projectId === undefined) return
    scheduler.onAgentStatusChanged(projectId)
  })

  orca.panels.handle('flow.getState', async () => current)

  orca.panels.handle('flow.refresh', async () => {
    scheduler.requestAll()
    return { ...current, refreshing: true }
  })

  orca.panels.handle('flow.open', async ({ projectId, flowId }) => {
    const section = current.projects.find((candidate) => candidate.projectId === projectId)
    if (section === undefined) return { opened: false }
    const flowWorkspaceId =
      flowId !== undefined ? section.flowWorkspaces[String(flowId)] ?? null : null
    const workspaceId = flowWorkspaceId ?? section.mainWorkspaceId
    if (workspaceId === null) {
      if (section.hostLabel !== null) {
        try {
          await orca.host.call('notifications.show', {
            title: `在 Orca 里打开 ${section.hostLabel} 的 ${section.name}`
          })
        } catch {
          // The panel already remains usable when a best-effort notification cannot be shown.
        }
      }
      return { opened: false }
    }
    try {
      await orca.host.call('workspace.open', { workspaceId })
      return { opened: true }
    } catch {
      return { opened: false }
    }
  })

  orca.panels.handle('flow.copy', async ({ text }) => {
    try {
      await deps.copyText(text)
      await orca.host.call('notifications.show', { title: `已复制 ${text}` })
      return { copied: true }
    } catch {
      await orca.host.call('notifications.show', {
        title: '复制失败',
        body: `命令：${text}`
      })
      return { copied: false }
    }
  })

  return {
    async start(): Promise<void> {
      let replayed: FlowPanelSnapshot | null = null
      try {
        replayed = parseSnapshot(await orca.storage.get(STORAGE_KEY))
      } catch {
        // Storage only speeds up the first paint; start even when it is unreadable.
      }
      if (replayed !== null) {
        current = replayed
        orca.panels.post('flow.changed', { snapshot: replayed })
        await updateStatusBar(replayed)
      }
      // Orca marks a worker errored when activation takes too long. The first GitHub
      // round can be slow, so readiness must not depend on network latency.
      void scheduler.start().catch((error) => {
        orca.log(`flow initial refresh failed: ${errorMessage(error)}`)
      })
    },
    async stop(): Promise<void> {
      closed = true
      scheduler.stop()
      eventSubscription?.dispose()
      eventSubscription = null
    }
  }
}

let activeCleanup: (() => Promise<void>) | null = null

export default function activate(orca: OrcaWorkerApi): Promise<void> {
  const worker = createFlowWorker(orca, testDeps ? { ...defaultFlowWorkerDeps, ...testDeps } : defaultFlowWorkerDeps)
  activeCleanup = () => worker.stop()
  return worker.start()
}

export async function deactivate(): Promise<void> {
  const cleanup = activeCleanup
  activeCleanup = null
  await cleanup?.()
}
