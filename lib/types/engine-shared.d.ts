/** Structural types for the sole upstream summarizer hook. */
import type { ContentBlock, RequestMessage, TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm';
export interface SummarizationInput {
    /** The conversation's own system prompt; absent for a system-less request. */
    readonly system?: string;
    /** The conversation's tool schemas; absent when the request carried none. */
    readonly tools?: readonly ToolSchema[];
    /** The shadowed region, in surface order, that precedes the compaction instruction. */
    readonly messages: readonly RequestMessage[];
    /** Estimated tokens of `tools` and `messages` in one request (official 0.4 summary budget input). */
    readonly inputTokens: number;
}
/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
    summary: ContentBlock[];
    provider: string;
    model: string;
    maxTokens?: number;
    usage?: TokenUsage;
} & ({
    /** Complete provider output before the backend's safe summary projection. */
    rawOutput: ContentBlock[];
    /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
    llmStreamCall: true;
} | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[];
    /** An unmarked summary does not identify a call through this context's LLM seam. */
    llmStreamCall?: never;
});
