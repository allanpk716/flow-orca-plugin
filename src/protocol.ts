// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/** Options every flowctl tool call accepts; the plugin injects the project path as `cwd`. */
export interface IoCallOptions {
  input?: string
  env?: Record<string, string | undefined>
  cwd?: string
  timeout?: number
}

/** flowctl's `callGh` / `callGit` shape: run a tool, answer with its stdout. */
export type ToolCall = (args: string[], options?: IoCallOptions) => Promise<string>

/** flowctl's `callOrca` shape: run an Orca CLI command, answer with its JSON `result`. */
export type OrcaCall = (
  command: string,
  args: string[],
  options?: IoCallOptions
) => Promise<unknown>

/** The io bundle the plugin hands to flowctl's `statusModel`, one per project. */
export interface StatusIo {
  gh: ToolCall
  git: ToolCall
  orca: OrcaCall
}

export interface StatusModelOptions extends StatusIo {
  cleanup: boolean
  /** The project path; flowctl binds tracker git calls to it, overriding io cwd defaults. */
  cwd: string
  /** Plugin-private state dir; the copied flowctl writes its version cache here, not shared state. */
  stateDir?: string
}

/** One「需要你处理」action, as flowctl's statusModel returns it (field names unchanged). */
export interface StatusAction {
  flowId: number
  tier: number
  status: string
  text: string
  label: string
  action: string | null
  command: string | null
  link: string | null
  index: number | null
  progress?: string
  active?: boolean
  hint?: string | null
}

/** One running (`flow:active`) Flow, as flowctl's statusModel returns it. */
export interface RunningFlow {
  flowId: number
  title: string
  kind: string | null
  stage: string | null
  stageStartedAt: number | null
  tickets: { completed: number; total: number }
  coordinator: 'online' | 'interrupted' | 'design'
  hasAction: boolean
}

export interface UnclaimedItem {
  number: number
  title: string
  triage: boolean
  text: string
  label: string
  action: string | null
  command: string | null
  index: number | null
}

export interface WaitingItem {
  number: number
  title: string
  triage: boolean
  waitingOn: number[]
}

/** flowctl's GitHub quota advice, only present while the remaining quota is low. */
export interface GithubThrottle {
  intervalMs: number
  bucket: string
  percent: number
  resetAt: number
}

/** The panel-level summary of GitHub cooldown / throttle state. */
export interface GithubStatus {
  cooldownUntil: number | null
  throttle: GithubThrottle | null
}

/** One entry of flowctl `version --json`; field names follow flowctl's JSON. */
export interface FlowctlVersionEntry {
  current: string | null
  latest: string | null
  /** At most five newer release tags, as flowctl returns them. */
  newer: string[]
  upgradeCommand: string | null
  note: string | null
  checkedAt: number
  error: string | null
  /** workflow entries only. */
  devCheckout?: boolean
  /** plugin entries only. */
  installed?: boolean
  location?: 'local' | 'windows'
}

/** flowctl `version --json`'s answer shape. */
export interface FlowctlVersionOverview {
  workflow: FlowctlVersionEntry
  plugin: FlowctlVersionEntry
}

/** One `version --json` run: success, a pre-v1.4.0 flowctl, or a failure. */
export type VersionQueryResult =
  | { status: 'ok'; overview: FlowctlVersionOverview }
  | { status: 'unsupported' }
  | { status: 'error'; message: string }

/** One entry of flowctl `upgrade workflow|plugin --json`; field names follow flowctl's JSON. */
export interface FlowctlUpgradeResult {
  status: 'upgraded' | 'up-to-date' | 'refused' | 'failed' | 'approval_required'
  from: string | null
  to: string | null
  reason: string | null
  rollback: string | null
  approval: { access: string[] | null; command: string | null } | null
}

/** One `upgrade workflow|plugin --json` run: flowctl's result, or a launch/parse failure. */
export type UpgradeRunResult =
  | { status: 'ok'; result: FlowctlUpgradeResult }
  | { status: 'error'; message: string }

export type UpgradeTargetId = 'plugin' | 'workflow:local' | `workflow:${string}`

/** The result view of a finished upgrade, as the panel renders it. */
export interface UpgradeResultView {
  status: 'upgraded' | 'up-to-date' | 'refused' | 'failed' | 'approval_required' | 'unknown'
  from: string | null
  to: string | null
  reason: string | null
  rollback: string | null
  approval: { access: string[] | null; command: string | null } | null
  /** True only when flowctl says this workflow refusal can be bypassed with --force. */
  forceable?: boolean
  at: number
}

/** One row of the「版本与升级」section: the plugin or one host's orca-workflow. */
export interface UpgradeTarget {
  id: UpgradeTargetId
  kind: 'plugin' | 'workflow'
  /** null = this machine. */
  hostId: string | null
  label: string
  current: string | null
  latest: string | null
  newer: string[]
  upgradable: boolean
  note: string | null
  error: string | null
  /** Only the plugin row on Windows without a local flowctl. */
  manualCommand: string | null
  result: UpgradeResultView | null
}

/** The section-level state of version queries. */
export interface UpgradeCheckState {
  checking: boolean
  checkedAt: number | null
}

/** The upgrade currently running; at most one at a time. */
export interface UpgradeJob {
  targetId: UpgradeTargetId
  startedAt: number
}

/**
 * The plugin-upgrade record in plugin storage: written before the upgrade command runs,
 * reconciled by whichever worker is alive after Orca reloads the plugin.
 */
export interface PendingPluginUpgrade {
  from: string
  to: string | null
  startedAt: number
}

/** An environment-level failure that does not block projects on other hosts. */
export interface HostError {
  hostId: string
  hostLabel: string
  message: string
}

/** flowctl `statusModel`'s return structure, unchanged. */
export interface StatusModel {
  actions: StatusAction[]
  running: RunningFlow[]
  unclaimed: {
    items: UnclaimedItem[]
    more: number
    mergeFirst: number[]
    error: string | null
  }
  waiting: {
    items: WaitingItem[]
    more: number
    error: string | null
  }
  completed: string[]
  /** Whole-machine GitHub rate-limit cooldown, in milliseconds. */
  cooldown?: { until: number } | null
  /** Local snapshot metadata; non-null only while GitHub is cooling down. */
  cache?: { generatedAt: number } | null
  /** flowctl's suggested refresh interval when GitHub quota is low. */
  throttle?: GithubThrottle | null
}

export type StatusModelFn = (options: StatusModelOptions) => Promise<StatusModel>

export type PanelErrorKind = 'flowctl_missing' | 'project_list_failed'

/** The panel snapshot the worker aggregates and pushes. */
export interface FlowPanelSnapshot {
  /** Timestamp of the last completed refresh, in milliseconds. */
  refreshedAt: number | null
  refreshing: boolean
  error: { kind: PanelErrorKind; message: string } | null
  /** The path the loader resolved (or attempted), for the flowctl-missing error. */
  flowctlPath: string | null
  totals: { projects: number; actions: number; running: number }
  /** GitHub rate-limit state summarized across projects. */
  github: GithubStatus
  /** The「版本与升级」section's rows: plugin, local workflow, then WSL by host label. */
  upgrades: UpgradeTarget[]
  /** Version query state; older snapshots without it parse as「尚未检查」. */
  upgradeCheck: UpgradeCheckState
  /** The running upgrade, if any; older snapshots without it parse as no job. */
  upgradeJob: UpgradeJob | null
  /** Environment-level failures, rendered as section-level notices. */
  hostErrors: HostError[]
  /** Active repositories only, sorted by project name. */
  projects: ProjectSection[]
}

export interface ProjectSection {
  projectId: string
  name: string
  path: string
  /** Environment name for WSL projects; null for this machine. */
  hostLabel: string | null
  /** WSL distribution used to run flowctl; null for this machine. */
  distro: string | null
  mainWorkspaceId: string | null
  /** String(flowId) -> workspaceId of the `flow-<id>` worktree. */
  flowWorkspaces: Record<string, string>
  /** Unique flowIds among this repo's running Flows and actions. */
  activeCount: number
  /** Why this round's refresh failed; `model` keeps the last successful result. */
  error: string | null
  model: StatusModel | null
  /** The cached GitHub snapshot's generation time, in milliseconds. */
  dataGeneratedAt: number | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The current snapshot, without triggering a refresh. */
    'flow.getState': { output: FlowPanelSnapshot }
    /** Triggers a full refresh and answers the current snapshot with `refreshing: true`. */
    'flow.refresh': { output: FlowPanelSnapshot }
    /** Re-queries every host's versions with `--refresh`; completion arrives via `flow.changed`. */
    'flow.checkUpdates': { output: FlowPanelSnapshot }
    /** Starts a workflow upgrade; progress and the result arrive via `flow.changed`. */
    'flow.upgrade': {
      input: { targetId: UpgradeTargetId; force?: boolean }
      output: { accepted: boolean; reason: string | null }
    }
    /** Opens the project's main workspace, or the Flow's `flow-<id>` worktree when given. */
    'flow.open': { input: { projectId: string; flowId?: number }; output: { opened: boolean } }
    'flow.copy': { input: { text: string }; output: { copied: boolean } }
  }

  interface PluginPanelEvents {
    /** Posted to every open panel whenever the snapshot changes. */
    'flow.changed': { snapshot: FlowPanelSnapshot }
  }
}

export type {}
