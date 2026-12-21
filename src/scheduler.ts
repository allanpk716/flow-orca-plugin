// Refresh scheduling: active repositories poll on the Watch cadence, idle ones are only
// probed, agent events refresh one project after a debounce, and rounds never overlap.

/** Active repositories (a Flow, an action, or a refresh error) refresh on the Watch cadence. */
export const ACTIVE_REFRESH_INTERVAL_MS = 30_000
/** Idle repositories are only probed, to spare the GitHub API quota. */
export const IDLE_PROBE_INTERVAL_MS = 300_000
/** `agent.status.changed` bursts are debounced per project before triggering a refresh. */
export const EVENT_DEBOUNCE_MS = 2_000

/** What one round refreshes: exactly these projects, or every project after re-listing them. */
export type RefreshSelection = ReadonlySet<string> | 'all'

/** The per-project schedule the worker reports after every round. */
export interface ProjectScheduleState {
  projectId: string
  /** When the last round that selected this project completed; null when none has yet. */
  lastAttemptAt: number | null
  /** Active repositories get the short cadence; idle ones the long probe. */
  active: boolean
}

export interface RefreshSchedulerOptions {
  now: () => number
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  /** Runs one round over exactly these projects. Never called while another round runs. */
  refresh: (selection: RefreshSelection) => Promise<void>
}

export class RefreshScheduler {
  private readonly options: RefreshSchedulerOptions
  private readonly states = new Map<string, ProjectScheduleState>()
  private readonly pendingProjects = new Set<string>()
  private readonly debounceTimers = new Map<string, unknown>()
  private pendingAll = false
  private running = false
  private stopped = false
  private tickHandle: unknown = null

  constructor(options: RefreshSchedulerOptions) {
    this.options = options
  }

  /** Runs the initial full refresh and starts the cadence timer; the caller awaits the round. */
  async start(): Promise<void> {
    if (this.stopped) return
    await this.runRound('all')
  }

  /** Replaces the known projects; the worker calls this after every round. */
  syncProjects(states: readonly ProjectScheduleState[]): void {
    this.states.clear()
    for (const state of states) this.states.set(state.projectId, state)
  }

  /** Triggers a full refresh now, or merges it into the next round when one is running. */
  requestAll(): void {
    if (this.stopped) return
    if (this.running) {
      this.pendingAll = true
      return
    }
    void this.runRound('all')
  }

  /** Triggers a refresh of these projects now, or merges them into the next round. */
  requestRefresh(projectIds: Iterable<string>): void {
    if (this.stopped) return
    const known = [...projectIds].filter((projectId) => this.states.has(projectId))
    if (this.running) {
      for (const projectId of known) this.pendingProjects.add(projectId)
      return
    }
    if (known.length === 0) return
    void this.runRound(new Set(known))
  }

  /** Debounces an agent event for one project, then asks for exactly that project's refresh. */
  onAgentStatusChanged(projectId: string): void {
    if (this.stopped || !this.states.has(projectId)) return
    const previous = this.debounceTimers.get(projectId)
    if (previous !== undefined) this.options.clearTimer(previous)
    this.debounceTimers.set(
      projectId,
      this.options.setTimer(() => {
        this.debounceTimers.delete(projectId)
        this.requestRefresh([projectId])
      }, EVENT_DEBOUNCE_MS)
    )
  }

  /** Stops every timer; a round that is already running finishes without scheduling another. */
  stop(): void {
    this.stopped = true
    this.cancelTick()
    for (const handle of this.debounceTimers.values()) this.options.clearTimer(handle)
    this.debounceTimers.clear()
    this.pendingProjects.clear()
    this.pendingAll = false
  }

  private async runRound(selection: RefreshSelection): Promise<void> {
    if (this.stopped || this.running) return
    this.running = true
    this.cancelTick()
    try {
      await this.options.refresh(selection)
    } finally {
      this.running = false
      if (!this.stopped) this.afterRound()
    }
  }

  /** After a round: run the merged requests, or wait for the next project to come due. */
  private afterRound(): void {
    if (this.pendingAll || this.pendingProjects.size > 0) {
      const selection: RefreshSelection = this.pendingAll ? 'all' : new Set(this.pendingProjects)
      this.pendingAll = false
      this.pendingProjects.clear()
      void this.runRound(selection)
      return
    }
    this.scheduleTick()
  }

  private cancelTick(): void {
    if (this.tickHandle !== null) {
      this.options.clearTimer(this.tickHandle)
      this.tickHandle = null
    }
  }

  private scheduleTick(): void {
    if (this.stopped || this.tickHandle !== null) return
    this.tickHandle = this.options.setTimer(() => {
      this.tickHandle = null
      this.onTick()
    }, this.nextTickDelay())
  }

  private onTick(): void {
    if (this.stopped) return
    const due = this.dueProjectIds()
    if (this.running) {
      for (const projectId of due) this.pendingProjects.add(projectId)
      return
    }
    // Nothing known yet (or a skewed clock with nothing due): re-list and retry in full.
    if (due.size === 0) {
      if (this.states.size === 0) void this.runRound('all')
      else this.scheduleTick()
      return
    }
    void this.runRound(due)
  }

  private nextTickDelay(): number {
    let next: number | null = null
    for (const state of this.states.values()) {
      const dueAt = this.nextDueAt(state)
      next = next === null ? dueAt : Math.min(next, dueAt)
    }
    if (next === null) return ACTIVE_REFRESH_INTERVAL_MS
    return Math.max(0, next - this.options.now())
  }

  private nextDueAt(state: ProjectScheduleState): number {
    if (state.lastAttemptAt === null) return 0
    return state.lastAttemptAt + (state.active ? ACTIVE_REFRESH_INTERVAL_MS : IDLE_PROBE_INTERVAL_MS)
  }

  private dueProjectIds(): Set<string> {
    const now = this.options.now()
    const due = new Set<string>()
    for (const state of this.states.values()) {
      if (this.nextDueAt(state) <= now) due.add(state.projectId)
    }
    return due
  }
}
