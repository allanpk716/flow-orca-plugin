import { homedir } from 'node:os'
import {
  callOrca,
  isTimeoutError,
  jsonObjectText,
  parseVersionOverview,
  runProcess,
  upgradeRunResult,
  UPGRADE_TIMEOUT_MS
} from './flowctl'
import type { ProjectRecord, WorkspaceRecord } from './aggregate'
import type { StatusModel, UpgradeRunResult, VersionQueryResult } from './protocol'

/** A WSL environment selected from `orca host list`. */
export interface WslEnvironment {
  hostId: string
  /** The environment name shown by Orca, including the `(WSL)` suffix. */
  hostLabel: string
  /** The `wsl.exe -d` distribution name. */
  distro: string
  selector: string
}

export interface WslEnvironmentDiscovery {
  environments: WslEnvironment[]
  /** Names that looked like WSL but did not match their host id; logged, not shown. */
  diagnostics: string[]
}

export interface WslRepository {
  id: string
  path: string
  displayName: string
}

export interface WslWorktree {
  repoId: string
  path: string
  branch: string | null
}

export interface WslStatusResult {
  model: StatusModel
  flowctlVersion: string | null
}

export interface WslStatusRequest {
  distro: string
  projectPath: string
  flowctlPath: string
}

export interface WslVersionRequest {
  distro: string
  flowctlPath: string
  refresh: boolean
}

export interface WslUpgradeRequest {
  distro: string
  flowctlPath: string
  force?: boolean
}

/** The default inside every WSL distribution, expanded by the generated shell script. */
export const DEFAULT_WSL_FLOWCTL_PATH = '~/.claude/skills/flow/flowctl.mjs'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

const WSL_NAME_SUFFIX = ' (WSL)'

/** Keeps only environment rows whose id and name unambiguously identify a WSL distro. */
export function parseWslEnvironments(result: unknown): WslEnvironmentDiscovery {
  const environments: WslEnvironment[] = []
  const diagnostics: string[] = []
  if (!isRecord(result) || !Array.isArray(result.hosts)) return { environments, diagnostics }

  for (const host of result.hosts) {
    if (!isRecord(host)) continue
    if (host.kind !== 'environment') continue
    const hostId = textOf(host.id)
    const name = textOf(host.name)
    if (hostId === null || name === null || !hostId.startsWith('wsl:')) continue

    const expected = hostId.slice('wsl:'.length)
    const distro = name.endsWith(WSL_NAME_SUFFIX)
      ? name.slice(0, -WSL_NAME_SUFFIX.length)
      : name
    if (distro.toLowerCase() !== expected.toLowerCase()) {
      diagnostics.push(
        `跳过 WSL environment ${name}（${hostId}）：名称去掉“ (WSL)”后与 id 不匹配`
      )
      continue
    }
    environments.push({
      hostId,
      hostLabel: name,
      distro,
      selector: textOf(host.selector) ?? `--environment ${name}`
    })
  }
  return { environments, diagnostics }
}

/** Parses `orca repo list --json --environment …` and keeps git repositories. */
export function parseWslRepositories(result: unknown): WslRepository[] {
  if (!isRecord(result) || !Array.isArray(result.repos)) return []
  const repositories: WslRepository[] = []
  for (const repo of result.repos) {
    if (!isRecord(repo) || repo.kind !== 'git') continue
    const id = textOf(repo.id)
    const path = textOf(repo.path)
    const displayName = textOf(repo.displayName)
    if (id === null || path === null || displayName === null) continue
    repositories.push({ id, path, displayName })
  }
  return repositories
}

/** Parses `orca worktree list --json --environment …`. */
export function parseWslWorktrees(result: unknown): WslWorktree[] {
  if (!isRecord(result) || !Array.isArray(result.worktrees)) return []
  const worktrees: WslWorktree[] = []
  for (const worktree of result.worktrees) {
    if (!isRecord(worktree)) continue
    const repoId = textOf(worktree.repoId)
    const path = textOf(worktree.path)
    if (repoId === null || path === null) continue
    worktrees.push({
      repoId,
      path,
      branch: typeof worktree.branch === 'string' ? worktree.branch : null
    })
  }
  return worktrees
}

/** WSL projects use an environment-qualified id so ids stay unique across hosts. */
export function wslProjectRecords(
  environment: WslEnvironment,
  repositories: readonly WslRepository[]
): ProjectRecord[] {
  return repositories.map((repo) => ({
    projectId: `${environment.hostId}|${repo.id}`,
    name: repo.displayName,
    path: repo.path,
    kind: 'git' as const,
    hostId: environment.hostId,
    hostLabel: environment.hostLabel,
    distro: environment.distro,
    hidden: false
  }))
}

function shortBranch(branch: string): string {
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch
}

/**
 * Rewrites matching workspace rows to the WSL project's qualified id. The CLI's branch
 * (`refs/heads/flow-N`) is normalized so the aggregate can reuse the local `flow-N` rule.
 */
export function mapWslWorkspaces(
  workspaces: readonly WorkspaceRecord[],
  project: ProjectRecord,
  worktrees: readonly WslWorktree[]
): WorkspaceRecord[] {
  const branchesByPath = new Map<string, string>()
  for (const worktree of worktrees) {
    if (worktree.repoId === project.projectId.split('|', 2)[1]) {
      branchesByPath.set(worktree.path, shortBranch(worktree.branch ?? ''))
    }
  }
  branchesByPath.set(project.path, branchesByPath.get(project.path) ?? '')
  return workspaces.map((workspace) => {
    if (workspace.hostId !== project.hostId || !branchesByPath.has(workspace.path)) return workspace
    const branch = branchesByPath.get(workspace.path)
    return {
      ...workspace,
      projectId: project.projectId,
      branch: branch === '' ? workspace.branch : branch ?? null
    }
  })
}

/** POSIX single-quote escaping; no caller-side shell or string concatenation is safe without it. */
export function shellQuotePosix(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** `~/x` becomes `"$HOME"/'x'` so $HOME expands while the rest stays literal. */
function flowctlPathExpression(value: string): string {
  if (value === '~') return '"$HOME"'
  if (value.startsWith('~/')) return `"$HOME"/${shellQuotePosix(value.slice(2))}`
  return shellQuotePosix(value)
}

/** Builds the non-interactive bash script that runs WSL's flowctl with a useful PATH. */
function wslScriptLines(flowctlPath: string, command: string): string[] {
  return [
    '[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1',
    'export PATH="$HOME/.orca/cli/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"',
    `flowctl=${flowctlPathExpression(flowctlPath)}`,
    'if [ ! -f "$flowctl" ]; then',
    '  printf \'%s\\n\' "flowctl.mjs not found: $flowctl" >&2',
    '  exit 127',
    'fi',
    `exec node "$flowctl" ${command}`
  ]
}

/** Builds the non-interactive bash script that runs WSL's flowctl status query. */
export function wslStatusScript(flowctlPath: string): string {
  return wslScriptLines(flowctlPath, 'status --json').join('\n')
}

/** Builds the non-interactive bash script that runs WSL's flowctl version query. */
export function wslVersionScript(flowctlPath: string, refresh: boolean): string {
  return wslScriptLines(flowctlPath, `version --json${refresh ? ' --refresh' : ''}`).join('\n')
}

/** Builds the non-interactive bash script that runs WSL's flowctl workflow upgrade. */
export function wslUpgradeScript(flowctlPath: string, force = false): string {
  return wslScriptLines(
    flowctlPath,
    `upgrade workflow${force ? ' --force' : ''} --json`
  ).join('\n')
}

/**
 * Windows searches the current directory before PATH, and the plugin worker starts in Orca's
 * install directory: `orca` would resolve to the desktop `Orca.exe`, not the CLI.
 */
const SPAWN_CWD = homedir()

/** Parses flowctl's JSON object: a `statusModel` result plus top-level `flowctlVersion`. */
export function parseWslStatusOutput(stdout: string): WslStatusResult {
  const value: unknown = JSON.parse(jsonObjectText(stdout))
  if (!isRecord(value)) throw new Error('status --json 输出不是 JSON 对象')
  const { flowctlVersion, ...model } = value
  if (flowctlVersion !== undefined && typeof flowctlVersion !== 'string') {
    throw new Error('status --json 的 flowctlVersion 不是字符串')
  }
  return {
    model: model as unknown as StatusModel,
    flowctlVersion: flowctlVersion ?? null
  }
}

/** Shortens a multi-line stack trace to its `Error` line so the panel stays readable. */
export function conciseError(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const picked = lines.length <= 3 ? lines.join(' ') : lines.find((line) => /\bError\b/.test(line)) ?? lines[0]
  const result = picked ?? text
  return result.length > 300 ? `${result.slice(0, 300)}…` : result
}

function processDetail(run: { stdout: string; stderr: string }): string {
  return [run.stderr, run.stdout].filter(Boolean).join('\n').trim()
}

async function callWslOrca(
  command: string,
  args: string[]
): Promise<unknown> {
  return callOrca(command, args, { cwd: SPAWN_CWD, timeoutMs: 30_000 })
}

/** Default Orca-CLI source for WSL environments. */
export async function listWslEnvironments(): Promise<WslEnvironmentDiscovery> {
  const result = await callWslOrca('host', ['list', '--json'])
  return parseWslEnvironments(result)
}

/** Default Orca-CLI source for one WSL environment's git repositories. */
export async function listWslRepositories(environment: WslEnvironment): Promise<WslRepository[]> {
  const result = await callWslOrca('repo', [
    'list',
    '--json',
    '--environment',
    environment.hostLabel
  ])
  return parseWslRepositories(result)
}

/** Default Orca-CLI source for one WSL environment's worktrees. */
export async function listWslWorktrees(environment: WslEnvironment): Promise<WslWorktree[]> {
  const result = await callWslOrca('worktree', [
    'list',
    '--json',
    '--environment',
    environment.hostLabel
  ])
  return parseWslWorktrees(result)
}

/** Runs flowctl inside the WSL project directory; all arguments are passed as an array. */
// --exec bypasses the distro's default shell, which would expand the script before bash runs it.
export async function runWslStatusModel(request: WslStatusRequest): Promise<WslStatusResult> {
  const run = await runProcess(
    'wsl.exe',
    ['-d', request.distro, '--cd', request.projectPath, '--exec', 'bash', '-lc', wslStatusScript(request.flowctlPath)],
    { cwd: SPAWN_CWD, timeoutMs: 60_000 }
  )
  if (run.error !== null) {
    throw new Error(`无法启动 wsl.exe：${run.error.message}`)
  }
  if (run.code === 0) return parseWslStatusOutput(run.stdout)
  if (run.code === 127 && run.stderr.includes('flowctl.mjs not found:')) {
    throw new Error(`WSL 里未找到 orca-workflow（路径 ${request.flowctlPath}）`)
  }
  throw new Error(conciseError(processDetail(run)) || `WSL 命令失败（退出码 ${String(run.code)}）`)
}

/** Runs `flowctl version --json` inside the WSL distribution, one query per host. */
export async function runWslVersion(request: WslVersionRequest): Promise<VersionQueryResult> {
  const run = await runProcess(
    'wsl.exe',
    ['-d', request.distro, '--exec', 'bash', '-lc', wslVersionScript(request.flowctlPath, request.refresh)],
    { cwd: SPAWN_CWD, timeoutMs: 120_000 }
  )
  if (run.error !== null) {
    return { status: 'error', message: `无法启动 wsl.exe：${run.error.message}` }
  }
  if (run.code === 0) {
    const overview = parseVersionOverview(run.stdout)
    if (overview === null) {
      return { status: 'error', message: 'version --json 输出不是 JSON 对象' }
    }
    return { status: 'ok', overview }
  }
  if (run.code === 127 && run.stderr.includes('flowctl.mjs not found:')) {
    return {
      status: 'error',
      message: `WSL 里未找到 orca-workflow（路径 ${request.flowctlPath}）`
    }
  }
  if (run.stderr.includes('not implemented: version')) {
    return { status: 'unsupported' }
  }
  return {
    status: 'error',
    message: conciseError(processDetail(run)) || `WSL 命令失败（退出码 ${String(run.code)}）`
  }
}

/** Runs `flowctl upgrade workflow --json` inside the WSL distribution. */
export async function runWslUpgrade(request: WslUpgradeRequest): Promise<UpgradeRunResult> {
  const run = await runProcess(
    'wsl.exe',
    [
      '-d',
      request.distro,
      '--exec',
      'bash',
      '-lc',
      wslUpgradeScript(request.flowctlPath, request.force === true)
    ],
    { cwd: SPAWN_CWD, timeoutMs: UPGRADE_TIMEOUT_MS }
  )
  if (run.error !== null && !isTimeoutError(run.error)) {
    return { status: 'error', message: `无法启动 wsl.exe：${run.error.message}` }
  }
  if (run.code === 127 && run.stderr.includes('flowctl.mjs not found:')) {
    return {
      status: 'error',
      message: `WSL 里未找到 orca-workflow（路径 ${request.flowctlPath}）`
    }
  }
  return upgradeRunResult(
    run,
    conciseError(processDetail(run)) || `WSL 升级命令失败（退出码 ${String(run.code)}）`
  )
}
