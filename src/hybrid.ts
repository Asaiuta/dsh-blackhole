/** Official DSH compaction by default; three local compilers are explicit opt-ins. */
import { Context } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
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
import type { SessionEventSource } from './session-access.ts'
import { getModeController } from './runtime-mode.ts'
import type { BlackholeModeController } from './runtime-mode.ts'
import { prepareForgeEvidence, stripForgeEvidence } from './forge-evidence.ts'

/** Resolve compiler pointers against the durable log, never transient array offsets. */
export function resolveRegionSeqs(
  session: SessionEventSource,
  messages: readonly Message[],
): number[] {
  const idToSeq = new Map<string, number>()
  for (const event of readSessionEvents(session)) {
    if (typeof event.seq !== 'number') continue
    const message = deriveSessionMessage(session, event) as Message | null
    if (message !== null && message !== undefined && typeof message.id === 'string') {
      idToSeq.set(message.id, event.seq)
    }
  }
  return messages.map((message) => idToSeq.get(message.id) ?? -1)
}

function currentGoalFromSession(session: SessionEventSource): string | null | undefined {
  const states = new Map<string, { objective: string; phase: string; seq: number }>()
  let recognized = false
  for (const [index, event] of readSessionEvents(session).entries()) {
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
  /**
   * Restates every service the official engine's constructor reads — a subclass
   * `static inject` replaces the base list instead of extending it. 0.2.2's
   * `BasicCompactionEngine` registers an answered-route projection on
   * `ctx.sessionProjections` before anything else runs, so that service has to
   * be listed here too; omitting it fails the host row at construction and the
   * settings routes never mount.
   */
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']
  static Config = HybridCompactionConfigSchema

  readonly modeController: BlackholeModeController
  protected readonly options: HybridCompactionConfig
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
    this.checkpointScale = checkpointScale ?? 0.1
    this.checkpointCap = checkpointCap ?? 65536

  }

  protected async summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult> {
    signal?.throwIfAborted()
    const mode = this.modeController.getMode()
    if (mode === 'native') return super.summarize(input, agent, signal)
    const messages = [...input.messages] as unknown as BlackholeMessage[]
    const budgetMessages = mode === 'blackhole' ? messages.filter(message => !isCheckpointSource(message.source)) : messages
    const cap = this.localCheckpointCap(estimateMessagesTokens(budgetMessages as RawMessage[]))
    const evidence = prepareForgeEvidence(readSessionEvents(agent.session), messages, cap)
    // Remove only our own carried section, then use one reservation for every
    // local format. The original durable messages are never changed.
    const localInput = { ...input, messages: input.messages.map(message => isCheckpointSource(message.source)
      ? { ...message, content: message.content.map(block => block.type === 'text'
        ? { ...block, text: stripForgeEvidence(block.text) } : block) } : message) }
    const budget = cap - evidence.tokens
    const result = mode === 'blackhole' ? this.instantSummarize(localInput, agent, budget)
      : mode === 'ledger' ? this.ledgerSummarize(localInput, agent, signal, budget)
      : this.indexSummarize(localInput, agent, signal, budget)
    if (!evidence.text) return result
    const text = [...result.summary.flatMap(block => block.type === 'text' ? [block.text] : []), evidence.text].join('\n\n')
    if (estimateMessagesTokens([{ content: [{ type: 'text', text }] } as RawMessage]) + 64
      >= estimateMessagesTokens(messages as RawMessage[])) throw new Error('Forge checkpoint does not shrink the shadowed region')
    if (estimateEntryTokens(text) > cap) throw new Error('Forge checkpoint exceeds total token budget')
    return { ...result, summary: [{ type: 'text', text }], rawOutput: [{ type: 'text', text }] }
  }

  /**
   * Render all three local compression modes over the built-in sample region.
   *
   * The settings page shows this instead of describing the difference: the
   * demo runs the same local renderers a real compaction runs, with the live
   * compiler/ledger options, so it cannot advertise a format the engine no
   * longer emits. Read-only: no session, no storage, no network.
   */
  renderPreview(): ModePreview {
    return renderModePreview({
      instant: this.compiler,
      ledger: this.ledgerOptions,
      index: this.indexOptions,
      capFor: (sourceTokens: number) => Math.min(
        this.checkpointCap,
        Math.max(this.compileMaxTokens, Math.floor(sourceTokens * this.checkpointScale)),
      ),
    })
  }

  /**
   * The verbatim-ledger branch: deterministic, zero LLM calls, and — unlike
   * the compiled branch — it carries paths and failure lines byte-for-byte.
   *
   * The trade-off is deliberate and measured: a ledger keeps 95.8% of paths and
   * 100% of hard failure lines at a 60x ratio, but it contains no prose at all,
   * so "why was X rejected" can only be answered through recall.
   */
  protected ledgerSummarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
    budget?: number,
  ): SummaryResult {
    signal?.throwIfAborted()
    const session = agent.session
    const seqs = resolveRegionSeqs(session, [...input.messages])
    const nodes = [...input.messages].map((message, index) => ({
      seq: seqs[index] ?? -1,
      message: message as unknown as RawMessage,
    }))
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message))
    // Ledgers accumulate: the superseded checkpoint's atoms are merged in, so a
    // second compaction does not silently drop the paths recorded by the first.
    const previous = previousCheckpointSummary([...input.messages] as unknown as BlackholeMessage[])
    const ledger = renderLedger(nodes, { ...this.ledgerOptions, maxTokens: budget ?? this.localCheckpointCap(shadowedTokens) }, previous)
    if (ledger.text.trim().length === 0) {
      throw new Error('ledger format produced no content for the shadowed region')
    }
    // Same fail-fast contract as the compiled branch: a checkpoint that does
    // not shrink the region must not be committed (the parent would retry
    // forever), so surface it as a compaction error instead.
    const estimated = estimateMessagesTokens([
      { content: [{ type: 'text', text: ledger.text }] } as RawMessage,
    ]) + 64
    if (estimated >= shadowedTokens) {
      throw new Error(
        `ledger checkpoint does not shrink the shadowed region ` +
        `(${estimated} >= ${shadowedTokens} tokens)`,
      )
    }
    this.ctx.logger.info(
      `ledger compaction: ${ledger.stats.paths} paths / ${ledger.stats.fails} fails / ` +
      `${ledger.stats.commands} commands / ${ledger.stats.requirements} requirements / ` +
      `${ledger.stats.timeline} writes, ` +
      `${ledger.stats.tokens} tokens (shadowed ${shadowedTokens}, ${ledger.stats.elided} atoms elided)`,
    )
    return {
      summary: [{ type: 'text', text: ledger.text }],
      provider: 'ledger',
      model: 'verbatim-atoms',
      rawOutput: [{ type: 'text', text: ledger.text }],
    }
  }

  /**
   * The `format: index` branch: one `#seq` row per tool result, plus the
   * hard-failure lines and the user's instructions verbatim.
   *
   * It exists because the other two formats each lose exactly what the other
   * keeps. Measured on a real 285-node session: the ledger retains 14/14 deep
   * diagnostics but leaves 137/152 results without any address, while the
   * compiled branch points at all 152 but keeps 1/14 of those diagnostics. An
   * index row costs ~13 tokens, so carrying both came to 2,667 tokens against
   * the ledger's 6,525 and the compiled branch's 13,639.
   */
  protected indexSummarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
    budget?: number,
  ): SummaryResult {
    signal?.throwIfAborted()
    const session = agent.session
    const seqs = resolveRegionSeqs(session, [...input.messages])
    const nodes = [...input.messages].map((message, index) => ({
      seq: seqs[index] ?? -1,
      message: message as unknown as RawMessage,
    }))
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message))
    // Same accumulation rule as the ledger: a second compaction sees only the
    // new trailing region, and without carrying the previous index every
    // address recorded by the first checkpoint would become unreachable.
    const previous = previousCheckpointSummary([...input.messages] as unknown as BlackholeMessage[])
    // Pools sized to the region: a fixed 2048/768 elides 91 of 314 results on a
    // TypeScript session and keeps 21 of 54 failure lines, which breaks the one
    // promise this format makes. The pools are ceilings, so growing them costs
    // nothing on a region that fits inside the smaller number.
    const index = renderIndexCheckpoint(nodes, {
      ...this.indexOptions,
      ...autoIndexOptions(nodes, previous, { ...this.indexOptions, requirementCount: this.options.requirementCount }),
      maxTokens: budget ?? this.localCheckpointCap(shadowedTokens),
    }, previous)
    if (index.text.trim().length === 0) {
      throw new Error('index format produced no content for the shadowed region')
    }
    // Same fail-fast contract as the other local branches: a checkpoint that
    // does not shrink the region must not be committed, or the parent retries
    // forever.  A region with no results (pure prose) legitimately produces no
    // index rows, so only a non-shrinking result with content is an error.
    const estimated = estimateMessagesTokens([
      { content: [{ type: 'text', text: index.text }] } as RawMessage,
    ]) + 64
    if (estimated >= shadowedTokens && index.stats.indexed > 0) {
      throw new Error(
        `index checkpoint does not shrink the shadowed region ` +
        `(${estimated} >= ${shadowedTokens} tokens)`,
      )
    }
    this.ctx.logger.info(
      `index compaction: ${index.stats.indexed}/${index.stats.results} results indexed ` +
      `(${index.stats.elided} elided) / ${index.stats.diagnostics} diagnostics / ` +
      `${index.stats.requirements} requirements, ` +
      `${index.stats.tokens} tokens (shadowed ${shadowedTokens})`,
    )
    return {
      summary: [{ type: 'text', text: index.text }],
      provider: 'index',
      model: 'address-index',
      rawOutput: [{ type: 'text', text: index.text }],
    }
  }

  /**
   * The local deterministic branch: compile the shadowed region with the
   * VCC-style compiler at zero LLM cost.
   */
  protected instantSummarize(input: SummarizationInput, agent: Agent, budget?: number): SummaryResult {
    const session = agent.session
    const allSeqs = resolveRegionSeqs(session, [...input.messages])
    const allNodes = [...input.messages].map((message, index) => ({
      seq: allSeqs[index] ?? -1,
      message: message as unknown as RawMessage,
    }))
    const nodes = allNodes.filter((node) => !isCheckpointSource(node.message.source))
    const seqs = nodes.map((node) => node.seq)
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message))
    // The superseded checkpoint is part of the replaced region and its content
    // is carried into the new one, so shrinkage is judged against the whole
    // region (as the ledger and index branches do). Measuring only the fresh
    // nodes rejects a small region compacted right after a large one.
    const regionTokens = estimateMessagesTokens(allNodes.map((node) => node.message))
    const cap = budget ?? Math.min(
      this.checkpointCap,
      Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale)),
    )
    const compiled = compileInstantRegion(nodes, this.compiler, Number.MAX_SAFE_INTEGER)
    const text = compileBlackholeSummary({
      messages: nodes.map((node) => node.message) as unknown as BlackholeMessage[],
      seqs,
      activeGoal: currentGoalFromSession(session),
      previousSummary: previousCheckpointSummary(
        [...input.messages] as unknown as BlackholeMessage[],
      ),
      briefEntries: compiled.entries,
      maxTokens: cap,
    })
    if (text.trim().length === 0) {
      throw new Error('instant compiler produced no content for the shadowed region')
    }
    // Conservative pre-shrink check: the parent re-frames the summary with the
    // checkpoint preamble + tags, so reserve a margin. If the compiler cannot
    // shrink the region, fail fast instead of aborting the whole compaction.
    const estimated = estimateMessagesTokens([{ content: [{ type: 'text', text }] } as RawMessage]) + 64
    if (estimated >= regionTokens && compiled.stats.tokens > 0) {
      throw new Error(
        `instant checkpoint does not shrink the shadowed region ` +
        `(${estimated} >= ${regionTokens} tokens)`,
      )
    }
    if (compiled.capped) {
      this.ctx.logger.info(
        `hybrid compaction: local compiler capped the checkpoint at ${cap} tokens ` +
        `(shadowed ${shadowedTokens}, ${compiled.stats.elidedRows} rows elided)`,
      )
    }
    return {
      summary: [{ type: 'text', text }],
      provider: 'instant',
      model: 'vcc-compiler',
      rawOutput: [{ type: 'text', text }],
    }
  }

  private localCheckpointCap(shadowedTokens: number): number {
    return Math.min(this.checkpointCap, Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale)))
  }

}
