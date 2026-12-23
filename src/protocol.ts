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

/** The versions the footer shows; `workflow` is null when it cannot be determined. */
export interface SnapshotVersions {
  /** This plugin's manifest version, without a `v` prefix. */
  plugin: string
  /** flowctl's `versionLabel()` output, or null when it is unknown. */
  workflow: string | null
}

/** A WSL environment's flowctl version, shown in the footer next to the local one. */
export interface WslWorkflowVersion {
  hostId: string
  hostLabel: string
  workflow: string | null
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
  /** The versions the footer at the panel's bottom shows. */
  versions: SnapshotVersions
  /** WSL environment versions; empty on non-Windows and older snapshots. */
  wslWorkflows: WslWorkflowVersion[]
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
