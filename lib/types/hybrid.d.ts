/** Official DSH compaction by default; three local compilers are explicit opt-ins. */
import { Context } from '@deepseek-ai/cordis';
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import type { Message } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { HybridCompactionConfig } from './config.ts';
import type { SummarizationInput, SummaryResult } from './engine-shared.ts';
import type { ModePreview } from './preview.ts';
import type { SessionEventSource } from './session-access.ts';
import type { BlackholeModeController } from './runtime-mode.ts';
/** Resolve compiler pointers against the durable log, never transient array offsets. */
export declare function resolveRegionSeqs(session: SessionEventSource, messages: readonly Message[]): number[];
/** Keeps DSH's policy, transaction, replay and overflow machinery unchanged. */
export declare class RoutingCompactionEngine extends BasicCompactionEngine {
    /**
     * Restates every service the official engine's constructor reads — a subclass
     * `static inject` replaces the base list instead of extending it. 0.2.2's
     * `BasicCompactionEngine` registers an answered-route projection on
     * `ctx.sessionProjections` before anything else runs, so that service has to
     * be listed here too; omitting it fails the host row at construction and the
     * settings routes never mount.
     */
    static inject: string[];
    static Config: import("@deepseek-ai/schemastery").default<any, any, "plain">;
    readonly modeController: BlackholeModeController;
    protected readonly options: HybridCompactionConfig;
    private readonly ledgerOptions;
    private readonly indexOptions;
    private readonly compiler;
    private readonly compileMaxTokens;
    private readonly checkpointScale;
    private readonly checkpointCap;
    constructor(ctx: Context, config?: HybridCompactionConfig);
    protected summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult>;
    /**
     * Render all three local compression modes over the built-in sample region.
     *
     * The settings page shows this instead of describing the difference: the
     * demo runs the same local renderers a real compaction runs, with the live
     * compiler/ledger options, so it cannot advertise a format the engine no
     * longer emits. Read-only: no session, no storage, no network.
     */
    renderPreview(): ModePreview;
    /**
     * The verbatim-ledger branch: deterministic, zero LLM calls, and — unlike
     * the compiled branch — it carries paths and failure lines byte-for-byte.
     *
     * The trade-off is deliberate and measured: a ledger keeps 95.8% of paths and
     * 100% of hard failure lines at a 60x ratio, but it contains no prose at all,
     * so "why was X rejected" can only be answered through recall.
     */
    protected ledgerSummarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal, budget?: number): SummaryResult;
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
    protected indexSummarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal, budget?: number): SummaryResult;
    /**
     * The local deterministic branch: compile the shadowed region with the
     * VCC-style compiler at zero LLM cost.
     */
    protected instantSummarize(input: SummarizationInput, agent: Agent, budget?: number): SummaryResult;
    private localCheckpointCap;
}
