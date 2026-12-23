import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IoCallOptions, StatusModelFn, StatusIo } from './protocol'

/** What loading flowctl answers: the resolved module's path and its usable exports. */
export interface LoadedFlowctl {
  path: string
  statusModel: StatusModelFn
  /** flowctl's optional `versionLabel` export; the worker validates it before use. */
  versionLabel?: unknown
}

/** Where the plugin looks for flowctl.mjs when the setting is empty, for error copy. */
export const DEFAULT_FLOWCTL_PATH = '~/.claude/skills/flow/flowctl.mjs'

function defaultFlowctlLocation(): string {
  return join(homedir(), '.claude', 'skills', 'flow', 'flowctl.mjs')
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
  // The mtime query busts the ESM cache, so an updated flowctl is used without restarting Orca.
  const moduleUrl = `${pathToFileURL(resolved).href}?mtime=${info.mtimeMs}`
  const module = (await import(moduleUrl)) as {
    statusModel?: unknown
    versionLabel?: unknown
  }
  if (typeof module.statusModel !== 'function') {
    throw new Error(`${resolved} 未导出 statusModel`)
  }
  return {
    path: resolved,
    statusModel: module.statusModel as StatusModelFn,
    versionLabel: module.versionLabel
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
