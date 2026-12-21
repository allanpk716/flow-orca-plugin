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
import { DEFAULT_FLOWCTL_PATH, loadStatusModel as defaultLoadStatusModel, runIo as defaultRunIo } from './flowctl'
import './protocol'
import type { FlowPanelSnapshot, StatusIo, StatusModel, StatusModelFn } from './protocol'

const STORAGE_KEY = 'flow.lastSnapshot'
const REFRESH_INTERVAL_MS = 30_000

/** Injectable worker dependencies; tests replace them through `setFlowWorkerDepsForTests`. */
export interface FlowWorkerDeps {
  loadStatusModel: (flowctlPath: string | null) => Promise<{
    path: string
    statusModel: StatusModelFn
  }>
  runIo: (projectPath: string) => StatusIo
  now: () => number
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  copyText: (text: string) => Promise<void>
}

const defaultFlowWorkerDeps: FlowWorkerDeps = {
  loadStatusModel: defaultLoadStatusModel,
  runIo: defaultRunIo,
  now: () => Date.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => clearTimeout(handle as number),
  copyText: defaultCopyText
}

export interface FlowWorker {
  /** Replays the stored snapshot, runs one full refresh, then starts polling. */
  start(): Promise<void>
  stop(): Promise<void>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const EMPTY_SNAPSHOT: FlowPanelSnapshot = {
  refreshedAt: null,
  refreshing: false,
  error: null,
  flowctlPath: null,
  totals: { projects: 0, actions: 0, running: 0 },
  projects: []
}

let testDeps: Partial<FlowWorkerDeps> | null = null

/** Test-only injection point; production always uses `defaultFlowWorkerDeps`. */
export function setFlowWorkerDepsForTests(overrides: Partial<FlowWorkerDeps> | null): void {
  testDeps = overrides
}

export function createFlowWorker(orca: OrcaWorkerApi, deps: FlowWorkerDeps): FlowWorker {
  let current: FlowPanelSnapshot = EMPTY_SNAPSHOT
  let refreshing = false
  let closed = false
  let timerHandle: unknown = null

  async function publish(next: FlowPanelSnapshot): Promise<void> {
    current = next
    orca.panels.post('flow.changed', { snapshot: next })
    try {
      await orca.storage.set(STORAGE_KEY, next as unknown as JsonValue)
    } catch {
      // Storage is a cache for the next start; a failed write must not fail the refresh.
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

  async function refreshAll(): Promise<void> {
    if (closed || refreshing) return
    refreshing = true
    try {
      const configured = await readConfiguredFlowctlPath()
      let loaded: { path: string; statusModel: StatusModelFn }
      try {
        loaded = await deps.loadStatusModel(configured)
      } catch (error) {
        await publish(
          aggregateSnapshot({
            refreshedAt: deps.now(),
            error: { kind: 'flowctl_missing', message: errorMessage(error) },
            flowctlPath: configured ?? DEFAULT_FLOWCTL_PATH,
            projects: [],
            workspaces: [],
            previous: current.projects
          })
        )
        return
      }
      let projectList: Awaited<ReturnType<typeof orca.host.call<'project.list'>>>
      let workspaceList: Awaited<ReturnType<typeof orca.host.call<'workspace.list'>>>
      try {
        projectList = await orca.host.call('project.list')
        workspaceList = await orca.host.call('workspace.list')
      } catch (error) {
        await publish(
          aggregateSnapshot({
            refreshedAt: deps.now(),
            error: { kind: 'project_list_failed', message: errorMessage(error) },
            flowctlPath: loaded.path,
            projects: [],
            workspaces: [],
            previous: current.projects
          })
        )
        return
      }
      const projects: ProjectRecord[] = localGitProjects(projectList.projects)
      const workspaces: WorkspaceRecord[] = workspaceRecords(workspaceList.workspaces)
      const inputs: ProjectRefreshInput[] = []
      for (const project of projects) {
        let model: StatusModel | null = null
        let error: string | null = null
        try {
          const io = deps.runIo(project.path)
          model = await loaded.statusModel({ gh: io.gh, git: io.git, orca: io.orca, cleanup: false })
        } catch (refreshError) {
          error = errorMessage(refreshError)
        }
        inputs.push({ project, model, error })
      }
      await publish(
        aggregateSnapshot({
          refreshedAt: deps.now(),
          error: null,
          flowctlPath: loaded.path,
          projects: inputs,
          workspaces,
          previous: current.projects
        })
      )
    } catch (error) {
      // The defined error kinds are handled above; anything else only lands in the log.
      orca.log(`flow refresh failed: ${errorMessage(error)}`)
    } finally {
      refreshing = false
    }
  }

  function scheduleNextRefresh(): void {
    if (closed || timerHandle !== null) return
    timerHandle = deps.setTimer(() => {
      timerHandle = null
      void refreshAll().finally(() => {
        if (!closed) scheduleNextRefresh()
      })
    }, REFRESH_INTERVAL_MS)
  }

  orca.panels.handle('flow.getState', async () => current)

  orca.panels.handle('flow.refresh', async () => {
    void refreshAll()
    return { ...current, refreshing: true }
  })

  orca.panels.handle('flow.open', async ({ projectId, flowId }) => {
    const section = current.projects.find((candidate) => candidate.projectId === projectId)
    if (section === undefined) return { opened: false }
    const flowWorkspaceId =
      flowId !== undefined ? section.flowWorkspaces[String(flowId)] ?? null : null
    const workspaceId = flowWorkspaceId ?? section.mainWorkspaceId
    if (workspaceId === null) return { opened: false }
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
      }
      await refreshAll()
      scheduleNextRefresh()
    },
    async stop(): Promise<void> {
      closed = true
      if (timerHandle !== null) {
        deps.clearTimer(timerHandle)
        timerHandle = null
      }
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
