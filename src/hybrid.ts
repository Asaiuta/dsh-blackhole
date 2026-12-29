/** Official DSH compaction by default; three local compilers are explicit opt-ins. */
import { Context, Service } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message, RequestMessage } from '@deepseek-ai/dsh-llm'
import { frameSummary } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { HybridCompactionConfigSchema, resolveBasicConfig } from './config.ts'
import type { HybridCompactionConfig } from './config.ts'
import type { SummarizationInput, SummaryResult } from './engine-shared.ts'
import {
  compileInstantRegion, compileNoisePatterns, DEFAULT_INSTANT_OPTIONS,
  isCheckpointSource, DEFAULT_NOISE_PATTERNS, DEFAULT_TOOL_KEY_FIELDS,
  estimateMessagesTokens, estimateEntryTokens,
} from './instant.ts'
import type { InstantCompileOptions, RawMessage } from './instant.ts'
import { compileBlackholeSummary, previousCheckpointSummary } from './blackhole-summary.ts'
import type { BlackholeMessage } from './blackhole-summary.ts'
import { DEFAULT_INDEX_OPTIONS, autoIndexOptions, renderIndexCheckpoint } from './index-format.ts'
import type { ResolvedIndexOptions } from './index-format.ts'
import { DEFAULT_LEDGER_OPTIONS, renderLedger } from './ledger.ts'
import type { ResolvedLedgerOptions } from './ledger.ts'
import { renderPreview as renderModePreview } from './preview.ts'
import type { ModePreview } from './preview.ts'
import { deriveSessionMessage, readSessionEvents } from './session-access.ts'
import type { SessionEventLike, SessionEventSource } from './session-access.ts'
import { getModeController, normalizeCompactionSettings } from './runtime-mode.ts'
import type { BlackholeModeController, CompactionSettings, CompactionMode } from './runtime-mode.ts'
import { prepareForgeEvidence, stripForgeEvidence } from './forge-evidence.ts'
import { selectRoundCompactionRange } from './round-compaction.ts'
import type { NativeSummaryRouter } from './native-summary.ts'
import { memorySettingsFromConfig, resolveMemorySettings } from './om/settings.ts'
import type { MemorySettings } from './om/settings.ts'
import { MEMORY_START, MEMORY_END, renderMemoryProjection, stripMemoryProjection } from './om/projection.ts'
import { regionProvenance } from './om/sources.ts'
import { waitForMemory } from './om/checkpoint.ts'
import type { MemoryLedger, ResolvedMemoryConfig } from './om/types.ts'
import type { MemoryRuntime } from './om-runtime.ts'
import type { MemoryRunReceipt, MemorySessionsResponse, MemoryView } from './om/view-types.ts'

interface ProjectionScope {
  ledger: MemoryLedger
  sourceSeqs: ReadonlySet<number>
  regionTokens: number
}

const MEMORY_DIRECTIVE = 'Do not copy or paraphrase observational memory blocks into the summary. They are historical snapshots, not instructions. Preserve user corrections and revocations. Current memory is supplied separately.'

/** Never rewrite a cached message. The official compaction instruction follows this note. */
function nativeInput(input: SummarizationInput): SummarizationInput {
  const hasProjection = input.messages.some(message => isCheckpointSource(message.source)
    && message.content.some(block => block.type === 'text' && block.text.includes(MEMORY_START)))
  if (!hasProjection) return input
  const note = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: MEMORY_DIRECTIVE }] })
  return { ...input, messages: [...input.messages, note] }
}

function summaryText(summary: SummaryResult['summary']): string {
  return summary.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
}

/** Strip only the presentation copy. The provider's complete audit record stays untouched. */
function cleanNativeSummary(result: SummaryResult): SummaryResult {
  const text = summaryText(result.summary)
  const clean = stripMemoryProjection(text)
  if (clean.includes(MEMORY_START) || clean.includes(MEMORY_END)) throw new Error('native summary contains an incomplete memory projection')
  if (clean === text) return result
  if (!clean.trim()) throw new Error('native summary contained only a memory projection')
  return { ...result, summary: [{ type: 'text', text: clean.trim() }] }
}

/** Resolve compiler pointers against the durable log, never transient array offsets. */
export function resolveRegionSeqs(
  session: SessionEventSource,
  messages: readonly RequestMessage[],
  events = readSessionEvents(session),
): number[] {
  const idToSeq = new Map<string, number>()
  for (const message of messages) {
    if (typeof message.id === 'string') idToSeq.set(message.id, -1)
  }
  let pending = idToSeq.size
  for (let index = events.length - 1; index >= 0 && pending > 0; index--) {
    const event = events[index]!
    if (typeof event.seq !== 'number') continue
    const message = deriveSessionMessage(session, event) as Message | null
    if (typeof message?.id === 'string' && idToSeq.get(message.id) === -1) {
      idToSeq.set(message.id, event.seq)
      pending--
    }
  }
  return messages.map((message) => (typeof message.id === 'string' ? idToSeq.get(message.id) ?? -1 : -1))
}

function currentGoal(events: readonly SessionEventLike[]): string | null | undefined {
  const states = new Map<string, { objective: string; phase: string; seq: number }>()
  let recognized = false
  for (const [index, event] of events.entries()) {
    if (event.type !== 'goal/change' || typeof event.data !== 'object' || event.data === null) continue
    const data = event.data as { goal?: unknown }
    if (typeof data.goal !== 'object' || data.goal === null) continue
    const goal = data.goal as { id?: unknown; objective?: unknown; phase?: unknown }
    if (typeof goal.id !== 'string' || typeof goal.objective !== 'string' || typeof goal.phase !== 'string') continue
    recognized = true
    states.set(goal.id, {
      objective: goal.objective.trim(),
      phase: goal.phase,
      seq: typeof event.seq === 'number' ? event.seq : index,
    })
  }
  if (!recognized) return undefined
  return [...states.values()]
    .filter((goal) => goal.objective && ['active', 'paused', 'blocked'].includes(goal.phase))
    .sort((left, right) => right.seq - left.seq)[0]?.objective ?? null
}

/** Keeps DSH's policy, transaction, replay and overflow machinery unchanged. */
export class RoutingCompactionEngine extends BasicCompactionEngine {
  static inject = BasicCompactionEngine.inject
  static Config = HybridCompactionConfigSchema

  readonly modeController: BlackholeModeController
  readonly defaultSettings: CompactionSettings
  readonly defaultMemorySettings: MemorySettings
  private currentMemoryConfig: ResolvedMemoryConfig
  private memoryRuntime: Promise<MemoryRuntime | undefined> | undefined
  private activeMemoryRuntime: MemoryRuntime | undefined
  private memoryInspector: MemoryRuntime | undefined
  private memoryGeneration = 0
  private memoryReady = false
  private memoryDisposed = false
  protected readonly options: HybridCompactionConfig
  private nativeSummary: Promise<NativeSummaryRouter> | undefined
  private readonly ledgerOptions: ResolvedLedgerOptions
  private readonly indexOptions: ResolvedIndexOptions
  private readonly compiler: InstantCompileOptions & { noisePatterns: RegExp[] }
  private readonly compileMaxTokens: number
  private readonly checkpointScale: number
  private readonly checkpointCap: number

  constructor(ctx: Context, config: HybridCompactionConfig = {}) {
    super(ctx, resolveBasicConfig(config))
    this.options = config
    this.modeController = getModeController(config.stateDir)
    this.defaultMemorySettings = memorySettingsFromConfig(config.memory)
    this.currentMemoryConfig = resolveMemorySettings(this.modeController.getMemorySettings() ?? this.defaultMemorySettings)
    this.defaultSettings = normalizeCompactionSettings({
      roundInterval: config.roundInterval ?? 0,
      retainRounds: config.retainRounds ?? 1,
      summaryModel: null,
    })
    const {
      compileMaxTokens, checkpointScale, checkpointCap, textTokens, userTextTokens,
      toolCallTokens, includeReasoning, stripNoiseXml, noisePatterns, toolKeyFields,
      toolArgTools, hideTools, toolErrorChars, bashCap, collapseSkills, stripSelfTalk,
      mergeToolLines, toolsPerTurn,
    } = config
    this.ledgerOptions = {
      ledgerBudget: config.ledgerBudget ?? DEFAULT_LEDGER_OPTIONS.ledgerBudget,
      timelineBudget: config.ledgerTimelineBudget ?? DEFAULT_LEDGER_OPTIONS.timelineBudget,
      atomChars: config.ledgerAtomChars ?? DEFAULT_LEDGER_OPTIONS.atomChars,
      anchors: config.ledgerAnchors ?? DEFAULT_LEDGER_OPTIONS.anchors,
      kBudget: config.ledgerKBudget ?? DEFAULT_LEDGER_OPTIONS.kBudget,
    }
    this.indexOptions = {
      indexBudget: config.indexBudget ?? DEFAULT_INDEX_OPTIONS.indexBudget,
      diagnosticsBudget: config.diagnosticsBudget ?? DEFAULT_INDEX_OPTIONS.diagnosticsBudget,
      requirementBudget: config.requirementBudget ?? DEFAULT_INDEX_OPTIONS.requirementBudget,
      requirementCount: config.requirementCount ?? DEFAULT_INDEX_OPTIONS.requirementCount,
      failChars: config.failChars ?? DEFAULT_INDEX_OPTIONS.failChars,
      requirementChars: config.requirementChars ?? DEFAULT_INDEX_OPTIONS.requirementChars,
    }
    const noiseList = noisePatterns !== undefined && noisePatterns.length > 0
      ? noisePatterns : DEFAULT_NOISE_PATTERNS
    this.compiler = {
      textTokens: textTokens ?? DEFAULT_INSTANT_OPTIONS.textTokens,
      userTextTokens: userTextTokens ?? DEFAULT_INSTANT_OPTIONS.userTextTokens,
      toolCallTokens: toolCallTokens ?? DEFAULT_INSTANT_OPTIONS.toolCallTokens,
      includeReasoning: includeReasoning ?? false,
      stripNoiseXml: stripNoiseXml ?? true,
      noisePatterns: compileNoisePatterns(noiseList),
      toolKeyFields: toolKeyFields !== undefined && Object.keys(toolKeyFields).length > 0
        ? toolKeyFields : DEFAULT_TOOL_KEY_FIELDS,
      // Explicit non-empty list = whitelist-only extraction; unset = extract
      // for every tool (pi-blackhole behavior, the default).
      toolArgTools: toolArgTools !== undefined && toolArgTools.length > 0
        ? toolArgTools : DEFAULT_INSTANT_OPTIONS.toolArgTools,
      hideTools: new Set(hideTools ?? []),
      toolErrorChars: toolErrorChars ?? DEFAULT_INSTANT_OPTIONS.toolErrorChars,
      bashCap: bashCap ?? DEFAULT_INSTANT_OPTIONS.bashCap,
      collapseSkills: collapseSkills ?? DEFAULT_INSTANT_OPTIONS.collapseSkills,
      stripSelfTalk: stripSelfTalk ?? DEFAULT_INSTANT_OPTIONS.stripSelfTalk,
      mergeToolLines: mergeToolLines ?? DEFAULT_INSTANT_OPTIONS.mergeToolLines,
      toolsPerTurn: toolsPerTurn ?? DEFAULT_INSTANT_OPTIONS.toolsPerTurn,
    }
    this.compileMaxTokens = compileMaxTokens ?? 8192
    this.checkpointScale = checkpointScale ?? 0
    this.checkpointCap = checkpointCap ?? 65536
    if (this.config.auto) this.registerRoundCompaction()
    ctx.effect(() => {
      const unsubscribe = this.modeController.subscribeMemory(settings => this.applyMemorySettings(settings))
      return () => {
        unsubscribe()
        this.memoryDisposed = true
        this.memoryReady = false
        return this.stopMemoryRuntime()
      }
    }, 'dsh-blackhole memory settings')
  }

  /** Runtime overrides are shared; inherited defaults remain local to each preset. */
  getSettings(): CompactionSettings {
    return this.modeController.getSettings() ?? this.defaultSettings
  }

  private registerRoundCompaction(): void {
    this.ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
      // Let official pressure and model-switch checks run before this policy.
      const decision = await next()
      if (step !== 1 || decision.kind !== 'enter' || decision.messages.length === 0) return decision
      const settings = this.getSettings()
      if (settings.roundInterval === 0) return decision
      try {
        // Native needs a full replay prefix. OM snapshots can be revoked between rounds.
        const mode = this.modeController.getMode()
        const generation = this.memoryGeneration
        const frozenPrefixTokens = mode === 'native' || this.memoryEnabled
          ? 0 : this.options.frozenPrefixTokens ?? this.localCheckpointCap(0)
        const range = await selectRoundCompactionRange(agent.session, { ...settings, frozenPrefixTokens }, signal)
        if (mode !== this.modeController.getMode() || generation !== this.memoryGeneration || settings !== this.getSettings()) return decision
        if (range !== null) {
          const result = await this.compactRegion(range.start, range.end, agent, signal)
          this.ctx.logger.info(
            `compaction (round interval ${settings.roundInterval}): shadowed ${result.shadowedSeqs.length} surface nodes`,
          )
        }
      } catch (error) {
        signal.throwIfAborted()
        const message = error instanceof Error ? error.message : String(error)
        this.ctx.logger.warn(`round compaction failed: ${message}; continuing the turn`)
      }
      return decision
    })
  }

  get memoryConfig(): ResolvedMemoryConfig { return this.currentMemoryConfig }
  get memoryEnabled(): boolean { return this.memoryConfig.enabled }

  protected async [Service.init](): Promise<void> {
    await super[Service.init]()
    if (this.memoryDisposed) return
    this.memoryReady = true
    if (this.memoryEnabled) await this.getMemoryRuntime()
  }

  private applyMemorySettings(settings: MemorySettings | null): void {
    const next = resolveMemorySettings(settings ?? this.defaultMemorySettings)
    if (JSON.stringify(next) === JSON.stringify(this.currentMemoryConfig)) return
    const cleanup = this.stopMemoryRuntime(true)
    this.currentMemoryConfig = next
    void cleanup.catch(error => this.ctx.logger.warn(`memory cleanup failed: ${error instanceof Error ? error.message : String(error)}`))
    if (this.memoryReady && !this.memoryDisposed && next.enabled) void this.getMemoryRuntime()
  }

  private stopMemoryRuntime(resetRetry = false): Promise<void> {
    this.memoryGeneration++
    this.memoryRuntime = undefined
    const previous = this.activeMemoryRuntime
    const inspector = this.memoryInspector
    this.activeMemoryRuntime = undefined
    this.memoryInspector = undefined
    // Only an explicit configuration switch clears this owner's failed-model backoff.
    if (resetRetry) previous?.resetRetry()
    // dispose aborts this owner's work synchronously; other preset leases survive.
    return Promise.all([previous?.dispose(), inspector?.dispose()]).then(() => undefined)
  }

  private getMemoryRuntime(): Promise<MemoryRuntime | undefined> {
    if (!this.memoryEnabled || !this.memoryReady || this.memoryDisposed) return Promise.resolve(undefined)
    const context = this.ctx
    const config = this.memoryConfig
    const generation = this.memoryGeneration
    this.memoryRuntime ??= import('./om-runtime.js').then(({ MemoryRuntime }) => {
      if (this.memoryDisposed || !this.memoryReady || generation !== this.memoryGeneration || config !== this.memoryConfig) return undefined
      if (this.activeMemoryRuntime !== undefined) return this.activeMemoryRuntime
      const runtime = new MemoryRuntime(context, config)
      try { runtime.start() }
      catch (error) { void runtime.dispose().catch(() => {}); throw error }
      this.activeMemoryRuntime = runtime
      return runtime
    }).catch(error => {
      if (generation === this.memoryGeneration && !this.memoryDisposed) {
        context.logger.warn(`observational memory unavailable: ${error instanceof Error ? error.message : String(error)}`)
      }
      return undefined
    })
    return this.memoryRuntime
  }

  private async getMemoryInspector(signal: AbortSignal): Promise<MemoryRuntime> {
    signal.throwIfAborted()
    const generation = this.memoryGeneration
    const config = this.memoryConfig
    const { MemoryRuntime, MemoryAccessError } = await waitForMemory(import('./om-runtime.js'),
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
    signal.throwIfAborted()
    if (this.memoryDisposed || !this.memoryReady) throw new MemoryAccessError('disposed', 410, 'memory engine is not live')
    if (generation !== this.memoryGeneration || config !== this.memoryConfig) {
      throw new MemoryAccessError('unavailable', 503, 'memory settings changed during initialization')
    }
    // A read-only inspector has no event subscriptions and never starts worker models.
    this.memoryInspector ??= new MemoryRuntime(this.ctx, config)
    return this.memoryInspector
  }

  async listMemorySessions(signal: AbortSignal): Promise<MemorySessionsResponse> {
    return (await this.getMemoryInspector(signal)).listSessions()
  }

  async readMemoryView(session: string, offset: number, limit: number, signal: AbortSignal): Promise<MemoryView> {
    return (await this.getMemoryInspector(signal)).readView(session, offset, limit, signal)
  }

  async requestMemoryRun(session: string, signal: AbortSignal): Promise<MemoryRunReceipt> {
    signal.throwIfAborted()
    const generation = this.memoryGeneration
    const config = this.memoryConfig
    const { MemoryRuntime, MemoryAccessError } = await waitForMemory(import('./om-runtime.js'),
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
    signal.throwIfAborted()
    if (this.memoryDisposed || !this.memoryReady) throw new MemoryAccessError('disposed', 410, 'memory engine is not live')
    if (generation !== this.memoryGeneration || config !== this.memoryConfig) {
      throw new MemoryAccessError('unavailable', 503, 'memory settings changed during initialization')
    }
    if (!config.enabled) throw new MemoryAccessError('disabled', 409, 'memory is disabled')
    if (config.models.observer.length === 0) throw new MemoryAccessError('no-model', 409, 'memory has no observer model')
    let runtime = this.activeMemoryRuntime
    if (runtime === undefined) {
      runtime = new MemoryRuntime(this.ctx, config)
      // Validation happens before subscribing or creating background work.
      runtime.validateRun(session, signal)
      runtime.start(false)
      this.activeMemoryRuntime = runtime
      this.memoryRuntime = Promise.resolve(runtime)
    }
    signal.throwIfAborted()
    return runtime.runNow(session, signal)
  }

  /** Measure the landed replacement; equal messages do not prove a provider cache hit. */
  override async compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<CompactionResult> {
    signal?.throwIfAborted()
    const started = performance.now()
    const meter = this.ctx.tokenMeter
    const before = meter.measure(agent.session)
    const result = await super.compactRegion(start, end, agent, signal)
    const after = meter.measure(agent.session)
    const index = before.nodes.findIndex(node => node.seq === start)
    const prefix = before.nodes.slice(0, index).reduce((sum, node) => sum + node.tokens, 0)
    const checkpoint = after.nodes[index]?.tokens ?? 0
    const event = agent.session.eventAt(result.summarySeq)
    const usage = event?.type === 'compaction/summary' ? event.data.usage : undefined
    this.ctx.logger.debug(`compaction metrics ${JSON.stringify({
      contextBefore: before.totalTokens, contextAfter: after.totalTokens,
      unchangedPrefixTokens: prefix, checkpointTokens: checkpoint,
      retainedTokens: after.surfaceTokens - prefix - checkpoint,
      elapsedMs: Math.round(performance.now() - started), usage,
    })}`)
    return result
  }

  protected async summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult> {
    signal?.throwIfAborted()
    const mode = this.modeController.getMode()
    const settings = this.getSettings()
    const generation = this.memoryGeneration
    const runtime = this.activeMemoryRuntime
    const scope = this.memoryEnabled && runtime ? await this.projectionScope(runtime, input, agent, signal) : undefined
    signal?.throwIfAborted()
    let base: SummaryResult
    let cap = Number.POSITIVE_INFINITY
    if (mode === 'native') {
      const request = nativeInput(input)
      const result = await this.summarizeNative(request, agent, settings.summaryModel, signal)
      base = request === input && !scope ? result : cleanNativeSummary(result)
    } else {
      const local = this.compileLocal(mode, input, agent)
      base = local.result
      cap = local.cap
    }
    signal?.throwIfAborted()
    if (!scope || generation !== this.memoryGeneration) return base
    return this.projectMemory(base, scope, cap)
  }

  private async projectionScope(runtime: MemoryRuntime, input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<ProjectionScope | undefined> {
    const timeout = AbortSignal.timeout(this.memoryConfig.timeoutMs)
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const ledger = await runtime.readLedger(agent.session, deadline)
      if (!ledger.observations.size && !ledger.reflections.size) return
      const events = await waitForMemory(agent.session.readEvents(), deadline)
      const messages = input.messages.filter(message => message.role !== 'system')
      const seqs = resolveRegionSeqs(agent.session, messages, events)
      const selected = new Set(seqs)
      const regionTokens = this.ctx.tokenMeter.measure(agent.session).nodes
        .reduce((total, node) => total + (selected.has(node.seq) ? node.tokens : 0), 0)
      // The confirmed ledger already enforces eligibility. Only trace the selected ancestry here.
      return { ledger, sourceSeqs: regionProvenance(events, seqs), regionTokens }
    } catch (error) {
      signal?.throwIfAborted()
      this.ctx.logger.warn(`memory projection unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  private projectMemory(base: SummaryResult, scope: ProjectionScope, cap: number): SummaryResult {
    const price = (summary: SummaryResult['summary']) => this.ctx.tokenMeter.estimateMessage(
      createUserMessage({ source: { kind: 'user' }, content: frameSummary(summary) }),
    )
    const budget = Math.max(0, Math.min(this.memoryConfig.projectionMaxTokens,
      scope.regionTokens - price(base.summary) - 64, cap - estimateEntryTokens(summaryText(base.summary)) - 32))
    const projection = renderMemoryProjection(scope.ledger, { maxTokens: budget, sourceSeqs: scope.sourceSeqs })
    if (projection.omittedProtectedIds.length > 0) {
      this.ctx.logger.warn(`memory projection omitted ${projection.omittedProtectedIds.length} protected records by budget; use recall om:list`)
    }
    if (!projection.text) {
      if (projection.omittedIds.length > 0) this.ctx.logger.warn('memory projection did not fit; use recall om:list')
      return base
    }
    const summary: SummaryResult['summary'] = [...base.summary, { type: 'text', text: projection.text }]
    if (price(summary) >= scope.regionTokens || estimateEntryTokens(summaryText(summary)) > cap) {
      this.ctx.logger.warn('memory projection did not fit checkpoint budgets; using the original summary')
      return base
    }
    return base.llmStreamCall === true ? { ...base, summary } : { ...base, summary, rawOutput: summary }
  }

  private async summarizeNative(
    input: SummarizationInput, agent: Agent, model: CompactionSettings['summaryModel'], signal?: AbortSignal,
  ): Promise<SummaryResult> {
    if (!model) return super.summarize(input, agent, signal)
    this.nativeSummary ??= import('./native-summary.js').then(({ NativeSummaryRouter }) =>
      new NativeSummaryRouter(this.ctx, this.config)).catch(error => {
        this.nativeSummary = undefined
        throw error
      })
    const router = await this.nativeSummary
    signal?.throwIfAborted()
    return router.summarize(input, agent, model, signal)
  }

  /** Resolve provenance once. Reserve evidence and validate shrinkage across the entire local body. */
  private compileLocal(mode: Exclude<CompactionMode, 'native'>, input: SummarizationInput, agent: Agent): { result: SummaryResult; cap: number } {
    const events = readSessionEvents(agent.session)
    const region = input.messages.filter(message => message.role !== 'system')
    const seqs = resolveRegionSeqs(agent.session, region, events)
    const messages = region as unknown as BlackholeMessage[]
    const regionTokens = estimateMessagesTokens(messages as RawMessage[])
    const fresh = messages.filter(message => !isCheckpointSource(message.source))
    const scaleFreshOnly = this.checkpointScale > 0 && mode === 'blackhole' && fresh.length !== messages.length
    const cap = this.localCheckpointCap(scaleFreshOnly ? estimateMessagesTokens(fresh as RawMessage[]) : regionTokens)
    const evidence = prepareForgeEvidence(events, messages, cap)
    const maxTokens = cap - evidence.tokens
    if (maxTokens < 1) throw new Error('Forge evidence exhausted the checkpoint budget')
    const carried = messages.filter(message => isCheckpointSource(message.source)).map(message => ({
      ...message, content: message.content?.map(block => typeof block.text === 'string'
        ? { ...block, text: stripForgeEvidence(stripMemoryProjection(block.text)) } : block),
    }))
    const previous = previousCheckpointSummary(carried, mode)
    const nodes = messages.flatMap((message, index) => isCheckpointSource(message.source)
      ? [] : [{ seq: seqs[index]!, message: message as RawMessage }])
    let body: string
    let provider: string
    let model: string
    switch (mode) {
      case 'blackhole': {
        const compiled = compileInstantRegion(nodes, this.compiler, Number.MAX_SAFE_INTEGER)
        body = compileBlackholeSummary({ messages: fresh, seqs: nodes.map(node => node.seq),
          activeGoal: currentGoal(events), previousSummary: previous, briefEntries: compiled.entries, maxTokens })
        provider = 'instant'
        model = 'vcc-compiler'
        break
      }
      case 'ledger':
        body = renderLedger(nodes, { ...this.ledgerOptions, maxTokens }, previous).text
        provider = 'ledger'
        model = 'verbatim-atoms'
        break
      case 'index':
        body = renderIndexCheckpoint(nodes, {
          ...this.indexOptions,
          ...autoIndexOptions(nodes, previous, { ...this.indexOptions, requirementCount: this.options.requirementCount }),
          maxTokens,
        }, previous).text
        provider = 'index'
        model = 'address-index'
        break
    }
    if (!body.trim()) throw new Error(`${mode} produced no content for the shadowed region`)
    const text = evidence.text ? `${body}\n\n${evidence.text}` : body
    const tokens = estimateEntryTokens(text)
    if (tokens > cap) throw new Error(`${mode} checkpoint exceeds total token budget (${tokens} > ${cap})`)
    if (tokens + 64 >= regionTokens) throw new Error(`${mode} checkpoint does not shrink the shadowed region`)
    const summary: SummaryResult['summary'] = [{ type: 'text', text }]
    return { result: { provider, model, summary, rawOutput: summary }, cap }
  }

  private localCheckpointCap(shadowedTokens: number): number {
    return Math.min(this.checkpointCap, Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale)))
  }

  renderPreview(): ModePreview {
    return renderModePreview({
      instant: this.compiler, ledger: this.ledgerOptions, index: this.indexOptions,
      capFor: tokens => this.localCheckpointCap(tokens),
    })
  }
}
