import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, realpath, rm, stat, utimes } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  FlowctlVersionEntry,
  FlowctlVersionOverview,
  FlowctlUpgradeResult,
  IoCallOptions,
  StatusModelFn,
  StatusIo,
  UpgradeRunResult,
  VersionQueryResult
} from './protocol'

/** What loading flowctl answers: the copy, its private state dir, and the usable exports. */
export interface LoadedFlowctl {
  path: string
  /** The copied module graph's directory; deleted once a newer graph replaces it. */
  directory: string
  /** Plugin-private state dir, so the copy never writes the shared version-check cache. */
  stateDir: string
  statusModel: StatusModelFn
}

/** Where the plugin looks for flowctl.mjs when the setting is empty, for error copy. */
export const DEFAULT_FLOWCTL_PATH = '~/.claude/skills/flow/flowctl.mjs'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Text a login profile prints before flowctl's indented JSON object is skipped. */
export function jsonObjectText(stdout: string): string {
  const start = stdout.startsWith('{') ? 0 : stdout.indexOf('\n{') + 1
  return start > 0 || stdout.startsWith('{') ? stdout.slice(start) : stdout
}

function defaultFlowctlLocation(): string {
  return join(homedir(), '.claude', 'skills', 'flow', 'flowctl.mjs')
}

/** One version-named copy of the whole flowctl module graph. */
interface FlowctlModuleCopy {
  fingerprint: string
  directory: string
  stateDir: string
}

/** The copied graph per resolved flowctl path, so each version keeps its own URL. */
const flowctlModuleCopies = new Map<string, FlowctlModuleCopy>()

/** tmpdir prefix shared by every copy, including ones previous worker processes left behind. */
const FLOWCTL_COPY_PREFIX = 'flow-orca-plugin-flowctl-'

/**
 * How old a copy must be before a fresh load treats it as abandoned. Live workers touch their
 * copy on every refresh round, and a local upgrade keeps one untouched for at most ten
 * minutes, so fifteen minutes only spares copies nobody can prove are dead.
 */
const STALE_COPY_GRACE_MS = 15 * 60 * 1000

async function copyFlowctlGraph(resolved: string, fingerprint: string): Promise<FlowctlModuleCopy> {
  const source = dirname(resolved)
  const directory = await mkdtemp(join(tmpdir(), `${FLOWCTL_COPY_PREFIX}${fingerprint}-`))
  await cp(source, directory, { recursive: true, dereference: true })
  const stateDir = join(directory, 'state')
  await mkdir(stateDir, { recursive: true })
  return { fingerprint, directory, stateDir }
}

/** Collects `relative-path:mtime:size` for every file under root, in readdir order. */
async function collectFileFingerprints(
  root: string,
  relative: string,
  parts: string[]
): Promise<void> {
  for (const name of await readdir(relative === '' ? root : join(root, relative))) {
    const child = relative === '' ? name : `${relative}/${name}`
    const info = await stat(join(root, child)).catch(() => null)
    if (info === null) continue
    if (info.isDirectory()) await collectFileFingerprints(root, child, parts)
    else if (info.isFile()) parts.push(`${child}:${info.mtimeMs}:${info.size}`)
  }
}

/**
 * Fingerprints every file in the module directory, not just the entry: a release may touch
 * only upgrade.mjs or a file under stages/ while flowctl.mjs stays byte-identical, and git
 * rewrites sibling modules at its own pace during checkout.
 */
async function flowctlGraphFingerprint(source: string): Promise<string> {
  const parts: string[] = []
  await collectFileFingerprints(source, '', parts)
  parts.sort()
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

/**
 * Removes copies abandoned by dead worker processes. Orca starts a fresh plugin worker for
 * every startup and reload; each process's map starts empty, copies again, and nothing else
 * would ever delete the previous process's copy. Copies this process still holds and copies
 * younger than the grace period are left alone, so a concurrently starting worker keeps its
 * own graph.
 */
async function removeStaleFlowctlCopies(): Promise<void> {
  const keep = new Set([...flowctlModuleCopies.values()].map((copy) => basename(copy.directory)))
  const now = Date.now()
  const entries = await readdir(tmpdir()).catch(() => [])
  for (const name of entries) {
    if (!name.startsWith(FLOWCTL_COPY_PREFIX) || keep.has(name)) continue
    const directory = join(tmpdir(), name)
    const info = await stat(directory).catch(() => null)
    if (info === null || !info.isDirectory()) continue
    if (now - info.mtimeMs < STALE_COPY_GRACE_MS) continue
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Resolves flowctl.mjs, imports it, and extracts `statusModel`. */
export async function loadStatusModel(flowctlPath: string | null): Promise<LoadedFlowctl> {
  const candidate =
    flowctlPath !== null && flowctlPath !== '' ? flowctlPath : defaultFlowctlLocation()
  let resolved = candidate
  try {
    resolved = await realpath(candidate)
  } catch {
    throw new Error(`无法读取 ${candidate}`)
  }
  const info = await stat(resolved).catch(() => null)
  if (info === null || !info.isFile()) {
    throw new Error(`${resolved} 不是文件`)
  }
  // A changed file anywhere in the graph gets a version-named copy of the whole skills/flow
  // directory. Every module then resolves to a new URL, so an upgrade cannot mix the new
  // flowctl.mjs with ESM-cached siblings such as upgrade.mjs or state.mjs.
  const fingerprint = await flowctlGraphFingerprint(dirname(resolved))
  let copy = flowctlModuleCopies.get(resolved)
  if (copy !== undefined && copy.fingerprint === fingerprint) {
    // Mark the copy as still in use: another process's sweep then keeps it even after this
    // worker has run for hours.
    await utimes(copy.directory, new Date(), new Date()).catch(() => undefined)
  } else {
    const previous = copy
    try {
      copy = await copyFlowctlGraph(resolved, fingerprint)
    } catch (error) {
      throw new Error(`无法复制 ${dirname(resolved)}：${errorMessage(error)}`)
    }
    flowctlModuleCopies.set(resolved, copy)
    if (previous !== undefined) {
      // The old modules stay in the ESM cache, so deleting their files cannot disturb a
      // running import; refresh rounds never overlap, so no old statusModel call is in flight.
      await rm(previous.directory, { recursive: true, force: true }).catch(() => undefined)
    }
    await removeStaleFlowctlCopies()
  }
  const moduleUrl = pathToFileURL(join(copy.directory, basename(resolved))).href
  const module = (await import(moduleUrl)) as { statusModel?: unknown }
  if (typeof module.statusModel !== 'function') {
    throw new Error(`${resolved} 未导出 statusModel`)
  }
  return {
    path: resolved,
    directory: copy.directory,
    stateDir: copy.stateDir,
    statusModel: module.statusModel as StatusModelFn
  }
}

export interface CaptureRun {
  stdout: string
  stderr: string
  code: number | null
  error: Error | null
}

export function runProcess(
  file: string,
  args: string[],
  options: {
    input?: string
    env?: Record<string, string | undefined>
    cwd?: string
    timeoutMs: number
  }
): Promise<CaptureRun> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      env: options.env,
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const output: CaptureRun = { stdout: '', stderr: '', code: null, error: null }
    const stdoutDecoder = new TextDecoder()
    const stderrDecoder = new TextDecoder()
    child.stdout.on('data', (chunk) => {
      output.stdout += stdoutDecoder.decode(chunk, { stream: true })
    })
    child.stderr.on('data', (chunk) => {
      output.stderr += stderrDecoder.decode(chunk, { stream: true })
    })
    let finished = false
    // Grandchildren (e.g. git-remote-https) can keep the pipes open after a kill, so never
    // wait on "close" alone; this matches flowctl's one-second fallback.
    const timer =
      options.timeoutMs > 0
        ? setTimeout(() => {
            child.kill('SIGTERM')
            output.error = new Error(`timed out after ${options.timeoutMs} ms`)
            finish()
          }, options.timeoutMs)
        : null
    const finish = () => {
      if (finished) return
      finished = true
      output.stdout += stdoutDecoder.decode()
      output.stderr += stderrDecoder.decode()
      if (timer !== null) clearTimeout(timer)
      resolve(output)
    }
    child.on('error', (error) => {
      output.error = error
      finish()
    })
    child.on('exit', (code) => {
      const fallback = setTimeout(() => {
        if (output.code === null) output.code = code
        finish()
      }, 1_000) as unknown as { unref: () => void }
      fallback.unref()
    })
    child.on('close', (code) => {
      output.code = code
      finish()
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(options.input)
  })
}

/** Parses one target of flowctl `version --json`, rejecting malformed entries. */
function parseVersionEntry(value: unknown): FlowctlVersionEntry | null {
  if (!isRecord(value)) return null
  if (!Array.isArray(value.newer) || value.newer.some((tag) => typeof tag !== 'string')) return null
  if (typeof value.checkedAt !== 'number') return null
  const entry: FlowctlVersionEntry = {
    current: textOrNull(value.current),
    latest: textOrNull(value.latest),
    newer: value.newer,
    upgradeCommand: textOrNull(value.upgradeCommand),
    note: textOrNull(value.note),
    checkedAt: value.checkedAt,
    error: textOrNull(value.error)
  }
  if (typeof value.devCheckout === 'boolean') entry.devCheckout = value.devCheckout
  if (typeof value.installed === 'boolean') entry.installed = value.installed
  if (value.location === 'local' || value.location === 'windows') entry.location = value.location
  return entry
}

/** Parses flowctl `version --json`'s object; null when the output is not the contract. */
export function parseVersionOverview(stdout: string): FlowctlVersionOverview | null {
  let value: unknown
  try {
    value = JSON.parse(jsonObjectText(stdout))
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  const workflow = parseVersionEntry(value.workflow)
  const plugin = parseVersionEntry(value.plugin)
  if (workflow === null || plugin === null) return null
  return { workflow, plugin }
}

export interface LocalVersionRequest {
  flowctlPath: string | null
  refresh: boolean
}

/**
 * A command that runs JavaScript files the way `node script.mjs` does. Orca hosts plugin
 * workers in its bun-compiled runtime, whose executable answers orca CLI arguments instead
 * of running the script, so a plain-node interpreter has to be resolved first.
 */
export interface NodeCommand {
  file: string
  /** The file is an Electron binary and needs ELECTRON_RUN_AS_NODE=1 to act as node. */
  electron: boolean
}

/** The row error when no interpreter that can run flowctl was found on this machine. */
export const NO_NODE_MESSAGE =
  '找不到能运行 flowctl 的 node：PATH 里没有 node，也无法使用 Orca 自带的 node。安装 node 或把它加入 PATH 后重试。'

let cachedNodeCommand: NodeCommand | null = null

/** For tests: forget the cached resolution so the next call probes again. */
export function resetNodeCommandCache(): void {
  cachedNodeCommand = null
}

function nodeCommandEnv(command: NodeCommand): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  if (command.electron) env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

/** True when the command really answers `-p process.version` like node. */
async function probesAsNode(command: NodeCommand): Promise<boolean> {
  const run = await runProcess(command.file, ['-p', 'process.version'], {
    env: nodeCommandEnv(command),
    cwd: homedir(),
    timeoutMs: 5_000
  })
  return run.error === null && run.code === 0 && /^v\d+\.\d+\./.test(run.stdout.trim())
}

/**
 * The `Contents/MacOS` directory of the macOS app bundle a path lives in, or null outside
 * one. The app's main binary there runs node code with ELECTRON_RUN_AS_NODE=1, which is how
 * Orca's own launcher runs its CLI.
 */
export function electronMacOSDirFrom(execPath: string): string | null {
  const marker = '.app/Contents/Resources/'
  const index = execPath.indexOf(marker)
  if (index === -1) return null
  return `${execPath.slice(0, index + '.app'.length)}/Contents/MacOS`
}

async function electronCandidates(execPath: string): Promise<NodeCommand[]> {
  const macOSDir = electronMacOSDirFrom(execPath)
  if (macOSDir === null) return []
  const entries = await readdir(macOSDir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => ({ file: join(macOSDir, entry.name), electron: true }))
}

/**
 * Resolves the interpreter for flowctl subprocesses. A plain node process uses its own
 * executable; inside Orca's bun runtime it falls back to `node` on PATH and then, on macOS,
 * to the Orca app's Electron binary. Only successful probes are cached, so a node installed
 * later is picked up by the next query.
 */
export async function resolveNodeCommand(): Promise<NodeCommand | null> {
  if (cachedNodeCommand !== null) return cachedNodeCommand
  let resolved: NodeCommand | null = null
  if (!('bun' in process.versions)) {
    const own: NodeCommand = { file: process.execPath, electron: 'electron' in process.versions }
    if (await probesAsNode(own)) resolved = own
  }
  if (resolved === null) {
    const pathNode: NodeCommand = { file: 'node', electron: false }
    if (await probesAsNode(pathNode)) resolved = pathNode
  }
  if (resolved === null && process.platform === 'darwin') {
    for (const candidate of await electronCandidates(process.execPath)) {
      if (await probesAsNode(candidate)) {
        resolved = candidate
        break
      }
    }
  }
  if (resolved !== null) cachedNodeCommand = resolved
  return resolved
}

/**
 * Runs `flowctl version --json` as a node subprocess. flowctl's own upgrade helpers spawn
 * `process.execPath`, so importing it inside the worker would break on Orca's runtime.
 */
export async function runFlowctlVersion(
  request: LocalVersionRequest,
  resolveNode: () => Promise<NodeCommand | null> = resolveNodeCommand
): Promise<VersionQueryResult> {
  const candidate =
    request.flowctlPath !== null && request.flowctlPath !== '' ? request.flowctlPath : defaultFlowctlLocation()
  let resolved = candidate
  try {
    resolved = await realpath(candidate)
  } catch {
    return { status: 'error', message: `无法读取 ${candidate}` }
  }
  const info = await stat(resolved).catch(() => null)
  if (info === null || !info.isFile()) {
    return { status: 'error', message: `${resolved} 不是文件` }
  }
  const node = await resolveNode()
  if (node === null) return { status: 'error', message: NO_NODE_MESSAGE }
  const args = [resolved, 'version', '--json']
  if (request.refresh) args.push('--refresh')
  const run = await runProcess(node.file, args, {
    env: nodeCommandEnv(node),
    cwd: homedir(),
    timeoutMs: 120_000
  })
  if (run.error !== null) {
    return { status: 'error', message: `无法启动 node：${run.error.message}` }
  }
  if (run.code === 0) {
    const overview = parseVersionOverview(run.stdout)
    if (overview === null) {
      return { status: 'error', message: 'version --json 输出不是 JSON 对象' }
    }
    return { status: 'ok', overview }
  }
  if (run.stderr.includes('not implemented: version')) {
    return { status: 'unsupported' }
  }
  return {
    status: 'error',
    message: processDetail(run) || `flowctl version 失败（退出码 ${String(run.code)}）`
  }
}

export interface LocalUpgradeRequest {
  flowctlPath: string | null
  /** Which flowctl upgrade command to run. */
  target: 'workflow' | 'plugin'
  /** Only workflow upgrades accept --force; the plugin runner ignores it. */
  force?: boolean
}

/** The upgrade command's ten-minute ceiling, shared by the local and WSL runners. */
export const UPGRADE_TIMEOUT_MS = 10 * 60 * 1000
/** The failed-result reason when the upgrade command hits that ceiling. */
export const UPGRADE_TIMEOUT_MESSAGE = '升级超时：10 分钟'

const UPGRADE_STATUSES = [
  'upgraded',
  'up-to-date',
  'refused',
  'failed',
  'approval_required'
] as const

/** Parses flowctl `upgrade workflow|plugin --json`'s object; null when not the contract. */
export function parseUpgradeResult(stdout: string): FlowctlUpgradeResult | null {
  let value: unknown
  try {
    value = JSON.parse(jsonObjectText(stdout))
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  if (!UPGRADE_STATUSES.includes(value.status as (typeof UPGRADE_STATUSES)[number])) return null
  let approval: FlowctlUpgradeResult['approval'] = null
  if (value.approval !== null && value.approval !== undefined) {
    if (!isRecord(value.approval)) return null
    let access: string[] | null = null
    if (Array.isArray(value.approval.access)) {
      if (!value.approval.access.every((item) => typeof item === 'string')) return null
      access = value.approval.access
    } else if (value.approval.access !== null && value.approval.access !== undefined) {
      return null
    }
    approval = { access, command: textOrNull(value.approval.command) }
  }
  return {
    status: value.status as FlowctlUpgradeResult['status'],
    from: textOrNull(value.from),
    to: textOrNull(value.to),
    reason: textOrNull(value.reason),
    rollback: textOrNull(value.rollback),
    approval
  }
}

/** runProcess's timeout error, recognized so upgrades report the ten-minute timeout. */
export function isTimeoutError(error: Error | null): boolean {
  return error !== null && /timed out/.test(error.message)
}

/**
 * Maps one finished upgrade run: parseable JSON wins even when flowctl exits non-zero,
 * because refused and failed upgrades are valid results that exit 1.
 */
export function upgradeRunResult(run: CaptureRun, fallbackMessage: string): UpgradeRunResult {
  if (isTimeoutError(run.error)) {
    return { status: 'error', message: UPGRADE_TIMEOUT_MESSAGE }
  }
  const result = parseUpgradeResult(run.stdout)
  if (result !== null) return { status: 'ok', result }
  return { status: 'error', message: fallbackMessage }
}

/** Runs `flowctl upgrade workflow|plugin --json` as a node subprocess, like the version query. */
export async function runFlowctlUpgrade(
  request: LocalUpgradeRequest,
  resolveNode: () => Promise<NodeCommand | null> = resolveNodeCommand
): Promise<UpgradeRunResult> {
  const candidate =
    request.flowctlPath !== null && request.flowctlPath !== ''
      ? request.flowctlPath
      : defaultFlowctlLocation()
  let resolved = candidate
  try {
    resolved = await realpath(candidate)
  } catch {
    return { status: 'error', message: `无法读取 ${candidate}` }
  }
  const info = await stat(resolved).catch(() => null)
  if (info === null || !info.isFile()) {
    return { status: 'error', message: `${resolved} 不是文件` }
  }
  const node = await resolveNode()
  if (node === null) return { status: 'error', message: NO_NODE_MESSAGE }
  const force = request.target === 'workflow' && request.force === true
  const run = await runProcess(
    node.file,
    [resolved, 'upgrade', request.target, ...(force ? ['--force'] : []), '--json'],
    {
      env: nodeCommandEnv(node),
      cwd: homedir(),
      timeoutMs: UPGRADE_TIMEOUT_MS
    }
  )
  if (run.error !== null && !isTimeoutError(run.error)) {
    return { status: 'error', message: `无法启动 node：${run.error.message}` }
  }
  return upgradeRunResult(
    run,
    processDetail(run) || `upgrade ${request.target} 失败（退出码 ${String(run.code)}）`
  )
}

function invocationOf(file: string, args: string[]): string {
  return `${file} ${args.join(' ')}`.trim()
}

function processDetail(run: CaptureRun): string {
  return [run.stderr, run.stdout].filter(Boolean).join('\n').trim()
}

async function capture(
  file: string,
  args: string[],
  options: {
    input?: string
    env?: Record<string, string | undefined>
    cwd: string
    timeoutMs: number
  }
): Promise<string> {
  const invocation = invocationOf(file, args)
  const run = await runProcess(file, args, options)
  if (run.error !== null) throw new Error(`${invocation} failed: ${run.error.message}`)
  if (run.code === 0) return run.stdout
  throw new Error(processDetail(run) || `${invocation} failed (exit ${run.code})`)
}

interface OrcaResponse {
  ok?: boolean
  result?: unknown
  error?: { message?: string; code?: string }
}

function parseResponse(text: string): OrcaResponse | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as OrcaResponse) : null
  } catch {
    return null
  }
}

export async function callOrca(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; env?: Record<string, string | undefined> }
): Promise<unknown> {
  const invocation = invocationOf(`orca ${command}`, args)
  const run = await runProcess('orca', [command, ...args], {
    env: options.env,
    cwd: options.cwd,
    timeoutMs: options.timeoutMs
  })
  const response = parseResponse(run.stdout)
  if (run.error !== null) throw new Error(`${invocation} failed: ${run.error.message}`)
  if (response?.ok === true) return response.result
  const error = new Error(
    response?.error?.message || processDetail(run) || `${invocation} failed (exit ${run.code})`
  ) as Error & { code?: string }
  error.code = response?.error?.code
  throw error
}

/**
 * One io bundle per project: every gh/git/orca spawn defaults to the project's path as cwd,
 * because flowctl's `gh api` uses an `{owner}/{repo}` placeholder that `-R` cannot replace.
 */
export function runIo(projectPath: string): StatusIo {
  const withProjectCwd = (
    options: IoCallOptions = {}
  ): { input?: string; env?: Record<string, string | undefined>; cwd: string } => ({
    input: options.input,
    env: options.env,
    cwd: options.cwd ?? projectPath
  })
  return {
    gh: (args, options) =>
      capture('gh', args, {
        ...withProjectCwd(options),
        timeoutMs: options?.timeout ?? 60_000
      }),
    git: (args, options) =>
      capture('git', args, {
        ...withProjectCwd(options),
        timeoutMs: options?.timeout ?? 60_000
      }),
    orca: (command, args, options) =>
      callOrca(command, args, {
        ...withProjectCwd(options),
        timeoutMs: options?.timeout ?? 30_000
      })
  }
}
