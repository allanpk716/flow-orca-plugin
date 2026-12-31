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
  runFlowctlUpgrade as defaultRunLocalUpgrade,
  runFlowctlVersion as defaultRunLocalVersion,
  runIo as defaultRunIo,
  type LoadedFlowctl
} from './flowctl'
import './protocol'
import type {
  FlowPanelSnapshot,
  FlowctlUpgradeResult,
  FlowctlVersionEntry,
  GithubThrottle,
  HostError,
  StatusIo,
  StatusModel,
  StatusModelFn,
  UpgradeCheckState,
  UpgradeJob,
  PendingPluginUpgrade,
  UpgradeRunResult,
  UpgradeResultView,
  UpgradeTarget,
  UpgradeTargetId,
  VersionQueryResult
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
  runWslVersion as defaultRunWslVersion,
  runWslUpgrade as defaultRunWslUpgrade,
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
const PENDING_PLUGIN_UPGRADE_KEY = 'pendingPluginUpgrade'
const VERSION_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const PLUGIN_UPGRADE_UNKNOWN_AFTER_MS = 10 * 60 * 1000
const OLD_FLOWCTL_NOTE = '需要 orca-workflow v1.4.0 以上才能在面板查询和升级'
const PLUGIN_MANUAL_COMMAND = 'orca plugin update allanpk716.flow'

/** Injectable worker dependencies; tests replace them through `setFlowWorkerDepsForTests`. */
export interface FlowWorkerDeps {
  loadStatusModel: (flowctlPath: string | null) => Promise<LoadedFlowctl>
  runIo: (projectPath: string) => StatusIo
  now: () => number
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  /** The plugin's own version; tests inject a second worker's version to simulate a reload. */
  pluginVersion: string
  copyText: (text: string) => Promise<void>
  /** Only Windows discovers WSL sources; tests enable this on other platforms. */
  wslEnabled: boolean
  listWslEnvironments: () => Promise<WslEnvironmentDiscovery>
  listWslRepositories: (environment: WslEnvironment) => Promise<WslRepository[]>
  listWslWorktrees: (environment: WslEnvironment) => Promise<WslWorktree[]>
  runWslStatusModel: (request: WslStatusRequest) => Promise<WslStatusResult>
  /** Runs `flowctl version --json` on this machine; `flowctlPath` is the configured path or null. */
  runLocalVersion: (request: { flowctlPath: string | null; refresh: boolean }) => Promise<VersionQueryResult>
  /** Runs `flowctl version --json` inside a WSL distribution. */
  runWslVersion: (request: { distro: string; flowctlPath: string; refresh: boolean }) => Promise<VersionQueryResult>
  /** Runs `flowctl upgrade workflow|plugin --json` on this machine. */
  runLocalUpgrade: (request: {
    flowctlPath: string | null
    target: 'workflow' | 'plugin'
    force?: boolean
  }) => Promise<UpgradeRunResult>
  /** Runs `flowctl upgrade workflow --json` inside a WSL distribution. */
  runWslUpgrade: (request: {
    distro: string
    flowctlPath: string
    force?: boolean
  }) => Promise<UpgradeRunResult>
}

const defaultFlowWorkerDeps: FlowWorkerDeps = {
  loadStatusModel: defaultLoadStatusModel,
  runIo: defaultRunIo,
  now: () => Date.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
  pluginVersion: PLUGIN_VERSION,
  copyText: defaultCopyText,
  wslEnabled: process.platform === 'win32',
  listWslEnvironments: defaultListWslEnvironments,
  listWslRepositories: defaultListWslRepositories,
  listWslWorktrees: defaultListWslWorktrees,
  runWslStatusModel: defaultRunWslStatusModel,
  runLocalVersion: defaultRunLocalVersion,
  runWslVersion: defaultRunWslVersion,
  runLocalUpgrade: defaultRunLocalUpgrade,
  runWslUpgrade: defaultRunWslUpgrade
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

/** One host the worker queries versions for: this machine or a WSL environment with projects. */
interface VersionHost {
  /** null = this machine. */
  hostId: string | null
  hostLabel: string | null
  distro: string | null
  localFlowctlPath: string | null
  wslFlowctlPath: string
}

/** Local flowctl presence plus every WSL environment that currently has projects. */
function versionHostsOf(
  loaded: LoadedFlowctl | null,
  configuredFlowctlPath: string | null,
  wslListed: readonly ProjectRecord[],
  configuredWslFlowctlPath: string | null
): VersionHost[] {
  const hosts: VersionHost[] = []
  if (loaded !== null) {
    hosts.push({
      hostId: null,
      hostLabel: null,
      distro: null,
      localFlowctlPath: configuredFlowctlPath,
      wslFlowctlPath: ''
    })
  }
  const seen = new Set<string>()
  for (const project of wslListed) {
    if (project.hostId === null || seen.has(project.hostId)) continue
    seen.add(project.hostId)
    hosts.push({
      hostId: project.hostId,
      hostLabel: project.hostLabel,
      distro: project.distro,
      localFlowctlPath: null,
      wslFlowctlPath: configuredWslFlowctlPath ?? DEFAULT_WSL_FLOWCTL_PATH
    })
  }
  return hosts
}

function parseRelease(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function isReleaseNewer(candidate: string, baseline: string): boolean {
  const left = parseRelease(candidate)
  const right = parseRelease(baseline)
  if (left === null || right === null) return false
  return left[0] !== right[0]
    ? left[0] > right[0]
    : left[1] !== right[1]
      ? left[1] > right[1]
      : left[2] > right[2]
}

function workflowTargetOf(
  id: UpgradeTargetId,
  label: string,
  hostId: string | null,
  result: VersionQueryResult
): UpgradeTarget {
  const base = {
    id,
    kind: 'workflow' as const,
    hostId,
    label,
    current: null,
    latest: null,
    newer: [] as string[],
    upgradable: false,
    note: null,
    error: null,
    manualCommand: null,
    result: null
  }
  if (result.status === 'ok') {
    const entry: FlowctlVersionEntry = result.overview.workflow
    return {
      ...base,
      current: entry.current,
      latest: entry.latest,
      newer: [...entry.newer],
      upgradable: entry.upgradeCommand !== null && entry.newer.length > 0 && entry.error === null,
      note: entry.note,
      error: entry.error
    }
  }
  if (result.status === 'unsupported') {
    return { ...base, note: OLD_FLOWCTL_NOTE }
  }
  return { ...base, error: result.message }
}

function pluginTargetOf(
  localResult: VersionQueryResult | null,
  wslHosts: readonly VersionHost[],
  results: ReadonlyMap<string, VersionQueryResult>,
  windows: boolean,
  pluginVersion: string
): UpgradeTarget {
  const base = {
    id: 'plugin' as const,
    kind: 'plugin' as const,
    hostId: null,
    label: '面板插件（本机）',
    current: `v${pluginVersion}`,
    latest: null,
    newer: [] as string[],
    upgradable: false,
    note: null,
    error: null,
    manualCommand: null,
    result: null
  }
  if (localResult === null) {
    if (!windows) return base
    let latest: string | null = null
    for (const host of wslHosts) {
      if (host.hostId === null) continue
      const result = results.get(host.hostId)
      if (result?.status === 'ok' && result.overview.plugin.latest !== null) {
        latest = result.overview.plugin.latest
        break
      }
    }
    if (latest === null) return base
    const upgradable = isReleaseNewer(latest, pluginVersion)
    return {
      ...base,
      latest,
      upgradable,
      manualCommand: upgradable ? PLUGIN_MANUAL_COMMAND : null
    }
  }
  if (localResult.status === 'ok') {
    const entry = localResult.overview.plugin
    return {
      ...base,
      current: entry.current ?? `v${pluginVersion}`,
      latest: entry.latest,
      newer: [...entry.newer],
      upgradable: entry.upgradeCommand !== null && entry.newer.length > 0 && entry.error === null,
      note: entry.note,
      error: entry.error
    }
  }
  if (localResult.status === 'unsupported') {
    return { ...base, note: OLD_FLOWCTL_NOTE }
  }
  return { ...base, error: localResult.message }
}

/** Builds the section rows in the shared order: plugin, local workflow, WSL by host label. */
function buildUpgradeTargets(
  hosts: readonly VersionHost[],
  results: ReadonlyMap<string, VersionQueryResult>,
  windows: boolean,
  pluginVersion: string
): UpgradeTarget[] {
  const localHost = hosts.find((host) => host.hostId === null) ?? null
  const localResult = localHost === null ? null : results.get('local') ?? null
  const wslHosts = hosts
    .filter((host) => host.hostId !== null)
    .sort((left, right) =>
      (left.hostLabel ?? '').localeCompare(right.hostLabel ?? '', 'zh-Hans-CN')
    )
  const targets: UpgradeTarget[] = [
    pluginTargetOf(localResult, wslHosts, results, windows, pluginVersion)
  ]
  if (localResult !== null) {
    targets.push(workflowTargetOf('workflow:local', 'orca-workflow（本机）', null, localResult))
  }
  for (const host of wslHosts) {
    if (host.hostId === null) continue
    const result = results.get(host.hostId) ?? {
      status: 'error' as const,
      message: '未查询'
    }
    targets.push(
      workflowTargetOf(
        `workflow:${host.hostId}`,
        `orca-workflow（WSL · ${host.distro ?? host.hostLabel ?? host.hostId}）`,
        host.hostId,
        result
      )
    )
  }
  return targets
}

/** True only for a workflow refusal that flowctl says can be bypassed with --force. */
function isForceableUpgradeResult(
  targetKind: UpgradeTarget['kind'],
  result: FlowctlUpgradeResult
): boolean {
  return (
    targetKind === 'workflow' &&
    result.status === 'refused' &&
    result.reason !== null &&
    result.reason.includes('--force')
  )
}

/** Maps one upgrade run onto the panel's result view; a failed run is a failed result. */
function upgradeResultViewOf(
  targetKind: UpgradeTarget['kind'],
  run: UpgradeRunResult,
  from: string | null,
  at: number
): UpgradeResultView {
  if (run.status === 'error') {
    return {
      status: 'failed',
      from,
      to: null,
      reason: run.message,
      rollback: null,
      approval: null,
      at
    }
  }
  const forceable = isForceableUpgradeResult(targetKind, run.result)
  return {
    status: run.result.status,
    from: run.result.from,
    to: run.result.to,
    reason: run.result.reason,
    rollback: run.result.rollback,
    approval: run.result.approval,
    ...(forceable ? { forceable: true } : {}),
    at
  }
}

function upgradeTargetIdOf(hostId: string | null): UpgradeTargetId {
  return hostId === null ? 'workflow:local' : `workflow:${hostId}`
}

/** Validates the stored pending plugin-upgrade record; null when it is not the contract. */
function parsePendingPluginUpgrade(value: unknown): PendingPluginUpgrade | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.from !== 'string') return null
  if (record.to !== null && typeof record.to !== 'string') return null
  if (typeof record.startedAt !== 'number' || !Number.isFinite(record.startedAt)) return null
  return { from: record.from, to: record.to as string | null, startedAt: record.startedAt }
}

/** The host an upgrade runs on, taken from the latest refresh round. */
function upgradeHostOf(target: UpgradeTarget, hosts: readonly VersionHost[]): VersionHost {
  if (target.id === 'plugin' || target.id === 'workflow:local') {
    return (
      hosts.find((host) => host.hostId === null) ?? {
        hostId: null,
        hostLabel: null,
        distro: null,
        localFlowctlPath: null,
        wslFlowctlPath: ''
      }
    )
  }
  const hostId = target.hostId ?? ''
  return (
    hosts.find((host) => host.hostId === hostId) ?? {
      hostId,
      hostLabel: target.label,
      distro: hostId.startsWith('wsl:') ? hostId.slice('wsl:'.length) : hostId,
      localFlowctlPath: null,
      wslFlowctlPath: DEFAULT_WSL_FLOWCTL_PATH
    }
  )
}

const EMPTY_SNAPSHOT: FlowPanelSnapshot = {
  refreshedAt: null,
  refreshing: false,
  error: null,
  flowctlPath: null,
  totals: { projects: 0, actions: 0, running: 0 },
  github: { cooldownUntil: null, throttle: null },
  upgrades: [],
  upgradeCheck: { checking: false, checkedAt: null },
  upgradeJob: null,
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
  /** The latest「版本与升级」rows, from the last completed version query. */
  let upgradeTargets: UpgradeTarget[] = []
  let upgradeChecking = false
  let upgradeCheckedAt: number | null = null
  let versionCheckRunning = false
  /** A refresh-flagged check requested while another check was running. */
  let pendingVersionRefresh = false
  /** The running upgrade; at most one, set synchronously by the `flow.upgrade` handler. */
  let upgradeJob: UpgradeJob | null = null
  /** The deadline timer of a pending plugin upgrade inherited from the previous worker. */
  let pendingPluginUpgradeTimer: unknown = null
  /** Each host's latest version query, so checks during an upgrade keep the upgrading row. */
  const versionResults = new Map<string, VersionQueryResult>()
  /** The write sequence of each host's result; newer writes win over an in-flight check. */
  const versionResultWrittenAt = new Map<string, number>()
  let versionResultSequence = 0
  /** Finished upgrade results, re-applied whenever the version rows are rebuilt. */
  const targetResults = new Map<UpgradeTargetId, UpgradeResultView>()
  /** Hosts discovered by the latest refresh round, for version queries. */
  let versionHosts: VersionHost[] = []
  /** The last successfully loaded local flowctl, reused while an upgrade replaces its files. */
  let loadedFlowctl: LoadedFlowctl | null = null
  const projectStates = new Map<string, ProjectState>()
  const projectByWorkspaceId = new Map<string, string>()
  let eventSubscription: { dispose(): void } | null = null

  /** Commits one host result; every write records its sequence so checks merge correctly. */
  function recordVersionResult(key: string, result: VersionQueryResult): void {
    versionResults.set(key, result)
    versionResultWrittenAt.set(key, ++versionResultSequence)
  }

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

  /** An upgrade's WSL flowctl path: the host's captured path, else the current setting. */
  async function wslUpgradeFlowctlPath(host: VersionHost): Promise<string> {
    return host.wslFlowctlPath !== ''
      ? host.wslFlowctlPath
      : (await readConfiguredWslFlowctlPath()) ?? DEFAULT_WSL_FLOWCTL_PATH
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

  function upgradeCheckState(): UpgradeCheckState {
    return { checking: upgradeChecking, checkedAt: upgradeCheckedAt }
  }

  function isVersionCheckDue(): boolean {
    return (
      upgradeCheckedAt === null || deps.now() - upgradeCheckedAt >= VERSION_CHECK_INTERVAL_MS
    )
  }

  function isUpgradingHost(hostId: string | null): boolean {
    if (upgradeJob === null) return false
    if (hostId === null) {
      // A plugin upgrade replaces the very state the local version query would read.
      return upgradeJob.targetId === 'workflow:local' || upgradeJob.targetId === 'plugin'
    }
    return upgradeJob.targetId === `workflow:${hostId}`
  }

  function isProjectPausedForUpgrade(project: ProjectRecord): boolean {
    if (upgradeJob === null || upgradeJob.targetId === 'plugin') return false
    // Local projects carry hostId 'local' (null only defensively); WSL projects carry wsl:* ids.
    if (upgradeJob.targetId === 'workflow:local') {
      return project.hostId === 'local' || project.hostId === null
    }
    return `workflow:${project.hostId ?? ''}` === upgradeJob.targetId
  }

  /** Finished results survive every rebuild of the version rows. */
  function applyTargetResults(): void {
    if (targetResults.size === 0) return
    upgradeTargets = upgradeTargets.map((target) => {
      const result = targetResults.get(target.id)
      return result === undefined ? target : { ...target, result }
    })
  }

  /** Queries every host's versions and refreshes the upgrade rows; one check at a time. */
  async function collectVersionTargets(
    hosts: readonly VersionHost[],
    refresh: boolean
  ): Promise<void> {
    versionCheckRunning = true
    const startSequence = versionResultSequence
    try {
      const results = new Map<string, VersionQueryResult>()
      for (const host of hosts) {
        const key = host.hostId ?? 'local'
        // The upgrading host's flowctl may be half-replaced; keep its last known row.
        if (isUpgradingHost(host.hostId)) {
          const previous = versionResults.get(key)
          if (previous !== undefined) {
            results.set(key, previous)
            continue
          }
        }
        try {
          results.set(
            key,
            host.hostId === null
              ? await deps.runLocalVersion({
                  flowctlPath: host.localFlowctlPath,
                  refresh
                })
              : await deps.runWslVersion({
                  distro: host.distro ?? '',
                  flowctlPath: host.wslFlowctlPath,
                  refresh
                })
          )
        } catch (error) {
          results.set(key, { status: 'error', message: errorMessage(error) })
        }
      }
      // Merge per host instead of replacing the table: a host re-queried after this check
      // started (an upgrade finishing mid-check) already has newer data than this check.
      const merged = new Map<string, VersionQueryResult>()
      for (const [key, writtenAt] of versionResultWrittenAt) {
        if (writtenAt <= startSequence) continue
        const newer = versionResults.get(key)
        if (newer !== undefined) merged.set(key, newer)
      }
      for (const [key, result] of results) {
        if (!merged.has(key)) merged.set(key, result)
      }
      for (const key of [...versionResultWrittenAt.keys()]) {
        if (!merged.has(key)) versionResultWrittenAt.delete(key)
      }
      versionResults.clear()
      for (const [key, result] of merged) recordVersionResult(key, result)
      upgradeTargets = buildUpgradeTargets(hosts, versionResults, deps.wslEnabled, deps.pluginVersion)
      applyTargetResults()
      upgradeCheckedAt = deps.now()
    } finally {
      versionCheckRunning = false
      upgradeChecking = false
      startPendingVersionRefresh()
    }
  }

  /** Runs one refresh-flagged check in the background and publishes it when it lands. */
  function startForcedVersionCheck(): void {
    if (closed || versionCheckRunning) return
    upgradeChecking = true
    void collectVersionTargets(versionHosts, true)
      .then(() => publishCurrent())
      .catch(async (error) => {
        orca.log(`flow version check failed: ${errorMessage(error)}`)
        upgradeChecking = false
        await publishCurrent()
      })
  }

  /** Runs the forced check a panel requested while another check was in flight. */
  function startPendingVersionRefresh(): void {
    if (closed || !pendingVersionRefresh || versionCheckRunning) return
    pendingVersionRefresh = false
    startForcedVersionCheck()
  }

  /** Starts the six-hourly check without waiting for it, so status queries keep flowing. */
  function startVersionCheckIfDue(hosts: readonly VersionHost[]): Promise<void> | null {
    if (closed || versionCheckRunning || !isVersionCheckDue()) return null
    return collectVersionTargets(hosts, false)
  }

  async function publishCurrent(): Promise<void> {
    // Before the first version query the replayed rows are the only rows; a reconciled
    // plugin result still has to ride along on them.
    const base = upgradeTargets.length > 0 ? upgradeTargets : current.upgrades
    const upgrades = base.map((target) => {
      const result = targetResults.get(target.id)
      return result === undefined ? target : { ...target, result }
    })
    await publish({
      ...current,
      upgrades,
      upgradeCheck: upgradeCheckState(),
      upgradeJob
    })
  }

  /** Runs one workflow upgrade, then re-reads the host's version and refreshes it once. */
  async function runUpgrade(target: UpgradeTarget, force: boolean): Promise<void> {
    const host = upgradeHostOf(target, versionHosts)
    await publishCurrent()
    try {
      const run =
        target.id === 'workflow:local'
          ? await deps.runLocalUpgrade({
              flowctlPath: await readConfiguredFlowctlPath(),
              target: 'workflow',
              ...(force ? { force: true } : {})
            })
          : await deps.runWslUpgrade({
              distro: host.distro ?? '',
              flowctlPath: await wslUpgradeFlowctlPath(host),
              ...(force ? { force: true } : {})
            })
      targetResults.set(
        target.id,
        upgradeResultViewOf(target.kind, run, target.current, deps.now())
      )
    } catch (error) {
      targetResults.set(target.id, {
        status: 'failed',
        from: target.current,
        to: null,
        reason: conciseError(errorMessage(error)),
        rollback: null,
        approval: null,
        at: deps.now()
      })
    }
    // The command is over: unblock the host before reading its new version and refreshing it.
    upgradeJob = null
    if (closed) return
    await requeryUpgradeHost(host)
    await publishCurrent()
    refreshUpgradeHost(target)
  }

  /** Removes the pending plugin-upgrade record; used once its result is final without a reload. */
  async function clearPendingPluginUpgrade(): Promise<void> {
    try {
      await orca.storage.delete(PENDING_PLUGIN_UPGRADE_KEY)
    } catch {
      // A failed delete only risks showing a result twice; the upgrade itself already finished.
    }
  }

  /**
   * Runs one plugin upgrade. Orca replaces and reloads the plugin mid-command, so the pending
   * record is written first; only a result that means「no reload is coming」 clears it here.
   */
  async function runPluginUpgrade(target: UpgradeTarget): Promise<void> {
    const host = upgradeHostOf(target, versionHosts)
    const record: PendingPluginUpgrade = {
      from: target.current ?? '',
      to: target.latest,
      startedAt: deps.now()
    }
    try {
      await orca.storage.set(PENDING_PLUGIN_UPGRADE_KEY, record as unknown as JsonValue)
    } catch {
      // Without the record the next worker cannot reconcile a reload, but the upgrade still runs.
    }
    await publishCurrent()
    let run: UpgradeRunResult
    try {
      run = await deps.runLocalUpgrade({
        flowctlPath: await readConfiguredFlowctlPath(),
        target: 'plugin'
      })
    } catch (error) {
      run = { status: 'error', message: conciseError(errorMessage(error)) }
    }
    const view = upgradeResultViewOf(target.kind, run, target.current, deps.now())
    targetResults.set('plugin', view)
    // failed / approval_required / refused / up-to-date all leave the old plugin in place.
    if (
      view.status === 'failed' ||
      view.status === 'approval_required' ||
      view.status === 'refused' ||
      view.status === 'up-to-date'
    ) {
      await clearPendingPluginUpgrade()
    }
    // The command is over: unblock the host before reading the plugin's new version row.
    upgradeJob = null
    if (closed) return
    await requeryUpgradeHost(host)
    await publishCurrent()
  }

  function unknownPluginResultView(): UpgradeResultView {
    return {
      status: 'unknown',
      from: null,
      to: null,
      reason: null,
      rollback: null,
      approval: null,
      at: deps.now()
    }
  }

  /**
   * Reconciles the pending plugin-upgrade record the previous worker left behind: a matching
   * version means it succeeded, ten minutes without a match means the result is unknown.
   * Answers whether a record existed, so `start` can publish the reconciled state.
   */
  async function reconcilePendingPluginUpgrade(): Promise<boolean> {
    if (closed) return false
    let record: PendingPluginUpgrade | null = null
    try {
      record = parsePendingPluginUpgrade(await orca.storage.get(PENDING_PLUGIN_UPGRADE_KEY))
    } catch {
      // Unreadable storage cannot be reconciled; a still-running upgrade reports its own result.
      return false
    }
    if (record === null) return false
    if (record.to !== null && record.to === `v${deps.pluginVersion}`) {
      targetResults.set('plugin', {
        status: 'upgraded',
        from: record.from,
        to: record.to,
        reason: null,
        rollback: null,
        approval: null,
        at: deps.now()
      })
      await clearPendingPluginUpgrade()
      return true
    }
    if (deps.now() - record.startedAt >= PLUGIN_UPGRADE_UNKNOWN_AFTER_MS) {
      targetResults.set('plugin', unknownPluginResultView())
      await clearPendingPluginUpgrade()
      return true
    }
    // The plugin may still be replacing and reloading: keep the job visible until the deadline.
    upgradeJob = { targetId: 'plugin', startedAt: record.startedAt }
    const remainingMs = PLUGIN_UPGRADE_UNKNOWN_AFTER_MS - (deps.now() - record.startedAt)
    pendingPluginUpgradeTimer = deps.setTimer(() => {
      void (async () => {
        pendingPluginUpgradeTimer = null
        upgradeJob = null
        targetResults.set('plugin', unknownPluginResultView())
        await clearPendingPluginUpgrade()
        await publishCurrent()
      })().catch((error) => {
        orca.log(`flow plugin upgrade reconcile failed: ${errorMessage(error)}`)
      })
    }, remainingMs)
    return true
  }

  /** Re-reads the upgraded host's version without querying the other hosts. */
  async function requeryUpgradeHost(host: VersionHost): Promise<void> {
    const key = host.hostId ?? 'local'
    try {
      recordVersionResult(
        key,
        await (host.hostId === null
          ? deps.runLocalVersion({
              flowctlPath: await readConfiguredFlowctlPath(),
              refresh: false
            })
          : deps.runWslVersion({
              distro: host.distro ?? '',
              flowctlPath: await wslUpgradeFlowctlPath(host),
              refresh: false
            }))
      )
    } catch (error) {
      recordVersionResult(key, { status: 'error', message: errorMessage(error) })
    }
    upgradeTargets = buildUpgradeTargets(versionHosts, versionResults, deps.wslEnabled, deps.pluginVersion)
    applyTargetResults()
  }

  /** One full refresh round over the upgraded host's projects, now that it is unblocked. */
  function refreshUpgradeHost(target: UpgradeTarget): void {
    const hostId =
      target.id === 'workflow:local'
        ? 'local'
        : target.id === 'plugin'
          ? null
          : target.hostId
    if (hostId === null) return
    const projectIds = [...projectStates.values()]
      .filter((state) => state.project.hostId === hostId)
      .map((state) => state.project.projectId)
    if (projectIds.length > 0) scheduler.requestRefresh(projectIds)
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
      if (upgradeJob !== null && upgradeJob.targetId === 'workflow:local') {
        // checkout/install are replacing the local flowctl files during this upgrade; importing
        // them now could read a half-written module. Keep the last successfully loaded graph.
        loaded = loadedFlowctl
      } else {
        try {
          loaded = await deps.loadStatusModel(configured)
          loadedFlowctl = loaded
        } catch (error) {
          localFlowctlError = errorMessage(error)
        }
      }

      // Non-Windows keeps the v0.3 behavior. Windows continues because each WSL
      // distribution has its own flowctl.
      if (localFlowctlError !== null && !deps.wslEnabled) {
        versionHosts = []
        const versionQuery = startVersionCheckIfDue(versionHosts)
        if (versionQuery !== null) await versionQuery
        await publish(
          aggregateSnapshot({
            refreshedAt: deps.now(),
            error: { kind: 'flowctl_missing', message: localFlowctlError },
            flowctlPath: configured ?? DEFAULT_FLOWCTL_PATH,
            upgrades: upgradeTargets,
            upgradeCheck: upgradeCheckState(),
            upgradeJob,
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
              continue
            }

            const projects = wslProjectRecords(environment, repositories)
            wslListed.push(...projects)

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
      }

      // Version queries are independent of statusModel, so they start now and land in this
      // round's snapshot while the repository statuses refresh.
      versionHosts = versionHostsOf(loaded, configured, wslListed, configuredWslFlowctlPath)
      const versionQuery = startVersionCheckIfDue(versionHosts)

      // `project.list` may also describe the same WSL repository on a non-local host. The
      // local source keeps only `hostId === 'local'`, so these qualified WSL rows are the
      // only representation and cannot render twice. Without a local flowctl, Windows
      // projects are left out instead of each showing the same error (WSL-only setups).
      const listed: ProjectRecord[] = [...(loaded === null ? [] : localListed), ...wslListed]
      const targets = (
        selection === 'all' ? listed : listed.filter((project) => selection.has(project.projectId))
      ).filter((project) => !isProjectPausedForUpgrade(project))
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
              cleanup: false,
              // The copied flowctl's version overview cannot locate the real checkout, so it
              // must write its cache into the copy's private state dir instead of the shared
              // version-check.json that terminal flowctl commands rely on.
              stateDir: loaded.stateDir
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
      if (versionQuery !== null) await versionQuery
      await publish(
        aggregateSnapshot({
          refreshedAt: deps.now(),
          error: flowctlMissing
            ? { kind: 'flowctl_missing', message: localFlowctlError ?? '' }
            : listError,
          flowctlPath: loaded?.path ?? configured ?? DEFAULT_FLOWCTL_PATH,
          upgrades: upgradeTargets,
          upgradeCheck: upgradeCheckState(),
          upgradeJob,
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

  orca.panels.handle('flow.checkUpdates', async () => {
    const immediate: FlowPanelSnapshot = {
      ...current,
      upgradeCheck: { checking: true, checkedAt: upgradeCheckedAt }
    }
    // A running check may be the cached startup query; queue a real --refresh behind it
    // instead of silently degrading the button to「already checked」.
    if (closed) return immediate
    if (versionCheckRunning) {
      pendingVersionRefresh = true
      return immediate
    }
    startForcedVersionCheck()
    return immediate
  })

  orca.panels.handle('flow.upgrade', async ({ targetId, force }) => {
    if (closed) return { accepted: false, reason: '插件已停止' }
    if (upgradeJob !== null) return { accepted: false, reason: '已有升级任务在运行' }
    const target = upgradeTargets.find((candidate) => candidate.id === targetId)
    if (target === undefined || !target.upgradable) {
      return { accepted: false, reason: '目标不可升级' }
    }
    // The Windows plugin row without a local flowctl only offers a manual command.
    if (target.kind === 'plugin' && !versionResults.has('local')) {
      return { accepted: false, reason: '目标不可升级' }
    }
    if (force === true) {
      const savedResult = targetResults.get(target.id) ?? target.result
      if (target.kind !== 'workflow' || savedResult?.forceable !== true) {
        return { accepted: false, reason: '当前状态不能强制升级' }
      }
    }
    upgradeJob = { targetId, startedAt: deps.now() }
    const run =
      target.kind === 'plugin' ? runPluginUpgrade(target) : runUpgrade(target, force === true)
    void run.catch((error) => {
      orca.log(`flow upgrade failed: ${errorMessage(error)}`)
    })
    return { accepted: true, reason: null }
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
        // A stored upgrade job belonged to the previous worker process; it cannot still run.
        current = { ...replayed, upgradeJob: null }
        orca.panels.post('flow.changed', { snapshot: current })
        await updateStatusBar(current)
      }
      // A pending plugin upgrade may have been left by the worker Orca just replaced.
      if (await reconcilePendingPluginUpgrade()) {
        await publishCurrent()
      }
      // Orca marks a worker errored when activation takes too long. The first GitHub
      // round can be slow, so readiness must not depend on network latency.
      void scheduler.start().catch((error) => {
        orca.log(`flow initial refresh failed: ${errorMessage(error)}`)
      })
    },
    async stop(): Promise<void> {
      closed = true
      if (pendingPluginUpgradeTimer !== null) {
        deps.clearTimer(pendingPluginUpgradeTimer)
        pendingPluginUpgradeTimer = null
      }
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
