import type {
  FlowPanelSnapshot,
  GithubStatus,
  GithubThrottle,
  PanelErrorKind,
  ProjectSection,
  SnapshotVersions,
  StatusModel,
  WslWorkflowVersion
} from './protocol'
import { PLUGIN_VERSION } from './version'

export interface ProjectRecord {
  projectId: string
  name: string
  path: string
  kind: 'git' | 'folder'
  hostId: string | null
  hostLabel: string | null
  distro: string | null
  hidden: boolean
}

export interface WorkspaceRecord {
  id: string
  kind: 'worktree' | 'folder'
  projectId: string | null
  path: string
  branch: string | null
  hostId: string | null
}

export interface ProjectRefreshInput {
  project: ProjectRecord
  /** This round's model, or null when its statusModel call failed. */
  model: StatusModel | null
  error: string | null
  /** This project's latest GitHub cooldown recovery time. */
  cooldownUntil: number | null
  /** This project's latest low-quota refresh advice. */
  throttle: GithubThrottle | null
  /** This project's cached snapshot generation time. */
  dataGeneratedAt: number | null
}

export interface AggregateOptions {
  refreshedAt: number
  error: { kind: PanelErrorKind; message: string } | null
  flowctlPath: string | null
  versions: SnapshotVersions
  wslWorkflows: WslWorkflowVersion[]
  hostErrors: FlowPanelSnapshot['hostErrors']
  projects: ProjectRefreshInput[]
  workspaces: WorkspaceRecord[]
  /** The previous snapshot's sections, for keeping the last model on failure. */
  previous: ProjectSection[]
}

const FLOW_BRANCH_RE = /^flow-(\d+)$/

export function isActiveModel(model: StatusModel): boolean {
  return model.running.length > 0 || model.actions.length > 0
}

export function activeCountOf(model: StatusModel): number {
  const flowIds = new Set<string>()
  for (const flow of model.running) flowIds.add(String(flow.flowId))
  for (const action of model.actions) flowIds.add(String(action.flowId))
  return flowIds.size
}

function compareByName(
  left: { name: string },
  right: { name: string }
): number {
  return left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true })
}

function failureRank(section: { model: StatusModel | null }): number {
  return section.model !== null && isActiveModel(section.model) ? 0 : 1
}

export function localGitProjects(
  projects: readonly {
    id: string
    name: string
    kind: 'git' | 'folder'
    hostId: string | null
    path: string
    hidden?: boolean
  }[]
): ProjectRecord[] {
  return projects
    .filter((project) => project.hostId === 'local' && project.kind === 'git' && !project.hidden)
    .map((project) => ({
      projectId: project.id,
      name: project.name,
      path: project.path,
      kind: project.kind,
      hostId: project.hostId,
      hostLabel: null,
      distro: null,
      hidden: project.hidden === true
    }))
    .sort(compareByName)
}

export function workspaceRecords(
  workspaces: readonly {
    id: string
    kind: 'worktree' | 'folder'
    projectId?: string | null
    path: string
    branch: string | null
    hostId?: string | null
  }[]
): WorkspaceRecord[] {
  return workspaces
    .map((workspace) => ({
      id: workspace.id,
      kind: workspace.kind,
      projectId: workspace.projectId ?? null,
      path: workspace.path,
      branch: workspace.branch,
      hostId: workspace.hostId ?? null
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

function buildSection(
  input: ProjectRefreshInput,
  previous: ProjectSection | undefined,
  workspaces: readonly WorkspaceRecord[]
): ProjectSection {
  const { project, model, error } = input
  const keptModel = model ?? previous?.model ?? null
  const own = workspaces.filter((workspace) => workspace.projectId === project.projectId)
  const main =
    own.find(
      (workspace) => workspace.path === project.path && workspace.kind === 'folder'
    ) ?? own.find((workspace) => workspace.path === project.path) ?? null
  const flowWorkspaces: Record<string, string> = {}
  for (const workspace of own) {
    const match = FLOW_BRANCH_RE.exec(workspace.branch ?? '')
    if (match !== null) flowWorkspaces[match[1] ?? ''] = workspace.id
  }
  return {
    projectId: project.projectId,
    name: project.name,
    path: project.path,
    hostLabel: project.hostLabel,
    distro: project.distro,
    mainWorkspaceId: main?.id ?? null,
    flowWorkspaces,
    activeCount: keptModel === null ? 0 : activeCountOf(keptModel),
    error,
    model: keptModel,
    dataGeneratedAt: input.dataGeneratedAt
  }
}

function summarizeGithub(
  projects: readonly ProjectRefreshInput[],
  refreshedAt: number
): GithubStatus {
  let cooldownUntil: number | null = null
  for (const input of projects) {
    if (input.cooldownUntil !== null && input.cooldownUntil > refreshedAt) {
      cooldownUntil = Math.max(cooldownUntil ?? input.cooldownUntil, input.cooldownUntil)
    }
  }
  if (cooldownUntil !== null) return { cooldownUntil, throttle: null }

  let throttle: GithubThrottle | null = null
  for (const input of projects) {
    if (input.throttle !== null && (throttle === null || input.throttle.intervalMs > throttle.intervalMs)) {
      throttle = input.throttle
    }
  }
  return { cooldownUntil: null, throttle }
}

export function aggregateSnapshot(options: AggregateOptions): FlowPanelSnapshot {
  const previousById = new Map(options.previous.map((section) => [section.projectId, section]))
  const sections = options.projects
    .map((input) => buildSection(input, previousById.get(input.project.projectId), options.workspaces))
    .filter(
      (section) =>
        section.error !== null || (section.model !== null && isActiveModel(section.model))
    )
    // Projects with Flows come before refresh failures, so errors never push them off-screen.
    .sort((left, right) => failureRank(left) - failureRank(right) || compareByName(left, right))
  const totals = {
    projects: sections.length,
    actions: sections.reduce((sum, section) => sum + (section.model?.actions.length ?? 0), 0),
    running: sections.reduce((sum, section) => sum + (section.model?.running.length ?? 0), 0)
  }
  return {
    refreshedAt: options.refreshedAt,
    refreshing: false,
    error: options.error,
    flowctlPath: options.flowctlPath,
    totals,
    versions: options.versions,
    wslWorkflows: options.wslWorkflows,
    hostErrors: options.hostErrors,
    github: summarizeGithub(options.projects, options.refreshedAt),
    projects: sections
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseGithubThrottle(value: unknown): GithubThrottle | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return null
  if (typeof value.intervalMs !== 'number') return null
  if (typeof value.bucket !== 'string') return null
  if (typeof value.percent !== 'number') return null
  if (typeof value.resetAt !== 'number') return null
  return {
    intervalMs: value.intervalMs,
    bucket: value.bucket,
    percent: value.percent,
    resetAt: value.resetAt
  }
}

function parseGithubStatus(value: unknown): GithubStatus {
  if (value === null || value === undefined) return { cooldownUntil: null, throttle: null }
  if (!isRecord(value)) return { cooldownUntil: null, throttle: null }
  const cooldownUntil =
    value.cooldownUntil === null || value.cooldownUntil === undefined
      ? null
      : typeof value.cooldownUntil === 'number'
        ? value.cooldownUntil
        : null
  return { cooldownUntil, throttle: parseGithubThrottle(value.throttle) }
}

function parseVersions(value: unknown): SnapshotVersions | null {
  if (value === null || value === undefined) {
    // Snapshots stored by older plugin versions predate the footer contract.
    return { plugin: PLUGIN_VERSION, workflow: null }
  }
  if (!isRecord(value)) return null
  if (typeof value.plugin !== 'string' || value.plugin === '') return null
  if (
    value.workflow !== null &&
    value.workflow !== undefined &&
    typeof value.workflow !== 'string'
  ) {
    return null
  }
  // A replayed snapshot may have been stored by an older plugin build, but the
  // plugin version is fixed at worker start, so the current one is authoritative.
  return { plugin: PLUGIN_VERSION, workflow: value.workflow ?? null }
}

function parseWslWorkflows(value: unknown): WslWorkflowVersion[] | null {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value)) return null
  const parsed: WslWorkflowVersion[] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.hostId !== 'string') return null
    if (typeof entry.hostLabel !== 'string') return null
    if (entry.workflow !== null && typeof entry.workflow !== 'string') return null
    parsed.push({ hostId: entry.hostId, hostLabel: entry.hostLabel, workflow: entry.workflow ?? null })
  }
  return parsed
}

function parseHostErrors(value: unknown): FlowPanelSnapshot['hostErrors'] | null {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value)) return null
  const parsed: FlowPanelSnapshot['hostErrors'] = []
  for (const entry of value) {
    if (!isRecord(entry)) return null
    if (typeof entry.hostId !== 'string') return null
    if (typeof entry.hostLabel !== 'string') return null
    if (typeof entry.message !== 'string') return null
    parsed.push({
      hostId: entry.hostId,
      hostLabel: entry.hostLabel,
      message: entry.message
    })
  }
  return parsed
}

/** Reads back a stored snapshot, or null when it does not have the contract's shape. */
export function parseSnapshot(value: unknown): FlowPanelSnapshot | null {
  if (!isRecord(value)) return null
  const { refreshedAt, refreshing, error, flowctlPath, totals, projects } = value
  if (typeof refreshedAt !== 'number' && refreshedAt !== null) return null
  if (typeof refreshing !== 'boolean') return null
  if (flowctlPath !== null && typeof flowctlPath !== 'string') return null
  if (error !== null) {
    if (!isRecord(error)) return null
    if (error.kind !== 'flowctl_missing' && error.kind !== 'project_list_failed') return null
    if (typeof error.message !== 'string') return null
  }
  if (!isRecord(totals)) return null
  for (const key of ['projects', 'actions', 'running'] as const) {
    if (typeof totals[key] !== 'number') return null
  }
  if (!Array.isArray(projects)) return null
  const versions = parseVersions(value.versions)
  if (versions === null) return null
  const wslWorkflows = parseWslWorkflows(value.wslWorkflows)
  if (wslWorkflows === null) return null
  const hostErrors = parseHostErrors(value.hostErrors)
  if (hostErrors === null) return null
  for (const section of projects) {
    if (!isRecord(section)) return null
    if (typeof section.projectId !== 'string') return null
    if (typeof section.name !== 'string') return null
    if (typeof section.path !== 'string') return null
    if (
      section.hostLabel !== undefined &&
      section.hostLabel !== null &&
      typeof section.hostLabel !== 'string'
    ) {
      return null
    }
    if (
      section.distro !== undefined &&
      section.distro !== null &&
      typeof section.distro !== 'string'
    ) {
      return null
    }
    if (section.mainWorkspaceId !== null && typeof section.mainWorkspaceId !== 'string') return null
    if (!isRecord(section.flowWorkspaces)) return null
    if (typeof section.activeCount !== 'number') return null
    if (section.error !== null && typeof section.error !== 'string') return null
    if (section.model !== null && !isRecord(section.model)) return null
    if (
      section.dataGeneratedAt !== null &&
      section.dataGeneratedAt !== undefined &&
      typeof section.dataGeneratedAt !== 'number'
    ) {
      return null
    }
  }
  return {
    ...(value as unknown as FlowPanelSnapshot),
    refreshing: false,
    versions,
    wslWorkflows,
    hostErrors,
    github: parseGithubStatus(value.github),
    projects: projects.map((section) => ({
      ...(section as unknown as ProjectSection),
      hostLabel: section.hostLabel ?? null,
      distro: section.distro ?? null,
      dataGeneratedAt: section.dataGeneratedAt ?? null
    }))
  }
}
