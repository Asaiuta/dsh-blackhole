/** Official policy schema and local compiler budgets; old routing fields are inert. */
import z from '@deepseek-ai/schemastery'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic'
import { MemoryConfigSchema } from './om/config.ts'
import type { MemoryConfig } from './om/types.ts'

/** Endpoint shape retained for standalone protocol utilities, not the mounted engine. */
export interface ResponsesEndpointConfig {
  /**
   * DSH provider route key this endpoint serves (e.g. `openai`, `opencode`).
   * `*` matches any provider, which lets a single endpoint serve every routed
   * model of a gateway deployment.
   */
  provider: string
  /**
   * Model filter: exact model id, a glob (`gpt-4*`, `*-responses`), or `*`
   * for every model of the provider (default).
   */
  model: string
  /**
   * Responses endpoint base URL. The request is sent to `{baseUrl}/responses`
   * (a trailing `/v1` is honored). Examples:
   * `https://api.openai.com/v1` (direct), `https://gateway.example.com/v1`
   * (a gateway that forwards the Responses API), or `https://chatgpt.com/backend-api`
   * (official Codex backend, needs the matching headers).
   */
  baseUrl: string
  /** Env var holding the API key. Defaults to `OPENAI_API_KEY`. */
  apiKeyEnv: string
  /**
   * Inline API key. Prefer `apiKeyEnv` — an inline key ends up in the
   * profile's config file; never commit a real key.
   */
  apiKey?: string
  /**
   * Provider label recorded on the DSH `compaction/summary` event. Defaults to
   * the baseUrl host.
   */
  label?: string
  /**
   * Extra request headers (e.g. `OpenAI-Beta: responses=experimental`,
   * `x-codex-beta-features`). The authorization header is added automatically.
   */
  headers?: Record<string, string>
  /**
   * Send the Codex identity headers (`x-codex-installation-id` and, when a
   * session id is known, `x-codex-window-id` + `session_id`) like the upstream
   * port does. The installation id is a persisted random UUID kept out of the
   * real Codex home. Default true.
   */
  sendIdentityHeaders?: boolean
}

/** Resolved endpoint: config validated + label/defaults applied. */
export interface ResolvedResponsesEndpoint extends Required<Omit<ResponsesEndpointConfig, 'apiKey' | 'headers'>> {
  apiKey?: string
  headers: Record<string, string>
}

const endpointSchema = z.object({
  provider: z.string().required(),
  model: z.string().default('*'),
  baseUrl: z.string().required(),
  apiKeyEnv: z.string().default('OPENAI_API_KEY'),
  apiKey: z.string(),
  label: z.string(),
  headers: z.dict(z.string()),
})

/** Normalize the baseUrl into the exact URL the request goes to. */
export function responsesEndpointUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/responses')) return trimmed
  if (trimmed.endsWith('/v1')) return `${trimmed}/responses`
  if (trimmed.endsWith('/codex')) return `${trimmed}/responses`
  return `${trimmed}/v1/responses`
}

// ── hybrid routing knobs ────────────────────────────────────────────────────

/** Legacy YAML values accepted during upgrade; they no longer select a backend. */
export type CompactionFallbackMode = 'instant' | 'instant-then-llm' | 'llm'

/** The three local compilers; native mode delegates to the official engine. */
export type CheckpointFormat = 'blackhole' | 'ledger' | 'index'

/** Every local checkpoint format. */
export const CHECKPOINT_FORMATS: readonly CheckpointFormat[] = ['blackhole', 'ledger', 'index']

/** Compiler knobs for the deterministic VCC-style branch. */
export interface CompilerCompactionConfig {
  /** Token floor for the compiled checkpoint (scaled up by checkpointScale). Default 8192. */
  compileMaxTokens?: number
  /** Optional scaling by source size, bounded by checkpointCap. Default 0 (fixed budget). */
  checkpointScale?: number
  /** Hard ceiling for the compiled checkpoint size in tokens. Default 65536. */
  checkpointCap?: number
  /** Per-text-block token budget for assistant text/reasoning. Default 512. */
  textTokens?: number
  /** Per-text-block token budget for user text. Default 1024. */
  userTextTokens?: number
  /** Per-tool-line token budget. Default 128. */
  toolCallTokens?: number
  /** Keep `reasoning` blocks in the compiled view. Default false. */
  includeReasoning?: boolean
  /** Strip known noise XML wrappers from user text. Default true. */
  stripNoiseXml?: boolean
  /** Regex sources for noise XML blocks; empty list = defaults. */
  noisePatterns?: string[]
  /** Tool name → key-argument field for one-liners; empty = defaults. */
  toolKeyFields?: Record<string, string>
  /** Tools whose key argument is kept; empty list = defaults. */
  toolArgTools?: string[]
  /** Tools rendered as nothing at all (no line, no pointer). */
  hideTools?: string[]
  /** Keep the first line of failed tool results as `[tool_error]`. 0 disables. Default 150. */
  toolErrorChars?: number
  /** Compress bash commands (cd-strip, pipe-tail strip, cap). 0 disables. Default 120. */
  bashCap?: number
  /** Collapse `<skill name="X">…</skill>` blocks to `[skill: X]`. Default true. */
  collapseSkills?: boolean
  /** Strip leading self-talk fillers from assistant text. Default true. */
  stripSelfTalk?: boolean
  /** Merge adjacent identical tool one-liners. Default true. */
  mergeToolLines?: boolean
  /** Max tool one-liners per assistant turn; 0 = unlimited. Default 8. */
  toolsPerTurn?: number
}

/** Local budgets plus official policy fields. Old routing fields are accepted but inert. */
export interface HybridCompactionConfig extends BasicCompactionConfig, CompilerCompactionConfig {
  stateDir?: string
  /** Optional single-session observational memory; explicitly disabled by default. */
  memory?: MemoryConfig | null
  /** Completed execution rounds between automatic compactions; 0 disables. */
  roundInterval?: number
  /** Complete recent rounds retained by round-triggered compaction. Default 1. */
  retainRounds?: number
  /** Local round compaction can freeze this much prior context. Zero forces a full merge. */
  frozenPrefixTokens?: number
  /** @deprecated Select a mode explicitly in Settings. */
  fallbackMode?: CompactionFallbackMode
  /** @deprecated Select a mode explicitly in Settings. */
  format?: CheckpointFormat
  /** @deprecated Remote Responses compaction is no longer mounted. */
  endpoints?: ResponsesEndpointConfig[]
  timeoutMs?: number
  fallbackToLlm?: boolean
  persistRemoteHistory?: boolean
  retainedMessageTokenBudget?: number
  installationId?: string
  /** Token budget for the ledger fact section (P/F/C). Default 600. */
  ledgerBudget?: number
  /** Token budget for the ledger write timeline. Default 400. */
  ledgerTimelineBudget?: number
  /** Per-atom character cap in the ledger. Default 150. */
  ledgerAtomChars?: number
  /** Anchor ledger atom lines to their source seq (`F#432 …`). Default true. */
  ledgerAnchors?: boolean
  /** Token budget for the ledger `K` section (the agent's own conclusions). Default 0 (off). */
  ledgerKBudget?: number
  /** Minimum pool sizes; content-based sizing includes the carried checkpoint. */
  indexBudget?: number
  diagnosticsBudget?: number
  requirementBudget?: number
  /** Optional goals only; active rules always survive or fail with an explicit budget error. */
  requirementCount?: number
  failChars?: number
  requirementChars?: number
}

/** Reuse the installed DSH schema so new official policies do not silently disappear. */
export const HybridCompactionConfigSchema = z.object({
  ...BasicCompactionEngine.Config.dict,
  stateDir: z.string(),
  memory: MemoryConfigSchema,
  roundInterval: z.number().step(1).min(0).max(10_000),
  retainRounds: z.number().step(1).min(0).max(10_000),
  frozenPrefixTokens: z.number().step(1).min(0),
  // Existing YAML remains loadable, but only a new settings-page selection
  // opts into local compaction. These fields never select a backend.
  endpoints: z.array(endpointSchema),
  timeoutMs: z.number(),
  fallbackToLlm: z.boolean(),
  persistRemoteHistory: z.boolean(),
  retainedMessageTokenBudget: z.number(),
  installationId: z.string(),
  fallbackMode: z.string(),
  format: z.string(),
  /** Token budget for the ledger fact section (P/F/C). Default 600. */
  ledgerBudget: z.number().step(1).min(50),
  /** Token budget for the ledger write timeline. Default 400. */
  ledgerTimelineBudget: z.number().step(1).min(0),
  /** Per-atom character cap in the ledger. Default 150. */
  ledgerAtomChars: z.number().step(1).min(20),
  /** Anchor ledger atom lines to their source seq. Default true. */
  ledgerAnchors: z.boolean(),
  /** Token budget for the ledger K section. Default 0 (off). */
  ledgerKBudget: z.number().step(1).min(0),
  indexBudget: z.number().step(1).min(1),
  diagnosticsBudget: z.number().step(1).min(1),
  requirementBudget: z.number().step(1).min(1),
  requirementCount: z.number().step(1).min(0),
  failChars: z.number().step(1).min(1),
  requirementChars: z.number().step(1).min(1),
  /** Token floor for the compiled checkpoint. Default 8192. */
  compileMaxTokens: z.number().step(1).min(1),
  /** Zero keeps checkpoint costs independent of source length. */
  checkpointScale: z.number().min(0).max(1),
  /** Hard ceiling for the compiled checkpoint. Default 65536. */
  checkpointCap: z.number().step(1).min(1),
  /** Per-text-block token budget for assistant text. Default 512. */
  textTokens: z.number().step(1).min(1),
  /** Per-text-block token budget for user text. Default 1024. */
  userTextTokens: z.number().step(1).min(1),
  /** Per-tool-line token budget. Default 128. */
  toolCallTokens: z.number().step(1).min(1),
  /** Keep `reasoning` blocks. Default false. */
  includeReasoning: z.boolean(),
  /** Strip noise XML wrappers. Default true. */
  stripNoiseXml: z.boolean(),
  /** Noise XML regex sources; empty = defaults. */
  noisePatterns: z.array(z.string()),
  /** Tool → key-argument field map; empty = defaults. */
  toolKeyFields: z.dict(z.string()),
  /** Tools whose key argument is kept; empty = defaults. */
  toolArgTools: z.array(z.string()),
  /** Tools rendered as nothing at all. */
  hideTools: z.array(z.string()),
  /** Keep the first line of failed tool results as `[tool_error]`. 0 disables. Default 150. */
  toolErrorChars: z.number().step(1).min(0),
  /** Compress bash commands (cd-strip, pipe-tail strip, cap). 0 disables. Default 120. */
  bashCap: z.number().step(1).min(0),
  /** Collapse `<skill name="X">…</skill>` blocks to `[skill: X]`. Default true. */
  collapseSkills: z.boolean(),
  /** Strip leading self-talk fillers from assistant text. Default true. */
  stripSelfTalk: z.boolean(),
  /** Merge adjacent identical tool one-liners. Default true. */
  mergeToolLines: z.boolean(),
  /** Max tool one-liners per assistant turn; 0 = unlimited. Default 8. */
  toolsPerTurn: z.number().step(1).min(0),
})

/** Resolve and validate the endpoint list once at construction. */
export function resolveEndpoints(
  endpoints: ResponsesEndpointConfig[] | undefined,
): ResolvedResponsesEndpoint[] {
  return (endpoints ?? []).map((endpoint) => {
    const baseUrl = endpoint.baseUrl.trim().replace(/\/+$/, '')
    const host = (() => {
      try {
        return new URL(baseUrl).host
      } catch {
        return baseUrl.replace(/^[a-z]+:\/\//i, '')
      }
    })()
    return {
      provider: endpoint.provider,
      model: endpoint.model?.trim() || '*',
      baseUrl,
      apiKeyEnv: endpoint.apiKeyEnv?.trim() || 'OPENAI_API_KEY',
      apiKey: endpoint.apiKey,
      label: endpoint.label?.trim() || host,
      headers: endpoint.headers ?? {},
      sendIdentityHeaders: endpoint.sendIdentityHeaders !== false,
    }
  })
}

/** Only fields owned by the installed official backend reach its strict constructor. */
export function resolveBasicConfig(config: HybridCompactionConfig): BasicCompactionConfig {
  const basicKeys = new Set(Object.keys(BasicCompactionEngine.Config.dict ?? {}))
  const localKeys = new Set(Object.keys(HybridCompactionConfigSchema.dict ?? {}))
  for (const key of Object.keys(config)) {
    if (!localKeys.has(key)) throw new Error(`Unknown dsh-blackhole configuration field: ${key}`)
  }
  return Object.fromEntries(Object.entries(config).filter(([key]) => basicKeys.has(key))) as BasicCompactionConfig
}
