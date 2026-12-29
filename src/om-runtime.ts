/** Background single-flight memory preparation over live DSH sessions. */
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { estimateEntryTokens } from './instant.ts'
import { MemoryCheckpoint, waitForMemory } from './om/checkpoint.ts'
import { foldMemoryLedger, MemoryLedgerFold, isProtectedObservation, needsRuleReplay, OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS } from './om/ledger.ts'
import { ObservationSegments } from './om/segments.ts'
import { addMemoryTokens } from './om/usage.ts'
import { MEMORY_WORKER_MAX_ITEMS, MemoryScopeOverflowError, runMemoryWorker } from './om/workers.ts'
import type { MemoryWorkerInput, MemoryWorkerResult } from './om/workers.ts'
import type { MemoryRunReceipt, MemoryRunRejection, MemorySessionsResponse, MemorySessionSummary, MemoryView } from './om/view-types.ts'
import { buildMemoryView } from './om/view.ts'
import type {
  DropBatch, MemoryCallTotals, MemoryEvent, MemoryLedger, MemoryObservation, MemorySource, ObservationBatch, ReflectionBatch, ResolvedMemoryConfig,
} from './om/types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:dsh-blackhole/om/v2/observations': ObservationBatch
    'plugin:dsh-blackhole/om/v2/reflections': ReflectionBatch
    'plugin:dsh-blackhole/om/v2/drops': DropBatch
  }
}

export { MemoryCheckpoint } from './om/checkpoint.ts'

export class MemoryAccessError extends Error {
  constructor(readonly code: MemoryRunRejection, readonly status: number, message: string) { super(message) }
}

interface MemoryJob { owner: MemoryRuntime; controller: AbortController; generation: number; deadlineAt: number; force: boolean; promise: Promise<void> }
type RunStage = (input: MemoryWorkerInput) => Promise<MemoryWorkerResult>
interface SessionMemoryState {
  usage: MemoryCallTotals
  emptyDropScope?: string
  leases: Set<MemoryRuntime>
  requestedOwner?: MemoryRuntime
  active?: MemoryJob
  generation: number
  dirty: boolean
  forceRequested?: boolean
  confirmedLogSeq: number
  confirmedProviderIdentity?: symbol
  pendingRecordSeq?: number
  retryAt: number
  retryOwner?: symbol
  retryTimer?: ReturnType<typeof setTimeout>
  lastError?: string
}
const registryKey = Symbol.for('dsh-blackhole.observational-memory-runtime.v2')
const processState = globalThis as typeof globalThis & { [registryKey]?: WeakMap<Session, SessionMemoryState> }
const states = processState[registryKey] ??= new WeakMap<Session, SessionMemoryState>()
const recordTypes = new Set<string>([OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS])
const lastSource = (record: MemoryObservation): number => Math.max(...record.sourceEventSeqs)
const pipelineTimeout = () => new DOMException('observational memory pipeline timed out', 'TimeoutError')

function cancelRetry(state: SessionMemoryState): void {
  clearTimeout(state.retryTimer)
  state.retryTimer = undefined
}

export class MemoryRuntime {
  private alive = false
  private disposed = false
  private started = false
  private readonly seenSessions = new Map<string, WeakRef<Session>>()
  private readonly lifetime = new AbortController()
  private readonly retryIdentity = Symbol('observational memory retry owner')
  private readonly sessions = new Set<Session>()
  private readonly segments = new WeakMap<Session, ObservationSegments>()
  private readonly histories = new WeakMap<Session, { provider?: symbol; fold: MemoryLedgerFold }>()
  private readonly admittedSessions = new WeakSet<Session>()
  private readonly jobs = new Set<Promise<void>>()
  private readonly disposers: Array<() => unknown> = []
  private readonly checkpoint: MemoryCheckpoint
  private readonly owner: { context: Context }

  constructor(context: Context, readonly config: ResolvedMemoryConfig) {
    this.owner = { context }
    this.checkpoint = new MemoryCheckpoint(context, config.timeoutMs)
  }

  start(requestExisting = true): void {
    if (this.started || this.disposed || !this.config.enabled) return
    this.started = true
    this.alive = true
    const ctx = this.owner.context
    try {
      // Own each hook separately so changing settings does not retain old runtimes.
      this.disposers.push(ctx.effect(() => () => this.dispose(), 'dsh-blackhole observational memory lifetime'))
      this.disposers.push(ctx.on('session/created', session => { this.admittedSessions.add(session); this.request(session) }))
      this.disposers.push(ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end') { this.admittedSessions.add(session); this.request(session) }
      }))
      this.disposers.push(ctx.on('agent/created', ({ agent }) => {
        this.admittedSessions.add(agent.session)
        this.request(agent.session)
        return undefined
      }))
      this.disposers.push(ctx.on('agent/status', ({ agent, status }) => {
        if (status === 'idle') { this.admittedSessions.add(agent.session); this.request(agent.session) }
      }))
      this.disposers.push(ctx.on('session/disposed', session => { if (this.alive) this.invalidate(session) }))
      if (requestExisting) for (const session of ctx.sessions.list()) this.request(session)
    } catch (error) {
      void this.dispose()
      throw error
    }
  }

  private scopeAllows(session: Session): boolean {
    const agent = this.owner.context.get('agents')?.get(session.id)
    if (agent !== undefined && agent.session !== session) return false
    if (agent === undefined && this.admittedSessions.has(session)) return true
    const subject = agent ?? { id: session.id, session } as Agent
    const carrier = scopeTarget(subject, subject) as unknown as { [Context.filter](context: Context): boolean }
    return carrier[Context.filter](this.owner.context)
  }

  private readable(session: Session): boolean {
    return !this.disposed && this.owner.context.sessions.get(session.id) === session && this.scopeAllows(session)
  }

  private eligible(session: Session): boolean {
    return this.alive && this.config.enabled && this.readable(session)
      && (this.config.subagents || (session.header.origin !== 'subagent' && (session.header.delegationDepth ?? 0) === 0))
  }

  private remember(session: Session): void {
    this.seenSessions.delete(session.id)
    this.seenSessions.set(session.id, new WeakRef(session))
    if (this.seenSessions.size > 50) this.seenSessions.delete(this.seenSessions.keys().next().value!)
  }

  private resolveSession(id: string): Session {
    if (this.disposed) throw new MemoryAccessError('disposed', 410, 'memory owner is disposed')
    const session = this.owner.context.sessions.get(id as SessionId)
    if (session === undefined) {
      const disposed = this.seenSessions.has(id)
      throw new MemoryAccessError(disposed ? 'disposed' : 'missing', disposed ? 410 : 404,
        disposed ? 'session is no longer live' : 'live session was not found')
    }
    if (!this.readable(session)) throw new MemoryAccessError('foreign', 403, 'session is outside this memory owner scope')
    this.remember(session)
    return session
  }

  private runReason(session: Session): MemoryRunRejection | null {
    if (!this.config.enabled) return 'disabled'
    if (this.config.models.observer.length === 0) return 'no-model'
    if (!this.config.subagents && (session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0)) return 'foreign'
    if (!this.checkpoint.available(session)) return 'unavailable'
    return null
  }

  private sessionSummary(session: Session): MemorySessionSummary {
    const state = states.get(session)
    const runReason = this.runReason(session)
    return { id: session.id, origin: session.header.origin ?? 'root', seq: session.seq,
      running: state?.active !== undefined, queued: state?.dirty === true || state?.forceRequested === true,
      canRun: runReason === null, runReason }
  }

  /** Inspector APIs never start this runtime, register worker hooks, flush, or call a model. */
  listSessions(): MemorySessionsResponse {
    if (this.disposed) throw new MemoryAccessError('disposed', 410, 'memory owner is disposed')
    const sessions: MemorySessionSummary[] = []
    let truncated = false
    for (const session of this.owner.context.sessions.list()) {
      if (!this.readable(session)) continue
      if (sessions.length === 50) { truncated = true; break }
      this.remember(session)
      sessions.push(this.sessionSummary(session))
      if (Buffer.byteLength(JSON.stringify({ ok: true, sessions, truncated: false, limit: 50 })) > 49_000) {
        sessions.pop()
        truncated = true
        break
      }
    }
    return { ok: true, sessions, truncated, limit: 50 }
  }

  async readView(id: string, offset = 0, limit = 10, callerSignal?: AbortSignal): Promise<MemoryView> {
    const session = this.resolveSession(id)
    const readBudget = Math.min(10_000, this.config.timeoutMs)
    const deadlineAt = performance.now() + readBudget
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(readBudget),
      ...(callerSignal === undefined ? [] : [callerSignal])])
    signal.throwIfAborted()
    const current = (): boolean => this.readable(session)
    const events = await waitForMemory(session.readEvents(), signal)
    signal.throwIfAborted()
    if (!current()) throw new MemoryAccessError('disposed', 410, 'session or memory owner changed while reading')
    const state = states.get(session)
    const identity = this.checkpoint.identity(session)
    const previousConfirmedLogSeq = identity !== undefined && state?.confirmedProviderIdentity === identity ? state.confirmedLogSeq : undefined
    let confirmedLogSeq: number | undefined
    let confirmationReason = identity === undefined ? 'active persistence provider is unavailable' : null
    try {
      if (identity !== undefined && await this.checkpoint.readback(session, events, signal, current)) confirmedLogSeq = events.length - 1
      else if (identity !== undefined) confirmationReason = 'the current log prefix has not been exactly read back from storage'
    } catch (error) {
      callerSignal?.throwIfAborted()
      if (!current()) throw new MemoryAccessError('disposed', 410, 'session or memory owner changed while reading storage')
      confirmationReason = error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512)
    }
    // A historical watermark is not proof of the provider's current contents.
    if (confirmedLogSeq === undefined && previousConfirmedLogSeq !== undefined && previousConfirmedLogSeq >= 0
      && previousConfirmedLogSeq < events.length && !signal.aborted && performance.now() < deadlineAt
      && this.checkpoint.identity(session) === identity) {
      try {
        if (await this.checkpoint.readback(session, events.slice(0, previousConfirmedLogSeq + 1), signal, current)) {
          confirmedLogSeq = previousConfirmedLogSeq
        }
      } catch (error) {
        confirmationReason = error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512)
      }
    }
    callerSignal?.throwIfAborted()
    if (!current()) throw new MemoryAccessError('disposed', 410, 'session or memory owner changed while reading storage')
    if (this.checkpoint.identity(session) !== identity) {
      confirmedLogSeq = undefined
      confirmationReason = 'active persistence provider changed during readback'
    }
    return buildMemoryView(session, events, { session: this.sessionSummary(session), enabled: this.config.enabled, offset, limit,
      history: this.history(session), liveUsage: state ? { ...state.usage } : null,
      confirmedLogSeq, confirmationReason, runtime: { running: state?.active !== undefined,
        queued: state?.dirty === true || state?.forceRequested === true, generation: state?.generation ?? 0,
        ...(state?.retryTimer === undefined ? {} : { retryInMs: Math.max(0, state.retryAt - Date.now()) }),
        pendingRecordSeq: state?.pendingRecordSeq ?? null, error: state?.lastError?.slice(0, 512) ?? null } })
  }

  validateRun(id: string, signal?: AbortSignal): void {
    signal?.throwIfAborted()
    const session = this.resolveSession(id)
    const reason = this.runReason(session)
    if (reason !== null) throw new MemoryAccessError(reason, reason === 'foreign' ? 403 : reason === 'unavailable' ? 503 : 409,
      `memory run is unavailable: ${reason}`)
  }

  /** Explicit force is merged per live Session and leaves the HTTP request before model work. */
  runNow(id: string, signal?: AbortSignal): MemoryRunReceipt {
    this.validateRun(id, signal)
    const session = this.resolveSession(id)
    if (!this.alive) throw new MemoryAccessError('unavailable', 503, 'memory worker runtime has not started')
    const state = this.stateFor(session)
    const merged = state.forceRequested === true || state.active?.force === true
    if (!merged) {
      state.requestedOwner = this
      state.forceRequested = true
      state.dirty = true
      this.schedule(session, state)
    }
    return { session: session.id, action: 'run-now', state: merged ? 'merged' : 'queued', generation: state.generation }
  }

  private stateFor(session: Session): SessionMemoryState {
    let state = states.get(session)
    if (state === undefined) {
      state = { leases: new Set(), generation: 0, dirty: false, confirmedLogSeq: -1, retryAt: 0,
        usage: { calls: 0, inputTokens: 0, outputTokens: 0 } }
      states.set(session, state)
    }
    state.leases.add(this)
    this.sessions.add(session)
    return state
  }

  request(session: Session): void {
    if (!this.eligible(session)) return
    const state = this.stateFor(session)
    if (!state.forceRequested) state.requestedOwner = this
    state.dirty = true
    this.schedule(session, state)
  }

  private schedule(session: Session, state: SessionMemoryState): void {
    if (!state.dirty || state.active !== undefined) return
    // Leave synchronous Session publication and resolve the lease after any pending owner teardown.
    queueMicrotask(() => state.requestedOwner?.launch(session, state))
  }

  private launch(session: Session, state: SessionMemoryState): void {
    if (!this.eligible(session) || states.get(session) !== state || !state.leases.has(this)
      || state.active !== undefined || !state.dirty) return
    state.dirty = false
    const force = state.forceRequested === true
    const delay = state.retryAt - Date.now()
    if (!force && delay > 0) {
      // Coalesce activity without extending the deadline. Resolve the live lease at wake-up.
      if (state.retryTimer === undefined) {
        const timer = setTimeout(() => {
          if (state.retryTimer !== timer || states.get(session) !== state) return
          state.retryTimer = undefined
          state.requestedOwner?.request(session)
        }, delay)
        timer.unref()
        state.retryTimer = timer
      }
      return
    }
    cancelRetry(state)
    state.forceRequested = false
    const budget = Math.min(300_000, this.config.timeoutMs * (this.config.maxBatchesPerRun + 3))
    const job: MemoryJob = { owner: this, controller: new AbortController(), generation: state.generation,
      deadlineAt: performance.now() + budget, force, promise: Promise.resolve() }
    state.active = job
    const timer = setTimeout(() => job.controller.abort(pipelineTimeout()), budget)
    const work = this.run(session, state, job).catch(error => {
      if (this.eligible(session) && states.get(session) === state && state.active === job && state.generation === job.generation) {
        state.lastError = error instanceof Error ? error.message : String(error)
        // Only the first background timeout in a failure streak can generate its own wake-up.
        // Never discard a real trigger that arrived while this job was in flight.
        if (!force && state.retryOwner === undefined && this.config.retryDelayMs > 0
          && error instanceof Error && error.name === 'TimeoutError') state.dirty = true
        state.retryAt = Date.now() + this.config.retryDelayMs
        state.retryOwner = this.retryIdentity
        this.owner.context.logger.warn(`observational memory failed: ${state.lastError.slice(0, 512)}`)
      }
    }).finally(() => {
      clearTimeout(timer)
      this.jobs.delete(work)
      if (state.active !== job) return
      state.active = undefined
      this.schedule(session, state)
    })
    job.promise = work
    this.jobs.add(work)
  }

  private current(session: Session, state: SessionMemoryState, job: MemoryJob): boolean {
    return this.eligible(session) && states.get(session) === state && state.leases.has(this)
      && state.active === job && state.generation === job.generation && !job.controller.signal.aborted
  }

  private assertCurrent(session: Session, state: SessionMemoryState, job: MemoryJob, signal: AbortSignal): void {
    if (performance.now() >= job.deadlineAt) job.controller.abort(pipelineTimeout())
    signal.throwIfAborted()
    if (!this.current(session, state, job)) throw new Error('observational memory session or owner changed')
  }

  private async confirm(session: Session, state: SessionMemoryState, job: MemoryJob, seq: number, signal: AbortSignal): Promise<symbol> {
    this.assertCurrent(session, state, job, signal)
    const identity = this.checkpoint.identity(session)
    if (identity === undefined) throw new Error('observational memory persistence provider is unavailable')
    if (!await this.checkpoint.verify(session, seq, signal, () => this.current(session, state, job))) {
      throw new Error(`observational memory checkpoint #${seq} is not confirmed by persistent storage`)
    }
    this.assertCurrent(session, state, job, signal)
    if (this.checkpoint.identity(session) !== identity) throw new Error('observational memory persistence provider changed')
    return identity
  }

  private readEvents(session: Session, signal?: AbortSignal) {
    const read = session.readEvents.bind(session)
    const active = states.get(session)?.active
    const signals = [this.lifetime.signal, ...(signal === undefined ? [] : [signal]),
      ...(active?.owner === this ? [active.controller.signal] : [])]
    return waitForMemory(read(), AbortSignal.any(signals))
  }

  private history(session: Session): MemoryLedgerFold {
    const provider = this.checkpoint.identity(session)
    const current = this.histories.get(session)
    if (current && current.provider === provider) return current.fold
    const fold = new MemoryLedgerFold()
    this.histories.set(session, { provider, fold })
    return fold
  }

  private async ledger(session: Session, state: SessionMemoryState, signal?: AbortSignal): Promise<MemoryLedger> {
    const identity = state.confirmedProviderIdentity
    const cut = state.confirmedLogSeq
    if (identity === undefined || this.checkpoint.identity(session) !== identity) return foldMemoryLedger([])
    const events = await this.readEvents(session, signal)
    if (!this.eligible(session) || this.checkpoint.identity(session) !== identity) return foldMemoryLedger([])
    return this.history(session).fold(events.slice(0, cut + 1))
  }

  async readLedger(session: Session, signal?: AbortSignal): Promise<MemoryLedger> {
    const state = states.get(session)
    if (state === undefined || !this.eligible(session)) return foldMemoryLedger([])
    return this.ledger(session, state, signal)
  }

  async status(session: Session): Promise<{ committedThroughSeq: number; confirmedThroughSeq: number; running: boolean; pendingRecordSeq?: number; error?: string }> {
    const events = await this.readEvents(session)
    const state = states.get(session)
    const history = this.history(session)
    const confirmedThroughSeq = state?.confirmedProviderIdentity !== undefined && state.confirmedProviderIdentity === this.checkpoint.identity(session)
      ? history.fold(events.slice(0, state.confirmedLogSeq + 1)).observedThroughSeq : -1
    return { committedThroughSeq: history.fold(events).observedThroughSeq, confirmedThroughSeq,
      running: state?.active !== undefined, pendingRecordSeq: state?.pendingRecordSeq, error: state?.lastError }
  }

  private chunk(sources: readonly MemorySource[], activePins: number): MemorySource[] {
    const result: MemorySource[] = []
    let tokens = 0
    let automaticRecords = 0
    for (const source of sources) {
      const cost = estimateEntryTokens(source.text) + 32
      const automatic = source.constraints.length + source.revocations.length
      if (tokens + cost > this.config.chunkMaxTokens || result.length >= MEMORY_WORKER_MAX_ITEMS) break
      if (needsRuleReplay(source, activePins + automaticRecords)) {
        if (!result.length) result.push(source)
        break
      }
      if (automaticRecords + automatic >= MEMORY_WORKER_MAX_ITEMS) break
      result.push(source)
      tokens += cost
      automaticRecords += automatic
    }
    return result
  }

  /** A window rejection costs no generation. Retry only the prefix whose storage was just verified. */
  private async observe(
    session: Session, ledger: MemoryLedger, events: readonly MemoryEvent[], first: MemorySource,
    chunk: MemorySource[], deriveRules: boolean, provider: symbol, runStage: RunStage,
  ): Promise<ObservationBatch | undefined> {
    const context = { ...ledger, activeObservations: ledger.activeObservations.filter(record => !record.derived) }
    let segments = this.segments.get(session)
    if (!chunk.length) segments ??= new ObservationSegments(first.seq, provider, ledger.observedThroughSeq)
    let maxChars: number | undefined
    for (;;) {
      const part = segments?.next(first, this.config.chunkMaxTokens - 32, maxChars)
      const sources = deriveRules ? [{ ...(part ?? first), constraints: [], revocations: [] }] : part ? [part] : chunk
      const throughSeq = sources.at(-1)!.seq
      let result: MemoryWorkerResult
      try {
        result = await runStage({ stage: 'observer', ledger: context, sources, throughSeq, events })
      } catch (error) {
        if (!(error instanceof MemoryScopeOverflowError) || error.stage !== 'observer') throw error
        if (sources.length > 1) {
          chunk = chunk.slice(0, Math.ceil(sources.length / 2))
        } else {
          const text = sources[0]!.text
          if (text.length <= (text.codePointAt(0)! > 0xffff ? 2 : 1)) throw error
          segments ??= new ObservationSegments(first.seq, provider, ledger.observedThroughSeq)
          maxChars = Math.floor(text.length / 2)
        }
        continue
      }
      if (result.observations === undefined) throw new Error('observer did not return a complete observation batch')
      const data: ObservationBatch | undefined = segments && part
        ? segments.accept(part, result.observations, result.usage, maxChars)
        : { version: 2, throughSeq, sourceSeqs: sources.map(source => source.seq), observations: result.observations, usage: result.usage }
      if (!data) {
        this.segments.set(session, segments!)
        return undefined
      }
      return deriveRules ? { ...data, sourceRules: 'derive' } : data
    }
  }

  private async reflect(ledger: MemoryLedger, runStage: RunStage): Promise<ReflectionBatch> {
    const pending = ledger.activeObservations.filter(record => !record.derived && lastSource(record) > ledger.reflectedThroughSeq)
      .sort((a, b) => lastSource(a) - lastSource(b))
    if (!pending.length) return { version: 2, throughSeq: ledger.observedThroughSeq, reflections: [] }
    // A scalar cursor cannot express a partially reviewed source. Only complete group ends are valid cuts.
    const ends: number[] = []
    for (let end = 1; end <= Math.min(pending.length, MEMORY_WORKER_MAX_ITEMS); end++) {
      if (end === pending.length || lastSource(pending[end - 1]!) !== lastSource(pending[end]!)) ends.push(end)
    }
    if (!ends.length) throw new Error('one memory source produced too many observations for a complete reflection batch')
    let groups = ends.length
    for (;;) {
      const end = ends[groups - 1]!
      const throughSeq = end === pending.length ? ledger.observedThroughSeq : lastSource(pending[end - 1]!)
      const context = { ...ledger, activeObservations: pending.slice(0, end) }
      try {
        const result = await runStage({ stage: 'reflector', sources: [], ledger: context, throughSeq })
        if (!result.reflections) throw new Error('reflector did not return a complete reflection batch')
        return { version: 2, throughSeq, reflections: result.reflections, usage: result.usage }
      } catch (error) {
        if (!(error instanceof MemoryScopeOverflowError) || error.stage !== 'reflector' || groups === 1) throw error
        groups = Math.ceil(groups / 2)
      }
    }
  }

  private async drop(ledger: MemoryLedger, state: SessionMemoryState, force: boolean, runStage: RunStage): Promise<DropBatch | undefined> {
    if (!this.config.models.dropper.length || !ledger.activeReflections.length) return
    const pool = ledger.activeObservations.filter(record => !record.derived)
    if (!force && pool.reduce((sum, record) => sum + estimateEntryTokens(record.content), 0) <= this.config.poolMaxTokens) return
    const supported = new Set(ledger.activeReflections.flatMap(record => record.supportingObservationIds))
    const activeObservations = pool.filter(record => !isProtectedObservation(record) && supported.has(record.id)).slice(0, MEMORY_WORKER_MAX_ITEMS)
    if (!activeObservations.length) return
    const ids = new Set(activeObservations.map(record => record.id))
    const activeReflections = ledger.activeReflections.filter(record => record.supportingObservationIds.some(id => ids.has(id)))
    const maxDropCount = Math.min(32, Math.max(1, Math.floor(activeObservations.length / 4)))
    const throughSeq = ledger.observedThroughSeq
    // Exclude unrelated log traffic. Retain a single digest rather than holding the entire scope alive.
    const digest = createHash('sha256').update(JSON.stringify([this.config, throughSeq, maxDropCount, activeObservations]))
    for (const support of activeReflections) digest.update(JSON.stringify(support))
    const scope = digest.digest('hex')
    if (!force && state.emptyDropScope === scope) return
    state.emptyDropScope = undefined
    const result = await runStage({ stage: 'dropper', sources: [], throughSeq, maxDropCount,
      ledger: { ...ledger, activeObservations, activeReflections } })
    if (!result.dropIds) throw new Error('dropper did not return a complete drop batch')
    if (!result.dropIds.length) {
      state.emptyDropScope = scope
      return
    }
    return { version: 2, observationIds: result.dropIds, usage: result.usage }
  }

  private async commit(
    session: Session, state: SessionMemoryState, job: MemoryJob,
    type: typeof OM_OBSERVATIONS | typeof OM_REFLECTIONS | typeof OM_DROPS,
    data: ObservationBatch | ReflectionBatch | DropBatch, signal: AbortSignal,
  ): Promise<void> {
    this.assertCurrent(session, state, job, signal)
    const events = await this.readEvents(session, signal)
    this.assertCurrent(session, state, job, signal)
    if (events.length !== session.seq) throw new Error('memory log changed before committing a worker batch')
    const proposed: MemoryEvent = { seq: session.seq, type, data, time: Date.now(), ignorable: true }
    if (!this.history(session).accepts(events, proposed)) {
      throw new Error('memory worker proposed an invalid ledger batch; no record or coverage was committed')
    }
    const seq = appendPluginRecord(session, type, data)
    state.pendingRecordSeq = seq
    const identity = await this.confirm(session, state, job, seq, signal)
    state.confirmedProviderIdentity = identity
    state.confirmedLogSeq = seq
    state.pendingRecordSeq = undefined
  }

  private async run(session: Session, state: SessionMemoryState, job: MemoryJob): Promise<void> {
    const signal = AbortSignal.any([this.lifetime.signal, job.controller.signal])
    this.assertCurrent(session, state, job, signal)
    const provider = this.checkpoint.identity(session)
    if (!provider || !this.checkpoint.available(session)) throw new Error('observational memory requires a live session and an active sessionPersistence provider')
    const check = () => {
      this.assertCurrent(session, state, job, signal)
      if (provider !== this.checkpoint.identity(session)) throw new Error('observational memory persistence provider changed')
    }
    const runStage: RunStage = async input => {
      check()
      const result = await runMemoryWorker(this.owner.context, this.config, {
        ...input, sessionId: session.id, onUsage: usage => {
          if (!this.current(session, state, job)) return
          state.usage.calls++
          addMemoryTokens(state.usage, usage)
        },
      }, signal)
      check()
      return result
    }
    let events = await this.readEvents(session, signal)
    check()
    if (state.confirmedProviderIdentity !== undefined && state.confirmedProviderIdentity !== provider) {
      state.confirmedLogSeq = -1
      state.emptyDropScope = undefined
    }
    let pending = state.pendingRecordSeq
    for (let i = events.length - 1; pending === undefined && i > state.confirmedLogSeq; i--) {
      const event = events[i]!
      if (event.ignorable === true && recordTypes.has(event.type)) pending = event.seq
    }
    if (pending !== undefined) {
      state.pendingRecordSeq = pending
      state.confirmedProviderIdentity = await this.confirm(session, state, job, pending, signal)
      state.confirmedLogSeq = pending
      state.pendingRecordSeq = undefined
    }
    state.lastError = undefined
    const history = this.history(session)
    let ledger = await this.ledger(session, state)
    for (let batch = 0; batch < this.config.maxBatchesPerRun; batch++) {
      events = await this.readEvents(session, signal)
      check()
      const sources = history.sources(events, ledger.observedThroughSeq)
      const first = sources[0]
      if (!first) break
      const segments = this.segments.get(session)
      if (segments && (segments.seq !== first.seq || segments.observedThroughSeq !== ledger.observedThroughSeq || segments.provider !== provider)) {
        this.segments.delete(session)
      }
      if (!job.force && !this.segments.has(session) && sources.reduce((sum, source) => sum + estimateEntryTokens(source.text), 0) < this.config.observeAfterTokens) break
      const activePins = ledger.activeObservations.filter(isProtectedObservation).length
      const chunk = this.segments.has(session) ? [] : this.chunk(sources, activePins)
      // Read back the entire proposed prefix before spending a model call. Only completed sources advance coverage.
      await this.confirm(session, state, job, chunk.at(-1)?.seq ?? first.seq, signal)
      const data = await this.observe(session, ledger, events, first, chunk, needsRuleReplay(first, activePins), provider, runStage)
      check()
      if (!data) continue
      await this.commit(session, state, job, OM_OBSERVATIONS, data, signal)
      this.segments.delete(session)
      ledger = await this.ledger(session, state)
    }
    if (this.config.models.reflector.length && ledger.observedThroughSeq > ledger.reflectedThroughSeq) {
      const reviewTokens = history.sources(events, ledger.reflectedThroughSeq, ledger.observedThroughSeq)
        .reduce((sum, source) => sum + estimateEntryTokens(source.text), 0)
      if (job.force || reviewTokens >= this.config.reflectAfterTokens) {
        const data = await this.reflect(ledger, runStage)
        check()
        await this.commit(session, state, job, OM_REFLECTIONS, data, signal)
        ledger = await this.ledger(session, state)
      }
    }
    check()
    const drop = await this.drop(ledger, state, job.force, runStage)
    check()
    if (drop) await this.commit(session, state, job, OM_DROPS, drop, signal)
    check()
    state.retryAt = 0
    state.retryOwner = undefined
    state.lastError = undefined
  }

  /** A settings change may retry this owner's failures without resetting another lease. */
  resetRetry(): void {
    for (const session of this.sessions) {
      const state = states.get(session)
      if (state?.retryOwner !== this.retryIdentity) continue
      if (state.retryTimer !== undefined) {
        cancelRetry(state)
        queueMicrotask(() => {
          if (states.get(session) === state) state.requestedOwner?.request(session)
        })
      }
      state.retryAt = 0
      state.retryOwner = undefined
      state.lastError = undefined
    }
  }

  invalidate(session: Session): void {
    const state = states.get(session)
    if (state === undefined) return
    state.generation++
    state.dirty = false
    cancelRetry(state)
    state.active?.controller.abort(new Error('observational memory session disposed or invalidated'))
    states.delete(session)
    for (const owner of state.leases) {
      owner.histories.delete(session)
      owner.segments.delete(session)
      owner.sessions.delete(session)
      owner.admittedSessions.delete(session)
    }
    state.leases.clear()
    this.sessions.delete(session)
  }

  async whenIdle(session?: Session): Promise<void> {
    await Promise.resolve()
    if (session === undefined) await Promise.all([...this.jobs])
    else await states.get(session)?.active?.promise
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.alive = false
    this.lifetime.abort(new Error('observational memory owner disposed'))
    const cleanup: Promise<unknown>[] = []
    for (const dispose of this.disposers.splice(0).reverse()) {
      try { cleanup.push(Promise.resolve(dispose())) }
      catch (error) { cleanup.push(Promise.reject(error)) }
    }
    for (const session of this.sessions) {
      const state = states.get(session)
      if (state === undefined) continue
      state.leases.delete(this)
      if (state.active?.owner === this) {
        state.active.controller.abort(new Error('observational memory owner disposed'))
        state.dirty = state.leases.size > 0
        if (state.dirty && state.active.force) state.forceRequested = true
      }
      if (state.requestedOwner === this) state.requestedOwner = [...state.leases].find(owner => owner.alive)
      if (!state.leases.size) {
        cancelRetry(state)
        state.dirty = false
        state.forceRequested = false
      }
    }
    const results = await Promise.allSettled([...cleanup, ...this.jobs])
    this.sessions.clear()
    for (const result of results) {
      if (result.status === 'rejected') {
        this.owner.context.logger.warn(`observational memory cleanup failed: ${String(result.reason).slice(0, 512)}`)
      }
    }
  }
}
