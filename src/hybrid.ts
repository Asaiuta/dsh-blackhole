/**
 * The hybrid routing compaction engine: dual-pipeline on one seam.
 *
 * DSH mounts exactly one compaction engine per context, so the dual pipeline
 * lives INSIDE this engine's `summarize()` hook:
 *
 *   1. Resolve the routed provider/model (durable request header first,
 *      agent options second).
 *   2. If a configured Responses endpoint serves that target — the official
 *      remote path: Responses compaction v2, exactly like the legacy engine,
 *      with the persisted opaque replacement history.
 *   3. On ANY remote failure (no endpoint, missing key, timeout, protocol
 *      error, non-shrinking result) the fallback chain resumes:
 *        - `instant` (default): a local deterministic VCC-style compiler
 *          (zero LLM calls, near-lossless `(seq N)` pointers back into the
 *          durable session log);
 *        - `instant-then-llm`: the compiler, and only if even it fails, the
 *          native one-shot LLM summarizer;
 *        - `llm`: legacy behavior — straight to the native LLM summarizer.
 *   4. Targets with NO matching endpoint never touch the network: they go
 *      straight to the local compiler (or, in `llm` mode, the native LLM).
 *
 * The compiler resolves REAL durable seqs by matching each flattened message
 * `id` (a UUID assigned by `dsh-llm::createMessage`) against the session
 * event log, so every `(seq N)` / `-> result M` pointer stays valid for a
 * recall tool mounted next to this engine.
 *
 * @module dsh-blackhole/hybrid
 */

import { Context } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { LlmCallConfig, Message } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CHECKPOINT_FORMATS, resolveEndpoints, HybridCompactionConfigSchema } from './config.ts'
import type { CheckpointFormat, HybridCompactionConfig, ResolvedResponsesEndpoint } from './config.ts'
import { RemoteCompactionStateStore } from './remote-state.ts'
import { buildRemoteCompactionSummaryText, callResponsesCompactionV2, dshMessagesToResponseItems, toolSchemasToResponseTools } from './responses-v2.ts'
import {
  conversationTarget, globMatch, defaultStateDir, resolveInstallationId,
  summarizeWithLlm,
} from './engine-shared.ts'
import type { SummarizationInput, SummaryResult } from './engine-shared.ts'
import {
  compileInstantRegion, compileNoisePatterns, DEFAULT_INSTANT_OPTIONS,
  isCheckpointSource,
  DEFAULT_NOISE_PATTERNS, DEFAULT_TOOL_KEY_FIELDS, DEFAULT_ARG_TOOLS,
  estimateMessagesTokens, joinInstantEntries,
} from './instant.ts'
import type { InstantCompileOptions, InstantStats, RawMessage } from './instant.ts'
import { compileBlackholeSummary, previousCheckpointSummary } from './blackhole-summary.ts'
import type { BlackholeMessage } from './blackhole-summary.ts'
import { DEFAULT_INDEX_OPTIONS, autoIndexOptions, renderIndexCheckpoint } from './index-format.ts'
import type { ResolvedIndexOptions } from './index-format.ts'
import { DEFAULT_LEDGER_OPTIONS, renderLedger } from './ledger.ts'
import type { ResolvedLedgerOptions } from './ledger.ts'
import { renderPreview as renderModePreview } from './preview.ts'
import type { ModePreview } from './preview.ts'
import type { RecallEvent } from './recall.ts'
import { deriveSessionMessage, readSessionEvents } from './session-access.ts'
import type { SessionEventSource } from './session-access.ts'
import {
  clearRuntimeModeOverride,
  loadRuntimeModeOverride,
  saveRuntimeModeOverride,
} from './mode-command.ts'
import type { BlackholeModeController } from './mode-command.ts'

const FALLBACK_MODES = new Set(['instant', 'instant-then-llm', 'llm'])

/** Compiled-region stats without the framing overhead of the type. */
export interface HybridCompiledSummary {
  summary: Message['content']
  provider: string
  model: string
  stats: InstantStats
  capped: boolean
  shadowedTokens: number
}

/**
 * Build the id → durable seq map of a session by scanning its event log the
 * same way the official surface does (`deriveEventMessage`). Every stored
 * message answers by id, so the flattened shadowed region's messages resolve
 * to their real log positions. Accepts both the runtime `Session`
 * (`snapshotEvents()`) and test fakes (a plain `events` array).
 */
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

/**
 * The hybrid routing engine.
 *
 * Same service identity as the official backend (`compaction`); the bundle
 * patch re-points the `compaction-basic` row at this package, so the loader
 * mounts exactly one engine.
 */
export class RoutingCompactionEngine extends BasicCompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions']

  static Config = HybridCompactionConfigSchema

  /** Validated endpoint registry. */
  readonly endpoints: ResolvedResponsesEndpoint[]
  /** Optional per-session artifact store. */
  readonly state: RemoteCompactionStateStore | undefined
  /** The plugin's own validated config (base fields live in `this.config`). */
  protected readonly options: HybridCompactionConfig
  /** Effective fallback chain: config default with any persisted runtime override applied. */
  private fallbackMode: 'instant' | 'instant-then-llm' | 'llm'
  /** Config-resolved fallback chain (what `/blackhole-mode reset` restores). */
  private readonly configFallbackMode: 'instant' | 'instant-then-llm' | 'llm'
  /**
   * Checkpoint body format: `blackhole` (VCC entries + `(seq N)` pointers),
   * `ledger` (verbatim P/F/C/W atoms) or `index` (one `#seq` row per tool
   * result + verbatim diagnostics). Orthogonal to the fallback chain.
   */
  private format: CheckpointFormat = 'blackhole'
  /** Config-resolved format (what `/blackhole-mode reset` restores). */
  private readonly configFormat: CheckpointFormat = 'blackhole'
  /** Budgets for the ledger format. */
  private readonly ledgerOptions: ResolvedLedgerOptions
  /** Budgets for the index format. */
  private readonly indexOptions: ResolvedIndexOptions = DEFAULT_INDEX_OPTIONS
  /** Per-session format override, keyed by session id; empty = follow `format`. */
  private readonly sessionFormats = new Map<string, CheckpointFormat>()
  /** Remote Responses gate; `/blackhole-mode remote off` closes it, persistently. */
  private remoteEnabled = true
  /** Directory the sticky `/blackhole-mode` override file lives in, if resolvable. */
  private readonly modeStateDir: string | undefined
  /** Public controller seam the `blackhole-commands` plugin reads via `ctx.compaction`. */
  readonly modeController: BlackholeModeController
  /** Compiled local-compiler options. */
  private readonly compiler: InstantCompileOptions & { noisePatterns: RegExp[] }
  /** Persisted Codex-style installation id, resolved lazily. */
  private installationId: string | undefined

  constructor(ctx: Context, config: HybridCompactionConfig = {}) {
    // The inherited resolveConfig() rejects unknown keys, so hand it only the
    // base policy fields and keep every plugin-specific knob aside.
    const {
      endpoints, timeoutMs, fallbackToLlm, stateDir, persistRemoteHistory,
      retainedMessageTokenBudget, fallbackMode, compileMaxTokens, checkpointScale,
      checkpointCap, textTokens, userTextTokens, toolCallTokens, includeReasoning,
      stripNoiseXml, noisePatterns, toolKeyFields, toolArgTools, hideTools,
      toolErrorChars, bashCap, collapseSkills, stripSelfTalk, mergeToolLines,
      toolsPerTurn,
      format, ledgerBudget, ledgerTimelineBudget, ledgerAtomChars, ledgerAnchors, ledgerKBudget,
      indexBudget, diagnosticsBudget, requirementBudget, requirementCount, failChars, requirementChars,
      ...baseConfig
    } = config
    super(ctx, baseConfig)
    this.options = config

    this.endpoints = resolveEndpoints(endpoints)
    const resolvedStateDir = persistRemoteHistory !== false
      ? (stateDir?.trim() || defaultStateDir())
      : undefined
    this.state = resolvedStateDir !== undefined
      ? new RemoteCompactionStateStore(resolvedStateDir)
      : undefined
    // The sticky /blackhole-mode override file lives in the same plugin state
    // tree as the remote replacement history, but resolves independently of
    // persistRemoteHistory so runtime switching keeps working when that's off.
    this.modeStateDir = stateDir?.trim() || defaultStateDir()
    if (this.state !== undefined) {
      // Adapter-facing bridge.  The DSH request seam is immutable, so a
      // Responses adapter can opt in by resolving this service and calling
      // `prepareInput()` before it serializes an ordinary turn.
      ctx.provide('responsesCompactionReplay', this.state)
    }
    this.installationId = config.installationId !== undefined
      ? (config.installationId.trim() || undefined)
      : (resolvedStateDir !== undefined ? resolveInstallationId(resolvedStateDir) : undefined)

    // Legacy boolean maps on top of the explicit mode: fallbackToLlm:false
    // always means «instant»; a bare true behaves like the default.
    const explicit = fallbackMode?.trim()
    if (explicit !== undefined && explicit.length > 0 && !FALLBACK_MODES.has(explicit)) {
      throw new Error(
        `fallbackMode must be one of "instant", "instant-then-llm", "llm"; got ${JSON.stringify(explicit)}`,
      )
    }
    this.fallbackMode = explicit !== undefined && explicit.length > 0
      ? (explicit as 'instant' | 'instant-then-llm' | 'llm')
      : (fallbackToLlm === false ? 'instant' : 'instant')
    this.configFallbackMode = this.fallbackMode

    // Checkpoint format is a separate axis from the fallback chain: it decides
    // the shape of the body, not which backend writes it.
    const explicitFormat = format?.trim()
    if (explicitFormat !== undefined && explicitFormat.length > 0
      && !(CHECKPOINT_FORMATS as readonly string[]).includes(explicitFormat)) {
      throw new Error(
        `format must be one of ${CHECKPOINT_FORMATS.join(', ')}; got ${JSON.stringify(explicitFormat)}`,
      )
    }
    this.format = explicitFormat !== undefined && explicitFormat.length > 0
      ? (explicitFormat as CheckpointFormat)
      : 'blackhole'
    this.configFormat = this.format
    this.ledgerOptions = {
      ledgerBudget: ledgerBudget ?? DEFAULT_LEDGER_OPTIONS.ledgerBudget,
      timelineBudget: ledgerTimelineBudget ?? DEFAULT_LEDGER_OPTIONS.timelineBudget,
      atomChars: ledgerAtomChars ?? DEFAULT_LEDGER_OPTIONS.atomChars,
      anchors: ledgerAnchors ?? DEFAULT_LEDGER_OPTIONS.anchors,
      kBudget: ledgerKBudget ?? DEFAULT_LEDGER_OPTIONS.kBudget,
    }
    this.indexOptions = {
      indexBudget: indexBudget ?? DEFAULT_INDEX_OPTIONS.indexBudget,
      diagnosticsBudget: diagnosticsBudget ?? DEFAULT_INDEX_OPTIONS.diagnosticsBudget,
      requirementBudget: requirementBudget ?? DEFAULT_INDEX_OPTIONS.requirementBudget,
      requirementCount: requirementCount ?? DEFAULT_INDEX_OPTIONS.requirementCount,
      failChars: failChars ?? DEFAULT_INDEX_OPTIONS.failChars,
      requirementChars: requirementChars ?? DEFAULT_INDEX_OPTIONS.requirementChars,
    }
    // Re-apply the sticky runtime override (if any) over the config defaults;
    // a corrupt or foreign file is ignored, config remains the durable truth.
    const modeOverride = loadRuntimeModeOverride(this.modeStateDir)
    if (modeOverride?.fallbackMode !== undefined) this.fallbackMode = modeOverride.fallbackMode
    if (modeOverride?.remoteEnabled !== undefined) this.remoteEnabled = modeOverride.remoteEnabled
    if (modeOverride?.format !== undefined) this.format = modeOverride.format
    if (modeOverride?.sessionFormats !== undefined) {
      for (const [sessionId, value] of Object.entries(modeOverride.sessionFormats)) {
        if ((CHECKPOINT_FORMATS as readonly string[]).includes(value)) {
          this.sessionFormats.set(sessionId, value as CheckpointFormat)
        }
      }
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

    // The /blackhole-mode controller: the only mutable seam over the engine's
    // runtime-switchable state (fallback chain + remote gate). Every switch
    // persists into the plugin state dir and is re-applied on the next DSH
    // start; config files remain the durable source of defaults. Public on
    // purpose: the `blackhole-commands` plugin reads it through
    // `ctx.compaction.modeController` to wire the user-facing command.
    this.modeController = {
      getFallbackMode: () => this.fallbackMode,
      getFallbackModeDefault: () => this.configFallbackMode,
      setFallbackMode: (mode) => {
        if (!FALLBACK_MODES.has(mode)) throw new Error(`invalid fallback mode: ${mode}`)
        this.fallbackMode = mode
        this.persistModeOverride()
      },
      isRemoteEnabled: () => this.remoteEnabled,
      isRemoteEnabledDefault: () => true,
      setRemoteEnabled: (enabled) => {
        this.remoteEnabled = enabled
        this.persistModeOverride()
      },
      getFormat: (sessionId) =>
        (sessionId !== undefined ? this.sessionFormats.get(sessionId) : undefined) ?? this.format,
      getFormatDefault: () => this.configFormat,
      setFormat: (format, sessionId) => {
        if (format !== undefined && !(CHECKPOINT_FORMATS as readonly string[]).includes(format)) {
          throw new Error(`invalid checkpoint format: ${format}`)
        }
        if (sessionId !== undefined) {
          if (format === undefined) this.sessionFormats.delete(sessionId)
          else this.sessionFormats.set(sessionId, format)
        } else {
          this.format = format ?? this.configFormat
        }
        this.persistModeOverride()
      },
      listSessionFormats: () => Object.fromEntries(this.sessionFormats),
      resetRuntimeMode: () => {
        clearRuntimeModeOverride(this.modeStateDir)
        this.fallbackMode = this.configFallbackMode
        this.remoteEnabled = true
        this.format = this.configFormat
        this.sessionFormats.clear()
      },
      describeEndpoints: () => this.describeEndpoints(),
    }
    // Recall registration belongs to the tools plugin on both planes. The
    // engine must not also register into an inherited preset tool scope.
  }

  /** Token floor for the compiled checkpoint (scaled by the shadowed size). */
  private readonly compileMaxTokens: number
  /** Checkpoint cap = max(compileMaxTokens, shadowed x scale), ceilinged at checkpointCap. */
  private readonly checkpointScale: number
  /** Hard ceiling for the compiled checkpoint. */
  private readonly checkpointCap: number

  /** Pick the endpoint serving this provider/model, exact provider first. */
  protected matchEndpoint(target: Pick<LlmCallConfig, 'provider' | 'model'>): ResolvedResponsesEndpoint | undefined {
    const exact = this.endpoints.filter((endpoint) => endpoint.provider === target.provider)
    const wildcard = this.endpoints.filter((endpoint) => endpoint.provider === '*')
    for (const endpoint of [...exact, ...wildcard]) {
      if (globMatch(endpoint.model, target.model)) return endpoint
    }
    return undefined
  }

  /** One-line description of the configured remote endpoints (for /blackhole-mode). */
  private describeEndpoints(): string {
    if (this.endpoints.length === 0) return 'no endpoints configured'
    return this.endpoints
      .map((endpoint) => `${endpoint.provider}/${endpoint.model} → ${endpoint.label}`)
      .join(', ')
  }

  /** Best-effort persist of the sticky /blackhole-mode override. */
  private persistModeOverride(): void {
    const saved = saveRuntimeModeOverride(this.modeStateDir, {
      fallbackMode: this.fallbackMode,
      remoteEnabled: this.remoteEnabled,
      format: this.format,
      sessionFormats: this.sessionFormats.size > 0
        ? Object.fromEntries(this.sessionFormats)
        : undefined,
    })
    if (!saved) {
      this.ctx.logger.warn(
        'dsh-blackhole: runtime mode override could not be persisted; it resets on the next DSH start',
      )
    }
  }

  protected async summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult> {
    signal?.throwIfAborted()
    // The ledger and index formats are *formats*, not backends: they never call
    // a model, so they short-circuit both the remote gate and the fallback chain.
    // The recall tool stays registered either way, which is what keeps the
    // "why did we choose X" question answerable from the session log.
    const format = this.resolveFormat(agent)
    if (format === 'ledger' || format === 'index') await this.state?.remove(agent.id)
    if (format === 'ledger') {
      return this.ledgerSummarize(input, agent, signal)
    }
    if (format === 'index') {
      return this.indexSummarize(input, agent, signal)
    }

    const target = conversationTarget(agent)

    // No route info → local compiler (it needs no provider).
    if (target === undefined) {
      await this.state?.remove(agent.id)
      return this.instantSummarize(input, agent)
    }
    // Remote path only when the runtime gate is open and a configured
    // endpoint serves this provider/model.
    const endpoint = this.remoteEnabled ? this.matchEndpoint(target) : undefined
    if (endpoint !== undefined) {
      const apiKey = endpoint.apiKey ?? (process.env[endpoint.apiKeyEnv] ?? '')
      if (apiKey.length === 0) {
        this.ctx.logger.warn(
          `hybrid compaction: endpoint ${endpoint.label} matched provider ${target.provider}/${target.model} ` +
          `but no API key found (${endpoint.apiKeyEnv}); using the local compiler`,
        )
      } else {
        const attempt = await this.remoteSummarize({ endpoint, apiKey, target, input, agent, signal })
        if (attempt !== undefined) return attempt
      }
    }

    // Any local/LLM checkpoint supersedes the last provider-native window.
    // Leaving it on disk would let a later same-provider turn replay history
    // from before this fallback compaction and silently skip the new checkpoint.
    await this.state?.remove(agent.id)

    // Fallback chain after a remote failure (or a never-attempted remote).
    switch (this.fallbackMode) {
      case 'llm':
        return this.llmSummarize(input, agent, signal)
      case 'instant-then-llm': {
        try {
          return await this.instantSummarize(input, agent)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.ctx.logger.warn(`hybrid compaction: local compiler failed (${message}); using the native LLM summarizer`)
          return this.llmSummarize(input, agent, signal)
        }
      }
      default:
        return this.instantSummarize(input, agent)
    }
  }

  /** One remote compaction attempt; `undefined` means "fall back". */
  protected async remoteSummarize(params: {
    endpoint: ResolvedResponsesEndpoint
    apiKey: string
    target: Pick<LlmCallConfig, 'provider' | 'model'>
    input: SummarizationInput
    agent: Agent
    signal?: AbortSignal
  }): Promise<SummaryResult | undefined> {
    const { endpoint, apiKey, target, input, agent, signal } = params
    try {
      // If an earlier remote checkpoint belongs to this exact target, carry
      // its opaque replacement window forward and append only the current
      // trailing surface.  This is the compaction-side replay path; a normal
      // conversation turn still requires the provider adapter bridge exposed
      // by RemoteCompactionStateStore.prepareInput().
      const items = await this.state?.prepareInput({
        sessionId: agent.id,
        provider: target.provider,
        model: target.model,
        trailingMessages: input.messages,
        endpoint: this.responsesUrl(endpoint.baseUrl),
      }) ?? dshMessagesToResponseItems(input.messages)
      const result = await callResponsesCompactionV2({
        endpoint,
        apiKey,
        provider: target.provider,
        model: target.model,
        input: items,
        instructions: input.system,
        tools: toolSchemasToResponseTools(input.tools ?? []),
        sessionId: agent.id,
        signal,
        timeoutMs: this.options.timeoutMs ?? 120000,
        retainedMessageTokenBudget: this.options.retainedMessageTokenBudget ?? 20000,
        installationId: this.options.installationId ?? this.installationId,
      })

      const summaryText = result.summaryText.length > 0
        ? result.summaryText
        : buildRemoteCompactionSummaryText({
          provider: target.provider,
          model: target.model,
          endpoint: endpoint.label,
        })

      await this.state?.save({
        sessionId: agent.id,
        replacedAt: new Date().toISOString(),
        provider: target.provider,
        model: target.model,
        endpoint: this.responsesUrl(endpoint.baseUrl),
        summaryText,
        replacementHistory: result.replacementHistory,
        details: result.details,
      })

      this.ctx.logger.info(
        `hybrid compaction: remote summary for ${target.provider}/${target.model} via ${endpoint.label} ` +
        `(${summaryText.length} chars, ${result.replacementHistory.length} replacement items)`,
      )
      return {
        summary: [{ type: 'text', text: summaryText }],
        provider: endpoint.label,
        model: target.model,
        usage: result.usage,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn(
        `hybrid compaction: remote attempt failed for ${endpoint.label} (${message}); falling back`,
      )
      return undefined
    }
  }

  private responsesUrl(baseUrl: string): string {
    const trimmed = baseUrl.trim().replace(/\/+$/, '')
    if (trimmed.endsWith('/responses')) return trimmed
    if (trimmed.endsWith('/v1')) return `${trimmed}/responses`
    if (trimmed.endsWith('/codex')) return `${trimmed}/responses`
    return `${trimmed}/v1/responses`
  }

  /** Checkpoint format in effect for this agent (session override wins). */
  protected resolveFormat(agent: Agent): CheckpointFormat {
    const sessionId = (agent as unknown as { session?: { id?: string } }).session?.id
    return (sessionId !== undefined ? this.sessionFormats.get(sessionId) : undefined) ?? this.format
  }

  /**
   * Render both compression modes over the built-in sample region.
   *
   * The settings page shows this instead of describing the difference: the
   * demo runs the same two renderers a real compaction runs, with the live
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
    const ledger = renderLedger(nodes, { ...this.ledgerOptions, maxTokens: this.localCheckpointCap(shadowedTokens) }, previous)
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
      maxTokens: this.localCheckpointCap(shadowedTokens),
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
  protected instantSummarize(input: SummarizationInput, agent: Agent): SummaryResult {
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
    const cap = Math.min(
      this.checkpointCap,
      Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale)),
    )
    const compiled = compileInstantRegion(nodes, this.compiler, Number.MAX_SAFE_INTEGER)
    const text = compileBlackholeSummary({
      messages: nodes.map((node) => node.message) as unknown as BlackholeMessage[],
      seqs,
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

  /** The native one-shot LLM branch (basic's summarizeWithLlm contract). */
  protected llmSummarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult> {
    return summarizeWithLlm(this.ctx, this.config, input, agent, signal)
  }
}
