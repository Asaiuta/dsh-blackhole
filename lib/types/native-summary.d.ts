/** Explicit runtime summary routing over the installed official summarizer. */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic';
import type { SummarizationInput, SummaryResult } from './engine-shared.ts';
/** A non-empty runtime choice overrides every static summary model policy. */
export interface SummaryModelOverride {
    readonly provider: string;
    readonly model: string;
    readonly maxTokens: number;
}
/** The official directive is private; reserve headroom without copying its text. */
export declare const SUMMARY_INSTRUCTION_TOKEN_RESERVE = 1024;
export declare const SUMMARY_MODEL_LOOKUP_TIMEOUT_MS = 10000;
/** No state mutation, checkpoint writes, model fallback, or region splitting. */
export declare class NativeSummaryRouter {
    private readonly ctx;
    private readonly config;
    private readonly answeredRoute;
    constructor(ctx: Context, config: ResolvedConfig);
    summarize(input: SummarizationInput, agent: Agent, override: SummaryModelOverride, signal?: AbortSignal): Promise<SummaryResult>;
}
