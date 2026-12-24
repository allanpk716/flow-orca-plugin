import type {
  FlowPanelSnapshot,
  GithubStatus,
  GithubThrottle,
  PanelErrorKind,
  ProjectSection,
  StatusModel,
  UpgradeCheckState,
  UpgradeTarget,
  UpgradeTargetId,
  UpgradeResultView
} from './protocol'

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
  upgrades: UpgradeTarget[]
  upgradeCheck: UpgradeCheckState
  upgradeJob: FlowPanelSnapshot['upgradeJob']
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
    upgrades: options.upgrades,
    upgradeCheck: options.upgradeCheck,
    upgradeJob: options.upgradeJob,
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

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function parseUpgradeResult(value: unknown): UpgradeResultView | null {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return null
  const statuses = [
    'upgraded',
    'up-to-date',
    'refused',
    'failed',
    'approval_required',
    'unknown'
  ] as const
  if (!statuses.includes(value.status as (typeof statuses)[number])) return null
  if (typeof value.at !== 'number') return null
  let approval: UpgradeResultView['approval'] = null
  if (value.approval !== null && value.approval !== undefined) {
    if (!isRecord(value.approval)) return null
    let access: string[] | null
    if (value.approval.access === null || value.approval.access === undefined) {
      access = null
    } else if (
      Array.isArray(value.approval.access) &&
      value.approval.access.every((item) => typeof item === 'string')
    ) {
      access = value.approval.access as string[]
    } else {
      return null
    }
    const command = optionalText(value.approval.command)
    approval = { access, command }
  }
  return {
    status: value.status as UpgradeResultView['status'],
    from: optionalText(value.from),
    to: optionalText(value.to),
    reason: optionalText(value.reason),
    rollback: optionalText(value.rollback),
    approval,
    at: value.at
  }
}

function parseUpgradeTarget(value: unknown): UpgradeTarget | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string') return null
  if (value.kind !== 'plugin' && value.kind !== 'workflow') return null
  if (value.hostId !== null && typeof value.hostId !== 'string') return null
  if (typeof value.label !== 'string' || value.label === '') return null
  if (typeof value.upgradable !== 'boolean') return null
  if (!Array.isArray(value.newer) || value.newer.some((tag) => typeof tag !== 'string')) return null
  return {
    id: value.id as UpgradeTargetId,
    kind: value.kind,
    hostId: value.hostId ?? null,
    label: value.label,
    current: optionalText(value.current),
    latest: optionalText(value.latest),
    newer: value.newer,
    upgradable: value.upgradable,
    note: optionalText(value.note),
    error: optionalText(value.error),
    manualCommand: optionalText(value.manualCommand),
    // A malformed stored result is treated like no result: the row itself stays usable.
    result: parseUpgradeResult(value.result)
  }
}

function parseUpgrades(value: unknown): UpgradeTarget[] | null {
  if (value === null || value === undefined) return []
  if (!Array.isArray(value)) return null
  const parsed: UpgradeTarget[] = []
  for (const entry of value) {
    const target = parseUpgradeTarget(entry)
    if (target === null) return null
    parsed.push(target)
  }
  return parsed
}

function parseUpgradeCheck(value: unknown): UpgradeCheckState | null {
  if (value === null || value === undefined) {
    // Snapshots stored by older plugin versions predate the upgrade contract.
    return { checking: false, checkedAt: null }
  }
  if (!isRecord(value)) return null
  if (typeof value.checking !== 'boolean') return null
  if (value.checkedAt !== null && typeof value.checkedAt !== 'number') return null
  return { checking: value.checking, checkedAt: value.checkedAt ?? null }
}

function parseUpgradeJob(value: unknown): FlowPanelSnapshot['upgradeJob'] {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return null
  if (typeof value.targetId !== 'string') return null
  if (typeof value.startedAt !== 'number') return null
  return { targetId: value.targetId as UpgradeTargetId, startedAt: value.startedAt }
}

/** Reads back a stored snapshot, or null when it does not have the contract's shape. */
export function parseSnapshot(value: unknown): FlowPanelSnapshot | null {
  if (!isRecord(value)) return null
  const { refreshedAt, refreshing, error, flowctlPath, totals, projects } = value
  // Older builds also stored `versions` / `wslWorkflows`; the upgrade section replaced them.
  const {
    versions: legacyVersions,
    wslWorkflows: legacyWslWorkflows,
    ...kept
  } = value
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
  const upgrades = parseUpgrades(value.upgrades)
  if (upgrades === null) return null
  const upgradeCheck = parseUpgradeCheck(value.upgradeCheck)
  if (upgradeCheck === null) return null
  // A malformed job is treated like no job; the snapshot itself stays usable.
  const upgradeJob = parseUpgradeJob(value.upgradeJob)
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
    ...(kept as unknown as FlowPanelSnapshot),
    refreshing: false,
    upgrades,
    upgradeCheck,
    upgradeJob,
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
