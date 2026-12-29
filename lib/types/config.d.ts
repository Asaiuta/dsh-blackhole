/** Official policy schema and local compiler budgets; old routing fields are inert. */
import z from '@deepseek-ai/schemastery';
import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic';
import type { MemoryConfig } from './om/types.ts';
/** Endpoint shape retained for standalone protocol utilities, not the mounted engine. */
export interface ResponsesEndpointConfig {
    /**
     * DSH provider route key this endpoint serves (e.g. `openai`, `opencode`).
     * `*` matches any provider, which lets a single endpoint serve every routed
     * model of a gateway deployment.
     */
    provider: string;
    /**
     * Model filter: exact model id, a glob (`gpt-4*`, `*-responses`), or `*`
     * for every model of the provider (default).
     */
    model: string;
    /**
     * Responses endpoint base URL. The request is sent to `{baseUrl}/responses`
     * (a trailing `/v1` is honored). Examples:
     * `https://api.openai.com/v1` (direct), `https://gateway.example.com/v1`
     * (a gateway that forwards the Responses API), or `https://chatgpt.com/backend-api`
     * (official Codex backend, needs the matching headers).
     */
    baseUrl: string;
    /** Env var holding the API key. Defaults to `OPENAI_API_KEY`. */
    apiKeyEnv: string;
    /**
     * Inline API key. Prefer `apiKeyEnv` — an inline key ends up in the
     * profile's config file; never commit a real key.
     */
    apiKey?: string;
    /**
     * Provider label recorded on the DSH `compaction/summary` event. Defaults to
     * the baseUrl host.
     */
    label?: string;
    /**
     * Extra request headers (e.g. `OpenAI-Beta: responses=experimental`,
     * `x-codex-beta-features`). The authorization header is added automatically.
     */
    headers?: Record<string, string>;
    /**
     * Send the Codex identity headers (`x-codex-installation-id` and, when a
     * session id is known, `x-codex-window-id` + `session_id`) like the upstream
     * port does. The installation id is a persisted random UUID kept out of the
     * real Codex home. Default true.
     */
    sendIdentityHeaders?: boolean;
}
/** Resolved endpoint: config validated + label/defaults applied. */
export interface ResolvedResponsesEndpoint extends Required<Omit<ResponsesEndpointConfig, 'apiKey' | 'headers'>> {
    apiKey?: string;
    headers: Record<string, string>;
}
/** Normalize the baseUrl into the exact URL the request goes to. */
export declare function responsesEndpointUrl(baseUrl: string): string;
/** Legacy YAML values accepted during upgrade; they no longer select a backend. */
export type CompactionFallbackMode = 'instant' | 'instant-then-llm' | 'llm';
/** The three local compilers; native mode delegates to the official engine. */
export type CheckpointFormat = 'blackhole' | 'ledger' | 'index';
/** Every local checkpoint format. */
export declare const CHECKPOINT_FORMATS: readonly CheckpointFormat[];
/** Compiler knobs for the deterministic VCC-style branch. */
export interface CompilerCompactionConfig {
    /** Token floor for the compiled checkpoint (scaled up by checkpointScale). Default 8192. */
    compileMaxTokens?: number;
    /** Optional scaling by source size, bounded by checkpointCap. Default 0 (fixed budget). */
    checkpointScale?: number;
    /** Hard ceiling for the compiled checkpoint size in tokens. Default 65536. */
    checkpointCap?: number;
    /** Per-text-block token budget for assistant text/reasoning. Default 512. */
    textTokens?: number;
    /** Per-text-block token budget for user text. Default 1024. */
    userTextTokens?: number;
    /** Per-tool-line token budget. Default 128. */
    toolCallTokens?: number;
    /** Keep `reasoning` blocks in the compiled view. Default false. */
    includeReasoning?: boolean;
    /** Strip known noise XML wrappers from user text. Default true. */
    stripNoiseXml?: boolean;
    /** Regex sources for noise XML blocks; empty list = defaults. */
    noisePatterns?: string[];
    /** Tool name → key-argument field for one-liners; empty = defaults. */
    toolKeyFields?: Record<string, string>;
    /** Tools whose key argument is kept; empty list = defaults. */
    toolArgTools?: string[];
    /** Tools rendered as nothing at all (no line, no pointer). */
    hideTools?: string[];
    /** Keep the first line of failed tool results as `[tool_error]`. 0 disables. Default 150. */
    toolErrorChars?: number;
    /** Compress bash commands (cd-strip, pipe-tail strip, cap). 0 disables. Default 120. */
    bashCap?: number;
    /** Collapse `<skill name="X">…</skill>` blocks to `[skill: X]`. Default true. */
    collapseSkills?: boolean;
    /** Strip leading self-talk fillers from assistant text. Default true. */
    stripSelfTalk?: boolean;
    /** Merge adjacent identical tool one-liners. Default true. */
    mergeToolLines?: boolean;
    /** Max tool one-liners per assistant turn; 0 = unlimited. Default 8. */
    toolsPerTurn?: number;
}
/** Local budgets plus official policy fields. Old routing fields are accepted but inert. */
export interface HybridCompactionConfig extends BasicCompactionConfig, CompilerCompactionConfig {
    stateDir?: string;
    /** Optional single-session observational memory; explicitly disabled by default. */
    memory?: MemoryConfig | null;
    /** Completed execution rounds between automatic compactions; 0 disables. */
    roundInterval?: number;
    /** Complete recent rounds retained by round-triggered compaction. Default 1. */
    retainRounds?: number;
    /** Local round compaction can freeze this much prior context. Zero forces a full merge. */
    frozenPrefixTokens?: number;
    /** @deprecated Select a mode explicitly in Settings. */
    fallbackMode?: CompactionFallbackMode;
    /** @deprecated Select a mode explicitly in Settings. */
    format?: CheckpointFormat;
    /** @deprecated Remote Responses compaction is no longer mounted. */
    endpoints?: ResponsesEndpointConfig[];
    timeoutMs?: number;
    fallbackToLlm?: boolean;
    persistRemoteHistory?: boolean;
    retainedMessageTokenBudget?: number;
    installationId?: string;
    /** Token budget for the ledger fact section (P/F/C). Default 600. */
    ledgerBudget?: number;
    /** Token budget for the ledger write timeline. Default 400. */
    ledgerTimelineBudget?: number;
    /** Per-atom character cap in the ledger. Default 150. */
    ledgerAtomChars?: number;
    /** Anchor ledger atom lines to their source seq (`F#432 …`). Default true. */
    ledgerAnchors?: boolean;
    /** Token budget for the ledger `K` section (the agent's own conclusions). Default 0 (off). */
    ledgerKBudget?: number;
    /** Minimum pool sizes; content-based sizing includes the carried checkpoint. */
    indexBudget?: number;
    diagnosticsBudget?: number;
    requirementBudget?: number;
    /** Optional goals only; active rules always survive or fail with an explicit budget error. */
    requirementCount?: number;
    failChars?: number;
    requirementChars?: number;
}
/** Reuse the installed DSH schema so new official policies do not silently disappear. */
export declare const HybridCompactionConfigSchema: z<any, any, "plain">;
/** Resolve and validate the endpoint list once at construction. */
export declare function resolveEndpoints(endpoints: ResponsesEndpointConfig[] | undefined): ResolvedResponsesEndpoint[];
/** Only fields owned by the installed official backend reach its strict constructor. */
export declare function resolveBasicConfig(config: HybridCompactionConfig): BasicCompactionConfig;
