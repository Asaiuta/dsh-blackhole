// src/hybrid.ts
import { BasicCompactionEngine } from "@deepseek-ai/dsh-compaction-basic";

// src/config.ts
import z from "@deepseek-ai/schemastery";
var endpointSchema = z.object({
  provider: z.string().required(),
  model: z.string().default("*"),
  baseUrl: z.string().required(),
  apiKeyEnv: z.string().default("OPENAI_API_KEY"),
  apiKey: z.string(),
  label: z.string(),
  headers: z.dict(z.string())
});
var CompactionResponsesConfigSchema = z.object({
  // Inherited BasicCompactionEngine knobs (same fields, same defaults as
  // @deepseek-ai/dsh-compaction-basic).
  thresholdRatio: z.number(),
  retainRatio: z.number(),
  retainTokens: z.number().step(1).min(0),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  maxTokens: z.number().step(1).min(1),
  compactionRetries: z.number().step(1).min(0),
  maxOverflowRetries: z.number().step(1).min(0),
  modelPolicies: z.array(z.object({
    provider: z.string().required(),
    model: z.string().required(),
    thresholdRatio: z.number(),
    retainRatio: z.number(),
    retainTokens: z.number().step(1).min(0),
    summarizationProvider: z.string(),
    summarizationModel: z.string(),
    maxTokens: z.number().step(1).min(1),
    compactionRetries: z.number().step(1).min(0),
    maxOverflowRetries: z.number().step(1).min(0)
  })),
  /** Mount automatic between-step pressure + overflow recovery. Default true. */
  auto: z.boolean().default(true),
  // Responses-assisted knobs.
  /** Endpoints eligible for remote Responses compaction v2. */
  endpoints: z.array(endpointSchema).default([]),
  /**
   * Abort the remote attempt after this many ms and fall back (0 = no
   * timeout, the request signal alone governs). Default 120000.
   */
  timeoutMs: z.number().step(1).min(0).default(12e4),
  /**
   * When the remote attempt fails, fall back to the inherited native
   * summarizer. Default true. Set false to fail the compaction instead — the
   * failure then surfaces through the normal compaction error path and the
   * checkpoint does not silently switch engines.
   */
  fallbackToLlm: z.boolean().default(true),
  /**
   * Directory for persisted remote compaction state (per-session replacement
   * history). Defaults to `$DSH_HOME/plugins/dsh-blackhole/state`.
   */
  stateDir: z.string(),
  /**
   * Persist the opaque replacement history returned by the server. Default
   * true. The persisted artifact is the Codex-style bridge for later
   * Responses replay; point `stateDir` somewhere durable on multi-host setups.
   */
  persistRemoteHistory: z.boolean().default(true),
  /**
   * Token budget for the most recent user messages retained verbatim in the
   * replacement history (Codex reserves 20K). Default 20000.
   */
  retainedMessageTokenBudget: z.number().step(1).min(0).default(2e4)
});
function responsesEndpointUrl(baseUrl) {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/responses")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/responses`;
  if (trimmed.endsWith("/codex")) return `${trimmed}/responses`;
  return `${trimmed}/v1/responses`;
}
var CHECKPOINT_FORMATS = ["blackhole", "ledger", "index"];
var HybridCompactionConfigSchema = z.object({
  // Inherited BasicCompactionEngine knobs (same fields, same defaults).
  thresholdRatio: z.number(),
  retainRatio: z.number(),
  retainTokens: z.number().step(1).min(0),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  maxTokens: z.number().step(1).min(1),
  compactionRetries: z.number().step(1).min(0),
  maxOverflowRetries: z.number().step(1).min(0),
  modelPolicies: z.array(z.object({
    provider: z.string().required(),
    model: z.string().required(),
    thresholdRatio: z.number(),
    retainRatio: z.number(),
    retainTokens: z.number().step(1).min(0),
    summarizationProvider: z.string(),
    summarizationModel: z.string(),
    maxTokens: z.number().step(1).min(1),
    compactionRetries: z.number().step(1).min(0),
    maxOverflowRetries: z.number().step(1).min(0)
  })),
  /** Mount automatic between-step pressure + overflow recovery. Default true. */
  auto: z.boolean().default(true),
  // Responses-assisted knobs (same as the legacy engine).
  /** Endpoints eligible for remote Responses compaction v2. */
  endpoints: z.array(endpointSchema).default([]),
  /** Abort the remote attempt after this many ms (0 = no timeout). Default 120000. */
  timeoutMs: z.number().step(1).min(0).default(12e4),
  /** Legacy: when remote fails, fall back to the native LLM summarizer. Default true. */
  fallbackToLlm: z.boolean().default(true),
  /** Directory for persisted remote compaction state. */
  stateDir: z.string(),
  /** Persist the opaque replacement history returned by the server. Default true. */
  persistRemoteHistory: z.boolean().default(true),
  /** Token budget for the newest user messages retained verbatim. Default 20000. */
  retainedMessageTokenBudget: z.number().step(1).min(0).default(2e4),
  // Hybrid routing + local compiler knobs.
  /** Fallback chain after a remote attempt fails. Default `instant`. */
  fallbackMode: z.string(),
  /** Checkpoint body format: `blackhole` (default), `ledger` or `index`. */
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
  /** Checkpoint scale factor on the shadowed token count. Default 0.1. */
  checkpointScale: z.number().min(0.01).max(1),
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
  toolsPerTurn: z.number().step(1).min(0)
});
function resolveEndpoints(endpoints) {
  return (endpoints ?? []).map((endpoint) => {
    const baseUrl = endpoint.baseUrl.trim().replace(/\/+$/, "");
    const host = (() => {
      try {
        return new URL(baseUrl).host;
      } catch {
        return baseUrl.replace(/^[a-z]+:\/\//i, "");
      }
    })();
    return {
      provider: endpoint.provider,
      model: endpoint.model?.trim() || "*",
      baseUrl,
      apiKeyEnv: endpoint.apiKeyEnv?.trim() || "OPENAI_API_KEY",
      apiKey: endpoint.apiKey,
      label: endpoint.label?.trim() || host,
      headers: endpoint.headers ?? {},
      sendIdentityHeaders: endpoint.sendIdentityHeaders !== false
    };
  });
}

// src/remote-state.ts
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

// src/responses-v2.ts
function buildRemoteCompactionSummaryText(params) {
  return `Remote Responses compaction applied for ${params.provider}/${params.model} via ${params.endpoint}. Provider-native replacement history is retained for compatible future requests; use recall for omitted details.`;
}
function remoteCompactionModelKey(provider, model) {
  return `${provider}:openai-responses:${model}`;
}
function buildRemoteCompactionDetails(params) {
  return {
    version: 2,
    provider: "openai-responses-compaction",
    implementation: "responses_compaction_v2",
    modelKey: remoteCompactionModelKey(params.provider, params.model),
    replacementHistory: params.replacementHistory.map((item) => ({ ...item })),
    ...params.usage === void 0 ? {} : { usage: { ...params.usage } }
  };
}
function isTokenUsage(value) {
  if (!isRecord(value)) return false;
  return typeof value.inputTokens === "number" && Number.isFinite(value.inputTokens) && typeof value.outputTokens === "number" && Number.isFinite(value.outputTokens);
}
function parseRemoteCompactionDetails(value) {
  if (!isRecord(value) || value.version !== 2 || value.provider !== "openai-responses-compaction" || value.implementation !== "responses_compaction_v2" || typeof value.modelKey !== "string" || value.modelKey.length === 0 || !Array.isArray(value.replacementHistory) || value.replacementHistory.length === 0) {
    return void 0;
  }
  if (!value.replacementHistory.every(isReplayableResponseItem)) return void 0;
  if (value.usage !== void 0 && !isTokenUsage(value.usage)) return void 0;
  return {
    version: 2,
    provider: "openai-responses-compaction",
    implementation: "responses_compaction_v2",
    modelKey: value.modelKey,
    replacementHistory: value.replacementHistory.map((item) => ({ ...item })),
    ...value.usage === void 0 ? {} : { usage: value.usage }
  };
}
var IMAGE_CONTENT_OMITTED_PLACEHOLDER = "image content omitted because the durable image bytes are not available to the remote compaction request";
function approximateMessageTokens(item) {
  if (item.type !== "message" || !Array.isArray(item.content)) return 0;
  const text = item.content.filter((c) => c.type === "input_text" || c.type === "output_text").map((c) => c.text).join("");
  return Math.max(1, Math.ceil(text.length / 4));
}
function truncateMessageToTokenBudget(item, maxTokens) {
  if (item.type !== "message" || !Array.isArray(item.content)) return { ...item };
  let remainingCharacters = Math.max(0, maxTokens * 4);
  const content = item.content.flatMap((part) => {
    if (part.type === "input_image") return [part];
    if (remainingCharacters === 0) return [];
    const text = (part.text ?? "").slice(0, remainingCharacters);
    remainingCharacters -= text.length;
    return text ? [{ ...part, text }] : [];
  });
  return content.length > 0 ? { ...item, content } : void 0;
}
function buildReplacementHistory(input, compactionItem, retainedMessageTokenBudget) {
  if (compactionItem.type !== "compaction") {
    throw new Error("OpenAI remote compaction v2 did not return a compaction item.");
  }
  const retainedUserMessages = input.filter(
    (item) => item.type === "message" && item.role === "user" && isRealUserMessage(item)
  );
  let remainingTokens = retainedMessageTokenBudget;
  const retainedReversed = [];
  for (const item of [...retainedUserMessages].reverse()) {
    if (remainingTokens <= 0) break;
    const tokenCount = approximateMessageTokens(item);
    if (tokenCount <= remainingTokens) {
      retainedReversed.push(item);
      remainingTokens -= tokenCount;
      continue;
    }
    const truncated = truncateMessageToTokenBudget(item, remainingTokens);
    if (truncated) retainedReversed.push(truncated);
    remainingTokens = 0;
  }
  return [...retainedReversed.reverse(), { ...compactionItem }];
}
function dshMessageToResponseItems(message) {
  const items = [];
  if (message.role === "tool") {
    return [{
      type: "function_call_output",
      call_id: String(message.toolCallId).split("|", 1)[0],
      output: contentBlocksToOutput(message.content)
    }];
  }
  if (message.role === "user" || message.role === "system") {
    const contentItems = [];
    const toolOutputs = [];
    for (const block of message.content) {
      switch (block.type) {
        case "text":
          contentItems.push({ type: "input_text", text: block.text });
          break;
        case "image":
          contentItems.push({ type: "input_text", text: IMAGE_CONTENT_OMITTED_PLACEHOLDER });
          break;
        case "file":
          contentItems.push({ type: "input_text", text: fileBlockLabel(block) });
          break;
        default: {
          const legacy = block;
          if (legacy.type !== "tool-result") break;
          toolOutputs.push({
            type: "function_call_output",
            call_id: String(legacy.toolCallId ?? "").split("|", 1)[0],
            output: contentBlocksToOutput(legacy.content ?? [])
          });
        }
      }
    }
    if (contentItems.length > 0) {
      items.push({ type: "message", role: "user", content: contentItems });
    }
    items.push(...toolOutputs);
    return items;
  }
  if (message.role === "assistant") {
    const textBlocks = [];
    const flushText = () => {
      if (textBlocks.length === 0) return;
      items.push({
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: textBlocks.join("") }]
      });
      textBlocks.length = 0;
    };
    for (const block of message.content) {
      switch (block.type) {
        case "text":
          textBlocks.push(block.text);
          break;
        case "reasoning":
          flushText();
          items.push({
            type: "reasoning",
            summary: [{ type: "summary_text", text: block.text }],
            encrypted_content: null
          });
          break;
        case "tool-call":
          flushText();
          items.push({
            type: "function_call",
            name: block.name,
            call_id: String(block.id).split("|", 1)[0],
            arguments: typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {})
          });
          break;
        default:
          break;
      }
    }
    flushText();
    return items;
  }
  return items;
}
function fileBlockLabel(block) {
  const attachment = block.attachment;
  if (attachment !== void 0 && typeof attachment === "object") {
    for (const key of ["name", "filename", "path", "mediaType"]) {
      const value = attachment[key];
      if (typeof value === "string" && value.length > 0) return `[file: ${value}]`;
    }
  }
  return "[file]";
}
function contentBlocksToOutput(content) {
  return content.map((block) => {
    if (block.type === "text") return block.text;
    if (block.type === "image") return "[image]";
    if (block.type === "file") return fileBlockLabel(block);
    return `[${String(block.type)}]`;
  }).filter(Boolean).join("\n").trim();
}
function isRealUserMessage(item) {
  if (item.type !== "message" || item.role !== "user") return false;
  if (typeof item.content === "string") return item.content.trim().length > 0;
  return Array.isArray(item.content) && item.content.length > 0;
}
function dshMessagesToResponseItems(messages) {
  return messages.flatMap((message) => dshMessageToResponseItems(message));
}
function reconstructRemoteCompactionHistory(params) {
  if (params.details.modelKey !== remoteCompactionModelKey(params.provider, params.model)) return void 0;
  const trailing = [];
  let pending = [];
  for (const message of params.trailingMessages) {
    if (message.source.kind === "compact-checkpoint") continue;
    const legacySource = message.source;
    if (legacySource.kind === "plugin" && legacySource.plugin === "compact") continue;
    const items = dshMessageToResponseItems(message);
    if (items.length === 0) continue;
    if (message.role === "assistant") {
      const source = message.source.kind === "model" ? message.source : void 0;
      if (source?.provider === params.provider && source.model === params.model) {
        trailing.push(...pending, ...items);
      }
      pending = [];
      continue;
    }
    pending.push(...items);
  }
  if (params.includePending === true) trailing.push(...pending);
  return [...params.details.replacementHistory.map((item) => ({ ...item })), ...trailing];
}
function toolSchemasToResponseTools(tools) {
  return tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters
  }));
}
function buildCompactionRequestBody(params) {
  return {
    model: params.model,
    input: [...params.input, { type: "compaction_trigger" }],
    ...params.instructions ? { instructions: params.instructions } : {},
    tools: params.tools,
    parallel_tool_calls: true,
    tool_choice: "auto",
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    ...params.sessionId ? { prompt_cache_key: params.sessionId } : {}
  };
}
function parseSseData(text) {
  return text.replace(/\r\n/g, "\n").split("\n\n").flatMap((block) => {
    const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n").trim();
    if (!data || data === "[DONE]") return [];
    try {
      return [JSON.parse(data)];
    } catch {
      return [];
    }
  });
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isResponseItem(value) {
  return isRecord(value) && typeof value.type === "string";
}
function isReplayableResponseItem(value) {
  if (!isRecord(value)) return false;
  if (value.type === "compaction") return typeof value.encrypted_content === "string";
  if (value.type !== "message" || typeof value.role !== "string" || !Array.isArray(value.content)) return false;
  return value.content.every((content) => {
    if (!isRecord(content) || typeof content.type !== "string") return false;
    if (content.type === "input_image") return typeof content.image_url === "string";
    return (content.type === "input_text" || content.type === "output_text") && typeof content.text === "string";
  });
}
function parseCompactionV2Events(events) {
  let completed = false;
  let usage;
  const compactionItems = [];
  const itemSummaryChunks = [];
  const outputTextDoneChunks = [];
  const outputTextDeltaChunks = [];
  for (const event of events) {
    if (!isRecord(event)) continue;
    if (event.type === "error") {
      const message = typeof event.message === "string" ? event.message : "Unknown Responses API error";
      throw new Error(`OpenAI remote compaction v2 failed: ${message}`);
    }
    if (event.type === "response.failed") {
      const response = isRecord(event.response) ? event.response : void 0;
      const error = response && isRecord(response.error) ? response.error : void 0;
      const message = typeof error?.message === "string" ? error.message : "Response failed";
      throw new Error(`OpenAI remote compaction v2 failed: ${message}`);
    }
    if (event.type === "response.output_item.done" && isResponseItem(event.item)) {
      if (event.item.type === "compaction") {
        compactionItems.push(event.item);
        continue;
      }
      if (event.item.type === "message" && event.item.role === "assistant" && Array.isArray(event.item.content)) {
        for (const content of event.item.content) {
          if (content.type === "output_text") itemSummaryChunks.push(content.text);
        }
      }
      continue;
    }
    if (event.type === "response.output_text.done" && typeof event.text === "string") {
      outputTextDoneChunks.push(event.text);
      continue;
    }
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
      outputTextDeltaChunks.push(event.delta);
      continue;
    }
    if (event.type === "response.completed") {
      completed = true;
      const response = isRecord(event.response) ? event.response : void 0;
      usage = response?.usage;
    }
  }
  if (!completed) {
    throw new Error("OpenAI remote compaction v2 stream ended before response.completed.");
  }
  if (compactionItems.length !== 1) {
    throw new Error(
      `OpenAI remote compaction v2 expected exactly one compaction item, got ${compactionItems.length}.`
    );
  }
  return {
    compactionItem: compactionItems[0],
    // Responses streams may expose the same text through both the completed
    // output item and `response.output_text.done`. Prefer the item payload and
    // use the latter only for providers that omit the item content; otherwise
    // a valid summary becomes `HelloHello`.
    summaryText: (itemSummaryChunks.length > 0 ? itemSummaryChunks : outputTextDoneChunks.length > 0 ? outputTextDoneChunks : outputTextDeltaChunks).join("").trim(),
    usage
  };
}
function mapCompactionUsage(value) {
  if (!isRecord(value)) return void 0;
  const inputTokens = typeof value.input_tokens === "number" && Number.isFinite(value.input_tokens) ? value.input_tokens : 0;
  const outputTokens = typeof value.output_tokens === "number" && Number.isFinite(value.output_tokens) ? value.output_tokens : 0;
  if (inputTokens === 0 && outputTokens === 0) return void 0;
  const details = isRecord(value.input_tokens_details) ? value.input_tokens_details : void 0;
  const cachedTokens = typeof details?.cached_tokens === "number" && Number.isFinite(details.cached_tokens) ? details.cached_tokens : 0;
  const cacheWriteTokens = typeof details?.cache_creation_tokens === "number" && Number.isFinite(details.cache_creation_tokens) ? details.cache_creation_tokens : typeof details?.cache_write_tokens === "number" && Number.isFinite(details.cache_write_tokens) ? details.cache_write_tokens : 0;
  return {
    inputTokens: Math.max(0, inputTokens - cachedTokens - cacheWriteTokens),
    outputTokens,
    ...cachedTokens > 0 ? { cacheReadTokens: cachedTokens } : {},
    ...cacheWriteTokens > 0 ? { cacheWriteTokens } : {}
  };
}
async function callResponsesCompactionV2(params) {
  const { endpoint, apiKey, provider, model, input, instructions, tools, sessionId, signal, timeoutMs, retainedMessageTokenBudget, installationId } = params;
  const baseUrl = endpoint.baseUrl.replace(/\/+$/, "");
  const url = baseUrl.endsWith("/responses") ? baseUrl : `${baseUrl}/responses`;
  const timeoutSignal = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : void 0;
  const requestSignal = signal !== void 0 && timeoutSignal !== void 0 ? AbortSignal.any([signal, timeoutSignal]) : signal ?? timeoutSignal;
  const userHeaders = { ...endpoint.headers };
  const betaKey = Object.keys(userHeaders).find((key) => key.toLowerCase() === "x-codex-beta-features");
  const userBeta = betaKey !== void 0 ? String(userHeaders[betaKey]).split(",").map((f) => f.trim()).filter(Boolean) : [];
  if (betaKey !== void 0) delete userHeaders[betaKey];
  const betaFeatures = [.../* @__PURE__ */ new Set([...userBeta, "remote_compaction_v2"])].join(",");
  const identityHeaders = endpoint.sendIdentityHeaders && installationId ? {
    "x-codex-installation-id": installationId,
    ...sessionId !== void 0 ? { "x-codex-window-id": `${sessionId}:0`, session_id: sessionId } : {}
  } : {};
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      accept: "text/event-stream",
      ...identityHeaders,
      ...userHeaders,
      "x-codex-beta-features": betaFeatures
    },
    body: JSON.stringify(buildCompactionRequestBody({ model, input, instructions, tools, sessionId })),
    signal: requestSignal
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Responses compaction v2 failed (${response.status}): ${text || response.statusText}`);
  }
  const responseText = await response.text();
  const parsed = parseCompactionV2Events(parseSseData(responseText));
  if (parsed.compactionItem === void 0) {
    throw new Error("Responses compaction v2 returned no compaction item.");
  }
  const replacementHistory = buildReplacementHistory(input, parsed.compactionItem, retainedMessageTokenBudget);
  return {
    summaryText: parsed.summaryText,
    replacementHistory,
    usage: mapCompactionUsage(parsed.usage),
    details: buildRemoteCompactionDetails({
      provider: provider ?? endpoint.provider,
      model,
      replacementHistory,
      usage: mapCompactionUsage(parsed.usage)
    })
  };
}

// src/remote-state.ts
var RemoteCompactionStateStore = class {
  constructor(dir) {
    this.dir = dir;
  }
  pathFor(sessionId) {
    return join(this.dir, `${encodeURIComponent(sessionId)}.json`);
  }
  /** Persist one entry atomically (temp file + rename). */
  async save(entry) {
    await mkdir(this.dir, { recursive: true });
    const target = this.pathFor(entry.sessionId);
    const tmp = `${target}.tmp`;
    await writeFile(tmp, JSON.stringify(entry, null, 2), "utf8");
    await rename(tmp, target);
  }
  async load(sessionId) {
    try {
      const raw = await readFile(this.pathFor(sessionId), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.sessionId !== sessionId || !Array.isArray(parsed.replacementHistory)) {
        return void 0;
      }
      if (parsed.details !== void 0) {
        const details = parseRemoteCompactionDetails(parsed.details);
        if (details === void 0) return void 0;
        if (details.replacementHistory.length !== parsed.replacementHistory.length) return void 0;
        return { ...parsed, details };
      }
      return parsed;
    } catch {
      return void 0;
    }
  }
  /**
   * Load only a current-target v2 artifact.  Legacy entries remain readable
   * through `load()` for migration/diagnostics, but they are deliberately not
   * replayable because they lack the ownership contract and could contain a
   * provider-private history for a different route.
   */
  async loadForTarget(params) {
    const entry = await this.load(params.sessionId);
    if (entry?.details === void 0) return void 0;
    if (entry.provider !== params.provider || entry.model !== params.model) return void 0;
    if (params.endpoint !== void 0 && entry.endpoint !== params.endpoint) return void 0;
    return entry;
  }
  /**
   * Resolve the provider-native Responses history for one next request.
   * Returns `undefined` on missing/legacy/foreign state (fail closed).
   */
  async replayHistory(params) {
    const entry = await this.loadForTarget(params);
    if (entry?.details === void 0) return void 0;
    return reconstructRemoteCompactionHistory({
      details: entry.details,
      provider: params.provider,
      model: params.model,
      trailingMessages: params.trailingMessages
    });
  }
  /**
   * Build the complete input for one ordinary Responses request.
   *
   * The adapter owns the final HTTP envelope; this method owns only the
   * provider-native input list. A missing state is not an error — it means the
   * request starts from the supplied DSH messages. The fallback conversion is
   * deliberately local and deterministic, so a foreign provider/model or an
   * endpoint mismatch can never leak opaque state into another route.
   */
  async prepareInput(params) {
    const entry = await this.loadForTarget(params);
    if (entry?.details === void 0) return dshMessagesToResponseItems(params.trailingMessages);
    return reconstructRemoteCompactionHistory({
      details: entry.details,
      provider: params.provider,
      model: params.model,
      trailingMessages: params.trailingMessages,
      includePending: true
    }) ?? dshMessagesToResponseItems(params.trailingMessages);
  }
  async remove(sessionId) {
    try {
      const file = this.pathFor(sessionId);
      const trash = `${file}.removed`;
      await unlink(trash).catch(() => {
      });
      await rename(file, trash);
    } catch {
    }
  }
};

// src/engine-shared.ts
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join as join2 } from "node:path";
import { BlockAssembler, LlmError, contentHasImage, createUserMessage } from "@deepseek-ai/dsh-llm";
function conversationTarget(agent) {
  const config = agent.session.requestHeader()?.config;
  if (config !== void 0 && config.provider.length > 0 && config.model.length > 0) {
    return { provider: config.provider, model: config.model };
  }
  if (agent.options.provider !== void 0 && agent.options.provider.length > 0 && agent.options.model !== void 0 && agent.options.model.length > 0) {
    return { provider: agent.options.provider, model: agent.options.model };
  }
  return void 0;
}
function globMatch(pattern, value) {
  if (pattern === "*" || pattern === value) return true;
  const regex = new RegExp(
    `^${pattern.split("*").map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join(".*")}$`.replace(/\?/g, ".")
  );
  return regex.test(value);
}
function defaultStateDir() {
  const home = process.env.DSH_HOME?.trim() || join2(homedir(), ".dsh");
  return join2(home, "plugins", "dsh-blackhole", "state");
}
function resolveInstallationId(stateDir) {
  const file = join2(stateDir, "..", "installation_id");
  try {
    if (existsSync(file)) {
      const existing = readFileSync(file, "utf8").trim();
      if (/^[0-9a-fA-F-]{36}$/.test(existing)) return existing.toLowerCase();
    }
    const installationId = randomUUID();
    try {
      writeFileSync(file, installationId);
    } catch {
    }
    return installationId;
  } catch {
    return void 0;
  }
}
var COMPACTION_INSTRUCTION = [
  "Compress the conversation above into a durable checkpoint for a later request.",
  "Keep every fact, path, command, decision, and unresolved issue that the next",
  "request may need. Preserve exact identifiers (paths, package names, keys,",
  "error codes) verbatim \u2014 never paraphrase or guess them. Use concise prose",
  "with short bullet lists. Do not invent anything that is not in the",
  'conversation. End with a "Pending" section listing unfinished work.'
].join(" ");
function finishError(finish) {
  switch (finish.kind) {
    case "error":
    case "aborted": {
      const error = new Error(finish.failure?.message ?? "stream failed");
      if (finish.failure?.code !== void 0) error.code = finish.failure.code;
      return error;
    }
    case "max-tokens": {
      const error = new Error("summarization truncated at the token cap (incomplete checkpoint)");
      error.code = "MAX_TOKENS";
      return error;
    }
    default:
      return void 0;
  }
}
function summaryText(blocks) {
  if (contentHasImage(blocks)) {
    throw new LlmError("compaction summary cannot contain image output", "UNSUPPORTED_CONTENT");
  }
  return blocks.filter((block) => block.type === "text");
}
async function summarizeWithLlm(ctx, config, input, agent, signal) {
  const latest = agent.session.requestHeader()?.config;
  const configured = config.summarizationProvider !== void 0 && config.summarizationProvider.length > 0 ? { provider: config.summarizationProvider, model: config.summarizationModel ?? "" } : void 0;
  const agentTarget = agent.options.provider !== void 0 && agent.options.provider.length > 0 && agent.options.model !== void 0 && agent.options.model.length > 0 ? { provider: agent.options.provider, model: agent.options.model } : void 0;
  const target = configured ?? latest ?? agentTarget;
  if (target === void 0 || target.model.length === 0) {
    throw new Error(
      "no provider/model available for LLM summarization: set the summarization fields, route one request, or set both AgentOptions fields"
    );
  }
  const assembler = new BlockAssembler();
  const messages = [...input.messages, createUserMessage({
    content: [{ type: "text", text: COMPACTION_INSTRUCTION }],
    // Source kinds are merge-extensible — each producer registers its own via
    // module augmentation. This label is request-only (never appended to the
    // durable log), so keep the official backend's free-form `plugin` shape,
    // narrowed through unknown for the stricter rc.2 type union.
    source: { kind: "plugin", plugin: "dsh-blackhole" }
  })];
  const options = {
    provider: target.provider,
    model: target.model,
    messages,
    ...input.system === void 0 ? {} : { system: input.system },
    ...input.tools === void 0 ? {} : { tools: [...input.tools] },
    maxTokens: config.maxTokens ?? 8192,
    sessionId: agent.session.id,
    purpose: "compaction",
    ...signal === void 0 ? {} : { signal }
  };
  for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk);
  const error = finishError(assembler.finish);
  if (error !== void 0) throw error;
  const rawOutput = assembler.blocks();
  const summary = summaryText(rawOutput);
  if (!summary.some((block) => block.type === "text" && block.text.trim().length > 0)) {
    throw new Error("summarization produced no text summary content");
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    maxTokens: options.maxTokens,
    ...assembler.usage === void 0 ? {} : { usage: assembler.usage }
  };
}

// src/budget.ts
var BudgetSelectionError = class extends Error {
  constructor(kind, candidateId, limit) {
    super(`mandatory ${kind} candidate ${candidateId} exceeds the ${limit}-token checkpoint budget`);
    this.kind = kind;
    this.candidateId = candidateId;
    this.name = "BudgetSelectionError";
  }
  code = "CONSTRAINT_BUDGET_EXCEEDED";
};
var latestSeq = (candidate) => candidate.sourceSeqs.reduce((latest, seq) => Math.max(latest, seq), -1);
function selectBudget(candidates, limit, options = {}) {
  const first = selectOnce(candidates, limit, options);
  const selectedIds = new Set(first.selected.map((candidate) => candidate.id));
  const redundant = /* @__PURE__ */ new Set();
  const pinned = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    if (!candidate.mandatory || candidate.coveredBy === void 0) continue;
    const coverer = candidate.coveredBy.find((id) => id !== candidate.id && selectedIds.has(id));
    if (coverer === void 0) continue;
    redundant.add(candidate.id);
    pinned.add(coverer);
  }
  if (redundant.size === 0) return first;
  const second = candidates.filter((candidate) => !redundant.has(candidate.id)).map((candidate) => pinned.has(candidate.id) && !candidate.mandatory ? { ...candidate, mandatory: true } : candidate);
  return selectOnce(second, limit, options);
}
function selectOnce(candidates, limit, options) {
  const boundedLimit = Math.max(0, Math.floor(limit));
  const byId = /* @__PURE__ */ new Map();
  for (const candidate of candidates) {
    if (byId.has(candidate.id)) throw new Error(`duplicate budget candidate id: ${candidate.id}`);
    if (!Number.isFinite(candidate.cost) || candidate.cost < 0) throw new Error(`invalid cost for ${candidate.id}`);
    byId.set(candidate.id, candidate);
  }
  const chosen = /* @__PURE__ */ new Map();
  const omittedReasons = /* @__PURE__ */ new Map();
  const optionalRoots = /* @__PURE__ */ new Set();
  let used = 0;
  const usedByPool = /* @__PURE__ */ new Map();
  const fits = (closure) => {
    if (used + closure.reduce((sum, item) => sum + item.cost, 0) > boundedLimit) return false;
    for (const [pool, cap] of Object.entries(options.poolLimits ?? {})) {
      const cost = (usedByPool.get(pool) ?? 0) + closure.reduce((sum, item) => sum + (item.pool === pool ? item.cost : 0), 0);
      if (cost > cap) return false;
    }
    return true;
  };
  const closureFor = (root) => {
    const closure = /* @__PURE__ */ new Map();
    const visiting = /* @__PURE__ */ new Set();
    const visit = (candidate) => {
      if (chosen.has(candidate.id) || closure.has(candidate.id)) return;
      if (visiting.has(candidate.id)) throw new Error(`budget dependency cycle at ${candidate.id}`);
      visiting.add(candidate.id);
      for (const dependencyId of candidate.dependsOn) {
        const dependency = byId.get(dependencyId);
        if (dependency === void 0) throw new Error(`missing budget dependency ${dependencyId} for ${candidate.id}`);
        visit(dependency);
      }
      visiting.delete(candidate.id);
      closure.set(candidate.id, candidate);
    };
    visit(root);
    return [...closure.values()];
  };
  const commit = (closure) => {
    for (const candidate of closure) {
      chosen.set(candidate.id, candidate);
      used += candidate.cost;
      if (candidate.pool !== void 0) usedByPool.set(candidate.pool, (usedByPool.get(candidate.pool) ?? 0) + candidate.cost);
    }
  };
  const mandatory = candidates.filter((candidate) => candidate.mandatory).sort((a, b) => b.priority - a.priority || latestSeq(b) - latestSeq(a) || a.id.localeCompare(b.id));
  for (const candidate of mandatory) {
    const closure = closureFor(candidate);
    if (!fits(closure)) throw new BudgetSelectionError(candidate.kind, candidate.id, boundedLimit);
    commit(closure);
  }
  const optional = candidates.filter((candidate) => !candidate.mandatory).sort((a, b) => {
    const gainA = Math.max(0, a.gain ?? a.priority);
    const gainB = Math.max(0, b.gain ?? b.priority);
    const costA = Math.max(1, a.cost);
    const costB = Math.max(1, b.cost);
    return gainB * costA - gainA * costB || b.priority - a.priority || latestSeq(b) - latestSeq(a) || a.id.localeCompare(b.id);
  });
  for (const candidate of optional) {
    if (chosen.has(candidate.id)) continue;
    const closure = closureFor(candidate);
    if (fits(closure)) {
      commit(closure);
      optionalRoots.add(candidate.id);
    } else omittedReasons.set(candidate.id, "dependency closure exceeds remaining budget");
  }
  let omitted = candidates.filter((candidate) => !chosen.has(candidate.id));
  let omission;
  if ((omitted.length > 0 || options.omissionAlways === true) && options.omissionFor !== void 0) {
    omission = options.omissionFor(omitted);
    while (omission !== void 0 && used + omission.cost > boundedLimit && optionalRoots.size > 0) {
      let droppedRoot;
      for (let index = optional.length - 1; index >= 0; index -= 1) {
        if (optionalRoots.has(optional[index].id)) {
          droppedRoot = optional[index].id;
          break;
        }
      }
      if (droppedRoot === void 0) break;
      optionalRoots.delete(droppedRoot);
      const requiredIds = /* @__PURE__ */ new Set();
      const visitChosen = (id) => {
        if (requiredIds.has(id)) return;
        const item = byId.get(id);
        if (item === void 0) return;
        requiredIds.add(id);
        for (const dependencyId of item.dependsOn) visitChosen(dependencyId);
      };
      for (const item of chosen.values()) if (item.mandatory) visitChosen(item.id);
      for (const root of optionalRoots) visitChosen(root);
      for (const [id, item] of chosen) {
        if (item.mandatory || requiredIds.has(id)) continue;
        chosen.delete(id);
        used -= item.cost;
        if (item.pool !== void 0) usedByPool.set(item.pool, (usedByPool.get(item.pool) ?? 0) - item.cost);
      }
      omitted = candidates.filter((candidate) => !chosen.has(candidate.id));
      omission = options.omissionFor(omitted);
    }
    if (omission !== void 0) {
      if (used + omission.cost > boundedLimit) throw new BudgetSelectionError("pointer", omission.id, boundedLimit);
      chosen.set(omission.id, omission);
      used += omission.cost;
    }
  }
  return {
    limit: boundedLimit,
    selected: [...chosen.values()],
    omitted,
    used,
    omittedReasons,
    ...omission === void 0 ? {} : { omission }
  };
}

// src/instant.ts
var TOKEN_RE = /[a-zA-Z]+|[0-9]+|[^\sa-zA-Z0-9]|\s+/g;
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function completeCodePointAtEnd(text) {
  return isHighSurrogate(text.charCodeAt(text.length - 1)) ? text.slice(0, -1) : text;
}
var ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
var CTRL_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
function tokenize(text) {
  return text.match(TOKEN_RE) ?? [];
}
function countTokens(text) {
  let count = 0;
  for (const token of tokenize(text)) if (token.trim().length > 0) count += 1;
  return count;
}
function estimateEntryTokens(text) {
  return Math.max(countTokens(text), Math.ceil(text.length / 4));
}
function sanitize(text) {
  if (typeof text !== "string") return "";
  let out = text;
  if (out.includes("\r")) out = out.replaceAll("\r", "");
  if (out.includes("\x1B")) out = out.replace(ANSI_RE, "");
  return out.replace(CTRL_RE, "");
}
var NOISE_UNWRAP_RE = /<\/?(?:command-name|command-args)>/g;
var DEFAULT_NOISE_PATTERNS = [
  "<ide_opened_file>.*?</ide_opened_file>",
  "<ide_selection>.*?</ide_selection>",
  "<system-reminder>.*?</system-reminder>",
  "<command-message>.*?</command-message>",
  "<task-notification>.*?</task-notification>"
];
function compileNoisePatterns(sources) {
  return sources.map((source, index) => {
    try {
      return new RegExp(source, "s");
    } catch (error) {
      throw new Error(
        `noisePatterns[${index}] (${JSON.stringify(source)}) is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });
}
function stripNoiseXml(text, patterns) {
  let out = text;
  for (const pattern of patterns) out = out.replace(pattern, "");
  out = out.replace(NOISE_UNWRAP_RE, "");
  return out.trim();
}
function truncateTokens(text, limit, ref) {
  const tokens = tokenize(text);
  let count = 0;
  let cut = tokens.length;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.trim().length === 0) continue;
    count += 1;
    if (count > limit) {
      cut = index;
      break;
    }
  }
  let out = cut >= tokens.length ? text : tokens.slice(0, cut).join("");
  let truncated = cut < tokens.length;
  const maxChars = Math.max(32, limit * 4);
  if (out.length > maxChars) {
    out = completeCodePointAtEnd(out.slice(0, maxChars));
    truncated = true;
  } else if (truncated) {
    out = completeCodePointAtEnd(out);
  }
  if (!truncated) {
    return { text: text.replace(/\s+/g, " ").trim(), truncated: false };
  }
  out = out.replace(/\s+$/u, "").replace(/\s+/g, " ").trim();
  const note = ref === void 0 ? "...(truncated)" : `...(truncated from ${ref})`;
  return { text: out + note, truncated: true };
}
var TEXT_TAIL_SHARE = 3;
function truncateTextTokens(text, limit, ref) {
  const maxChars = Math.max(32, limit * 4);
  const tokens = tokenize(text);
  let count = 0;
  let cut = tokens.length;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.trim().length === 0) continue;
    count += 1;
    if (count > limit) {
      cut = index;
      break;
    }
  }
  if (cut >= tokens.length && text.length <= maxChars) {
    return { text: text.replace(/\s+/g, " ").trim(), truncated: false };
  }
  const tailBudget = Math.max(1, Math.floor(limit / TEXT_TAIL_SHARE));
  const headBudget = Math.max(1, limit - tailBudget);
  let headCut = tokens.length;
  let headCount = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.trim().length === 0) continue;
    headCount += 1;
    if (headCount > headBudget) {
      headCut = index;
      break;
    }
  }
  let tailStart = tokens.length;
  let tailCount = 0;
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.trim().length === 0) continue;
    tailCount += 1;
    if (tailCount >= tailBudget) {
      tailStart = index;
      break;
    }
  }
  if (tailStart <= headCut) {
    return truncateTokens(text, limit, ref);
  }
  const flatten = (value) => value.replace(/\s+/g, " ").trim();
  let headText = completeCodePointAtEnd(tokens.slice(0, headCut).join("").slice(0, headBudget * 4));
  let tailText = tokens.slice(tailStart).join("");
  if (tailText.length > tailBudget * 4) {
    let sliceFrom = tailText.length - tailBudget * 4;
    const code = tailText.charCodeAt(sliceFrom);
    if (code >= 56320 && code <= 57343) sliceFrom += 1;
    tailText = tailText.slice(sliceFrom);
  }
  headText = flatten(headText);
  tailText = flatten(tailText);
  const marker = ref === void 0 ? "...(elided)..." : `...(elided from ${ref})...`;
  return { text: `${headText}${marker}${tailText}`, truncated: true };
}
var DEFAULT_TOOL_KEY_FIELDS = Object.freeze({
  read: "file_path",
  edit: "file_path",
  write: "file_path",
  glob: "pattern",
  grep: "pattern",
  bash: "command",
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  Glob: "pattern",
  Grep: "pattern",
  web_search: "query",
  skill: "name",
  ralph: "objective",
  subagent: "description",
  subagent_fork: "description",
  create_goal: "objective",
  update_goal: "objective",
  workflow: "name",
  interrupt_agent: "agent_id",
  job_kill: "job_id",
  job_output: "job_id",
  send_message: "message"
});
var DEFAULT_ARG_TOOLS = [
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "bash",
  "shell",
  "web_search",
  "skill",
  "subagent",
  "subagent_fork",
  "ralph",
  "workflow",
  "Read",
  "Write",
  "Edit",
  "Glob",
  "Grep"
];
var PATH_KEYS = ["path", "file_path", "filePath", "file"];
function parseToolArguments(arguments_) {
  if (typeof arguments_ !== "string") return null;
  try {
    return JSON.parse(arguments_);
  } catch {
    return null;
  }
}
function pickToolKeyArg(name, parsed, keyFields) {
  const stated = (value) => typeof value === "string" && value.trim().length > 0;
  const key = keyFields[name];
  if (key !== void 0 && parsed !== null && stated(parsed[key])) {
    return parsed[key];
  }
  if (parsed !== null) {
    for (const pathKey of PATH_KEYS) {
      if (stated(parsed[pathKey])) return parsed[pathKey];
    }
    for (const value of Object.values(parsed)) {
      if (stated(value)) return value;
    }
  }
  return void 0;
}
function clipArg(arg) {
  const clean2 = arg.replace(/[\r\n\t]+/g, " ").trim();
  if (clean2.length <= 100) return clean2;
  return `${clean2.slice(0, 60)}...${clean2.slice(-30)}`;
}
var SELF_TALK_PREFIX_RE = /^\s*(?:hmm|wait|actually|oh|okay|ok|well|so)[,.!\s-]+/i;
function stripSelfTalkPrefix(text, max = 2) {
  let out = text;
  for (let i = 0; i < max; i++) {
    const stripped = out.replace(SELF_TALK_PREFIX_RE, "");
    if (stripped === out) break;
    out = stripped;
  }
  return out;
}
var SKILL_BLOCK_RE = /<skill\s+name="([^"]+)"[^>]*>[\s\S]*?(?:<\/skill>|$)/g;
function collapseSkillText(text) {
  return text.replace(SKILL_BLOCK_RE, (_, name) => `[skill: ${name}]`);
}
var PIPE_TAIL_RE = /\s*\|\s*(?:head|tail|sort|wc|column|tr|cut|uniq)(?:\s[^|]*)?$/;
function compressBash(raw, cap = 120) {
  let cmd = raw.split("\n").map((line) => line.trim()).filter(Boolean).join("; ");
  cmd = cmd.replace(/^cd\s+\S+\s*&&\s*/, "");
  for (let i = 0; i < 10; i++) {
    const stripped = cmd.replace(PIPE_TAIL_RE, "");
    if (stripped === cmd) break;
    cmd = stripped;
  }
  if (cmd.length > cap) {
    const cut = cmd.lastIndexOf(" ", cap - 2);
    const end = cut > cap * 0.6 ? cut : cap - 3;
    return cmd.slice(0, end).trimEnd() + "...";
  }
  return cmd;
}
function firstLineOf(text, max) {
  const line = (text.split("\n")[0] ?? "").trim();
  if (line.length <= max) return line;
  const cut = line.lastIndexOf(" ", max);
  return line.slice(0, cut > max * 0.6 ? cut : max);
}
function imageLabel(block) {
  const mime = block.mediaType ?? block.attachment?.mediaType;
  return mime === void 0 || mime.length === 0 ? "[image]" : `[image: ${mime}]`;
}
function fileLabel(block) {
  const attachment = block.attachment;
  if (attachment !== void 0 && typeof attachment === "object") {
    for (const key of ["name", "filename", "path", "mediaType"]) {
      const value = attachment[key];
      if (typeof value === "string" && value.length > 0) return `[file: ${value}]`;
    }
  }
  return "[file]";
}
function projectToolResultText(blocks) {
  const parts = [];
  const visit = (block) => {
    if (block.type === "text") {
      const text = sanitize(block.text ?? "");
      if (text.length > 0) parts.push(text);
    } else if (block.type === "image") parts.push("[image]");
    else if (block.type === "document") parts.push("[document]");
    else if (Array.isArray(block.content) && block.content.length > 0) {
      for (const nested of block.content) visit(nested);
    } else if (block.type === "tool-result") {
      parts.push("[tool-result]");
    } else {
      parts.push(`[${String(block.type)}]`);
    }
  };
  for (const block of blocks) visit(block);
  return parts.join("\n");
}
function isCheckpointSource(source) {
  if (source === void 0) return false;
  if (source.kind === "compact-checkpoint") return true;
  return source.kind === "plugin" && source.plugin === "compact";
}
function seqRef(seq) {
  return `seq ${seq}`;
}
var DEFAULT_INSTANT_OPTIONS = {
  textTokens: 512,
  userTextTokens: 1024,
  toolCallTokens: 128,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  toolKeyFields: DEFAULT_TOOL_KEY_FIELDS,
  // Empty = extract the key argument for EVERY tool (pi-blackhole behavior:
  // field map → path-key fallback → first string arg → name-only), not just
  // a whitelist.  A non-empty list opts back into whitelist-only extraction.
  toolArgTools: [],
  hideTools: /* @__PURE__ */ new Set(),
  toolErrorChars: 150,
  bashCap: 120,
  collapseSkills: true,
  stripSelfTalk: true,
  mergeToolLines: true,
  toolsPerTurn: 8
};
function estimateMessagesTokensImpl(messages) {
  let total = 0;
  for (const message of messages) {
    for (const block of message.content ?? []) {
      const serialized = JSON.stringify(block);
      if (serialized !== void 0 && serialized.length > 0) {
        total += Math.ceil(serialized.length / 4);
      }
    }
    total += 2;
  }
  return total;
}
function mergeRepeatedToolRows(entries, stats, errorResultSeqs) {
  const TOOL_ROW_RE = /^(\[user\]\n|\[assistant\]\n|\[system\]\n)?(\* .*?) \((seq [^)]*)\)$/;
  const HEADER_RE = /^(\[user\]\n|\[assistant\]\n|\[system\]\n)/;
  const groups = /* @__PURE__ */ new Map();
  entries.forEach((entry, index) => {
    if (entry.kind !== "tool") return;
    const m = entry.text.match(TOOL_ROW_RE);
    if (m === null) return;
    const members = groups.get(m[2]);
    if (members === void 0) groups.set(m[2], [index]);
    else members.push(index);
  });
  const dropped = /* @__PURE__ */ new Set();
  const replacements = /* @__PURE__ */ new Map();
  for (const [base, indexes] of groups) {
    if (indexes.length < 2) continue;
    const members = indexes.map((index) => ({ index, entry: entries[index] }));
    const last = members[members.length - 1];
    const refs = members.map(({ entry }) => {
      const ref = entry.text.match(TOOL_ROW_RE)?.[3] ?? "";
      const resultSeq = Number(ref.match(/-> result (\d+)/)?.[1] ?? Number.NaN);
      if (entry === last.entry || Number.isInteger(resultSeq) && errorResultSeqs.has(resultSeq)) return ref;
      return ref.split(" -> ")[0];
    });
    replacements.set(last.index, {
      seq: last.entry.seq,
      text: `${base} (${refs.join(", ")}) x${members.length}`,
      kind: "tool"
    });
    for (const { index } of members) {
      if (index !== last.index) dropped.add(index);
    }
  }
  if (dropped.size === 0) return false;
  const out = [];
  let pendingHeader = "";
  entries.forEach((entry, index) => {
    if (dropped.has(index)) {
      const m = entry.text.match(HEADER_RE);
      if (m !== null) pendingHeader = m[1];
      return;
    }
    let final = replacements.get(index) ?? entry;
    if (pendingHeader !== "") {
      if (final.text.match(HEADER_RE) === null) final = { ...final, text: pendingHeader + final.text };
      pendingHeader = "";
    }
    out.push(final);
  });
  entries.length = 0;
  entries.push(...out);
  stats.elidedToolRows += dropped.size;
  stats.elidedRows += dropped.size;
  return true;
}
function compileInstantRegion(nodes, options, maxTokens) {
  const stats = {
    nodes: nodes.length,
    entries: 0,
    toolCalls: 0,
    toolResults: 0,
    toolErrors: 0,
    images: 0,
    documents: 0,
    reasoningElided: 0,
    noiseElided: 0,
    checkpoints: 0,
    tokens: 0,
    elidedToolRows: 0,
    elidedRows: 0
  };
  const entries = [];
  const estimated = /* @__PURE__ */ new Map();
  const pushEntry = (seq, text, kind) => {
    const entry = { seq, text, kind };
    const tokens = estimateEntryTokens(text);
    estimated.set(entry, tokens);
    entries.push(entry);
    stats.entries += 1;
    stats.tokens += tokens;
  };
  const resultSeqByCallId = /* @__PURE__ */ new Map();
  const callNameByCallId = /* @__PURE__ */ new Map();
  const errorResultSeqs = /* @__PURE__ */ new Set();
  const resultSeqs = /* @__PURE__ */ new Set();
  const callSeqByCallId = /* @__PURE__ */ new Map();
  const callSeqByResultSeq = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    const message = node.message;
    if (message === null || message === void 0 || message.content === void 0) continue;
    if (message.role === "tool") {
      const toolMessage = message;
      const toolCallId = typeof toolMessage.toolCallId === "string" ? toolMessage.toolCallId : void 0;
      if (toolCallId !== void 0) resultSeqByCallId.set(toolCallId, node.seq);
      resultSeqs.add(node.seq);
      if (toolMessage.isError === true) errorResultSeqs.add(node.seq);
      continue;
    }
    for (const block of message.content) {
      if (block.type === "tool-call" && typeof block.id === "string") {
        callSeqByCallId.set(block.id, node.seq);
        if (typeof block.name === "string" && block.name.length > 0) {
          callNameByCallId.set(block.id, block.name);
        }
      } else if (block.type === "tool-result" && typeof block.toolCallId === "string") {
        resultSeqByCallId.set(block.toolCallId, node.seq);
        resultSeqs.add(node.seq);
        if (block.isError === true) errorResultSeqs.add(node.seq);
      }
    }
  }
  for (const node of nodes) {
    const message = node.message;
    if (message.role === "tool") {
      const toolMessage = message;
      if (typeof toolMessage.toolCallId === "string") {
        const callSeq = callSeqByCallId.get(toolMessage.toolCallId);
        if (callSeq !== void 0) callSeqByResultSeq.set(node.seq, callSeq);
      }
    }
    for (const block of message.content ?? []) {
      if (block.type !== "tool-result" || typeof block.toolCallId !== "string") continue;
      const callSeq = callSeqByCallId.get(block.toolCallId);
      if (callSeq !== void 0) callSeqByResultSeq.set(node.seq, callSeq);
    }
  }
  const effective = {
    textTokens: Math.max(1, options.textTokens),
    userTextTokens: Math.max(1, options.userTextTokens),
    toolCallTokens: Math.max(1, options.toolCallTokens)
  };
  const hiddenTools = options.hideTools;
  const argTools = new Set(options.toolArgTools);
  let lastRole;
  let open = false;
  const roleHeader = (role) => {
    if (!open || lastRole !== role) {
      open = true;
      lastRole = role;
      return `[${role}]
`;
    }
    return "";
  };
  for (const node of nodes) {
    const message = node.message;
    if (message === null || message === void 0 || message.content === void 0) continue;
    if (message.role === "assistant") {
      let header = "";
      for (const block of message.content) {
        if (block.type === "text") {
          const text = sanitize(block.text ?? "");
          if (text.trim().length === 0) continue;
          header = roleHeader("assistant");
          const cleaned = options.stripSelfTalk === false ? text : stripSelfTalkPrefix(text);
          const kept = truncateTextTokens(cleaned, effective.textTokens, seqRef(node.seq));
          pushEntry(node.seq, header + kept.text, "text");
          continue;
        }
        if (block.type === "reasoning") {
          if (options.includeReasoning !== true) {
            stats.reasoningElided += 1;
            continue;
          }
          const text = sanitize(block.text ?? "");
          if (text.trim().length === 0) continue;
          header = roleHeader("assistant");
          const kept = truncateTextTokens(text, effective.textTokens, seqRef(node.seq));
          pushEntry(node.seq, header + kept.text, "reasoning");
          continue;
        }
        if (block.type === "tool-call") {
          const name = block.name ?? "unknown";
          stats.toolCalls += 1;
          if (hiddenTools.has(name)) continue;
          const resultSeq = resultSeqByCallId.get(block.id ?? "");
          const ref = resultSeq === void 0 ? seqRef(node.seq) : `${seqRef(node.seq)} -> result ${resultSeq}`;
          const bashCap = options.bashCap ?? 120;
          if ((name === "bash" || name === "Bash") && bashCap > 0) {
            const parsed = parseToolArguments(block.arguments);
            const raw = parsed !== null && typeof parsed.command === "string" ? parsed.command : parsed !== null && typeof parsed.description === "string" ? parsed.description : "";
            const cmd = compressBash(raw, bashCap);
            if (cmd.length === 0) continue;
            header = roleHeader("assistant");
            pushEntry(node.seq, header + `* bash "${cmd}" (${ref})`, "tool");
            continue;
          }
          header = roleHeader("assistant");
          let oneLine;
          if (argTools.size > 0 && !argTools.has(name)) {
            oneLine = `* ${name}`;
          } else {
            const parsed = parseToolArguments(block.arguments);
            const arg = pickToolKeyArg(name, parsed, options.toolKeyFields);
            oneLine = arg === void 0 || arg.length === 0 ? `* ${name}` : `* ${name} "${clipArg(arg)}"`;
          }
          const kept = truncateTokens(oneLine, effective.toolCallTokens, seqRef(node.seq));
          pushEntry(node.seq, header + `${kept.text} (${ref})`, "tool");
          continue;
        }
        if (block.type === "image") {
          stats.images += 1;
          header = roleHeader("assistant");
          pushEntry(node.seq, header + `${imageLabel(block)} (${seqRef(node.seq)})`, "media");
          continue;
        }
        if (block.type === "document") {
          stats.documents += 1;
          header = roleHeader("assistant");
          pushEntry(node.seq, header + `[document] (${seqRef(node.seq)})`, "media");
          continue;
        }
        if (block.type === "file") {
          stats.documents += 1;
          header = roleHeader("assistant");
          pushEntry(node.seq, header + `${fileLabel(block)} (${seqRef(node.seq)})`, "media");
          continue;
        }
        header = roleHeader("assistant");
        pushEntry(node.seq, header + `[${String(block.type)}] (${seqRef(node.seq)})`, "media");
      }
      continue;
    }
    if (message.role === "user") {
      const firstBlock = message.content[0];
      if (firstBlock !== void 0 && firstBlock.type === "tool-result") {
        if (typeof firstBlock.toolCallId === "string") {
          resultSeqByCallId.set(firstBlock.toolCallId, node.seq);
        }
        stats.toolResults += 1;
        const errorChars = options.toolErrorChars ?? 150;
        if (errorChars > 0 && firstBlock.isError === true) {
          const body = firstLineOf(projectToolResultText(message.content), errorChars);
          if (body.length > 0 && body !== "(no output)") {
            const toolName = typeof firstBlock.toolCallId === "string" ? callNameByCallId.get(firstBlock.toolCallId) ?? "tool" : "tool";
            stats.toolErrors += 1;
            pushEntry(
              node.seq,
              `[tool_error] ${toolName} (${seqRef(node.seq)})
${body}`,
              "tool-error"
            );
            open = false;
            lastRole = void 0;
          }
        }
        continue;
      }
      if (isCheckpointSource(message.source)) {
        stats.checkpoints += 1;
        const text = projectToolResultText(message.content);
        if (text.length > 0) {
          const header2 = roleHeader("system");
          pushEntry(node.seq, header2 + text, "checkpoint");
        }
        continue;
      }
      let surviving = 0;
      let header = "";
      for (const block of message.content) {
        if (block.type === "text") {
          let text = sanitize(block.text ?? "");
          if (options.stripNoiseXml !== false) text = stripNoiseXml(text, options.noisePatterns);
          if (options.collapseSkills !== false) text = collapseSkillText(text);
          if (text.length === 0) continue;
          surviving += 1;
          header = roleHeader("user");
          const kept = truncateTokens(text, effective.userTextTokens, seqRef(node.seq));
          pushEntry(node.seq, header + kept.text, "text");
        } else if (block.type === "image") {
          stats.images += 1;
          surviving += 1;
          header = roleHeader("user");
          pushEntry(node.seq, header + `${imageLabel(block)} (${seqRef(node.seq)})`, "media");
        } else if (block.type === "document") {
          stats.documents += 1;
          surviving += 1;
          header = roleHeader("user");
          pushEntry(node.seq, header + `[document] (${seqRef(node.seq)})`, "media");
        } else if (block.type === "file") {
          stats.documents += 1;
          surviving += 1;
          header = roleHeader("user");
          pushEntry(node.seq, header + `${fileLabel(block)} (${seqRef(node.seq)})`, "media");
        } else {
          const text = sanitize(block.text ?? "");
          if (text.length === 0) continue;
          surviving += 1;
          header = roleHeader("user");
          const kept = truncateTokens(text, effective.userTextTokens, seqRef(node.seq));
          pushEntry(node.seq, header + kept.text, "text");
        }
      }
      if (surviving === 0) {
        stats.noiseElided += 1;
        pushEntry(
          node.seq,
          `${roleHeader("user")}* [user message elided: noise-only] (${seqRef(node.seq)})`,
          "note"
        );
      }
    }
    if (message.role === "tool") {
      const toolMessage = message;
      stats.toolResults += 1;
      const errorChars = options.toolErrorChars ?? 150;
      if (errorChars > 0 && toolMessage.isError === true) {
        const body = firstLineOf(projectToolResultText(message.content ?? []), errorChars);
        if (body.length > 0 && body !== "(no output)") {
          const toolName = typeof toolMessage.toolCallId === "string" ? callNameByCallId.get(toolMessage.toolCallId) ?? "tool" : "tool";
          stats.toolErrors += 1;
          pushEntry(
            node.seq,
            `[tool_error] ${toolName} (${seqRef(node.seq)})
${body}`,
            "tool-error"
          );
          open = false;
          lastRole = void 0;
        }
      }
    }
  }
  if (entries.length > 0) {
    const toolsPerTurn = options.toolsPerTurn ?? 8;
    const merge = options.mergeToolLines !== false;
    const merged = merge ? mergeRepeatedToolRows(entries, stats, errorResultSeqs) : false;
    if (merged || toolsPerTurn > 0) {
      const segments = [];
      let curRole = "";
      let items = [];
      for (const entry of entries) {
        const headerMatch = entry.text.match(/^\[(user|assistant|system)\]\n/);
        if (headerMatch !== null) {
          if (items.length > 0) segments.push({ role: curRole, items });
          curRole = headerMatch[1];
          items = [];
        }
        items.push(entry);
      }
      if (items.length > 0) segments.push({ role: curRole, items });
      const processed = [];
      for (const segment of segments) {
        if (segment.role === "assistant" && toolsPerTurn > 0) {
          const next = [];
          let runStart = 0;
          while (runStart < segment.items.length) {
            const turnSeq = segment.items[runStart].seq;
            let runEnd = runStart;
            while (runEnd < segment.items.length && segment.items[runEnd].seq === turnSeq) runEnd += 1;
            const turn = segment.items.slice(runStart, runEnd);
            const toolIdxs = [];
            turn.forEach((entry, itemIndex) => {
              if (entry.kind === "tool" && /(^|\n)\* /.test(entry.text)) toolIdxs.push(itemIndex);
            });
            if (toolIdxs.length > toolsPerTurn) {
              const dropCount = toolIdxs.length - toolsPerTurn;
              const dropSet = new Set(toolIdxs.slice(0, dropCount));
              const firstKept = toolIdxs[dropCount];
              const firstDropped = toolIdxs[0];
              const droppedHeader = turn[firstDropped]?.text.match(/^(\[user\]\n|\[assistant\]\n|\[system\]\n)/)?.[1] ?? "";
              let inserted = false;
              for (let itemIndex = 0; itemIndex < turn.length; itemIndex++) {
                if (dropSet.has(itemIndex)) continue;
                if (!inserted && itemIndex === firstKept) {
                  next.push({
                    seq: turnSeq,
                    text: `${droppedHeader}* (${dropCount} earlier tool-call entries omitted: seq ${turnSeq})`,
                    kind: "note"
                  });
                  inserted = true;
                }
                next.push(turn[itemIndex]);
              }
              stats.elidedToolRows += dropCount;
              stats.elidedRows += dropCount;
            } else {
              next.push(...turn);
            }
            runStart = runEnd;
          }
          segment.items = next;
        }
        processed.push(...segment.items);
      }
      entries.length = 0;
      entries.push(...processed);
      estimated.clear();
      let total = 0;
      for (const entry of entries) {
        const tokens = estimateEntryTokens(entry.text);
        estimated.set(entry, tokens);
        total += tokens;
      }
      stats.entries = entries.length;
      stats.tokens = total;
    }
  }
  for (const resultSeq of [...resultSeqs].sort((a, b) => a - b)) {
    const callSeq = callSeqByResultSeq.get(resultSeq);
    const from = callSeq === void 0 ? "" : ` from seq ${callSeq}`;
    pushEntry(resultSeq, `* result ${resultSeq} (seq ${resultSeq}${from ? `;${from}` : ""})`, "pointer");
  }
  if (stats.tokens <= maxTokens) return { entries, stats, capped: false };
  const originalEntries = [...entries];
  const carriersByResult = /* @__PURE__ */ new Map();
  originalEntries.forEach((entry, index) => {
    if (entry.kind === "pointer") return;
    for (const match of entry.text.matchAll(/-> result (\d+)/g)) {
      const resultSeq = Number(match[1]);
      const ids = carriersByResult.get(resultSeq) ?? [];
      ids.push(`instant:${index}:${entry.seq}:${entry.kind}`);
      carriersByResult.set(resultSeq, ids);
    }
  });
  const candidates = originalEntries.map((entry, index) => ({
    id: `instant:${index}:${entry.seq}:${entry.kind}`,
    kind: entry.kind === "pointer" ? "pointer" : "history",
    text: entry.text,
    cost: estimateEntryTokens(entry.text),
    priority: entry.seq * 10 + (entry.kind === "text" ? 2 : entry.kind === "tool-error" ? 4 : 0),
    gain: Math.max(1, entry.seq + (entry.kind === "tool-error" ? 100 : entry.kind === "text" ? 50 : 0)),
    mandatory: entry.kind === "pointer",
    dependsOn: [],
    sourceSeqs: entry.seq >= 0 ? [entry.seq] : [],
    coverage: [entry.kind],
    ...entry.kind === "pointer" ? { coveredBy: carriersByResult.get(entry.seq) ?? [] } : {}
  }));
  const plan = selectBudget(candidates, maxTokens, {
    omissionFor: (omitted) => {
      if (omitted.length === 0) return void 0;
      const seqs = omitted.flatMap((candidate) => candidate.sourceSeqs).sort((a, b) => a - b);
      if (seqs.length === 0) return void 0;
      const uniqueSeqs = [...new Set(seqs)];
      const span = uniqueSeqs[0] === uniqueSeqs.at(-1) ? `seq ${uniqueSeqs[0]}` : `seqs ${uniqueSeqs[0]}-${uniqueSeqs.at(-1)}`;
      const noteText = `[${omitted.length} entries elided: ${span}]`;
      return {
        id: "instant:omitted-span",
        kind: "pointer",
        text: noteText,
        cost: estimateEntryTokens(noteText) + 2,
        priority: 0,
        gain: 0,
        mandatory: false,
        dependsOn: [],
        sourceSeqs: uniqueSeqs,
        coverage: ["omitted"]
      };
    }
  });
  const indexById = new Map(candidates.map((candidate, index) => [candidate.id, index]));
  const retained = plan.selected.flatMap((candidate) => {
    if (candidate.id === "instant:omitted-span") {
      return [{ seq: -1, text: candidate.text, kind: "note" }];
    }
    const index = indexById.get(candidate.id);
    return index === void 0 ? [] : [originalEntries[index]];
  });
  const orderedRetained = retained.sort((left, right) => {
    if (left.kind === "note") return -1;
    if (right.kind === "note") return 1;
    const leftIndex = originalEntries.indexOf(left);
    const rightIndex = originalEntries.indexOf(right);
    return leftIndex - rightIndex;
  });
  entries.length = 0;
  entries.push(...orderedRetained);
  const removed = plan.omitted.flatMap((candidate) => {
    const index = indexById.get(candidate.id);
    return index === void 0 ? [] : [originalEntries[index]];
  });
  for (const entry of removed) {
    if (entry.kind === "tool") stats.elidedToolRows += 1;
  }
  stats.elidedRows += removed.length;
  stats.entries = entries.length;
  stats.tokens = entries.reduce((sum, entry) => sum + estimateEntryTokens(entry.text), 0);
  const capped = removed.length > 0;
  return { entries, stats, capped };
}
function joinInstantEntries(entries) {
  return entries.map((entry) => entry.text).join("\n");
}
function estimateMessagesTokens(messages) {
  return estimateMessagesTokensImpl(messages);
}

// src/requirements.ts
var ruleWordPattern = (han, english, flags = "iu") => new RegExp(`${han.join("|")}|(?<![a-z])(?:${english.join("|")})(?![a-z])`, flags);
var RULE_WORDS_EN = [
  "don[\u2019']t",
  "do not",
  "never",
  "must",
  "only",
  "avoid(?:s|ing)?",
  "always",
  "prefer(?:s|red|ably|ences?)?",
  "please use"
];
var RULE_WORD_RE = ruleWordPattern([
  "\u4E0D\u8981",
  "\u7981\u6B62",
  "\u4E0D\u5F97",
  "\u4E0D\u8BB8",
  "\u4E0D\u80FD",
  "\u4E0D\u7528",
  "\u4E0D\u5FC5",
  "\u5FC5\u987B",
  "\u53EA\u80FD",
  "\u53EA\u5141\u8BB8",
  "\u4EC5\u5141\u8BB8",
  "\u5148\u522B",
  "\u4FDD\u6301",
  "\u7528\u4E2D\u6587",
  "\u4E0D\u6539"
], RULE_WORDS_EN);
var PREFERENCE_WORD_RE = ruleWordPattern(["\u504F\u597D", "\u66F4\u559C\u6B22"], ["prefer(?:s|red|ably|ences?)?", "rather"]);
var REVOCATION_RE = /撤销|改为|现在可以|不再要求|(?<![只仅])允许|取消|解除|可以改|不必再/i;
var SENTENCE_RE = /[^。！？；!？?\n]+[。！？；!?]?/gu;
var REQUIREMENT_PREFIX_RE = /^(?:用户要求(?:是)?|要求|约束|限制)[:：]?\s*/u;
var STRIP_MARKERS_RE = ruleWordPattern([
  "\u4E0D\u8981",
  "\u7981\u6B62",
  "\u4E0D\u5F97",
  "\u4E0D\u8BB8",
  "\u4E0D\u80FD",
  "\u4E0D\u7528",
  "\u4E0D\u5FC5",
  "\u5FC5\u987B",
  "\u53EA\u80FD",
  "\u5148\u522B",
  "\u4FDD\u6301",
  "\u7528\u4E2D\u6587",
  "\u4E0D\u6539",
  "\u64A4\u9500",
  "\u6539\u4E3A",
  "\u73B0\u5728\u53EF\u4EE5",
  "\u4E0D\u518D\u8981\u6C42",
  "\u5141\u8BB8",
  "\u53D6\u6D88",
  "\u89E3\u9664"
], RULE_WORDS_EN, "giu");
var clean = (text) => text.replace(/\s+/gu, " ").trim();
var normalized = (text) => clean(text).replace(/[“”"'‘’「」『』]/gu, "").replace(/[。！？；!?.,，、：:]/gu, "").toLocaleLowerCase();
var idFor = (kind, sourceSeq, text) => `${kind}:${sourceSeq}:${normalized(text)}`;
var containsRuleWord = (text) => RULE_WORD_RE.test(text);
var ENUMERATED_RE = /^\s*\d+[.)]\s*\S/u;
var WHOLE_MESSAGE_CHARS = 120;
function splitRequirementSentences(text) {
  return (text.match(SENTENCE_RE) ?? []).map((sentence) => clean(sentence)).filter(Boolean);
}
var makeRequirement = (kind, text, sourceSeq) => ({
  id: idFor(kind, sourceSeq, text),
  kind,
  text: clean(text),
  sourceSeq,
  status: "active",
  evidence: sourceSeq >= 0 ? [sourceSeq] : []
});
function parseRequirementText(text, sourceSeq = -1) {
  const sentences = splitRequirementSentences(text);
  const whole = clean(text);
  const result = [];
  const enumerated = [];
  let dropped = 0;
  sentences.forEach((sentence, index) => {
    const value = sentence.replace(REQUIREMENT_PREFIX_RE, "").trim();
    if (!value) return;
    if (!/[\p{L}\p{N}]/u.test(value)) return;
    if (REVOCATION_RE.test(value)) {
      result.push(makeRequirement("revocation", value, sourceSeq));
    } else if (containsRuleWord(value)) {
      const preference = PREFERENCE_WORD_RE.test(value);
      result.push(makeRequirement(preference ? "preference" : "constraint", value, sourceSeq));
    } else if (index === 0) {
      result.push(makeRequirement("goal", value, sourceSeq));
    } else if (ENUMERATED_RE.test(sentence)) {
      enumerated.push(makeRequirement("constraint", value, sourceSeq));
    } else {
      dropped += 1;
    }
  });
  if (dropped > 0 && whole.length > 0 && whole.length <= WHOLE_MESSAGE_CHARS && !REVOCATION_RE.test(whole)) {
    const kind = PREFERENCE_WORD_RE.test(whole) ? "preference" : containsRuleWord(whole) ? "constraint" : "goal";
    return [makeRequirement(kind, whole, sourceSeq)];
  }
  result.push(...enumerated);
  return result;
}
function collectRequirementStates(nodes) {
  const result = [];
  for (const node of nodes) {
    const message = node.message;
    if (message.role !== "user") continue;
    if (message.source?.kind !== void 0 && message.source.kind !== "user") continue;
    if (message.source?.form === "snapshot") continue;
    const text = (message.content ?? []).filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");
    result.push(...parseRequirementText(text, node.seq ?? -1));
  }
  return result;
}
var targetOfRevocation = (text) => {
  const quoted = /[“"'「『]([^”"'」』]+)[”"'」』]/u.exec(text)?.[1];
  if (quoted) return normalized(quoted);
  return normalized(text.replace(REVOCATION_RE, " ").replace(STRIP_MARKERS_RE, " "));
};
var overlapScore = (left, right) => {
  const a = normalized(left);
  const b = normalized(right);
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const grams = (value) => {
    const chars = [...value];
    const output = /* @__PURE__ */ new Set();
    for (let index = 0; index < chars.length; index += 1) {
      if (/[\p{Script=Han}]/u.test(chars[index])) {
        output.add(chars.slice(index, index + 2).join(""));
      } else if (/[a-z0-9]/iu.test(chars[index])) {
        const word = value.match(/[a-z0-9]+/giu)?.find((candidate) => candidate.includes(chars[index]));
        if (word) output.add(word.toLocaleLowerCase());
      }
    }
    return output;
  };
  const leftTerms = grams(a);
  const rightTerms = grams(b);
  const smaller = leftTerms.size <= rightTerms.size ? leftTerms : rightTerms;
  const larger = smaller === leftTerms ? rightTerms : leftTerms;
  if (smaller.size === 0) return 0;
  let matches = 0;
  for (const term of smaller) if (larger.has(term)) matches += 1;
  return matches / smaller.size;
};
function foldRequirements(input) {
  const state = [];
  for (const requirement of [...input].sort((a, b) => a.sourceSeq - b.sourceSeq)) {
    if (requirement.kind === "revocation") {
      const target = targetOfRevocation(requirement.text);
      let matched = false;
      for (let index = 0; index < state.length; index += 1) {
        const prior = state[index];
        if (prior.status !== "active" || prior.kind !== "constraint") continue;
        if (overlapScore(target, prior.text) < 0.34) continue;
        state[index] = { ...prior, status: "revoked", supersededBy: requirement.sourceSeq };
        matched = true;
      }
      state.push({ ...requirement, status: matched ? "revoked" : "active" });
      continue;
    }
    if (requirement.kind === "constraint") {
      for (let index = 0; index < state.length; index += 1) {
        const prior = state[index];
        if (prior.status === "active" && prior.kind === "constraint" && normalized(prior.text) === normalized(requirement.text)) {
          state[index] = { ...prior, status: "superseded", supersededBy: requirement.sourceSeq };
        }
      }
    }
    state.push(requirement);
  }
  return state;
}

// src/checkpoint-ast.ts
var SUMMARY_SECTION_TITLES = [
  "Session Goal",
  "Files And Changes",
  "Commits",
  "Outstanding Context",
  "User Preferences"
];
var WEIGHT_USER = 3;
var WEIGHT_ERROR = 3;
var WEIGHT_PROSE = 2;
var WEIGHT_ROW = 1;
var MANDATORY_CONSTRAINTS = 24;
var MAX_OMISSION_RANGES = 6;
var LINE_COST = 1;
var EMPTY_SECTIONS = () => ({
  "Session Goal": [],
  "Files And Changes": [],
  Commits: [],
  "Outstanding Context": [],
  "User Preferences": []
});
var seqsIn = (text) => {
  const seqs = /* @__PURE__ */ new Set();
  for (const match of text.matchAll(/\bseq\s+(\d+)\b/g)) seqs.add(Number(match[1]));
  for (const match of text.matchAll(/-> result (\d+)\b/g)) seqs.add(Number(match[1]));
  for (const match of text.matchAll(/\bseqs\s+(\d+)\s*-\s*(\d+)\b/g)) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (end - start <= 1e4) for (let seq = start; seq <= end; seq += 1) seqs.add(seq);
  }
  return [...seqs].filter(Number.isSafeInteger).sort((a, b) => a - b);
};
var makeItem = (section2, text, index, weight) => {
  const clean2 = text.trim();
  const sourceSeqs = seqsIn(clean2);
  const pointer = /^\* result \d+\b/u.test(clean2);
  return {
    id: `${section2}:${clean2}`,
    text: clean2,
    sourceSeqs,
    priority: sourceSeqs.at(-1) ?? index,
    cost: estimateEntryTokens(clean2),
    kind: pointer ? "pointer" : section2 === "history" ? "history" : void 0,
    ...weight === void 0 ? {} : { weight }
  };
};
var isKnownSection = (value) => SUMMARY_SECTION_TITLES.includes(value);
var stripFooter = (text) => text.split(/\n\nThe conversation before this point has been compacted[\s\S]*$/)[0].trim();
var OMISSION_PREFIX = "Omitted source:";
var omissionRanges = (text) => {
  const ranges = [];
  for (const match of text.matchAll(/\bseqs?\s+(\d+)(?:\s*-\s*(\d+))?/g)) {
    const start = Number(match[1]);
    const end = match[2] === void 0 ? start : Number(match[2]);
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end)) ranges.push([Math.min(start, end), Math.max(start, end)]);
  }
  return ranges;
};
var historyWeight = (text, role) => {
  if (text.startsWith("[tool_error]")) return WEIGHT_ERROR;
  if (text.startsWith("* ")) return WEIGHT_ROW;
  return role === "user" ? WEIGHT_USER : WEIGHT_PROSE;
};
function parseSummaryAst(text) {
  const sections = EMPTY_SECTIONS();
  const history = [];
  const omitted = [];
  const clean2 = stripFooter(text);
  if (!clean2) return { version: 1, sections, history };
  let historyIndex = 0;
  let active = "outstanding";
  let role;
  let pendingHeader = "";
  const pushHistory = (value) => {
    history.push(makeItem("history", pendingHeader + value, historyIndex++, historyWeight(value, role)));
    pendingHeader = "";
  };
  for (const rawLine of clean2.split("\n")) {
    const value = rawLine.trim();
    if (!value) continue;
    if (value === "---") {
      active = "history";
      continue;
    }
    if (value.startsWith(OMISSION_PREFIX)) {
      omitted.push(...omissionRanges(value.slice(OMISSION_PREFIX.length)));
      continue;
    }
    const header = /^\[([^\]]+)\]$/.exec(value);
    if (header !== null) {
      if (isKnownSection(header[1])) {
        active = header[1];
        continue;
      }
      if (["user", "assistant", "system"].includes(header[1].toLowerCase())) {
        active = "history";
        role = header[1].toLowerCase();
        pendingHeader = `${value}
`;
        continue;
      }
      if (active === "history") pushHistory(value);
      else if (active === "outstanding") {
        sections["Outstanding Context"].push(makeItem("Outstanding Context", value, sections["Outstanding Context"].length));
      } else sections[active].push(makeItem(active, value, sections[active].length));
      continue;
    }
    if (active === "history") pushHistory(value);
    else if (active === "outstanding") {
      sections["Outstanding Context"].push(makeItem("Outstanding Context", value, sections["Outstanding Context"].length));
    } else sections[active].push(makeItem(active, value, sections[active].length));
  }
  return { version: 1, sections, history, ...omitted.length > 0 ? { omitted } : {} };
}
function summaryHistoryFromEntries(entries, mandatorySeqs = [], userSeqs = []) {
  const mandatory = new Set(mandatorySeqs);
  const users = new Set(userSeqs);
  return entries.map((entry, index) => {
    const sourceSeqs = entry.seq >= 0 ? [entry.seq] : [];
    const weight = entry.kind === "tool-error" ? WEIGHT_ERROR : entry.kind === "text" ? users.has(entry.seq) ? WEIGHT_USER : WEIGHT_PROSE : WEIGHT_ROW;
    return {
      id: `history:${entry.seq}:${entry.kind}:${entry.text}`,
      text: entry.text,
      sourceSeqs,
      priority: entry.seq >= 0 ? entry.seq : index,
      cost: estimateEntryTokens(entry.text),
      kind: entry.kind === "pointer" ? "pointer" : "history",
      mandatory: entry.kind === "pointer" || mandatory.has(entry.seq),
      weight
    };
  });
}
function withSectionItems(ast, section2, texts) {
  return {
    ...ast,
    sections: { ...ast.sections, [section2]: texts.map((text, index) => makeItem(section2, text, index)) }
  };
}
function mergeSummaryAst(previous, fresh) {
  const sections = EMPTY_SECTIONS();
  for (const title of SUMMARY_SECTION_TITLES) {
    const items = /* @__PURE__ */ new Map();
    for (const item of [...previous.sections[title], ...fresh.sections[title]]) {
      items.delete(item.id);
      items.set(item.id, item);
    }
    sections[title] = [...items.values()];
  }
  const history = /* @__PURE__ */ new Map();
  for (const item of [...previous.history, ...fresh.history]) {
    history.delete(item.id);
    history.set(item.id, item);
  }
  const omitted = [...previous.omitted ?? [], ...fresh.omitted ?? []];
  return { version: 1, sections, history: [...history.values()], ...omitted.length > 0 ? { omitted } : {} };
}
function compactOmissionRanges(seqs, carried = []) {
  const all = [
    ...seqs.map((seq) => [seq, seq]),
    ...carried.map(([start, end]) => [start, end])
  ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranges = [];
  for (const [start, end] of all) {
    const last = ranges.at(-1);
    if (last !== void 0 && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  while (ranges.length > MAX_OMISSION_RANGES) {
    let narrowest = 0;
    for (let index = 1; index < ranges.length - 1; index += 1) {
      const gap = ranges[index + 1][0] - ranges[index][1];
      if (gap < ranges[narrowest + 1][0] - ranges[narrowest][1]) narrowest = index;
    }
    ranges.splice(narrowest, 2, [ranges[narrowest][0], ranges[narrowest + 1][1]]);
  }
  return ranges;
}
var formatRanges = (ranges) => ranges.map(([start, end]) => start === end ? `seq ${start}` : `seqs ${start}-${end}`).join(", ");
var CONSTRAINT_WORD_RE = ruleWordPattern(
  ["\u4E0D\u8981", "\u7981\u6B62", "\u4E0D\u5F97", "\u4E0D\u8BB8", "\u5FC5\u987B", "\u53EA\u80FD", "\u5148\u522B", "\u4FDD\u6301", "\u7528\u4E2D\u6587", "\u4E0D\u6539"],
  ["don[\u2019']t", "do not", "never", "must", "only", "avoid(?:s|ing)?", "always"]
);
var constraintText = (text) => CONSTRAINT_WORD_RE.test(text);
function renderSummaryAst(ast, limit, footer) {
  const candidates = [];
  for (const section2 of SUMMARY_SECTION_TITLES) {
    const items = ast.sections[section2];
    if (items.length === 0) continue;
    const headerId = `header:${section2}`;
    candidates.push({
      id: headerId,
      kind: "state",
      text: `[${section2}]`,
      cost: estimateEntryTokens(`[${section2}]`) + 4,
      priority: 0,
      gain: 0,
      mandatory: false,
      dependsOn: [],
      sourceSeqs: [],
      coverage: [section2]
    });
    const constraintIndexes = section2 === "User Preferences" ? items.flatMap((item, index) => constraintText(item.text) ? [index] : []) : [];
    const pinnedConstraints = new Set(constraintIndexes.slice(-MANDATORY_CONSTRAINTS));
    items.forEach((item, index) => {
      const id = `item:${section2}:${index}:${item.id}`;
      const constraint = section2 === "User Preferences" && constraintText(item.text);
      const isRequired = constraint && pinnedConstraints.has(index) || index === 0 && section2 === "Session Goal" || index === items.length - 1 && ["Session Goal", "Files And Changes", "Outstanding Context"].includes(section2);
      candidates.push({
        id,
        kind: constraint ? "constraint" : "state",
        text: item.text,
        cost: item.cost + LINE_COST,
        priority: item.priority + (section2 === "Outstanding Context" ? 30 : section2 === "Session Goal" ? 20 : 0),
        gain: (item.priority + 100) * WEIGHT_USER,
        mandatory: isRequired,
        dependsOn: [headerId],
        sourceSeqs: item.sourceSeqs,
        coverage: [section2]
      });
    });
  }
  ast.history.forEach((item, index) => candidates.push({
    id: `history:${index}:${item.id}`,
    kind: item.kind ?? "history",
    text: item.text,
    cost: item.cost + LINE_COST,
    priority: item.priority,
    gain: (item.priority + 1) * (item.weight ?? WEIGHT_ROW),
    mandatory: item.mandatory === true,
    dependsOn: [],
    sourceSeqs: item.sourceSeqs,
    coverage: ["history"]
  }));
  const carriersByResult = /* @__PURE__ */ new Map();
  for (const candidate of candidates) {
    if (candidate.kind === "pointer") continue;
    for (const match of candidate.text.matchAll(/-> result (\d+)/g)) {
      const resultSeq = Number(match[1]);
      const ids = carriersByResult.get(resultSeq) ?? [];
      ids.push(candidate.id);
      carriersByResult.set(resultSeq, ids);
    }
  }
  candidates.forEach((candidate, index) => {
    const resultSeq = candidate.kind === "pointer" ? /^\* result (\d+)\b/u.exec(candidate.text)?.[1] : void 0;
    const carriers = resultSeq === void 0 ? void 0 : carriersByResult.get(Number(resultSeq));
    if (carriers !== void 0) candidates[index] = { ...candidate, coveredBy: carriers };
  });
  candidates.push({
    id: "footer",
    kind: "footer",
    text: footer,
    cost: estimateEntryTokens(footer) + 8,
    priority: 1e4,
    mandatory: true,
    dependsOn: [],
    sourceSeqs: [],
    coverage: ["recall"]
  });
  const render = (selected, finalFooter = footer) => {
    const selectedIds = new Set(selected.map((candidate) => candidate.id));
    const sections = [];
    for (const section2 of SUMMARY_SECTION_TITLES) {
      const headerId = `header:${section2}`;
      if (!selectedIds.has(headerId)) continue;
      const chosen = ast.sections[section2].filter(
        (item, index) => selectedIds.has(`item:${section2}:${index}:${item.id}`)
      );
      if (chosen.length > 0) sections.push(`[${section2}]
${chosen.map((item) => item.text).join("\n")}`);
    }
    const selectedHistory = candidates.filter(
      (candidate) => (candidate.kind === "history" || candidate.id.startsWith("history:")) && selectedIds.has(candidate.id)
    );
    const history = selectedHistory.map((candidate) => candidate.text).join("\n");
    if (history) sections.push(history);
    const omission = selected.find((candidate) => candidate.id === "budget-omitted-span");
    if (omission !== void 0) sections.push(omission.text);
    const body = sections.join("\n\n---\n\n");
    return body ? `${body}

${finalFooter}` : finalFooter;
  };
  let plan;
  let selectedCandidates = candidates;
  const selectionOptions = {
    omissionAlways: (ast.omitted?.length ?? 0) > 0,
    omissionFor: (omitted) => {
      const seqs = omitted.flatMap((candidate) => candidate.sourceSeqs);
      const ranges = compactOmissionRanges(seqs, ast.omitted);
      if (ranges.length === 0) return void 0;
      const text = `${OMISSION_PREFIX} ${formatRanges(ranges)}`;
      return {
        id: "budget-omitted-span",
        kind: "pointer",
        text,
        cost: estimateEntryTokens(text) + 8,
        priority: 0,
        gain: 0,
        mandatory: false,
        dependsOn: [],
        sourceSeqs: [],
        coverage: ["omitted-source"]
      };
    }
  };
  try {
    plan = selectBudget(candidates, limit, selectionOptions);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("candidate footer exceeds")) throw error;
    const shortFooter = "Recall: search the session history or use #N.";
    selectedCandidates = candidates.filter((candidate) => candidate.id !== "footer").concat({
      id: "footer",
      kind: "footer",
      text: shortFooter,
      cost: estimateEntryTokens(shortFooter) + 4,
      priority: 1e4,
      mandatory: true,
      dependsOn: [],
      sourceSeqs: [],
      coverage: ["recall"]
    });
    plan = selectBudget(selectedCandidates, limit, selectionOptions);
  }
  let footerText = String(plan.selected.find((candidate) => candidate.id === "footer")?.text ?? footer);
  let output = render(plan.selected, footerText);
  if (estimateEntryTokens(output) > limit) {
    const optional = plan.selected.filter((candidate) => !candidate.mandatory && !candidate.id.startsWith("header:") && candidate.id !== "budget-omitted-span").sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    const removed = /* @__PURE__ */ new Set();
    while (estimateEntryTokens(output) > limit && optional.length > 0) {
      const candidate = optional.shift();
      removed.add(candidate.id);
      const selected = plan.selected.filter((entry) => !removed.has(entry.id));
      output = render(selected, footerText);
    }
    if (estimateEntryTokens(output) > limit) {
      const shortFooter = "Use recall to search the session history.";
      const footerCandidate = selectedCandidates.find((candidate) => candidate.id === "footer");
      const replacement = { ...footerCandidate, text: shortFooter, cost: estimateEntryTokens(shortFooter) + 2 };
      selectedCandidates = selectedCandidates.filter((candidate) => candidate.id !== "footer").concat(replacement);
      plan = selectBudget(selectedCandidates, limit, selectionOptions);
      footerText = shortFooter;
      output = render(plan.selected, footerText);
    }
  }
  if (estimateEntryTokens(output) > limit) {
    const error = new Error(`mandatory checkpoint content exceeds the ${limit}-token budget`);
    Object.assign(error, { code: "CONSTRAINT_BUDGET_EXCEEDED" });
    throw error;
  }
  return output;
}

// src/blackhole-summary.ts
var BLACKHOLE_RECALL_NOTE = "The conversation before this point has been compacted into the summary above. Details not captured here \u2014 exact code, error messages, file paths \u2014 are only recoverable via `recall`. Use `recall` to search the session history. Do not redo work already completed.";
var DEFAULT_NOISE_TOOLS = /* @__PURE__ */ new Set([
  "TodoWrite",
  "TodoRead",
  "ToolSearch",
  "WebSearch",
  "AskUser",
  "ExitSpecMode",
  "GenerateDroid",
  "todo/write",
  "todo/read"
]);
var DEFAULT_NOISE_STRINGS = [
  "Continue from where you left off.",
  "No response requested.",
  "IMPORTANT: TodoWrite was not called yet."
];
var DEFAULT_NOISE_XML = /<(?:system-reminder|ide_opened_file|command-message|context-window-usage|task-notification)[^>]*>[\s\S]*?<\/(?:system-reminder|ide_opened_file|command-message|context-window-usage|task-notification)>/gi;
var BLOCKER_RE = /\b(fail(?:ed|s|ure|ing)?|broken|cannot|can't|won't work|does not work|doesn't work|still (?:broken|failing|wrong)|blocked|blocker|not (?:fixed|resolved|working)|crash(?:es|ed|ing)?)\b/i;
var TASK_RE = /\b(fix|implement|add|create|build|refactor|debug|investigate|update|remove|delete|migrate|deploy|test|write|set up)\b/i;
var SCOPE_CHANGE_RE = /\b(instead|actually|change of plan|forget that|new task|switch to|now I want|pivot|let'?s do|stop .* and)\b/i;
var BLOCKER_ZH_RE = /失败|报错|出错|无法|崩溃|卡住|阻塞|没修好|还是不行|仍然不行|不起作用|不生效/u;
var TASK_ZH_RE = /修复|实现|添加|新增|创建|重构|调试|排查|更新|删除|迁移|部署|测试|编写|优化|改成|改为/u;
var SCOPE_CHANGE_ZH_RE = /换成|改成|改为|新任务|算了|先别管|不做了|现在要|接下来/u;
var isBlocker = (line) => BLOCKER_RE.test(line) || BLOCKER_ZH_RE.test(line);
var PATH_KEYS2 = ["path", "file_path", "filePath", "file", "filename", "target"];
var READ_TOOLS = /* @__PURE__ */ new Set(["read", "read_file", "Read", "View", "cat", "glob", "grep"]);
var WRITE_TOOLS = /* @__PURE__ */ new Set(["edit", "write", "Edit", "Write", "MultiEdit", "edit_file", "write_file"]);
var asText = (value) => typeof value === "string" ? value : "";
var flattenText = (blocks) => (blocks ?? []).map((block) => {
  if (block.type === "text" || block.type === "reasoning") return asText(block.text);
  if (block.type === "tool-result") return flattenText(block.content);
  return "";
}).filter(Boolean).join("\n");
var sanitize2 = (text) => text.replaceAll("\r", "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "").trim();
var parseArguments = (args) => {
  if (args !== void 0 && typeof args === "object") return args;
  if (typeof args !== "string") return void 0;
  try {
    const parsed = JSON.parse(args);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
};
var firstString = (value, keys) => {
  if (value === void 0) return void 0;
  for (const key of keys) {
    if (typeof value[key] === "string" && value[key].trim()) return value[key];
  }
  return void 0;
};
var clip = (text, max) => {
  const clean2 = text.replace(/\s+/g, " ").trim();
  return clean2.length <= max ? clean2 : `${clean2.slice(0, Math.max(0, max - 1)).trimEnd()}\u2026`;
};
var linesOf = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);
var seqLabel = (seq) => seq >= 0 ? ` (seq ${seq})` : "";
function normalizeBlackholeMessages(messages, seqs = []) {
  const toolNames = /* @__PURE__ */ new Map();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content ?? []) {
      if (block.type === "tool-call" && typeof block.id === "string" && typeof block.name === "string") {
        toolNames.set(block.id, block.name);
      }
    }
  }
  const normalized2 = [];
  messages.forEach((message, messageIndex) => {
    const source = message.source;
    if (source?.kind === "compact-checkpoint") return;
    if (source?.kind === "plugin" && source?.plugin === "compact") return;
    const seq = seqs[messageIndex] ?? -1;
    if (message.role === "tool") {
      const toolMessage = message;
      const toolCallId = typeof toolMessage.toolCallId === "string" ? toolMessage.toolCallId : void 0;
      normalized2.push({
        kind: "tool-result",
        text: flattenText(message.content),
        seq,
        messageIndex,
        name: toolCallId === void 0 ? void 0 : toolNames.get(toolCallId),
        toolCallId,
        ...toolMessage.isError === true ? { isError: true } : {}
      });
      return;
    }
    const role = message.role === "assistant" ? "assistant" : "user";
    for (const block of message.content ?? []) {
      switch (block.type) {
        case "text": {
          const text = sanitize2(asText(block.text));
          if (text) normalized2.push({ kind: role, text, seq, messageIndex });
          break;
        }
        case "reasoning": {
          const text = sanitize2(asText(block.text));
          if (text) normalized2.push({ kind: "thinking", text, seq, messageIndex });
          break;
        }
        case "tool-call":
          normalized2.push({
            kind: "tool-call",
            text: "",
            seq,
            messageIndex,
            name: typeof block.name === "string" ? block.name : "unknown",
            args: block.arguments,
            callId: typeof block.id === "string" ? block.id : void 0
          });
          break;
        case "tool-result": {
          const toolCallId = typeof block.toolCallId === "string" ? block.toolCallId : void 0;
          normalized2.push({
            kind: "tool-result",
            text: sanitize2(flattenText(block.content)),
            seq,
            messageIndex,
            name: toolCallId === void 0 ? void 0 : toolNames.get(toolCallId),
            toolCallId,
            isError: block.isError
          });
          break;
        }
        case "image":
        case "document":
        case "file":
          normalized2.push({ kind: role, text: `[${block.type}]`, seq, messageIndex });
          break;
        default:
          if (role === "user" && typeof block.text === "string") {
            const text = sanitize2(block.text);
            if (text) normalized2.push({ kind: "user", text, seq, messageIndex });
          }
          break;
      }
    }
  });
  return normalized2;
}
function filterBlackholeNoise(blocks, noisePatterns = []) {
  const patterns = noisePatterns.length > 0 ? noisePatterns : [DEFAULT_NOISE_XML];
  return blocks.flatMap((block) => {
    if (block.kind === "thinking") return [];
    if ((block.kind === "tool-call" || block.kind === "tool-result") && block.name !== void 0 && DEFAULT_NOISE_TOOLS.has(block.name)) return [];
    if (block.kind !== "user") return [block];
    if (DEFAULT_NOISE_STRINGS.some((noise) => block.text.includes(noise))) return [];
    let text = block.text;
    for (const pattern of patterns) text = text.replace(pattern, "");
    text = text.replace(/<\/?(?:command-name|command-args)>/gi, "").trim();
    return text ? [{ ...block, text }] : [];
  });
}
var extractGoals = (blocks) => {
  const goals = [];
  let latestScope;
  let latestScopeSeq = -1;
  for (const block of blocks) {
    if (block.kind !== "user") continue;
    const candidates = linesOf(block.text).filter((line) => line.length > 5 && line.length <= 220).filter((line) => !/^```|^(?:https?:|file:|\/)/i.test(line)).map((line) => line.replace(/^\s*[-*+\d.]+\s+/, "").trim());
    if (candidates.length === 0) continue;
    if (goals.length === 0) goals.push(...candidates.slice(0, 6).map((line) => clip(line, 120)));
    const head = block.text.slice(0, 220);
    if (SCOPE_CHANGE_RE.test(block.text) || SCOPE_CHANGE_ZH_RE.test(head) || TASK_RE.test(head) || TASK_ZH_RE.test(head)) {
      latestScope = candidates.slice(0, 3).map((line) => clip(line, 180));
      latestScopeSeq = block.seq;
    }
  }
  if (latestScope !== void 0 && latestScope.length > 0 && goals.length > latestScope.length) {
    goals.push("[Scope change]", ...latestScope.map((line) => `${line}${seqLabel(latestScopeSeq)}`));
  }
  return [...new Set(goals)].slice(0, 8);
};
var extractFiles = (blocks) => {
  const read = /* @__PURE__ */ new Set();
  const modified = /* @__PURE__ */ new Set();
  const addPath = (target, path) => {
    const normalized2 = path?.replaceAll("\\", "/").trim();
    if (normalized2) target.add(normalized2);
  };
  for (const block of blocks) {
    if (block.kind !== "tool-call" || block.name === void 0) continue;
    const args = parseArguments(block.args);
    const path = firstString(args, PATH_KEYS2);
    if (READ_TOOLS.has(block.name)) addPath(read, path);
    if (WRITE_TOOLS.has(block.name)) addPath(modified, path);
    if ((block.name === "bash" || block.name === "shell") && typeof block.args === "string") {
      const command = block.args;
      const matches = command.match(/(?:^|\s)(?:cat|sed|rg|grep|git\s+diff)\s+(?:[^\s]+\s+)*([\w./\\-]+\.[\w-]+)/g) ?? [];
      for (const match of matches) addPath(read, match.split(/\s+/).at(-1));
    }
  }
  for (const path of modified) read.delete(path);
  const format = (name, values) => values.size > 0 ? `- ${name}: ${[...values].slice(0, 12).join(", ")}${values.size > 12 ? ` (+${values.size - 12} more)` : ""}` : "";
  return [format("Modified", modified), format("Read", read)].filter(Boolean);
};
var extractCommits = (blocks) => {
  const commits = [];
  for (const block of blocks) {
    const raw = block.kind === "tool-call" ? block.args : block.text;
    const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    if (!/git\s+commit\b/i.test(text)) continue;
    const message = text.match(/(?:-m|--message)\s+["']([^"']+)["']/i)?.[1];
    commits.push(message ? clip(message, 160) : clip(text, 160));
  }
  return [...new Set(commits)].slice(-8);
};
var extractOutstanding = (blocks) => {
  const items = [];
  for (const block of blocks.slice(-20)) {
    if (block.kind === "tool-result" && block.isError && block.text) {
      items.push(`[${block.name ?? "tool"}] ${clip(block.text, 150)}`);
      continue;
    }
    if (block.kind !== "assistant" && block.kind !== "user") continue;
    for (const line of linesOf(block.text)) {
      if (!isBlocker(line) || line.length < (new RegExp("\\p{Script=Han}", "u").test(line) ? 5 : 15)) continue;
      const item = `${block.kind === "user" ? "[user] " : ""}${clip(line, 150)}${seqLabel(block.seq)}`;
      if (!items.includes(item)) items.push(item);
      break;
    }
  }
  return items.slice(0, 5);
};
var SEQ_SUFFIX_RE = /\s*\(seq (\d+)\)$/u;
var foldPreferences = (carried, messages, seqs, noisePatterns) => {
  const prior = carried.map((value) => {
    const sourceSeq = Number(SEQ_SUFFIX_RE.exec(value)?.[1] ?? -1);
    const text = value.replace(SEQ_SUFFIX_RE, "");
    const kind = PREFERENCE_WORD_RE.test(text) ? "preference" : "constraint";
    return { id: `carried:${kind}:${text}`, kind, text, sourceSeq, status: "active", evidence: [] };
  });
  const patterns = noisePatterns.length > 0 ? noisePatterns : [DEFAULT_NOISE_XML];
  const fresh = collectRequirementStates(messages.map((message, index) => ({
    seq: seqs[index] ?? -1,
    message: {
      role: message.role,
      source: message.source,
      content: (message.content ?? []).map((block) => {
        if (block.type !== "text") return { type: block.type };
        let text = asText(block.text);
        for (const pattern of patterns) text = text.replace(pattern, "");
        return { type: "text", text };
      })
    }
  })));
  const active = foldRequirements([...prior, ...fresh]).filter((requirement) => requirement.status === "active" && (requirement.kind === "constraint" || requirement.kind === "preference"));
  const latest = /* @__PURE__ */ new Map();
  for (const requirement of active) {
    const key = requirement.text.replace(/\s+/gu, " ").trim().toLocaleLowerCase();
    latest.delete(key);
    latest.set(key, requirement);
  }
  return [...latest.values()].sort((a, b) => a.sourceSeq - b.sourceSeq).map((requirement) => `${clip(requirement.text, 180)}${seqLabel(requirement.sourceSeq)}`);
};
var renderBrief = (blocks) => {
  const lines = [];
  const resultSeqByCallId = /* @__PURE__ */ new Map();
  for (const block of blocks) {
    if (block.kind === "tool-result" && block.toolCallId !== void 0) {
      resultSeqByCallId.set(block.toolCallId, block.seq);
    }
  }
  let role;
  const openRole = (next) => {
    if (role === next) return "";
    role = next;
    return `[${next}]
`;
  };
  for (const block of blocks) {
    if (block.kind === "tool-result") continue;
    if (block.kind === "tool-call") {
      const args = parseArguments(block.args);
      const key = firstString(args, ["path", "file_path", "filePath", "file", "command", "pattern", "query"]);
      const suffix = key ? ` "${clip(key, 100)}"` : "";
      const resultSeq = block.callId === void 0 ? void 0 : resultSeqByCallId.get(block.callId);
      lines.push(`${openRole("assistant")}* ${block.name ?? "unknown"}${suffix} (seq ${block.seq}${resultSeq !== void 0 ? ` -> result ${resultSeq}` : ""})`);
      continue;
    }
    lines.push(`${openRole(block.kind === "thinking" ? "assistant" : block.kind)}${clip(block.text, 600)}${seqLabel(block.seq)}`);
  }
  return lines.join("\n");
};
var section = (title, items) => items.length === 0 ? "" : `[${title}]
${items.join("\n")}`;
var stripPreviousNoise = (text) => text.split(/\n\n+/).filter((paragraph) => !paragraph.includes("The conversation before this point has been compacted")).filter((paragraph) => !/^## (?:Reflections|Observations)/m.test(paragraph)).join("\n\n").trim();
function compileBlackholeSummary(input) {
  const normalized2 = filterBlackholeNoise(normalizeBlackholeMessages(input.messages, input.seqs), input.noisePatterns);
  const freshBrief = input.briefEntries !== void 0 ? "" : input.briefTranscript?.trim() || renderBrief(normalized2);
  const fresh = [
    section("Session Goal", extractGoals(normalized2)),
    section("Files And Changes", extractFiles(normalized2)),
    section("Commits", extractCommits(normalized2)),
    section("Outstanding Context", extractOutstanding(normalized2)),
    freshBrief
  ].filter(Boolean).join("\n\n---\n\n");
  const previous = input.previousSummary ? parseSummaryAst(stripPreviousNoise(input.previousSummary)) : parseSummaryAst("");
  const parsedFresh = parseSummaryAst(fresh);
  const userSeqs = normalized2.flatMap((block) => block.kind === "user" ? [block.seq] : []);
  const preferences = foldPreferences(
    previous.sections["User Preferences"].map((item) => item.text),
    input.messages,
    input.seqs ?? [],
    input.noisePatterns ?? []
  );
  const freshAst = withSectionItems(input.briefEntries === void 0 ? parsedFresh : {
    ...parsedFresh,
    history: [...parsedFresh.history, ...summaryHistoryFromEntries(input.briefEntries, [], userSeqs)]
  }, "User Preferences", preferences);
  const emptyFresh = freshAst.history.length === 0 && SUMMARY_SECTION_TITLES.every((title) => freshAst.sections[title].length === 0);
  if (!input.previousSummary && emptyFresh) return "";
  const merged = mergeSummaryAst(withSectionItems(previous, "User Preferences", []), freshAst);
  return renderSummaryAst(merged, Math.max(64, input.maxTokens ?? 8192), BLACKHOLE_RECALL_NOTE);
}
function previousCheckpointSummary(messages) {
  for (const message of [...messages].reverse()) {
    const source = message.source;
    if (source?.kind === "compact-checkpoint") {
      const text2 = flattenText(message.content);
      if (text2.trim()) return text2;
      continue;
    }
    if (source?.kind !== "plugin" || source?.plugin !== "compact") continue;
    const text = flattenText(message.content);
    if (text.trim()) return text;
  }
  return void 0;
}

// src/checkpoint-state.ts
var absolutePath = (value) => /^(?:[A-Za-z]:[\\/]|\/|\\\\)/u.test(value);
var FILE_TOOLS = /* @__PURE__ */ new Set(["read", "write", "edit", "create", "multiedit", "multi_edit", "apply_patch", "ls", "glob", "read_file", "write_file", "edit_file", "str_replace", "list_directory"]);
var isCheckpointPath = (value) => value.length > 0 && !/["'`;|&<>\n]/u.test(value) && (absolutePath(value) || !/\s/u.test(value) && /[\\/]/u.test(value));
var isCheckpointPathArgument = (tool, value) => FILE_TOOLS.has(tool.toLowerCase()) && isCheckpointPath(value);
var restoreRoot = (arg, tool, root, explicit) => {
  if (arg.startsWith('"')) {
    try {
      const literal = JSON.parse(arg);
      if (typeof literal === "string") return literal;
    } catch {
    }
  }
  if (explicit) {
    if (!root || !FILE_TOOLS.has(tool.toLowerCase()) || !arg.startsWith("R:")) return arg;
    let suffix = arg.slice(2);
    if (suffix.startsWith('"')) {
      try {
        const literal = JSON.parse(suffix);
        if (typeof literal === "string") suffix = literal;
      } catch {
      }
    }
    return root + suffix;
  }
  if (!root || !arg || absolutePath(arg)) return arg;
  if (!FILE_TOOLS.has(tool.toLowerCase())) return arg;
  if (/["'`;|&<>]/u.test(arg)) return arg;
  return root + arg;
};
var validSeq = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
function parseCheckpointState(text = "") {
  const state = { rows: [], diagnostics: [], facts: [], requirements: [], omissions: [] };
  const lines = text.split("\n");
  const explicitRoot = lines.find((line) => /^R: /u.test(line))?.slice(3);
  const root = explicitRoot ?? lines.find((line) => /^R /u.test(line))?.slice(2);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const row = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*?))?( !)?$/u.exec(line);
    if (row && validSeq(row[1]) && (row[3] === void 0 || validSeq(row[3]))) {
      state.rows.push({
        seq: Number(row[1]),
        tool: row[2],
        callSeq: row[3] ? Number(row[3]) : void 0,
        arg: restoreRoot(row[4] ?? "", row[2], root, explicitRoot !== void 0),
        flagged: row[5] !== void 0
      });
      continue;
    }
    const diagnostic = /^F #(\d+) (.+)$/u.exec(line);
    if (diagnostic) {
      if (validSeq(diagnostic[1])) state.diagnostics.push({ seq: Number(diagnostic[1]), line: diagnostic[2] });
      continue;
    }
    const fact = /^([PFC])(?:#(\d+))? (.+)$/u.exec(line) ?? /^(K)(\d+) (.+)$/u.exec(line);
    if (fact && (fact[2] === void 0 || validSeq(fact[2]))) {
      state.facts.push({ kind: fact[1], seq: fact[2] === void 0 ? -1 : Number(fact[2]), text: fact[3] });
      continue;
    }
    const requirement = /^U(?: \(seq (\d+)\))?(?: \[(goal|constraint|preference|revocation)\])? (.+)$/u.exec(line);
    if (requirement && (requirement[1] === void 0 || validSeq(requirement[1]))) {
      const seq = requirement[1] === void 0 ? index - lines.length : Number(requirement[1]);
      if (requirement[2]) {
        const kind = requirement[2];
        state.requirements.push({
          id: `${kind}:${seq}:${requirement[3]}`,
          kind,
          text: requirement[3],
          sourceSeq: seq,
          status: "active",
          evidence: seq >= 0 ? [seq] : []
        });
      } else state.requirements.push(...parseRequirementText(requirement[3], seq));
      continue;
    }
    if (line.startsWith("#omitted:")) state.omissions.push(line);
  }
  return state;
}
function mergeCheckpointRequirements(previous, fresh) {
  const items = /* @__PURE__ */ new Map();
  for (const item of [...previous, ...fresh]) items.set(`${item.sourceSeq}:${item.kind}:${item.text}`, item);
  return foldRequirements([...items.values()]).filter((item) => item.kind === "revocation" || item.status === "active");
}
function selectCheckpointRequirements(items, goalCount, goalChars) {
  const goals = goalCount <= 0 ? [] : items.filter((item) => item.kind === "goal").slice(-goalCount);
  const goalIds = new Set(goals.map((item) => item.id));
  return items.filter((item) => item.kind !== "goal" || goalIds.has(item.id)).map(
    (item) => item.kind === "goal" && item.text.length > goalChars ? { ...item, text: `${item.text.slice(0, goalChars)}\u2026` } : item
  );
}
var renderCheckpointRequirement = (item) => `U${item.sourceSeq >= 0 ? ` (seq ${item.sourceSeq})` : ""} [${item.kind}] ${item.text}`;

// src/index-format.ts
var INDEX_HARD_FAIL = /^(?:[A-Z][A-Za-z]*)?Error:|^error:|^error\[E?\d*\]|^panic:|^Traceback|^fatal:|^FAIL|^FAILED|^×|^✗|ENOENT|EACCES|EPERM|command not found|Permission denied|No such file|exited with code [1-9]|Segmentation fault|is not recognized|error TS\d+/;
var DEFAULT_INDEX_OPTIONS = Object.freeze({
  indexBudget: 2048,
  diagnosticsBudget: 768,
  requirementBudget: 256,
  requirementCount: 8,
  failChars: 200,
  requirementChars: 160
});
var autoIndexOptions = (nodes, previous, options = {}) => {
  const resolved = { ...DEFAULT_INDEX_OPTIONS, ...options };
  const state = collectIndexState(nodes, previous, resolved.failChars);
  const requirementCount = options.requirementCount ?? Math.max(DEFAULT_INDEX_OPTIONS.requirementCount, Math.min(32, state.requirements.length));
  const requirements = selectCheckpointRequirements(state.requirements, requirementCount, resolved.requirementChars);
  const { renderRow, rootLine } = indexRowRenderer(state.rows);
  const cost = (lines) => lines.reduce((sum, line) => sum + lineCost(line), 0);
  return {
    indexBudget: Math.max(resolved.indexBudget, cost([INDEX_HEAD, ...rootLine ? [rootLine] : [], ...state.rows.map(renderRow)]) + 32),
    diagnosticsBudget: Math.max(resolved.diagnosticsBudget, cost([DIAGNOSTIC_HEAD, ...state.diagnostics.map(({ seq, line }) => `F #${seq} ${line}`)]) + 32),
    requirementBudget: Math.max(resolved.requirementBudget, cost([REQUIREMENT_HEAD, ...requirements.map(renderCheckpointRequirement)]) + 32),
    requirementCount
  };
};
var collapse = (value) => value.replace(/\s+/g, " ").trim();
var textOf = (blocks) => {
  const parts = [];
  for (const block of blocks ?? []) {
    if (block.type === "text") parts.push(block.text ?? "");
    else if (block.type === "tool-result") parts.push(textOf(block.content));
  }
  return parts.join("\n");
};
var isResult = (message) => message.role === "tool" || (message.content ?? []).some((block) => block.type === "tool-result");
var resultCallId = (message) => message.toolCallId ?? message.content?.[0]?.toolCallId;
var isErrorResult = (message) => message.isError === true || message.content?.[0]?.isError === true;
var dominantPrefix = (paths) => {
  const counts = /* @__PURE__ */ new Map();
  for (const path of paths) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut <= 0) continue;
    const prefix = path.slice(0, cut + 1);
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  let best;
  for (const [prefix, count] of counts) {
    if (count < 3) continue;
    if (best === void 0 || count * prefix.length > best.count * best.prefix.length) best = { prefix, count };
  }
  return best?.prefix;
};
var shortCommand = (command) => {
  const lines = command.split("\n").map((part) => part.trim()).filter((part) => part.length > 0);
  const line = lines.find((part) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(part) && !part.startsWith("#")) ?? lines[0] ?? "";
  const two = /^(\S+)(?:\s+\S+)?/.exec(line);
  const head = two === null ? line : two[0];
  return head.length > 60 ? `${head.slice(0, 60)}\u2026` : head;
};
var NESTED_LABEL_KEYS = [
  "header",
  "description",
  "name",
  "question",
  "query",
  "pattern",
  "task",
  "objective",
  "file_path",
  "path",
  "command",
  "agent"
];
var nestedLabel = (parsed) => {
  for (const value of Object.values(parsed)) {
    const item = Array.isArray(value) ? value[0] : value;
    if (item === null || typeof item !== "object") continue;
    const record = item;
    for (const key of NESTED_LABEL_KEYS) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim().length > 0) return candidate;
    }
  }
  return void 0;
};
var rowOf = (seq, message, name, parsed, callSeq) => {
  const rawCommand = parsed !== null && typeof parsed.command === "string" ? parsed.command : void 0;
  const keyArg = pickToolKeyArg(name, parsed, DEFAULT_TOOL_KEY_FIELDS);
  let arg = "";
  if (rawCommand !== void 0) {
    arg = shortCommand(rawCommand);
  } else if (typeof keyArg === "string") {
    arg = collapse(keyArg);
  } else if (parsed !== null && typeof parsed === "object") {
    const first = Object.values(parsed).find((value) => typeof value === "string" && value.trim().length > 0) ?? nestedLabel(parsed);
    if (first !== void 0) arg = collapse(first).slice(0, 60);
  }
  const hard = textOf(message.content).split("\n").some((line) => line.trim().length > 0 && INDEX_HARD_FAIL.test(line.trim()));
  const flagged = hard || isErrorResult(message);
  return { seq, tool: name, callSeq, arg, flagged };
};
var failsOf = (message, chars) => {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const raw of textOf(message.content).split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || !INDEX_HARD_FAIL.test(line)) continue;
    const clipped = line.length > chars ? `${line.slice(0, chars)}\u2026` : line;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
  }
  if (out.length > 0 || !isErrorResult(message)) return out;
  const head = textOf(message.content).split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  return head === void 0 ? out : [head.length > chars ? `${head.slice(0, chars)}\u2026` : head];
};
var collectIndexRequirements = (nodes, count, chars) => {
  const requirements = mergeCheckpointRequirements([], collectRequirementStates(nodes));
  const bySource = /* @__PURE__ */ new Map();
  for (const requirement of requirements) {
    if (requirement.status !== "active" || requirement.kind === "revocation") continue;
    const values = bySource.get(requirement.sourceSeq) ?? [];
    values.push(requirement.text);
    bySource.set(requirement.sourceSeq, values);
  }
  const mandatorySources = new Set(requirements.filter((item) => item.kind !== "goal").map((item) => item.sourceSeq));
  return [...bySource.entries()].sort((left, right) => left[0] - right[0]).filter(([seq], index, all) => mandatorySources.has(seq) || index >= all.length - count).map(([seq, values]) => {
    const joined = values.map(collapse).join(" / ");
    return !mandatorySources.has(seq) && joined.length > chars ? `${joined.slice(0, chars)}\u2026` : joined;
  });
};
var INDEX_HEAD = "## \u7ED3\u679C\u7D22\u5F15\uFF08`#seq` \u53EF\u7528 recall \u53D6\u56DE\u539F\u6587\uFF09";
var DIAGNOSTIC_HEAD = "## \u8BCA\u65AD\uFF08\u9010\u5B57\uFF0C`#seq` \u53EF\u56DE\u67E5\u539F\u59CB\u8F93\u51FA\uFF09";
var REQUIREMENT_HEAD = "## \u7528\u6237\u8981\u6C42\uFF08\u9010\u5B57\uFF09";
var lineCost = (line) => estimateEntryTokens(`${line}

`);
function collectIndexState(nodes, previous, failChars) {
  const state = parseCheckpointState(previous);
  const calls = /* @__PURE__ */ new Map();
  for (const { seq, message } of nodes) {
    if (message.role !== "assistant") continue;
    for (const block of message.content ?? []) {
      if (block.type !== "tool-call" || typeof block.id !== "string") continue;
      calls.set(block.id, { name: block.name ?? "tool", args: typeof block.arguments === "string" ? parseToolArguments(block.arguments) : null, seq });
    }
  }
  const rows = new Map(state.rows.map((row) => [row.seq, row]));
  const diagnostics = new Map(state.diagnostics.map((item) => [`${item.seq}:${item.line}`, item]));
  for (const { seq, message } of nodes) {
    if (!isResult(message) || !Number.isSafeInteger(seq) || seq < 1) continue;
    const call2 = calls.get(resultCallId(message) ?? "");
    const old = rows.get(seq);
    const row = rowOf(
      seq,
      message,
      call2?.name ?? old?.tool ?? "tool",
      call2?.args ?? null,
      call2 !== void 0 && Number.isSafeInteger(call2.seq) && call2.seq >= 1 ? call2.seq : old?.callSeq
    );
    if (!call2 && old) row.arg = old.arg;
    rows.set(seq, row);
    for (const line of failsOf(message, failChars)) diagnostics.set(`${seq}:${line}`, { seq, line });
  }
  state.rows = [...rows.values()].sort((a, b) => a.seq - b.seq);
  state.diagnostics = [...diagnostics.values()].sort((a, b) => a.seq - b.seq || a.line.localeCompare(b.line));
  state.requirements = mergeCheckpointRequirements(state.requirements, collectRequirementStates(nodes));
  return state;
}
function indexRowRenderer(rows) {
  const prefix = dominantPrefix(rows.filter((row) => isCheckpointPathArgument(row.tool, row.arg)).map((row) => row.arg));
  return {
    rootLine: prefix === void 0 ? void 0 : `R: ${prefix}`,
    renderRow: (row) => {
      const rooted = prefix !== void 0 && isCheckpointPathArgument(row.tool, row.arg) && row.arg.startsWith(prefix);
      const suffix = rooted ? row.arg.slice(prefix.length) : "";
      const arg = rooted ? `R:${suffix.startsWith('"') || suffix.endsWith(" !") ? JSON.stringify(suffix) : suffix}` : row.arg.startsWith("R:") || row.arg.startsWith('"') || row.arg.endsWith(" !") ? JSON.stringify(row.arg) : row.arg;
      return `#${row.seq} ${row.tool}${row.callSeq === void 0 ? "" : `@${row.callSeq}`} ${arg}${row.flagged ? " !" : ""}`.trimEnd();
    }
  };
}
function renderIndexCheckpoint(nodes, options = {}, previous) {
  const resolved = { ...DEFAULT_INDEX_OPTIONS, ...options };
  const state = collectIndexState(nodes, previous, resolved.failChars);
  const { renderRow, rootLine } = indexRowRenderer(state.rows);
  const requirements = selectCheckpointRequirements(state.requirements, resolved.requirementCount, resolved.requirementChars);
  const candidates = [];
  const add = (id, text2, pool, seq, priority, mandatory = false, dependsOn = []) => {
    candidates.push({
      id,
      text: text2,
      pool,
      cost: lineCost(text2),
      kind: mandatory && pool === "requirements" ? "constraint" : "history",
      priority,
      gain: priority,
      mandatory,
      dependsOn,
      sourceSeqs: seq >= 0 ? [seq] : [],
      coverage: [pool]
    });
  };
  add("header:index", [INDEX_HEAD, ...rootLine ? [rootLine] : []].join("\n"), "index", -1, 0, true);
  add("header:diagnostics", DIAGNOSTIC_HEAD, "diagnostics", -1, 0);
  add("header:requirements", REQUIREMENT_HEAD, "requirements", -1, 0);
  for (const row of state.rows) add(`row:${row.seq}`, renderRow(row), "index", row.seq, 1e3 + row.seq / (row.seq + 1));
  for (const [index, item] of state.diagnostics.entries()) {
    add(`diagnostic:${index}`, `F #${item.seq} ${item.line}`, "diagnostics", item.seq, 1e4 + item.seq / (item.seq + 1), false, ["header:diagnostics"]);
  }
  for (const [index, item] of requirements.entries()) {
    add(
      `requirement:${index}`,
      renderCheckpointRequirement(item),
      "requirements",
      item.sourceSeq,
      2e3 + Math.max(0, item.sourceSeq) / (Math.max(0, item.sourceSeq) + 1),
      item.kind !== "goal",
      ["header:requirements"]
    );
  }
  const oldOmissions = [...new Set(state.omissions)];
  const selectedRequirements = new Set(requirements.map((item) => item.id));
  const olderGoals = state.requirements.filter((item) => item.kind === "goal" && !selectedRequirements.has(item.id));
  if (olderGoals.length > 0) {
    const seqs = olderGoals.map((item) => item.sourceSeq).filter((seq) => seq >= 0).sort((a, b) => a - b);
    oldOmissions.push(`#omitted: ${olderGoals.length} \u6761\u8F83\u65E9\u76EE\u6807${seqs.length ? `\uFF08seqs ${seqs[0]}-${seqs.at(-1)}\uFF09` : ""}\uFF0C\u53EF\u7528 recall \u56DE\u67E5`);
  }
  if (oldOmissions.length > 0) add("previous:omissions", oldOmissions.join("\n"), "omissions", -1, 0, true);
  const limit = options.maxTokens ?? resolved.indexBudget + resolved.diagnosticsBudget + resolved.requirementBudget + 128;
  const plan = selectBudget(candidates, limit, {
    poolLimits: { index: resolved.indexBudget, diagnostics: resolved.diagnosticsBudget, requirements: resolved.requirementBudget },
    omissionFor: (omitted) => {
      const dropped = omitted.filter((item) => !item.id.startsWith("header:"));
      if (dropped.length === 0) return void 0;
      const seqs = dropped.flatMap((item) => item.sourceSeqs).sort((a, b) => a - b);
      const count = (pool) => dropped.filter((item) => item.pool === pool).length;
      const span = seqs.length === 0 ? "" : `\uFF08seqs ${seqs[0]}-${seqs.at(-1)}\uFF09`;
      const text2 = `#omitted: ${count("index")} \u884C\u7ED3\u679C\u3001${count("diagnostics")} \u6761\u8BCA\u65AD\u3001${count("requirements")} \u6761\u76EE\u6807\u672A\u5165\u68C0\u67E5\u70B9${span}\uFF0C\u53EF\u7528 #seq \u56DE\u67E5`;
      return { id: "omission:current", text: text2, cost: lineCost(text2), kind: "pointer", priority: 0, mandatory: false, dependsOn: [], sourceSeqs: seqs, coverage: [] };
    }
  });
  const selected = new Set(plan.selected.map((item) => item.id));
  const sections = [
    candidates.find((item) => item.id === "header:index").text,
    ...state.rows.filter((row) => selected.has(`row:${row.seq}`)).map(renderRow)
  ];
  const renderPool = (pool, header) => {
    const lines = candidates.filter((item) => item.pool === pool && !item.id.startsWith("header:") && selected.has(item.id)).sort((a, b) => (a.sourceSeqs[0] ?? -1) - (b.sourceSeqs[0] ?? -1));
    if (lines.length > 0) sections.push("", header, ...lines.map((item) => item.text));
  };
  renderPool("diagnostics", DIAGNOSTIC_HEAD);
  renderPool("requirements", REQUIREMENT_HEAD);
  sections.push(...oldOmissions);
  if (plan.omission) sections.push(plan.omission.text);
  const text = sections.join("\n").trim();
  const indexed = state.rows.filter((row) => selected.has(`row:${row.seq}`)).length;
  const tokens = estimateEntryTokens(text);
  if (tokens > limit) throw new Error(`index budget accounting exceeded its ${limit}-token cap (${tokens})`);
  return { text, stats: {
    results: state.rows.length,
    indexed,
    elided: state.rows.length - indexed,
    diagnostics: state.diagnostics.filter((_, index) => selected.has(`diagnostic:${index}`)).length,
    requirements: requirements.filter((_, index) => selected.has(`requirement:${index}`)).length,
    tokens
  } };
}

// src/ledger.ts
var WRITE_TOOLS2 = /* @__PURE__ */ new Set([
  "write",
  "edit",
  "apply_patch",
  "multi_edit",
  "create",
  "str_replace",
  "write_file"
]);
var PATH_ARG_KEYS = /* @__PURE__ */ new Set(["path", "file_path", "filePath", "file", "dir", "glob", "pattern"]);
var BAD_PATH = /[{}*<>|$"`;,]/;
var PATH_WIN = /[A-Za-z]:\\[^\s"'`)\]}]+/g;
var PATH_POSIX = /(?:^|[\s"'(=])(\/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.*@-]+){1,})/g;
var HARD_FAIL = /^(?:[A-Za-z]*Error:|error\[E?\d*\]|panic:|Traceback|fatal:|FAIL|FAILED|×|✗)|ENOENT|EACCES|EPERM|command not found|Permission denied|No such file|exit(?:ed)? (?:with )?code [1-9]|Segmentation fault|is not recognized|error TS\d+/i;
var FAIL_CHARS = 240;
var REQUIREMENT_CHARS = 160;
var REQUIREMENT_COUNT = 3;
var WRITE_HEAD = "## \u5199\u5165\u65F6\u95F4\u7EBF\uFF08\u6309 seq \u5347\u5E8F\uFF0C\u6700\u540E\u4E00\u6761\u5373\u6700\u540E\u4E00\u6B21\uFF09";
var REQUIREMENT_HEAD2 = "## \u7528\u6237\u8981\u6C42\uFF08\u539F\u8BDD\uFF0C\u6700\u540E\u4E00\u6761\u4E3A\u6700\u65B0\uFF09";
var DEFAULT_LEDGER_OPTIONS = {
  ledgerBudget: 656,
  timelineBudget: 438,
  atomChars: 150,
  anchors: true,
  kBudget: 0
};
var timelineLine = (entry) => `W ${entry.seq} ${entry.tool} ${entry.path}`;
function selectTimelineNewestFirst(entries, budget) {
  const unique = /* @__PURE__ */ new Map();
  for (const entry of entries) unique.set(`${entry.seq}:${entry.tool}:${entry.path}`, entry);
  const ordered = [...unique.values()].sort((left, right) => left.seq - right.seq || left.path.localeCompare(right.path));
  const selected = [];
  const selectedSourceKeys = /* @__PURE__ */ new Set();
  let used = countTokens(WRITE_HEAD);
  let truncatedLatest = false;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const entry = ordered[index];
    const cost = countTokens(timelineLine(entry)) + 1;
    if (selected.length === 0 && used + cost > budget) {
      let low = 1;
      let high = entry.path.length;
      let shortened = `${entry.path.slice(0, 1)}\u2026`;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const candidatePath = `${entry.path.slice(0, middle)}\u2026`;
        const candidateCost = countTokens(`W ${entry.seq} ${entry.tool} ${candidatePath}`) + 1;
        if (used + candidateCost <= budget) {
          shortened = candidatePath;
          low = middle + 1;
        } else high = middle - 1;
      }
      selected.push({ ...entry, path: shortened });
      selectedSourceKeys.add(`${entry.seq}:${entry.tool}:${entry.path}`);
      truncatedLatest = true;
      break;
    }
    if (used + cost > budget) break;
    selected.push(entry);
    selectedSourceKeys.add(`${entry.seq}:${entry.tool}:${entry.path}`);
    used += cost;
  }
  const omitted = ordered.filter((entry) => !selectedSourceKeys.has(`${entry.seq}:${entry.tool}:${entry.path}`));
  return { selected: selected.sort((a, b) => a.seq - b.seq || a.path.localeCompare(b.path)), omitted, truncatedLatest };
}
var collapse2 = (value) => value.replace(/\s+/g, " ").trim();
var clip2 = (value, cap) => value.length <= cap ? value : `${value.slice(0, Math.max(1, cap - 1))}\u2026`;
function isRealPath(candidate) {
  const path = candidate.trim();
  if (path.length < 8) return false;
  if (BAD_PATH.test(path)) return false;
  if (/[\\/]$/.test(path)) return false;
  if (path.includes("\\\\")) return false;
  const base = path.split(/[\\/]/).pop() ?? "";
  if (base.length < 6) return false;
  return /^[A-Za-z0-9_.\-]+$/.test(base);
}
var isTruncatedPath = (text, endIndex) => /^ [A-Za-z0-9][^\s]*[\\/]/.test(text.slice(endIndex));
var emptyBuckets = () => ({
  paths: /* @__PURE__ */ new Map(),
  fails: /* @__PURE__ */ new Map(),
  commands: /* @__PURE__ */ new Map()
});
var bump = (map, key, seq = -1) => {
  const current = map.get(key);
  const source = current?.seq !== void 0 && current.seq >= 0 ? seq >= 0 ? Math.min(current.seq, seq) : current.seq : seq;
  map.set(key, { count: (current?.count ?? 0) + 1, seq: source });
};
var blockText = (block) => {
  if (block.type === "text") return block.text ?? "";
  if (block.type === "tool-result") return (block.content ?? []).map(blockText).join("\n");
  return "";
};
var messageText = (message) => (message.content ?? []).map(blockText).filter((text) => text.length > 0).join("\n");
var parseArguments2 = (raw) => {
  if (raw === void 0 || raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};
function collectAtoms(nodes) {
  const buckets = emptyBuckets();
  for (const node of nodes) {
    const message = node.message;
    if (isCheckpointSource(message.source)) continue;
    for (const block of message.content ?? []) {
      if (block.type === "tool-call") {
        const args = parseArguments2(block.arguments);
        const command = args.command ?? args.cmd;
        if (typeof command === "string" && command.trim().length > 0) {
          bump(buckets.commands, collapse2(command), node.seq ?? -1);
        }
        for (const [key, value] of Object.entries(args)) {
          if (!PATH_ARG_KEYS.has(key)) continue;
          if (typeof value !== "string") continue;
          const path = value.trim();
          if (isRealPath(path)) bump(buckets.paths, path, node.seq ?? -1);
        }
      }
      const text = blockText(block);
      if (text.length === 0) continue;
      for (const match of text.matchAll(PATH_WIN)) {
        const candidate = match[0];
        const end = (match.index ?? 0) + candidate.length;
        if (candidate.length < 8 || !isRealPath(candidate)) continue;
        if (isTruncatedPath(text, end)) continue;
        bump(buckets.paths, candidate, node.seq ?? -1);
      }
      for (const match of text.matchAll(PATH_POSIX)) {
        const candidate = match[1];
        const end = (match.index ?? 0) + match[0].length;
        if (candidate.length < 8 || !isRealPath(candidate)) continue;
        if (isTruncatedPath(text, end)) continue;
        bump(buckets.paths, candidate, node.seq ?? -1);
      }
    }
    const isToolResult = message.role === "tool" || (message.content ?? []).some((block) => block.type === "tool-result");
    if (isToolResult) {
      for (const rawLine of messageText(message).split("\n")) {
        const trimmed = rawLine.trim();
        if (trimmed.length < 10) continue;
        if (!HARD_FAIL.test(trimmed)) continue;
        bump(buckets.fails, clip2(collapse2(trimmed), FAIL_CHARS), node.seq ?? -1);
      }
    }
  }
  return buckets;
}
function collectRequirements(nodes) {
  const requirements = selectCheckpointRequirements(mergeCheckpointRequirements([], collectRequirementStates(nodes.map((node, index) => ({
    seq: node.seq ?? index + 1,
    message: node.message
  })))), REQUIREMENT_COUNT, REQUIREMENT_CHARS);
  const bySource = /* @__PURE__ */ new Map();
  for (const requirement of requirements) {
    if (requirement.status !== "active" || requirement.kind === "revocation") continue;
    const values = bySource.get(requirement.sourceSeq) ?? [];
    values.push(requirement.text);
    bySource.set(requirement.sourceSeq, values);
  }
  return [...bySource.entries()].sort((left, right) => left[0] - right[0]).map(([, values]) => values.map(collapse2).join(" / "));
}
function collectTimeline(nodes) {
  const entries = [];
  for (const node of nodes) {
    for (const block of node.message.content ?? []) {
      if (block.type !== "tool-call") continue;
      const tool = block.name ?? "";
      if (!WRITE_TOOLS2.has(tool)) continue;
      const args = parseArguments2(block.arguments);
      const raw = args.path ?? args.file_path ?? args.filePath ?? args.file;
      if (typeof raw !== "string") continue;
      const path = raw.trim();
      if (path.length < 8 || !isRealPath(path)) continue;
      entries.push({ seq: node.seq, tool, path });
    }
  }
  return entries.sort((left, right) => left.seq - right.seq);
}
function parseLedger(text) {
  const result = {
    paths: [],
    fails: [],
    commands: [],
    requirements: [],
    timeline: []
  };
  const state = parseCheckpointState(text);
  for (const fact of state.facts) {
    if (fact.kind === "P" && isRealPath(fact.text)) result.paths.push(fact.text);
    if (fact.kind === "F") result.fails.push(fact.text);
    if (fact.kind === "C") result.commands.push(fact.text);
  }
  result.requirements = state.requirements.map((item) => item.text);
  if (text === void 0 || text.length === 0) return result;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const write = /^W\s+(-?\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (write !== null) {
      const [, seq, tool, path] = write;
      const value = path.trim();
      if (isRealPath(value) && Number.isSafeInteger(Number(seq)) && Number(seq) > 0) {
        result.timeline.push({ seq: Number(seq), tool, path: value });
      }
    }
  }
  return result;
}
function fill(state, items, cap) {
  let spent = 0;
  let added = 0;
  for (const item of items) {
    const line = item;
    if (state.seen.has(line)) continue;
    const cost = countTokens(line) + 1;
    if (state.used + cost > state.budget) {
      state.elided.add(line);
      continue;
    }
    if (cap !== void 0 && spent + cost > cap) {
      state.elided.add(line);
      continue;
    }
    state.seen.add(line);
    state.elided.delete(line);
    state.lines.push(line);
    state.used += cost;
    spent += cost;
    added += 1;
  }
  return added;
}
var K_HEAD = "## \u7ED3\u8BBA\u4E0E\u6570\u5B57\uFF08\u9010\u5B57\uFF0C\u52FF\u6539\u5199\uFF09";
var K_MEASURE = /tok|token|%|×|倍|\d{1,3}(?:,\d{3})+|\d+\s*条|\d+\s*行|\d+\s*次|\d+\s*字节|calls?|KB|MB|→|->|变成|涨|降到|从.{0,14}到/i;
var K_TRANSITION = /\d[\d,]*\s*(?:→|->|⇒|=>|升到|降到|涨到|变成)\s*\d[\d,]*/;
var K_VERDICT = /作废|结论|因此|所以|真正|必须|不能|其实|反而|正确理由|原因是|说明|意味着/;
var K_NOISE = /^[$>{}[\]|]|^\s*[-*]\s*$|console\.log|require\(|import |function |const |=>/;
var K_IDENTIFIER = /^[\w.$-]+(?:\s+[\w.$-]+){0,2}$/;
var K_LISTING = /\d{9,}/;
var K_PER_NODE = 8;
var K_LINE_CHARS = 200;
var kLetters = (line) => (line.match(/[A-Za-z\u4e00-\u9fa5]/g) ?? []).length;
function collectConclusions(nodes) {
  const textOf2 = (node) => (node.message.content ?? []).map(blockText).join("\n");
  const density = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    const numeric = textOf2(node).replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? [];
    for (const token of numeric) density.set(token, (density.get(token) ?? 0) + 1);
  }
  const seen = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const node of nodes) {
    for (const raw of textOf2(node).split(/\n|。|；|; /)) {
      const line = collapse2(raw);
      if (line.length < 12 || line.length > 240) continue;
      if (K_NOISE.test(line) || K_LISTING.test(line)) continue;
      if (K_IDENTIFIER.test(line) && !/[\u4e00-\u9fa5]/.test(line)) continue;
      if (kLetters(line) < 12) continue;
      const verdict = K_VERDICT.test(line);
      const numeric = line.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? [];
      const measured = K_MEASURE.test(line) && numeric.length > 0;
      if (!measured && !verdict) continue;
      const rare = numeric.filter((token) => token.length >= 2 && (density.get(token) ?? 0) <= 3).length;
      const transition = K_TRANSITION.test(line);
      const key = line.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
      if (key.length < 8 || seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        seq: node.seq,
        line: clip2(line, K_LINE_CHARS),
        score: (transition ? 6 : 0) + (verdict ? 3 : 0) + Math.min(rare, 2) * 2 + (measured ? 1 : 0)
      });
    }
  }
  candidates.sort((left, right) => right.score - left.score);
  const perNode = /* @__PURE__ */ new Map();
  const out = [];
  for (const candidate of candidates) {
    const count = perNode.get(candidate.seq) ?? 0;
    if (count >= K_PER_NODE) continue;
    perNode.set(candidate.seq, count + 1);
    out.push(candidate);
  }
  return out;
}
var byCount = (map) => [...map.entries()].sort((left, right) => right[1].count - left[1].count || right[1].seq - left[1].seq).map(([value, atom]) => ({ value, seq: atom.seq }));
var anchorOf = (marker, seq, options) => options.anchors && seq >= 0 ? `${marker}#${seq}` : marker;
function capLedgerSections(sections, omissions, limit) {
  const candidates = [];
  const blocks = [];
  for (const [sectionIndex, section2] of sections.entries()) {
    const [header, ...lines] = section2.split("\n");
    const headerId = `header:${sectionIndex}`;
    candidates.push({
      id: headerId,
      text: header,
      cost: estimateEntryTokens(`${header}

`),
      kind: "history",
      priority: 0,
      mandatory: false,
      dependsOn: [],
      sourceSeqs: [],
      coverage: []
    });
    const ids = [];
    for (const [lineIndex, line] of lines.entries()) {
      const id = `${sectionIndex}:${lineIndex}`;
      const seq = Number(/^(?:[PFC]#|K|W |U \(seq )(\d+)/u.exec(line)?.[1] ?? -1);
      const mandatory = line.startsWith("U ") && !/^U(?: \(seq \d+\))? \[goal\] /u.test(line);
      ids.push(id);
      candidates.push({
        id,
        text: line,
        cost: estimateEntryTokens(`${line}

`),
        kind: mandatory ? "constraint" : "history",
        priority: /^F[# ]/u.test(line) ? 1e4 : 1e3 + Math.max(seq, 0) / (Math.max(seq, 0) + 1),
        mandatory,
        dependsOn: [headerId],
        sourceSeqs: seq > 0 ? [seq] : [],
        coverage: []
      });
    }
    blocks.push({ header, ids });
  }
  if (omissions.length) candidates.push({
    id: "carried:omissions",
    text: omissions.join("\n"),
    cost: estimateEntryTokens(`${omissions.join("\n")}

`),
    kind: "pointer",
    priority: 0,
    mandatory: true,
    dependsOn: [],
    sourceSeqs: [],
    coverage: []
  });
  const plan = selectBudget(candidates, limit, { omissionFor: (omitted) => {
    const records = omitted.filter((item) => !item.id.startsWith("header:"));
    if (!records.length) return void 0;
    const seqs = records.flatMap((item) => item.sourceSeqs).sort((a, b) => a - b);
    const text2 = `#omitted: ${records.length} \u6761 ledger \u8BB0\u5F55\u672A\u5165\u68C0\u67E5\u70B9${seqs.length ? `\uFF08seqs ${seqs[0]}-${seqs.at(-1)}\uFF09` : ""}\uFF0C\u53EF\u7528 recall \u56DE\u67E5`;
    return {
      id: "omission:current",
      text: text2,
      cost: estimateEntryTokens(`${text2}

`),
      kind: "pointer",
      priority: 0,
      mandatory: false,
      dependsOn: [],
      sourceSeqs: seqs,
      coverage: []
    };
  } });
  const selected = new Map(plan.selected.map((item) => [item.id, item.text]));
  const rendered = blocks.flatMap((block) => {
    const lines = block.ids.filter((id) => selected.has(id)).map((id) => selected.get(id));
    return lines.length ? [[block.header, ...lines].join("\n")] : [];
  });
  rendered.push(...omissions);
  if (plan.omission) rendered.push(plan.omission.text);
  const text = rendered.join("\n\n");
  if (estimateEntryTokens(text) > limit) throw new Error(`ledger budget accounting exceeded its ${limit}-token cap`);
  return { text, elided: plan.omitted.filter((item) => !item.id.startsWith("header:")).length };
}
function renderLedger(nodes, options, previous) {
  nodes = nodes.filter((node) => !isCheckpointSource(node.message.source));
  const carried = parseLedger(previous);
  const carriedState = parseCheckpointState(previous);
  const fresh = collectAtoms(nodes);
  for (const fact of carriedState.facts) {
    if (fact.kind === "P" && isRealPath(fact.text)) bump(fresh.paths, fact.text, fact.seq);
    if (fact.kind === "F") bump(fresh.fails, fact.text, fact.seq);
    if (fact.kind === "C") bump(fresh.commands, fact.text, fact.seq);
  }
  const requirements = selectCheckpointRequirements(mergeCheckpointRequirements(
    carriedState.requirements,
    collectRequirementStates([...nodes].sort((left, right) => left.seq - right.seq))
  ), REQUIREMENT_COUNT, REQUIREMENT_CHARS);
  const factHead = "## \u5173\u952E\u4E8B\u5B9E\uFF08\u9010\u5B57\uFF0C\u52FF\u6539\u5199\uFF09";
  const state = {
    lines: [],
    used: countTokens(factHead),
    budget: options.ledgerBudget,
    seen: /* @__PURE__ */ new Set(),
    elided: /* @__PURE__ */ new Set()
  };
  const paths = byCount(fresh.paths).map(({ value, seq }) => `${anchorOf("P", seq, options)} ${value}`);
  const fails = byCount(fresh.fails).map(({ value, seq }) => `${anchorOf("F", seq, options)} ${clip2(value, options.atomChars)}`);
  const commands = byCount(fresh.commands).map(
    ({ value, seq }) => `${anchorOf("C", seq, options)} ${clip2(value, options.atomChars)}`
  );
  fill(state, fails, Math.round(options.ledgerBudget * 0.35));
  fill(state, paths, Math.round(options.ledgerBudget * 0.45));
  fill(state, commands, Math.round(options.ledgerBudget * 0.2));
  fill(state, paths, void 0);
  fill(state, fails, void 0);
  fill(state, commands, void 0);
  const writeHead = WRITE_HEAD;
  const timeline = [...new Map([...carried.timeline, ...collectTimeline(nodes)].map((entry) => [`${entry.seq}:${entry.tool}:${entry.path}`, entry])).values()].sort(
    (left, right) => left.seq - right.seq
  );
  const timelineSelection = selectTimelineNewestFirst(timeline, options.timelineBudget);
  const timelineLines = timelineSelection.selected.map(timelineLine);
  if (timelineSelection.omitted.length > 0) {
    const omittedSeqs = timelineSelection.omitted.map((entry) => entry.seq);
    const minSeq = Math.min(...omittedSeqs);
    const maxSeq = Math.max(...omittedSeqs);
    timelineLines.unshift(minSeq === maxSeq ? `W omitted: seq ${minSeq}` : `W omitted: seqs ${minSeq}-${maxSeq}`);
  }
  let timelineUsed = countTokens(writeHead) + timelineLines.reduce((sum, line) => sum + countTokens(line) + 1, 0);
  while (timelineUsed > options.timelineBudget && timelineSelection.selected.length > 1) {
    const removed = timelineSelection.selected.shift();
    if (removed !== void 0) timelineSelection.omitted.push(removed);
    timelineLines.splice(1, 1);
    const omittedSeqs = timelineSelection.omitted.map((entry) => entry.seq);
    const minSeq = Math.min(...omittedSeqs);
    const maxSeq = Math.max(...omittedSeqs);
    timelineLines[0] = minSeq === maxSeq ? `W omitted: seq ${minSeq}` : `W omitted: seqs ${minSeq}-${maxSeq}`;
    timelineUsed = countTokens(writeHead) + timelineLines.reduce((sum, line) => sum + countTokens(line) + 1, 0);
  }
  const requirementLines = [];
  for (const requirement of requirements) requirementLines.push(renderCheckpointRequirement(requirement));
  const sections = [];
  if (requirementLines.length > 0) sections.push([REQUIREMENT_HEAD2, ...requirementLines].join("\n"));
  if (state.lines.length > 0) sections.push([factHead, ...state.lines].join("\n"));
  if (timelineLines.length > 0) sections.push([writeHead, ...timelineLines].join("\n"));
  if (options.kBudget > 0) {
    const kLines = [];
    let kUsed = countTokens(K_HEAD);
    const conclusions = new Map(carriedState.facts.filter((fact) => fact.kind === "K").map((fact) => [fact.text, { seq: fact.seq, line: fact.text, score: 0 }]));
    for (const candidate of collectConclusions(nodes)) conclusions.set(candidate.line, candidate);
    for (const candidate of [...conclusions.values()].sort((a, b) => b.score - a.score || b.seq - a.seq)) {
      const line = `K${candidate.seq} ${candidate.line}`;
      const cost = countTokens(line) + 1;
      if (kUsed + cost > options.kBudget) continue;
      kLines.push(line);
      kUsed += cost;
    }
    if (kLines.length > 0) {
      kLines.sort((left, right) => Number(/\d+/.exec(left.slice(1))?.[0] ?? 0) - Number(/\d+/.exec(right.slice(1))?.[0] ?? 0));
      sections.push([K_HEAD, ...kLines].join("\n"));
    }
  }
  const omissions = [...new Set(carriedState.omissions)];
  const unbounded = [...sections, ...omissions].join("\n\n");
  const capped = options.maxTokens !== void 0 && estimateEntryTokens(unbounded) > options.maxTokens ? capLedgerSections(sections, omissions, options.maxTokens) : { text: unbounded, elided: 0 };
  const { text } = capped;
  const lines = text.split("\n");
  return {
    text,
    stats: {
      paths: lines.filter((line) => /^P(?:#\d+)? /u.test(line)).length,
      fails: lines.filter((line) => /^F(?:#\d+)? /u.test(line)).length,
      commands: lines.filter((line) => /^C(?:#\d+)? /u.test(line)).length,
      requirements: lines.filter((line) => line.startsWith("U ")).length,
      timeline: lines.filter((line) => /^W \d+ /u.test(line)).length,
      tokens: countTokens(text),
      elided: state.elided.size + capped.elided
    }
  };
}

// src/preview.ts
var call = (name, args) => ({
  type: "tool-call",
  name,
  arguments: JSON.stringify(args)
});
var SAMPLE_ROOT = "D:\\work\\api";
var MODULES = [
  "src/app.ts",
  "src/config.ts",
  "src/db/pool.ts",
  "src/http/server.ts",
  "src/http/router.ts",
  "src/http/middleware/auth.ts",
  "src/http/middleware/logger.ts",
  "src/http/middleware/timeout.ts",
  "src/http/routes/health.ts",
  "src/http/routes/orders.ts",
  "src/http/routes/users.ts",
  "src/jobs/warmup.ts",
  "src/jobs/cleanup.ts",
  "src/lib/clock.ts",
  "src/lib/errors.ts",
  "src/lib/metrics.ts",
  "src/lib/retry.ts",
  "src/lib/warmup-plan.ts",
  "src/lib/logger.ts",
  "src/store/orders.ts",
  "src/store/users.ts",
  "src/store/schema.ts",
  "src/types/api.ts",
  "src/types/domain.ts",
  "src/types/env.ts"
];
var LOG_HANDLERS = ["orders.create", "orders.list", "users.list", "health.check", "checkout.submit"];
var LOG_LINES = Array.from({ length: 26 }, (_, index) => {
  const handler = LOG_HANDLERS[index % LOG_HANDLERS.length];
  const status = index % 6 === 5 ? "502" : "200";
  const elapsed = index % 6 === 5 ? 30002 + index : 8 + index * 3;
  const minute = String(41 + Math.floor(index / 9)).padStart(2, "0");
  const second = String(index * 7 % 60).padStart(2, "0");
  return `2026-10-17T02:${minute}:${second}Z api-gateway[812] handler="${handler}" status=${status} elapsed=${elapsed}ms pool=idle`;
});
var TEST_CASES = [
  "routes/orders > creates an order with a warmup plan",
  "routes/orders > rejects a missing handler",
  "routes/orders > times out after warmup budget",
  "routes/users > lists users with pagination cursor",
  "routes/users > returns 404 for a deleted user",
  "routes/health > reports pool saturation",
  "jobs/warmup > skips routes without a plan",
  "jobs/warmup > records plan duration",
  "lib/retry > gives up after three attempts",
  "lib/warmup-plan > clamps a negative budget",
  "lib/warmup-plan > keeps an explicit zero budget"
];
var PREVIEW_SAMPLE = [
  {
    seq: 12,
    message: {
      role: "user",
      content: [{ type: "text", text: `\u751F\u4EA7\u73AF\u5883\u5076\u53D1 502\uFF0C\u6000\u7591 ${SAMPLE_ROOT}\\src\\http\\server.ts \u7684\u9884\u70ED\u903B\u8F91\u3002\u5148\u770B\u6784\u5EFA\u548C\u65E5\u5FD7\uFF0C\u518D\u51B3\u5B9A\u8981\u4E0D\u8981\u56DE\u6EDA\u4E0A\u4E00\u7248\u3002` }]
    }
  },
  {
    seq: 13,
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "\u5148\u8DD1\u4E00\u6B21\u6784\u5EFA\uFF0C\u786E\u8BA4\u662F\u4E0D\u662F\u7C7B\u578B\u9519\u8BEF\u5BFC\u81F4\u53D1\u5E03\u4EA7\u7269\u7F3A\u6587\u4EF6\u3002\u5173\u4E8E\u56DE\u6EDA\uFF1A\u4E0A\u4E00\u7248\u4E5F\u5E26\u7740\u540C\u6837\u7684\u9884\u70ED\u6539\u52A8\uFF0C\u6240\u4EE5\u56DE\u6EDA\u89E3\u51B3\u4E0D\u4E86\u6839\u56E0\uFF0C\u6211\u503E\u5411\u5148\u4FEE http/server.ts \u91CC\u7684\u8D85\u65F6\u5206\u652F\uFF0C\u628A\u56DE\u6EDA\u7559\u4F5C\u6700\u540E\u624B\u6BB5\u2014\u2014\u5B83\u7684\u4EE3\u4EF7\u662F\u4E22\u6389\u8FD9\u4E00\u7248\u4E09\u4E2A\u5DF2\u7ECF\u9A8C\u8BC1\u8FC7\u7684\u4FEE\u590D\u3002"
        },
        call("bash", { command: "pnpm -w run build --filter api" })
      ]
    }
  },
  {
    seq: 14,
    message: {
      role: "tool",
      content: [{
        type: "text",
        text: [
          "> api@1.8.2 build D:\\work\\api",
          "> tsc -p tsconfig.build.json",
          "",
          ...MODULES.map((file) => `[emit] ${file}`),
          "",
          "src/http/server.ts:214:18 - error TS2741: Property 'warmup' is missing in type",
          "  '{ path: string; method: HttpMethod; handler: Handler; }' but required in type",
          "  'RouteOptions'.",
          "",
          "src/http/server.ts:218:9 - note: declared here",
          "",
          "Found 1 error in src/http/server.ts:214",
          "ELIFECYCLE Command failed with exit code 1."
        ].join("\n")
      }]
    }
  },
  {
    seq: 15,
    message: {
      role: "assistant",
      content: [call("bash", { command: "kubectl logs deploy/api --since=10m | tail -40" })]
    }
  },
  {
    seq: 16,
    message: {
      role: "tool",
      content: [{ type: "text", text: LOG_LINES.join("\n") }]
    }
  },
  {
    seq: 17,
    message: {
      role: "assistant",
      content: [call("read", { path: `${SAMPLE_ROOT}\\src\\http\\server.ts`, offset: 190, limit: 60 })]
    }
  },
  {
    seq: 18,
    message: {
      role: "tool",
      content: [{
        type: "text",
        text: [
          "export interface RouteOptions {",
          "  path: string",
          "  method: HttpMethod",
          "  warmup: WarmupPlan",
          "  handler: Handler",
          "}",
          "",
          "const DEFAULT_BUDGET_MS = 2_500",
          "",
          "export function defaultPlan(): WarmupPlan {",
          "  return { budgetMs: DEFAULT_BUDGET_MS, concurrency: 4, retry: 1 }",
          "}",
          "",
          "export function route(options: RouteOptions): RouteEntry {",
          "  const plan = options.warmup ?? defaultPlan()",
          "  if (plan.budgetMs <= 0) throw new RangeError('budgetMs must be positive')",
          "  return { options, plan, key: `${options.method} ${options.path}` }",
          "}",
          "",
          "export function mount(router: Router, options: Omit<RouteOptions, 'warmup'>): RouteEntry {",
          "  // Pre-warm runs before the listener opens, so a cold pool cannot 502.",
          "  const entry = route({ ...options, warmup: defaultPlan() })",
          "  router.add(entry)",
          "  return entry",
          "}",
          "",
          "export function reserve(router: Router, options: RouteOptions): RouteEntry {",
          "  const entry = route(options)",
          "  router.add(entry)",
          "  return entry",
          "}"
        ].join("\n")
      }]
    }
  },
  {
    seq: 19,
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "\u62A5\u9519\u70B9\u662F 214 \u884C\uFF1A`mount()` \u7701\u7565\u4E86 `warmup` \u53C8\u628A\u5B83\u585E\u56DE `route()`\uFF0C\u7C7B\u578B\u5BF9\u4E0D\u4E0A\u3002\u6539\u6210\u663E\u5F0F\u4F20 `defaultPlan()`\uFF0C\u5E76\u8865\u4E00\u6761\u8D1F\u503C\u65AD\u8A00\u3002" },
        call("write", { path: `${SAMPLE_ROOT}\\src\\http\\server.ts` })
      ]
    }
  },
  {
    seq: 20,
    message: {
      role: "tool",
      content: [{
        type: "text",
        text: [
          "> api@1.8.2 test D:\\work\\api",
          "> vitest run --reporter=verbose",
          "",
          ...TEST_CASES.map((name, index) => ` \u2713 ${name} ${120 + index * 7}ms`),
          "",
          " Test Files  3 passed (3)",
          "      Tests  11 passed (11)",
          "   Duration  1.82s"
        ].join("\n")
      }]
    }
  },
  {
    seq: 21,
    message: {
      role: "assistant",
      content: [call("bash", { command: 'rg -n "warmup|budgetMs" src/http src/jobs' })]
    }
  },
  {
    seq: 22,
    message: {
      role: "tool",
      content: [{
        type: "text",
        text: [
          "src/http/server.ts:14:import { defaultPlan } from '../lib/warmup-plan.ts'",
          "src/http/server.ts:196:  warmup: WarmupPlan",
          "src/http/server.ts:214:  const plan = options.warmup ?? defaultPlan()",
          "src/http/server.ts:222:  const entry = route({ ...options, warmup: defaultPlan() })",
          "src/http/router.ts:88:  if (entry.plan.budgetMs <= 0) throw new RangeError(...)",
          "src/jobs/warmup.ts:31:  const budget = plan.budgetMs ?? DEFAULT_BUDGET_MS",
          "src/jobs/warmup.ts:47:  await Promise.all(batch.map((r) => warm(r, budget)))",
          "src/lib/warmup-plan.ts:9:export const DEFAULT_BUDGET_MS = 2_500",
          "src/lib/warmup-plan.ts:18:  if (budgetMs <= 0) throw new RangeError('budgetMs must be positive')"
        ].join("\n")
      }]
    }
  },
  {
    seq: 23,
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "\u8DEF\u7531\u8868\u5DF2\u7ECF\u5BF9\u9F50\uFF0C\u53EA\u5269 `routes.ts` \u91CC\u90A3\u4E09\u5904\u65E7\u8C03\u7528\u8FD8\u5728\u7528\u4E24\u53C2\u6570\u5F62\u5F0F\u3002" },
        call("write", { path: `${SAMPLE_ROOT}\\src\\http\\routes.ts` })
      ]
    }
  },
  {
    seq: 24,
    message: {
      role: "tool",
      content: [{ type: "text", text: "Error: ENOSPC no space left on device, write" }]
    }
  },
  {
    seq: 25,
    message: {
      role: "assistant",
      content: [{ type: "text", text: "\u4E09\u7C7B\u6539\u52A8\u90FD\u843D\u5730\u4E86\uFF0C\u4F46\u78C1\u76D8\u5199\u6EE1\uFF0C`dump/` \u76EE\u5F55\u5148\u6E05\u518D\u91CD\u8DD1\uFF1B\u56DE\u6EDA\u4E0D\u505A\u3002" }]
    }
  }
];
var toSide = (text) => ({
  tokens: countTokens(text),
  text,
  totalLines: text.split("\n").filter((line) => line.trim().length > 0).length
});
function renderPreview(options) {
  const messages = PREVIEW_SAMPLE.map((node) => node.message);
  const seqs = PREVIEW_SAMPLE.map((node) => node.seq);
  const sourceTokens = estimateMessagesTokens(messages);
  const cap = options.capFor(sourceTokens);
  const compiled = compileInstantRegion([...PREVIEW_SAMPLE], options.instant, cap);
  const compiledText = compileBlackholeSummary({
    messages,
    seqs,
    previousSummary: "",
    briefTranscript: joinInstantEntries(compiled.entries),
    maxTokens: cap
  });
  const ledgerText = renderLedger([...PREVIEW_SAMPLE], { ...options.ledger, maxTokens: cap }).text;
  const pending = [];
  const indexNodes = PREVIEW_SAMPLE.map(({ seq, message }) => {
    const content = message.content?.map((block, index) => {
      if (block.type !== "tool-call") return block;
      const id = `preview-${seq}-${index}`;
      pending.push(id);
      return { ...block, id };
    });
    return { seq, message: {
      ...message,
      content,
      ...message.role === "tool" ? { toolCallId: pending.shift() } : {}
    } };
  });
  const indexText = renderIndexCheckpoint(indexNodes, {
    ...options.index,
    ...autoIndexOptions(indexNodes, void 0, options.index),
    maxTokens: cap
  }).text;
  return {
    source: { tokens: sourceTokens, messages: messages.length },
    sides: {
      blackhole: toSide(compiledText),
      ledger: toSide(ledgerText),
      index: toSide(indexText)
    }
  };
}

// src/session-access.ts
import { deriveEventMessage } from "@deepseek-ai/dsh-session";
function readSessionEvents(session) {
  if (typeof session.snapshotEvents === "function") {
    try {
      const events = session.snapshotEvents();
      if (Array.isArray(events)) return events;
    } catch {
    }
  }
  return Array.isArray(session.events) ? session.events : [];
}
function deriveSessionMessage(session, event) {
  if (typeof session.deriveEventMessage === "function") {
    return session.deriveEventMessage(event);
  }
  try {
    return deriveEventMessage(event);
  } catch {
    return null;
  }
}

// src/mode-command.ts
import { mkdirSync, readFileSync as readFileSync2, rmSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join3 } from "node:path";
var MODE_COMMAND_NAME = "blackhole-mode";
var FALLBACK_MODES = ["instant", "instant-then-llm", "llm"];
var MODE_DESCRIPTIONS = {
  instant: "\u672C\u5730\u786E\u5B9A\u6027 VCC \u7F16\u8BD1\u5668\uFF08\u96F6\u6A21\u578B\u8C03\u7528\uFF0C(seq N) \u56DE\u8BFB\u6307\u9488\uFF09",
  "instant-then-llm": "\u5148\u672C\u5730\u7F16\u8BD1\uFF0C\u4EC5\u5F53\u7F16\u8BD1\u5668\u4E5F\u5931\u8D25\u65F6\u6539\u7528\u539F\u751F LLM \u6458\u8981",
  llm: "\u539F\u751F\u5355\u6B21 LLM \u6458\u8981\uFF08\u5B98\u65B9 dsh-compaction-basic \u884C\u4E3A\uFF09"
};
var FORMAT_DESCRIPTIONS = {
  blackhole: "VCC \u7F16\u8BD1\u6761\u76EE +(seq N) \u56DE\u8BFB\u6307\u9488\uFF08\u4FDD\u7559\u6563\u6587\uFF0C\u4E22\u5B57\u9762\u8DEF\u5F84\uFF09",
  ledger: "\u9010\u5B57\u539F\u5B50\u53F0\u8D26 P/F/C + \u5199\u5165\u65F6\u95F4\u7EBF\uFF08\u4FDD\u7559\u8DEF\u5F84\u4E0E\u5931\u8D25\u884C\uFF0C\u65E0\u6563\u6587\uFF09",
  index: "\u6BCF\u6761\u5DE5\u5177\u7ED3\u679C\u4E00\u884C #seq \u5730\u5740 + \u9010\u5B57\u8BCA\u65AD + \u7528\u6237\u8981\u6C42\uFF08\u65E0\u6563\u6587\uFF0C\u5168\u53EF\u56DE\u67E5\uFF09"
};
var USAGE = "\u7528\u6CD5\uFF1A[instant | instant-then-llm | llm | remote [on | off] | format [blackhole | ledger | index | default] [session] | reset]";
function parseModeCommandInput(rawInput) {
  const input = rawInput.trim().toLowerCase();
  if (input.length === 0) return { action: "status" };
  if (FALLBACK_MODES.includes(input)) {
    return { action: "mode", mode: input };
  }
  if (input === "reset") return { action: "reset" };
  if (input === "format" || input.startsWith("format ")) {
    const rest = input.slice("format".length).trim();
    if (rest.length === 0) return { action: "format", session: false, reset: false };
    const parts = rest.split(/\s+/);
    const head = parts[0] ?? "";
    const tail = parts.slice(1);
    const session = tail.includes("session");
    const unknown = tail.filter((token) => token !== "session");
    if (unknown.length > 0) {
      return {
        action: "invalid",
        message: `"format ${rest}" \u542B\u672A\u77E5\u53C2\u6570 ${JSON.stringify(unknown.join(" "))}\uFF1B\u53EA\u652F\u6301\u672B\u5C3E\u52A0 "session"`
      };
    }
    if (head === "default" || head === "reset" || head === "auto") {
      return { action: "format", session, reset: true };
    }
    if (CHECKPOINT_FORMATS.includes(head)) {
      return { action: "format", format: head, session, reset: false };
    }
    return {
      action: "invalid",
      message: `\u672A\u77E5\u683C\u5F0F ${JSON.stringify(head)}\uFF1B\u8BF7\u7528 ${CHECKPOINT_FORMATS.map((format) => `"format ${format}"`).join("\u3001")}`
    };
  }
  if (input === "remote" || input.startsWith("remote ")) {
    const argument = input.slice("remote".length).trim();
    if (argument.length === 0) return { action: "remote" };
    if (argument === "on") return { action: "remote", enabled: true };
    if (argument === "off") return { action: "remote", enabled: false };
    return {
      action: "invalid",
      message: `"remote ${argument}" \u4E0D\u662F\u5408\u6CD5\u53D6\u503C\uFF1B\u8BF7\u7528 "remote on" \u6216 "remote off"`
    };
  }
  return {
    action: "invalid",
    message: `\u672A\u77E5\u6A21\u5F0F ${JSON.stringify(rawInput.trim())}\uFF1B${USAGE}`
  };
}
var RUNTIME_MODE_FILE = "runtime-mode.json";
function runtimeModeFilePath(dir) {
  return join3(dir, RUNTIME_MODE_FILE);
}
function loadRuntimeModeOverride(dir) {
  if (dir === void 0 || dir.length === 0) return void 0;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync2(runtimeModeFilePath(dir), "utf8"));
  } catch {
    return void 0;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return void 0;
  const record = parsed;
  const override = {};
  const mode = record.fallbackMode;
  if (typeof mode === "string" && FALLBACK_MODES.includes(mode)) {
    override.fallbackMode = mode;
  }
  if (typeof record.remoteEnabled === "boolean") override.remoteEnabled = record.remoteEnabled;
  const format = record.format;
  if (typeof format === "string" && CHECKPOINT_FORMATS.includes(format)) {
    override.format = format;
  }
  const sessionFormats = record.sessionFormats;
  if (typeof sessionFormats === "object" && sessionFormats !== null && !Array.isArray(sessionFormats)) {
    const parsed2 = {};
    for (const [sessionId, value] of Object.entries(sessionFormats)) {
      if (typeof value === "string" && CHECKPOINT_FORMATS.includes(value)) {
        parsed2[sessionId] = value;
      }
    }
    if (Object.keys(parsed2).length > 0) override.sessionFormats = parsed2;
  }
  if (typeof record.savedAt === "string") override.savedAt = record.savedAt;
  return override.fallbackMode === void 0 && override.remoteEnabled === void 0 && override.format === void 0 && override.sessionFormats === void 0 ? void 0 : override;
}
function saveRuntimeModeOverride(dir, override) {
  if (dir === void 0 || dir.length === 0) return false;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync2(
      runtimeModeFilePath(dir),
      `${JSON.stringify({ savedAt: (/* @__PURE__ */ new Date()).toISOString(), ...override }, null, 2)}
`
    );
    return true;
  } catch {
    return false;
  }
}
function clearRuntimeModeOverride(dir) {
  if (dir === void 0 || dir.length === 0) return false;
  try {
    rmSync(runtimeModeFilePath(dir), { force: true });
    return true;
  } catch {
    return false;
  }
}
function statusText(controller, sessionId) {
  const mode = controller.getFallbackMode();
  const remote = controller.isRemoteEnabled() ? "\u5DF2\u542F\u7528" : "\u5DF2\u7981\u7528";
  const modeOverride = mode !== controller.getFallbackModeDefault() ? `\uFF08\u8FD0\u884C\u65F6\u8986\u76D6\uFF1B\u914D\u7F6E\u9ED8\u8BA4\uFF1A${controller.getFallbackModeDefault()}\uFF09` : "";
  const remoteOverride = controller.isRemoteEnabled() !== controller.isRemoteEnabledDefault() ? `\uFF08\u8FD0\u884C\u65F6\u8986\u76D6\uFF1B\u914D\u7F6E\u9ED8\u8BA4\uFF1A${controller.isRemoteEnabledDefault() ? "\u5DF2\u542F\u7528" : "\u5DF2\u7981\u7528"}\uFF09` : "";
  const format = controller.getFormat(sessionId);
  const formatDefault = controller.getFormatDefault();
  const formatOverride = format !== formatDefault ? `\uFF08\u8FD0\u884C\u65F6\u8986\u76D6\uFF1B\u914D\u7F6E\u9ED8\u8BA4\uFF1A${formatDefault}\uFF09` : "";
  const sessions = Object.entries(controller.listSessionFormats()).map(([sessionId2, format2]) => `${sessionId2.slice(0, 8)}=${format2}`).join(", ");
  const lines = [
    `\u56DE\u9000\u94FE\uFF1A${mode} \u2014 ${MODE_DESCRIPTIONS[mode]}${modeOverride}`,
    `\u8FDC\u7AEF Responses \u538B\u7F29\uFF1A${remote}${remoteOverride}\uFF08${controller.describeEndpoints()}\uFF09`,
    `\u68C0\u67E5\u70B9\u683C\u5F0F\uFF1A${format} \u2014 ${FORMAT_DESCRIPTIONS[format]}${formatOverride}`
  ];
  if (sessions.length > 0) lines.push(`\u4F1A\u8BDD\u7EA7\u683C\u5F0F\u8986\u76D6\uFF1A${sessions}`);
  lines.push(`\u5207\u6362\u5BF9\u672C DSH \u4E3B\u76EE\u5F55\u6301\u4E45\u751F\u6548\uFF1B/blackhole-mode reset \u6062\u590D\u914D\u7F6E\u9ED8\u8BA4\u3002${USAGE}`);
  return lines.join("\n");
}
function createModeCommand(controller) {
  return {
    name: MODE_COMMAND_NAME,
    description: "\u67E5\u770B\u6216\u5207\u6362 dsh-blackhole \u7684\u538B\u7F29\u7BA1\u7EBF\uFF08\u8FD0\u884C\u65F6\u751F\u6548\uFF09\u3002",
    input: { hint: "[instant | instant-then-llm | llm | remote [on | off] | format [blackhole | ledger | index | default] [session] | reset]" },
    handler: (invocation) => {
      const parsed = parseModeCommandInput(invocation.rawInput);
      const sessionId = invocation.agent?.session?.id;
      switch (parsed.action) {
        case "status":
          return { kind: "success", text: statusText(controller, sessionId) };
        case "mode": {
          controller.setFallbackMode(parsed.mode);
          return {
            kind: "success",
            text: `\u56DE\u9000\u94FE\u5DF2\u5207\u6362\u4E3A ${parsed.mode} \u2014 ${MODE_DESCRIPTIONS[parsed.mode]}\uFF1B\u8986\u76D6\u8DE8 DSH \u91CD\u542F\u4FDD\u7559\uFF08/blackhole-mode reset \u6E05\u9664\uFF09\u3002`
          };
        }
        case "format": {
          if (parsed.format === void 0 && !parsed.reset) {
            const current = controller.getFormat(parsed.session ? sessionId : void 0);
            const scope = parsed.session && sessionId !== void 0 ? `\uFF08\u672C\u4F1A\u8BDD ${sessionId.slice(0, 8)}\uFF09` : "\uFF08\u5168\u5C40\uFF09";
            return {
              kind: "success",
              text: `\u68C0\u67E5\u70B9\u683C\u5F0F${scope}\uFF1A${current} \u2014 ${FORMAT_DESCRIPTIONS[current]}\uFF08\u53EF\u5207 blackhole / ledger / index\uFF09\u3002`
            };
          }
          if (parsed.session) {
            if (sessionId === void 0) {
              return {
                kind: "error",
                text: '\u5F53\u524D\u4F1A\u8BDD\u6CA1\u6709\u53EF\u7528\u7684 session id\uFF0C\u65E0\u6CD5\u505A\u4F1A\u8BDD\u7EA7\u8986\u76D6\uFF1B\u53BB\u6389\u672B\u5C3E\u7684 "session" \u53EF\u6539\u5168\u5C40\u3002'
              };
            }
            controller.setFormat(parsed.reset ? void 0 : parsed.format, sessionId);
            return {
              kind: "success",
              text: parsed.reset ? `\u5DF2\u6E05\u9664\u672C\u4F1A\u8BDD ${sessionId.slice(0, 8)} \u7684\u683C\u5F0F\u8986\u76D6\uFF1B\u56DE\u5230\u5168\u5C40 ${controller.getFormat()}\u3002` : `\u672C\u4F1A\u8BDD ${sessionId.slice(0, 8)} \u7684\u68C0\u67E5\u70B9\u683C\u5F0F\u5DF2\u5207\u6362\u4E3A ${parsed.format} \u2014 ${FORMAT_DESCRIPTIONS[parsed.format]}\uFF1B\u4E0B\u4E00\u6B21\u538B\u7F29\u751F\u6548\uFF0C\u8DE8\u91CD\u542F\u4FDD\u7559\u3002`
            };
          }
          controller.setFormat(parsed.reset ? void 0 : parsed.format);
          return {
            kind: "success",
            text: parsed.reset ? `\u5DF2\u6E05\u9664\u5168\u5C40\u683C\u5F0F\u8986\u76D6\uFF1B\u56DE\u5230\u914D\u7F6E\u9ED8\u8BA4 ${controller.getFormatDefault()}\u3002` : `\u5168\u5C40\u68C0\u67E5\u70B9\u683C\u5F0F\u5DF2\u5207\u6362\u4E3A ${parsed.format} \u2014 ${FORMAT_DESCRIPTIONS[parsed.format]}\uFF1B\u4E0B\u4E00\u6B21\u538B\u7F29\u751F\u6548\uFF0C\u8DE8\u91CD\u542F\u4FDD\u7559\uFF08/blackhole-mode format default \u6E05\u9664\uFF09\u3002`
          };
        }
        case "remote": {
          if (parsed.enabled === void 0) {
            return {
              kind: "success",
              text: `\u8FDC\u7AEF Responses \u538B\u7F29\u5F53\u524D${controller.isRemoteEnabled() ? "\u5DF2\u542F\u7528" : "\u5DF2\u7981\u7528"}\uFF08${controller.describeEndpoints()}\uFF09\u3002`
            };
          }
          controller.setRemoteEnabled(parsed.enabled);
          return {
            kind: "success",
            text: parsed.enabled ? `\u8FDC\u7AEF Responses \u538B\u7F29\u5DF2\u91CD\u65B0\u542F\u7528\uFF08${controller.describeEndpoints()}\uFF09\uFF1B\u5339\u914D\u7684\u76EE\u6807\u5148\u8D70\u8FDC\u7AEF\uFF0C\u5931\u8D25\u540E\u843D\u5230${controller.getFallbackMode()}\u56DE\u9000\u3002` : `\u8FDC\u7AEF Responses \u538B\u7F29\u5DF2\u7981\u7528\uFF1B\u6240\u6709\u76EE\u6807\u6539\u7528${controller.getFallbackMode()}\u56DE\u9000\uFF0C\u76F4\u5230\u91CD\u65B0\u542F\u7528\u3002\u5207\u6362\u8DE8 DSH \u91CD\u542F\u4FDD\u7559\uFF1B\u672C\u5730\u68C0\u67E5\u70B9\u843D\u76D8\u65F6\u4F1A\u6E05\u9664\u5DF2\u6301\u4E45\u5316\u7684\u8FDC\u7AEF\u66FF\u6362\u5386\u53F2\u3002`
          };
        }
        case "reset": {
          controller.resetRuntimeMode();
          return {
            kind: "success",
            text: `\u8FD0\u884C\u65F6\u8986\u76D6\u5DF2\u6E05\u9664\uFF1B\u56DE\u5230\u914D\u7F6E\u9ED8\u8BA4\uFF08\u56DE\u9000\u94FE\uFF1A${controller.getFallbackMode()}\uFF0C\u8FDC\u7AEF Responses \u538B\u7F29${controller.isRemoteEnabled() ? "\u5DF2\u542F\u7528" : "\u5DF2\u7981\u7528"}\uFF09\u3002`
          };
        }
        default:
          return { kind: "error", text: parsed.message };
      }
    }
  };
}
function registerModeCommand(registry, controller) {
  return registry.register(createModeCommand(controller));
}

// src/hybrid.ts
var FALLBACK_MODES2 = /* @__PURE__ */ new Set(["instant", "instant-then-llm", "llm"]);
function resolveRegionSeqs(session, messages) {
  const idToSeq = /* @__PURE__ */ new Map();
  for (const event of readSessionEvents(session)) {
    if (typeof event.seq !== "number") continue;
    const message = deriveSessionMessage(session, event);
    if (message !== null && message !== void 0 && typeof message.id === "string") {
      idToSeq.set(message.id, event.seq);
    }
  }
  return messages.map((message) => idToSeq.get(message.id) ?? -1);
}
var RoutingCompactionEngine = class extends BasicCompactionEngine {
  static inject = ["llm", "tokenMeter", "sessions"];
  static Config = HybridCompactionConfigSchema;
  /** Validated endpoint registry. */
  endpoints;
  /** Optional per-session artifact store. */
  state;
  /** The plugin's own validated config (base fields live in `this.config`). */
  options;
  /** Effective fallback chain: config default with any persisted runtime override applied. */
  fallbackMode;
  /** Config-resolved fallback chain (what `/blackhole-mode reset` restores). */
  configFallbackMode;
  /**
   * Checkpoint body format: `blackhole` (VCC entries + `(seq N)` pointers),
   * `ledger` (verbatim P/F/C/W atoms) or `index` (one `#seq` row per tool
   * result + verbatim diagnostics). Orthogonal to the fallback chain.
   */
  format = "blackhole";
  /** Config-resolved format (what `/blackhole-mode reset` restores). */
  configFormat = "blackhole";
  /** Budgets for the ledger format. */
  ledgerOptions;
  /** Budgets for the index format. */
  indexOptions = DEFAULT_INDEX_OPTIONS;
  /** Per-session format override, keyed by session id; empty = follow `format`. */
  sessionFormats = /* @__PURE__ */ new Map();
  /** Remote Responses gate; `/blackhole-mode remote off` closes it, persistently. */
  remoteEnabled = true;
  /** Directory the sticky `/blackhole-mode` override file lives in, if resolvable. */
  modeStateDir;
  /** Public controller seam the `blackhole-commands` plugin reads via `ctx.compaction`. */
  modeController;
  /** Compiled local-compiler options. */
  compiler;
  /** Persisted Codex-style installation id, resolved lazily. */
  installationId;
  constructor(ctx, config = {}) {
    const {
      endpoints,
      timeoutMs,
      fallbackToLlm,
      stateDir,
      persistRemoteHistory,
      retainedMessageTokenBudget,
      fallbackMode,
      compileMaxTokens,
      checkpointScale,
      checkpointCap,
      textTokens,
      userTextTokens,
      toolCallTokens,
      includeReasoning,
      stripNoiseXml: stripNoiseXml2,
      noisePatterns,
      toolKeyFields,
      toolArgTools,
      hideTools,
      toolErrorChars,
      bashCap,
      collapseSkills,
      stripSelfTalk,
      mergeToolLines,
      toolsPerTurn,
      format,
      ledgerBudget,
      ledgerTimelineBudget,
      ledgerAtomChars,
      ledgerAnchors,
      ledgerKBudget,
      indexBudget,
      diagnosticsBudget,
      requirementBudget,
      requirementCount,
      failChars,
      requirementChars,
      ...baseConfig
    } = config;
    super(ctx, baseConfig);
    this.options = config;
    this.endpoints = resolveEndpoints(endpoints);
    const resolvedStateDir = persistRemoteHistory !== false ? stateDir?.trim() || defaultStateDir() : void 0;
    this.state = resolvedStateDir !== void 0 ? new RemoteCompactionStateStore(resolvedStateDir) : void 0;
    this.modeStateDir = stateDir?.trim() || defaultStateDir();
    if (this.state !== void 0) {
      ctx.provide("responsesCompactionReplay", this.state);
    }
    this.installationId = config.installationId !== void 0 ? config.installationId.trim() || void 0 : resolvedStateDir !== void 0 ? resolveInstallationId(resolvedStateDir) : void 0;
    const explicit = fallbackMode?.trim();
    if (explicit !== void 0 && explicit.length > 0 && !FALLBACK_MODES2.has(explicit)) {
      throw new Error(
        `fallbackMode must be one of "instant", "instant-then-llm", "llm"; got ${JSON.stringify(explicit)}`
      );
    }
    this.fallbackMode = explicit !== void 0 && explicit.length > 0 ? explicit : fallbackToLlm === false ? "instant" : "instant";
    this.configFallbackMode = this.fallbackMode;
    const explicitFormat = format?.trim();
    if (explicitFormat !== void 0 && explicitFormat.length > 0 && !CHECKPOINT_FORMATS.includes(explicitFormat)) {
      throw new Error(
        `format must be one of ${CHECKPOINT_FORMATS.join(", ")}; got ${JSON.stringify(explicitFormat)}`
      );
    }
    this.format = explicitFormat !== void 0 && explicitFormat.length > 0 ? explicitFormat : "blackhole";
    this.configFormat = this.format;
    this.ledgerOptions = {
      ledgerBudget: ledgerBudget ?? DEFAULT_LEDGER_OPTIONS.ledgerBudget,
      timelineBudget: ledgerTimelineBudget ?? DEFAULT_LEDGER_OPTIONS.timelineBudget,
      atomChars: ledgerAtomChars ?? DEFAULT_LEDGER_OPTIONS.atomChars,
      anchors: ledgerAnchors ?? DEFAULT_LEDGER_OPTIONS.anchors,
      kBudget: ledgerKBudget ?? DEFAULT_LEDGER_OPTIONS.kBudget
    };
    this.indexOptions = {
      indexBudget: indexBudget ?? DEFAULT_INDEX_OPTIONS.indexBudget,
      diagnosticsBudget: diagnosticsBudget ?? DEFAULT_INDEX_OPTIONS.diagnosticsBudget,
      requirementBudget: requirementBudget ?? DEFAULT_INDEX_OPTIONS.requirementBudget,
      requirementCount: requirementCount ?? DEFAULT_INDEX_OPTIONS.requirementCount,
      failChars: failChars ?? DEFAULT_INDEX_OPTIONS.failChars,
      requirementChars: requirementChars ?? DEFAULT_INDEX_OPTIONS.requirementChars
    };
    const modeOverride = loadRuntimeModeOverride(this.modeStateDir);
    if (modeOverride?.fallbackMode !== void 0) this.fallbackMode = modeOverride.fallbackMode;
    if (modeOverride?.remoteEnabled !== void 0) this.remoteEnabled = modeOverride.remoteEnabled;
    if (modeOverride?.format !== void 0) this.format = modeOverride.format;
    if (modeOverride?.sessionFormats !== void 0) {
      for (const [sessionId, value] of Object.entries(modeOverride.sessionFormats)) {
        if (CHECKPOINT_FORMATS.includes(value)) {
          this.sessionFormats.set(sessionId, value);
        }
      }
    }
    const noiseList = noisePatterns !== void 0 && noisePatterns.length > 0 ? noisePatterns : DEFAULT_NOISE_PATTERNS;
    this.compiler = {
      textTokens: textTokens ?? DEFAULT_INSTANT_OPTIONS.textTokens,
      userTextTokens: userTextTokens ?? DEFAULT_INSTANT_OPTIONS.userTextTokens,
      toolCallTokens: toolCallTokens ?? DEFAULT_INSTANT_OPTIONS.toolCallTokens,
      includeReasoning: includeReasoning ?? false,
      stripNoiseXml: stripNoiseXml2 ?? true,
      noisePatterns: compileNoisePatterns(noiseList),
      toolKeyFields: toolKeyFields !== void 0 && Object.keys(toolKeyFields).length > 0 ? toolKeyFields : DEFAULT_TOOL_KEY_FIELDS,
      // Explicit non-empty list = whitelist-only extraction; unset = extract
      // for every tool (pi-blackhole behavior, the default).
      toolArgTools: toolArgTools !== void 0 && toolArgTools.length > 0 ? toolArgTools : DEFAULT_INSTANT_OPTIONS.toolArgTools,
      hideTools: new Set(hideTools ?? []),
      toolErrorChars: toolErrorChars ?? DEFAULT_INSTANT_OPTIONS.toolErrorChars,
      bashCap: bashCap ?? DEFAULT_INSTANT_OPTIONS.bashCap,
      collapseSkills: collapseSkills ?? DEFAULT_INSTANT_OPTIONS.collapseSkills,
      stripSelfTalk: stripSelfTalk ?? DEFAULT_INSTANT_OPTIONS.stripSelfTalk,
      mergeToolLines: mergeToolLines ?? DEFAULT_INSTANT_OPTIONS.mergeToolLines,
      toolsPerTurn: toolsPerTurn ?? DEFAULT_INSTANT_OPTIONS.toolsPerTurn
    };
    this.compileMaxTokens = compileMaxTokens ?? 8192;
    this.checkpointScale = checkpointScale ?? 0.1;
    this.checkpointCap = checkpointCap ?? 65536;
    this.modeController = {
      getFallbackMode: () => this.fallbackMode,
      getFallbackModeDefault: () => this.configFallbackMode,
      setFallbackMode: (mode) => {
        if (!FALLBACK_MODES2.has(mode)) throw new Error(`invalid fallback mode: ${mode}`);
        this.fallbackMode = mode;
        this.persistModeOverride();
      },
      isRemoteEnabled: () => this.remoteEnabled,
      isRemoteEnabledDefault: () => true,
      setRemoteEnabled: (enabled) => {
        this.remoteEnabled = enabled;
        this.persistModeOverride();
      },
      getFormat: (sessionId) => (sessionId !== void 0 ? this.sessionFormats.get(sessionId) : void 0) ?? this.format,
      getFormatDefault: () => this.configFormat,
      setFormat: (format2, sessionId) => {
        if (format2 !== void 0 && !CHECKPOINT_FORMATS.includes(format2)) {
          throw new Error(`invalid checkpoint format: ${format2}`);
        }
        if (sessionId !== void 0) {
          if (format2 === void 0) this.sessionFormats.delete(sessionId);
          else this.sessionFormats.set(sessionId, format2);
        } else {
          this.format = format2 ?? this.configFormat;
        }
        this.persistModeOverride();
      },
      listSessionFormats: () => Object.fromEntries(this.sessionFormats),
      resetRuntimeMode: () => {
        clearRuntimeModeOverride(this.modeStateDir);
        this.fallbackMode = this.configFallbackMode;
        this.remoteEnabled = true;
        this.format = this.configFormat;
        this.sessionFormats.clear();
      },
      describeEndpoints: () => this.describeEndpoints()
    };
  }
  /** Token floor for the compiled checkpoint (scaled by the shadowed size). */
  compileMaxTokens;
  /** Checkpoint cap = max(compileMaxTokens, shadowed x scale), ceilinged at checkpointCap. */
  checkpointScale;
  /** Hard ceiling for the compiled checkpoint. */
  checkpointCap;
  /** Pick the endpoint serving this provider/model, exact provider first. */
  matchEndpoint(target) {
    const exact = this.endpoints.filter((endpoint) => endpoint.provider === target.provider);
    const wildcard = this.endpoints.filter((endpoint) => endpoint.provider === "*");
    for (const endpoint of [...exact, ...wildcard]) {
      if (globMatch(endpoint.model, target.model)) return endpoint;
    }
    return void 0;
  }
  /** One-line description of the configured remote endpoints (for /blackhole-mode). */
  describeEndpoints() {
    if (this.endpoints.length === 0) return "no endpoints configured";
    return this.endpoints.map((endpoint) => `${endpoint.provider}/${endpoint.model} \u2192 ${endpoint.label}`).join(", ");
  }
  /** Best-effort persist of the sticky /blackhole-mode override. */
  persistModeOverride() {
    const saved = saveRuntimeModeOverride(this.modeStateDir, {
      fallbackMode: this.fallbackMode,
      remoteEnabled: this.remoteEnabled,
      format: this.format,
      sessionFormats: this.sessionFormats.size > 0 ? Object.fromEntries(this.sessionFormats) : void 0
    });
    if (!saved) {
      this.ctx.logger.warn(
        "dsh-blackhole: runtime mode override could not be persisted; it resets on the next DSH start"
      );
    }
  }
  async summarize(input, agent, signal) {
    signal?.throwIfAborted();
    const format = this.resolveFormat(agent);
    if (format === "ledger" || format === "index") await this.state?.remove(agent.id);
    if (format === "ledger") {
      return this.ledgerSummarize(input, agent, signal);
    }
    if (format === "index") {
      return this.indexSummarize(input, agent, signal);
    }
    const target = conversationTarget(agent);
    if (target === void 0) {
      await this.state?.remove(agent.id);
      return this.instantSummarize(input, agent);
    }
    const endpoint = this.remoteEnabled ? this.matchEndpoint(target) : void 0;
    if (endpoint !== void 0) {
      const apiKey = endpoint.apiKey ?? (process.env[endpoint.apiKeyEnv] ?? "");
      if (apiKey.length === 0) {
        this.ctx.logger.warn(
          `hybrid compaction: endpoint ${endpoint.label} matched provider ${target.provider}/${target.model} but no API key found (${endpoint.apiKeyEnv}); using the local compiler`
        );
      } else {
        const attempt = await this.remoteSummarize({ endpoint, apiKey, target, input, agent, signal });
        if (attempt !== void 0) return attempt;
      }
    }
    await this.state?.remove(agent.id);
    switch (this.fallbackMode) {
      case "llm":
        return this.llmSummarize(input, agent, signal);
      case "instant-then-llm": {
        try {
          return await this.instantSummarize(input, agent);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.ctx.logger.warn(`hybrid compaction: local compiler failed (${message}); using the native LLM summarizer`);
          return this.llmSummarize(input, agent, signal);
        }
      }
      default:
        return this.instantSummarize(input, agent);
    }
  }
  /** One remote compaction attempt; `undefined` means "fall back". */
  async remoteSummarize(params) {
    const { endpoint, apiKey, target, input, agent, signal } = params;
    try {
      const items = await this.state?.prepareInput({
        sessionId: agent.id,
        provider: target.provider,
        model: target.model,
        trailingMessages: input.messages,
        endpoint: this.responsesUrl(endpoint.baseUrl)
      }) ?? dshMessagesToResponseItems(input.messages);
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
        timeoutMs: this.options.timeoutMs ?? 12e4,
        retainedMessageTokenBudget: this.options.retainedMessageTokenBudget ?? 2e4,
        installationId: this.options.installationId ?? this.installationId
      });
      const summaryText2 = result.summaryText.length > 0 ? result.summaryText : buildRemoteCompactionSummaryText({
        provider: target.provider,
        model: target.model,
        endpoint: endpoint.label
      });
      await this.state?.save({
        sessionId: agent.id,
        replacedAt: (/* @__PURE__ */ new Date()).toISOString(),
        provider: target.provider,
        model: target.model,
        endpoint: this.responsesUrl(endpoint.baseUrl),
        summaryText: summaryText2,
        replacementHistory: result.replacementHistory,
        details: result.details
      });
      this.ctx.logger.info(
        `hybrid compaction: remote summary for ${target.provider}/${target.model} via ${endpoint.label} (${summaryText2.length} chars, ${result.replacementHistory.length} replacement items)`
      );
      return {
        summary: [{ type: "text", text: summaryText2 }],
        provider: endpoint.label,
        model: target.model,
        usage: result.usage
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ctx.logger.warn(
        `hybrid compaction: remote attempt failed for ${endpoint.label} (${message}); falling back`
      );
      return void 0;
    }
  }
  responsesUrl(baseUrl) {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    if (trimmed.endsWith("/responses")) return trimmed;
    if (trimmed.endsWith("/v1")) return `${trimmed}/responses`;
    if (trimmed.endsWith("/codex")) return `${trimmed}/responses`;
    return `${trimmed}/v1/responses`;
  }
  /** Checkpoint format in effect for this agent (session override wins). */
  resolveFormat(agent) {
    const sessionId = agent.session?.id;
    return (sessionId !== void 0 ? this.sessionFormats.get(sessionId) : void 0) ?? this.format;
  }
  /**
   * Render both compression modes over the built-in sample region.
   *
   * The settings page shows this instead of describing the difference: the
   * demo runs the same two renderers a real compaction runs, with the live
   * compiler/ledger options, so it cannot advertise a format the engine no
   * longer emits. Read-only: no session, no storage, no network.
   */
  renderPreview() {
    return renderPreview({
      instant: this.compiler,
      ledger: this.ledgerOptions,
      index: this.indexOptions,
      capFor: (sourceTokens) => Math.min(
        this.checkpointCap,
        Math.max(this.compileMaxTokens, Math.floor(sourceTokens * this.checkpointScale))
      )
    });
  }
  /**
   * The verbatim-ledger branch: deterministic, zero LLM calls, and — unlike
   * the compiled branch — it carries paths and failure lines byte-for-byte.
   *
   * The trade-off is deliberate and measured: a ledger keeps 95.8% of paths and
   * 100% of hard failure lines at a 60x ratio, but it contains no prose at all,
   * so "why was X rejected" can only be answered through recall.
   */
  ledgerSummarize(input, agent, signal) {
    signal?.throwIfAborted();
    const session = agent.session;
    const seqs = resolveRegionSeqs(session, [...input.messages]);
    const nodes = [...input.messages].map((message, index) => ({
      seq: seqs[index] ?? -1,
      message
    }));
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message));
    const previous = previousCheckpointSummary([...input.messages]);
    const ledger = renderLedger(nodes, { ...this.ledgerOptions, maxTokens: this.localCheckpointCap(shadowedTokens) }, previous);
    if (ledger.text.trim().length === 0) {
      throw new Error("ledger format produced no content for the shadowed region");
    }
    const estimated = estimateMessagesTokens([
      { content: [{ type: "text", text: ledger.text }] }
    ]) + 64;
    if (estimated >= shadowedTokens) {
      throw new Error(
        `ledger checkpoint does not shrink the shadowed region (${estimated} >= ${shadowedTokens} tokens)`
      );
    }
    this.ctx.logger.info(
      `ledger compaction: ${ledger.stats.paths} paths / ${ledger.stats.fails} fails / ${ledger.stats.commands} commands / ${ledger.stats.requirements} requirements / ${ledger.stats.timeline} writes, ${ledger.stats.tokens} tokens (shadowed ${shadowedTokens}, ${ledger.stats.elided} atoms elided)`
    );
    return {
      summary: [{ type: "text", text: ledger.text }],
      provider: "ledger",
      model: "verbatim-atoms",
      rawOutput: [{ type: "text", text: ledger.text }]
    };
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
  indexSummarize(input, agent, signal) {
    signal?.throwIfAborted();
    const session = agent.session;
    const seqs = resolveRegionSeqs(session, [...input.messages]);
    const nodes = [...input.messages].map((message, index2) => ({
      seq: seqs[index2] ?? -1,
      message
    }));
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message));
    const previous = previousCheckpointSummary([...input.messages]);
    const index = renderIndexCheckpoint(nodes, {
      ...this.indexOptions,
      ...autoIndexOptions(nodes, previous, { ...this.indexOptions, requirementCount: this.options.requirementCount }),
      maxTokens: this.localCheckpointCap(shadowedTokens)
    }, previous);
    if (index.text.trim().length === 0) {
      throw new Error("index format produced no content for the shadowed region");
    }
    const estimated = estimateMessagesTokens([
      { content: [{ type: "text", text: index.text }] }
    ]) + 64;
    if (estimated >= shadowedTokens && index.stats.indexed > 0) {
      throw new Error(
        `index checkpoint does not shrink the shadowed region (${estimated} >= ${shadowedTokens} tokens)`
      );
    }
    this.ctx.logger.info(
      `index compaction: ${index.stats.indexed}/${index.stats.results} results indexed (${index.stats.elided} elided) / ${index.stats.diagnostics} diagnostics / ${index.stats.requirements} requirements, ${index.stats.tokens} tokens (shadowed ${shadowedTokens})`
    );
    return {
      summary: [{ type: "text", text: index.text }],
      provider: "index",
      model: "address-index",
      rawOutput: [{ type: "text", text: index.text }]
    };
  }
  /**
   * The local deterministic branch: compile the shadowed region with the
   * VCC-style compiler at zero LLM cost.
   */
  instantSummarize(input, agent) {
    const session = agent.session;
    const allSeqs = resolveRegionSeqs(session, [...input.messages]);
    const allNodes = [...input.messages].map((message, index) => ({
      seq: allSeqs[index] ?? -1,
      message
    }));
    const nodes = allNodes.filter((node) => !isCheckpointSource(node.message.source));
    const seqs = nodes.map((node) => node.seq);
    const shadowedTokens = estimateMessagesTokens(nodes.map((node) => node.message));
    const regionTokens = estimateMessagesTokens(allNodes.map((node) => node.message));
    const cap = Math.min(
      this.checkpointCap,
      Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale))
    );
    const compiled = compileInstantRegion(nodes, this.compiler, Number.MAX_SAFE_INTEGER);
    const text = compileBlackholeSummary({
      messages: nodes.map((node) => node.message),
      seqs,
      previousSummary: previousCheckpointSummary(
        [...input.messages]
      ),
      briefEntries: compiled.entries,
      maxTokens: cap
    });
    if (text.trim().length === 0) {
      throw new Error("instant compiler produced no content for the shadowed region");
    }
    const estimated = estimateMessagesTokens([{ content: [{ type: "text", text }] }]) + 64;
    if (estimated >= regionTokens && compiled.stats.tokens > 0) {
      throw new Error(
        `instant checkpoint does not shrink the shadowed region (${estimated} >= ${regionTokens} tokens)`
      );
    }
    if (compiled.capped) {
      this.ctx.logger.info(
        `hybrid compaction: local compiler capped the checkpoint at ${cap} tokens (shadowed ${shadowedTokens}, ${compiled.stats.elidedRows} rows elided)`
      );
    }
    return {
      summary: [{ type: "text", text }],
      provider: "instant",
      model: "vcc-compiler",
      rawOutput: [{ type: "text", text }]
    };
  }
  localCheckpointCap(shadowedTokens) {
    return Math.min(this.checkpointCap, Math.max(this.compileMaxTokens, Math.floor(shadowedTokens * this.checkpointScale)));
  }
  /** The native one-shot LLM branch (basic's summarizeWithLlm contract). */
  llmSummarize(input, agent, signal) {
    return summarizeWithLlm(this.ctx, this.config, input, agent, signal);
  }
};

// src/responses-engine.ts
import { BasicCompactionEngine as BasicCompactionEngine2 } from "@deepseek-ai/dsh-compaction-basic";
var ResponsesCompactionEngine = class extends BasicCompactionEngine2 {
  static inject = ["llm", "tokenMeter", "sessions"];
  static Config = CompactionResponsesConfigSchema;
  /** Validated endpoint registry. */
  endpoints;
  /** Optional per-session artifact store. */
  state;
  /** The plugin's own validated config (base fields live in `this.config`). */
  options;
  /** Persisted Codex-style installation id, resolved lazily. */
  installationId;
  constructor(ctx, config = {}) {
    const {
      endpoints,
      timeoutMs,
      fallbackToLlm,
      stateDir,
      persistRemoteHistory,
      retainedMessageTokenBudget,
      ...baseConfig
    } = config;
    super(ctx, baseConfig);
    this.options = config;
    this.endpoints = resolveEndpoints(endpoints);
    const resolvedStateDir = persistRemoteHistory !== false ? stateDir?.trim() || defaultStateDir() : void 0;
    this.state = resolvedStateDir !== void 0 ? new RemoteCompactionStateStore(resolvedStateDir) : void 0;
    if (this.state !== void 0) ctx.provide("responsesCompactionReplay", this.state);
    this.installationId = config.installationId !== void 0 ? config.installationId.trim() || void 0 : resolvedStateDir !== void 0 ? resolveInstallationId(resolvedStateDir) : void 0;
  }
  /** Pick the endpoint serving this provider/model, exact provider first. */
  matchEndpoint(target) {
    const exact = this.endpoints.filter((endpoint) => endpoint.provider === target.provider);
    const wildcard = this.endpoints.filter((endpoint) => endpoint.provider === "*");
    for (const endpoint of [...exact, ...wildcard]) {
      if (globMatch(endpoint.model, target.model)) return endpoint;
    }
    return void 0;
  }
  /**
   * Summarize via Responses compaction v2 when an endpoint serves the routed
   * provider; otherwise (or on any failure) inherit the native LLM path.
   */
  async summarize(input, agent, signal) {
    const target = conversationTarget(agent);
    if (target === void 0) {
      await this.state?.remove(agent.id);
      return super.summarize(input, agent, signal);
    }
    const endpoint = this.matchEndpoint(target);
    if (endpoint === void 0) {
      await this.state?.remove(agent.id);
      return super.summarize(input, agent, signal);
    }
    const apiKey = endpoint.apiKey ?? (process.env[endpoint.apiKeyEnv] ?? "");
    if (apiKey.length === 0) {
      this.ctx.logger.warn(
        `responses compaction: endpoint ${endpoint.label} matched provider ${target.provider}/${target.model} but no API key found (${endpoint.apiKeyEnv}); falling back to the native summarizer`
      );
      await this.state?.remove(agent.id);
      return super.summarize(input, agent, signal);
    }
    const attempt = await this.remoteSummarize({
      endpoint,
      apiKey,
      target,
      input,
      agent,
      signal
    });
    if (attempt !== void 0) return attempt;
    await this.state?.remove(agent.id);
    if (this.options.fallbackToLlm === false) {
      throw new Error(
        `responses compaction failed for ${endpoint.label} and fallbackToLlm is false; the compaction was aborted instead of switching engines`
      );
    }
    return super.summarize(input, agent, signal);
  }
  /** One remote compaction attempt; `undefined` means "fall back". */
  async remoteSummarize(params) {
    const { endpoint, apiKey, target, input, agent, signal } = params;
    try {
      const items = await this.state?.prepareInput({
        sessionId: agent.id,
        provider: target.provider,
        model: target.model,
        trailingMessages: input.messages,
        endpoint: responsesEndpointUrl(endpoint.baseUrl)
      }) ?? dshMessagesToResponseItems(input.messages);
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
        timeoutMs: this.options.timeoutMs ?? 12e4,
        retainedMessageTokenBudget: this.options.retainedMessageTokenBudget ?? 2e4,
        installationId: this.options.installationId ?? this.installationId
      });
      const summaryText2 = result.summaryText.length > 0 ? result.summaryText : buildRemoteCompactionSummaryText({
        provider: target.provider,
        model: target.model,
        endpoint: endpoint.label
      });
      await this.state?.save({
        sessionId: agent.id,
        replacedAt: (/* @__PURE__ */ new Date()).toISOString(),
        provider: target.provider,
        model: target.model,
        endpoint: responsesEndpointUrl(endpoint.baseUrl),
        summaryText: summaryText2,
        replacementHistory: result.replacementHistory,
        details: result.details
      });
      this.ctx.logger.info(
        `responses compaction: remote summary for ${target.provider}/${target.model} via ${endpoint.label} (${summaryText2.length} chars, ${result.replacementHistory.length} replacement items)`
      );
      return {
        summary: [{ type: "text", text: summaryText2 }],
        provider: endpoint.label,
        model: target.model,
        usage: result.usage
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ctx.logger.warn(
        `responses compaction failed for ${endpoint.label} (${message}); falling back to the native summarizer`
      );
      return void 0;
    }
  }
};

// src/recall-output.ts
var utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
var MAX_RECALL_OUTPUT_BYTES = 50 * 1024;
var recallUtf8ByteLength = (text) => utf8Encoder?.encode(text).byteLength ?? text.length;
var clipRecallUtf8 = (text, maxBytes) => {
  if (!Number.isFinite(maxBytes)) return text;
  if (text.length <= maxBytes && recallUtf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = recallUtf8ByteLength(character);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
};
function capRecallOutput(text, note = "recall response truncated at 50KB; narrow the query or drill into a specific file.") {
  if (recallUtf8ByteLength(text) <= MAX_RECALL_OUTPUT_BYTES) return text;
  const suffix = `

... (${note})`;
  const clipped = clipRecallUtf8(text, Math.max(0, MAX_RECALL_OUTPUT_BYTES - recallUtf8ByteLength(suffix)));
  return `${clipped}${suffix}`;
}

// src/recall-regex.ts
var MAX_PATTERN_CHARS = 256;
var MAX_QUANTIFIERS = 2;
var MAX_QUANTIFIER_WIDTH = 32;
var isQuantifierStart = (character) => character === "*" || character === "+" || character === "?" || character === "{";
var hasUnsafeStructure = (pattern) => {
  if (/\\(?:[1-9][0-9]*|k<[^>]+>)/u.test(pattern)) return true;
  if (pattern.includes("(?")) return true;
  const groups = [];
  let inClass = false;
  let previousWasAtom = false;
  let previousWasQuantifier = false;
  let lastAtomGroup;
  let hasAlternation = false;
  let quantifierCount = 0;
  let unboundedQuantifierCount = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") {
      index += 1;
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (inClass) {
      if (character === "]") inClass = false;
      continue;
    }
    if (character === "[") {
      inClass = true;
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === "(") {
      if (pattern[index + 1] === "?") return true;
      groups.push({ hasQuantifier: false, hasAlternation: false });
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === ")") {
      const frame = groups.pop();
      if (frame === void 0) return true;
      const parent = groups.at(-1);
      if (parent !== void 0) {
        parent.hasQuantifier ||= frame.hasQuantifier;
        parent.hasAlternation ||= frame.hasAlternation;
      }
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = frame;
      continue;
    }
    if (character === "|") {
      hasAlternation = true;
      const frame = groups.at(-1);
      if (frame !== void 0) frame.hasAlternation = true;
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === "^" || character === "$") {
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (isQuantifierStart(character)) {
      if (character === "?" && previousWasQuantifier) continue;
      let consumed = 1;
      let unbounded = character === "*" || character === "+";
      if (character === "{") {
        const range = pattern.slice(index).match(/^\{(\d+)(?:,(\d*))?\}/u);
        if (range === null) {
          previousWasAtom = true;
          previousWasQuantifier = false;
          lastAtomGroup = void 0;
          continue;
        }
        const minimum = Number(range[1]);
        const upper = range[2];
        const hasComma = range[0].includes(",");
        const maximum = !hasComma ? minimum : upper === "" ? void 0 : Number(upper);
        if (minimum > MAX_QUANTIFIER_WIDTH || maximum === void 0 || maximum > MAX_QUANTIFIER_WIDTH || maximum - minimum > MAX_QUANTIFIER_WIDTH) return true;
        consumed = range[0].length;
        unbounded = false;
      }
      if (!previousWasAtom || previousWasQuantifier) return true;
      if (lastAtomGroup !== void 0 && (lastAtomGroup.hasQuantifier || lastAtomGroup.hasAlternation)) return true;
      quantifierCount += 1;
      if (unbounded) unboundedQuantifierCount += 1;
      const frame = groups.at(-1);
      if (frame !== void 0) frame.hasQuantifier = true;
      previousWasQuantifier = true;
      previousWasAtom = true;
      index += consumed - 1;
      continue;
    }
    previousWasAtom = true;
    previousWasQuantifier = false;
    lastAtomGroup = void 0;
  }
  if (inClass || groups.length > 0) return true;
  if (hasAlternation && unboundedQuantifierCount > 0) return true;
  if (unboundedQuantifierCount > 1 && quantifierCount > 1) return true;
  if (quantifierCount > MAX_QUANTIFIERS) return true;
  return false;
};
var termsFromQuery = (query) => query.replace(/^\/(.*)\/[a-z]*$/i, "$1").match(/[\p{L}\p{N}_-]+/gu) ?? [];
function recallQueryTerms(query) {
  return termsFromQuery(query);
}
function recallRegexFromQuery(query) {
  const wrapped = query.match(/^\/(.+)\/([a-z]*)$/i);
  if (wrapped === null) return void 0;
  const pattern = wrapped[1];
  if (pattern.length > MAX_PATTERN_CHARS || hasUnsafeStructure(pattern)) return void 0;
  const rawFlags = wrapped[2].toLocaleLowerCase();
  const flags = rawFlags.length === 0 ? "i" : rawFlags.includes("i") ? rawFlags : `${rawFlags}i`;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return void 0;
  }
}

// src/recall-files.ts
var PATH_KEYS3 = ["path", "file_path", "filePath", "file", "filename", "target"];
var MUTATION_TOOL_NAMES = /* @__PURE__ */ new Set([
  "write",
  "edit",
  "multiedit",
  "write_file",
  "edit_file",
  "apply_patch",
  "patch",
  "writefile",
  "editfile",
  "applypatch",
  "create_file",
  "createfile",
  "replace_file",
  "replacefile",
  "str_replace",
  "strreplace",
  "insert_file",
  "overwrite_file",
  "update_file",
  "updatefile",
  "diff",
  "applydiff"
]);
var isRecallFileMutationTool = (name) => {
  if (typeof name !== "string") return false;
  const normalized2 = name.trim().toLocaleLowerCase();
  if (MUTATION_TOOL_NAMES.has(normalized2)) return true;
  return /(?:^|[/.:_-])(?:write|edit|patch|replace|create|update)(?:$|[/.:_-])/u.test(normalized2) || /(?:write|edit|patch|replace|create|update)(?:_?file)?$/u.test(normalized2);
};
var asRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
var parseArguments3 = (value) => {
  const record = asRecord(value);
  if (record !== void 0) return record;
  if (typeof value !== "string") return void 0;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return void 0;
  }
};
var normalizePath = (value) => value.trim().replaceAll("\\", "/");
var pathFromArguments = (args) => {
  for (const key of PATH_KEYS3) {
    if (typeof args[key] === "string" && args[key].trim().length > 0) {
      return normalizePath(args[key]);
    }
  }
  return void 0;
};
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isContentBearing = (args) => {
  if (typeof args.content === "string") return true;
  if (Array.isArray(args.edits) && args.edits.length > 0 && args.edits.every(isObject)) return true;
  if (typeof args.oldText === "string" && args.edits === void 0) return true;
  if (typeof args.newText === "string" && args.edits === void 0) return true;
  return false;
};
var formatContent = (args) => {
  const sections = [];
  if (typeof args.content === "string") sections.push(args.content);
  if (Array.isArray(args.edits)) {
    if (args.edits.length > 0) {
      sections.push(args.edits.map((edit, index) => {
        const record = isObject(edit) ? edit : {};
        const oldText = typeof record.oldText === "string" ? record.oldText : "";
        const newText = typeof record.newText === "string" ? record.newText : "";
        return `--- edit ${index + 1} ---
${oldText}
--- becomes ---
${newText}`;
      }).join("\n\n"));
    }
  } else {
    const oldText = typeof args.oldText === "string" ? args.oldText : "";
    const newText = typeof args.newText === "string" ? args.newText : "";
    if (oldText || newText) sections.push(`--- old ---
${oldText}
--- new ---
${newText}`);
  }
  return sections.join("\n\n") || "(empty file content)";
};
function extractRecallFileOperations(message) {
  const operations = [];
  for (const block of message.content ?? []) {
    if (block.type !== "tool-call") continue;
    if (!isRecallFileMutationTool(block.name)) continue;
    const args = parseArguments3(block.arguments);
    if (args === void 0 || !isContentBearing(args)) continue;
    const path = pathFromArguments(args);
    if (path === void 0) continue;
    operations.push({
      path,
      tool: typeof block.name === "string" && block.name.length > 0 ? block.name : "unknown",
      content: formatContent(args)
    });
  }
  return operations;
}
var utf8Encoder2 = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
var byteLength = (text) => utf8Encoder2?.encode(text).byteLength ?? text.length;
var clipUtf8 = (text, maxBytes) => {
  if (!Number.isFinite(maxBytes)) return text;
  if (text.length <= maxBytes && byteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = byteLength(character);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
};
var clipForSearch = (text, maxBytes = 10240) => {
  if (byteLength(text) <= maxBytes) return text;
  return clipUtf8(text, maxBytes);
};
var PREVIEW_LINES = 30;
var MAX_FILE_PAGE_LINES = 1e3;
var FILE_RESPONSE_RESERVE_BYTES = 2 * 1024;
var linesByteLength = (lines) => lines.reduce(
  (total, line, index) => total + byteLength(line) + (index === 0 ? 0 : 1),
  0
);
var capLines = (lines, maxBytes) => {
  const totalBytes = linesByteLength(lines);
  const parts = [];
  let usedBytes = 0;
  let completeLines = 0;
  let truncatedInsideLine = false;
  for (const line of lines) {
    const separatorBytes = parts.length === 0 ? 0 : 1;
    const requiredBytes = separatorBytes + byteLength(line);
    if (usedBytes + requiredBytes <= maxBytes) {
      parts.push(line);
      usedBytes += requiredBytes;
      completeLines += 1;
      continue;
    }
    if (parts.length === 0) {
      const clipped = clipUtf8(line, Math.max(0, maxBytes));
      parts.push(clipped);
      usedBytes = byteLength(clipped);
      truncatedInsideLine = byteLength(clipped) < byteLength(line);
    }
    break;
  }
  const text = parts.join("\n");
  return {
    text,
    omittedBytes: Math.max(0, totalBytes - byteLength(text)),
    completeLines,
    truncatedInsideLine
  };
};
function recallFileSearchText(operations) {
  return operations.map((operation) => clipForSearch(operation.content)).join("\n");
}
var snippetFor = (text, query, regex) => {
  if (regex !== void 0) {
    regex.lastIndex = 0;
    const match = regex.exec(text);
    regex.lastIndex = 0;
    if (match !== null) {
      const start2 = Math.max(0, match.index - 60);
      const end2 = Math.min(text.length, match.index + Math.max(1, match[0].length) + 60);
      return `${start2 > 0 ? "..." : ""}${text.slice(start2, end2)}${end2 < text.length ? "..." : ""}`;
    }
  }
  const terms = recallQueryTerms(query);
  const lowered = text.toLocaleLowerCase();
  const term = terms.find((candidate) => lowered.includes(candidate.toLocaleLowerCase()));
  if (term === void 0) return void 0;
  const index = lowered.indexOf(term.toLocaleLowerCase());
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + term.length + 60);
  return `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`;
};
function findRecallFileMatches(operations, query) {
  const regex = recallRegexFromQuery(query);
  const terms = recallQueryTerms(query).map((term) => term.toLocaleLowerCase());
  return operations.flatMap((operation) => {
    const searchable = clipForSearch(operation.content);
    const matched = regex !== void 0 ? (regex.lastIndex = 0, regex.test(searchable)) : terms.some((term) => searchable.toLocaleLowerCase().includes(term));
    if (!matched) return [];
    const matchingLines = searchable.split("\n").filter((line) => {
      if (regex !== void 0) {
        regex.lastIndex = 0;
        return regex.test(line);
      }
      const lowered = line.toLocaleLowerCase();
      return terms.some((term) => lowered.includes(term));
    });
    return [{
      path: operation.path,
      tool: operation.tool,
      lineCount: matchingLines.length,
      snippet: snippetFor(searchable, query, regex)
    }];
  });
}
var pathMatches = (path, pattern) => path.toLocaleLowerCase().includes(pattern.toLocaleLowerCase());
var MAX_OPERATION_LIST_ENTRIES = 100;
var listOperations = (seq, operations) => {
  const visible = operations.slice(0, MAX_OPERATION_LIST_ENTRIES);
  const lines = visible.map((operation) => `  [#${seq}:${operation.path}] ${operation.tool}(${operation.path})`);
  const omitted = operations.length - visible.length;
  if (omitted > 0) lines.push(`  ... ${omitted} more operations omitted; use a more specific path.`);
  return lines.join("\n");
};
var formatOperation = (operation, seq, options) => {
  const body = operation.content;
  const allLines = body.split("\n");
  const totalLines = allLines.length;
  const previewLimit = PREVIEW_LINES;
  const header = `File: ${operation.path}
Tool: ${operation.tool}`;
  const bodyBudget = Math.max(
    0,
    MAX_RECALL_OUTPUT_BYTES - byteLength(header) - FILE_RESPONSE_RESERVE_BYTES
  );
  if (options.full) {
    const capped2 = capLines(allLines, bodyBudget);
    if (capped2.omittedBytes > 0) {
      const continuation = capped2.truncatedInsideLine ? " The 50KB cap falls inside a line; line-based paging cannot continue within that line." : ` Use #${seq}:${operation.path}:${capped2.completeLines}:${previewLimit} to continue with paged lines.`;
      return `${header}

${capped2.text}

... (${capped2.omittedBytes} more bytes \u2014 file exceeds 50KB display limit.${continuation})`;
    }
    return `${header}

${body}`;
  }
  if (options.offset !== void 0) {
    const start = Math.max(0, options.offset);
    const maxLines = Math.min(
      MAX_FILE_PAGE_LINES,
      Math.max(1, options.limit ?? previewLimit)
    );
    const end = Math.min(start + maxLines, totalLines);
    const visible = allLines.slice(start, end);
    if (visible.length === 0) return `Offset ${start} is beyond file length ${totalLines}. Use #${seq}:${operation.path} for the first ${previewLimit} lines.`;
    const capped2 = capLines(visible, bodyBudget);
    const displayedLines = capped2.truncatedInsideLine ? 1 : capped2.completeLines;
    const displayedEnd = start + Math.max(1, displayedLines);
    let output = `${header}
Lines ${start + 1}-${displayedEnd} (of ${totalLines}):

${capped2.text}`;
    if (capped2.omittedBytes > 0) {
      output += capped2.truncatedInsideLine ? `

... (${capped2.omittedBytes} more bytes in this line range \u2014 the 50KB cap falls inside a line, so line-based paging cannot continue within that line.)` : `

... (${capped2.omittedBytes} more bytes in this line range.)`;
    }
    const nextOffset = capped2.omittedBytes > 0 ? start + capped2.completeLines : end;
    if (!capped2.truncatedInsideLine && nextOffset < totalLines) {
      output += `

--- Use #${seq}:${operation.path}:${nextOffset} or #${seq}:${operation.path}:${nextOffset}:${maxLines} for next ${maxLines} lines, #${seq}:${operation.path}:full for complete ---`;
    } else if (capped2.omittedBytes === 0 && start > 0) {
      output += "\n\n(End of file)";
    }
    return output;
  }
  const previewEnd = Math.min(previewLimit, totalLines);
  const capped = capLines(allLines.slice(0, previewEnd), bodyBudget);
  let note = "";
  if (capped.omittedBytes > 0) {
    note = capped.truncatedInsideLine ? `

... (${capped.omittedBytes} more bytes in the preview \u2014 the 50KB cap falls inside a line, so line-based paging cannot continue within that line.)` : `

... (${capped.omittedBytes} more bytes in the preview \u2014 use #${seq}:${operation.path}:${capped.completeLines}:${previewLimit} to continue.)`;
  } else if (totalLines > previewEnd) {
    note = `

...(${totalLines - previewEnd} more lines \u2014 use #${seq}:${operation.path}:full for complete content, or #${seq}:${operation.path}:${previewEnd} for next ${previewLimit} lines)`;
  }
  return `${header}

${capped.text}${note}`;
};
function parseRecallDrillDown(query) {
  const match = query.match(/^#(\d+):(.+?)(?::(full|\d+(?::\d+)?))?$/iu);
  if (!match) return void 0;
  const seq = Number(match[1]);
  if (!Number.isSafeInteger(seq) || seq < 0) return void 0;
  const pathPattern = match[2];
  const suffix = match[3];
  if (suffix?.toLocaleLowerCase() === "full") return { seq, pathPattern, full: true };
  if (suffix !== void 0) {
    const parts = suffix.split(":").map(Number);
    const offset = parts[0];
    const limit = parts[1];
    if (!Number.isSafeInteger(offset) || offset < 0) return void 0;
    if (limit !== void 0 && (!Number.isSafeInteger(limit) || limit < 1)) return void 0;
    return { seq, pathPattern, full: false, offset, ...limit === void 0 ? {} : { limit } };
  }
  return { seq, pathPattern, full: false };
}
function renderRecallFileDrillDown(seq, operations, drillDown) {
  let rendered;
  if (drillDown.pathPattern.toLocaleLowerCase() === "file") {
    if (operations.length === 0) rendered = `No file content found in entry #${seq}.`;
    else if (operations.length > 1) rendered = `Entry #${seq} has ${operations.length} file operations:
${listOperations(seq, operations)}

Use #${seq}:path to drill into a specific file.`;
    else rendered = formatOperation(operations[0], seq, drillDown);
  } else {
    const matched = operations.filter((operation) => pathMatches(operation.path, drillDown.pathPattern));
    if (matched.length === 0) rendered = `No file content found in entry #${seq} for "${drillDown.pathPattern}".`;
    else if (matched.length > 1) {
      const uniquePaths = new Set(matched.map((operation) => operation.path.toLocaleLowerCase()));
      if (uniquePaths.size === 1) {
        const combined = {
          path: matched[0].path,
          tool: `${matched.map((operation) => operation.tool).join(", ")} (${matched.length} operations)`,
          content: matched.map((operation, index) => `--- operation ${index + 1} ---
${operation.content}`).join("\n\n")
        };
        rendered = formatOperation(combined, seq, drillDown);
      } else {
        rendered = `Entry #${seq} has ${matched.length} file operations matching "${drillDown.pathPattern}":
${listOperations(seq, matched)}

Use #${seq}:<more-specific-path> to drill into a specific file.`;
      }
    } else rendered = formatOperation(matched[0], seq, drillDown);
  }
  const note = rendered.includes("cannot continue within that line") ? "file drill-down response truncated at 50KB; the cap falls inside a line, so line-based paging cannot continue within that line." : "file drill-down response truncated at 50KB; narrow the path or line range.";
  return capRecallOutput(rendered, note);
}

// src/recall-snippets.ts
var MAX_SNIPPETS = 3;
var CONTEXT_CHARS = 100;
var MAX_SNIPPET_CHARS = 320;
var snippet = (text, match) => {
  let start = Math.max(0, match.start - CONTEXT_CHARS);
  let end = Math.min(text.length, match.end + CONTEXT_CHARS, start + MAX_SNIPPET_CHARS);
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start])) start -= 1;
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end -= 1;
  return `${start > 0 ? "\u2026" : ""}${text.slice(start, end)}${end < text.length ? "\u2026" : ""}`;
};
function recallTranscriptSnippets(transcript, preview, query) {
  const regex = recallRegexFromQuery(query);
  if (regex !== void 0) {
    regex.lastIndex = 0;
    if (regex.test(preview)) return [];
    regex.lastIndex = 0;
    const match = regex.exec(transcript);
    return match === null || match[0].length === 0 ? [] : [snippet(transcript, { start: match.index, end: match.index + match[0].length })];
  }
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const phrase = literal.test(preview) ? null : literal.exec(transcript);
  const visible = new Set(recallQueryTerms(preview).map((term) => term.toLocaleLowerCase()));
  const missing = new Set(recallQueryTerms(query).map((term) => term.toLocaleLowerCase()).filter((term) => !visible.has(term)));
  const ranges = [];
  for (const match of missing.size === 0 ? [] : transcript.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if (!missing.delete(match[0].toLocaleLowerCase())) continue;
    const start = match.index, end = start + match[0].length;
    const previous = ranges.at(-1);
    if (previous !== void 0 && end - previous.start + CONTEXT_CHARS * 2 <= MAX_SNIPPET_CHARS) {
      previous.end = end;
    } else {
      ranges.push({ start, end });
    }
    if (missing.size === 0 || ranges.length === MAX_SNIPPETS) break;
  }
  if (phrase !== null && phrase[0].length > 0 && !ranges.some((range) => range.start <= phrase.index && range.end >= phrase.index + phrase[0].length)) {
    ranges.unshift({ start: phrase.index, end: phrase.index + phrase[0].length });
  }
  return ranges.slice(0, MAX_SNIPPETS).map((range) => snippet(transcript, range));
}

// src/recall.ts
var isOmMemoryId = (query) => /^[a-f0-9]{12}$/u.test((query ?? "").trim());
var OM_RECALL_TODO = "OM \u56DE\u8BFB\u5728 dsh-blackhole \u4E2D\u6682\u672A\u5B9E\u73B0\uFF1A12 \u4F4D observation/reflection ID \u5C1A\u672A\u5EFA\u7ACB\u7D22\u5F15\u3002\u8BF7\u4F7F\u7528 #N\u3001#N:path\uFF0C\u6216\u4EE5\u6587\u672C/\u6B63\u5219\u67E5\u8BE2\u8F6C\u5F55\u5185\u5BB9\u3002";
var PAGE_SIZE = 5;
var DEFAULT_RECENT = 25;
var USER_TEXT_PREVIEW_CHARS = 300;
var TOOL_RESULT_PREVIEW_CHARS = 200;
var TOOL_ARGS_PREVIEW_CHARS = 300;
var TOOL_ARGS_EXPANDED_CHARS = 2e3;
var SEARCH_BLOCK_CHARS = 10240;
var MAX_RESULT_ENTRIES = 100;
var MAX_EXPANSION_ENTRIES = 50;
var MAX_FILE_MATCH_NOTES = 100;
var PATH_KEYS4 = ["path", "file_path", "filePath", "file", "filename", "target"];
var FILE_CONTENT_KEYS = [
  "content",
  "contents",
  "edits",
  "oldText",
  "old_text",
  "newText",
  "new_text",
  "patch",
  "diff",
  "body",
  "source"
];
var recallIndexCache = /* @__PURE__ */ new WeakMap();
var transcriptCorpora = /* @__PURE__ */ new WeakMap();
var sessionRecallCaches = /* @__PURE__ */ new Map();
var rankingIndexes = /* @__PURE__ */ new WeakMap();
var rankingShapeCache = /* @__PURE__ */ new Map();
var entryIds = /* @__PURE__ */ new WeakMap();
var nextEntryId = 1;
var rankingShape = (entries, mode) => {
  const ids = entries.map((entry) => {
    let id = entryIds.get(entry);
    if (id === void 0) {
      id = nextEntryId++;
      entryIds.set(entry, id);
    }
    return id;
  });
  return `${mode}:${ids.join(",")}`;
};
var cacheIdentity = (session) => {
  const lineage = session.lineageId ?? (session.lineageSeqs === void 0 ? "*" : [...session.lineageSeqs].sort((a, b) => a - b).join(","));
  return `${session.sessionId ?? "object"}|${lineage}`;
};
var asRecord2 = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
var asText2 = (value) => typeof value === "string" ? value : "";
var sliceChars = (text, maxChars) => {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars);
  const trailingCodeUnit = text.charCodeAt(end - 1);
  if (trailingCodeUnit >= 55296 && trailingCodeUnit <= 56319) end -= 1;
  return text.slice(0, end);
};
var clipChars = (text, maxChars) => text.length <= maxChars ? text : `${sliceChars(text, maxChars)}\u2026`;
var flattenBlocks = (blocks, maxChars = Number.POSITIVE_INFINITY) => {
  const parts = [];
  let remaining = maxChars;
  for (const block of blocks ?? []) {
    if (remaining <= 0) break;
    const separatorChars = parts.length === 0 ? 0 : 1;
    const available = Math.max(0, remaining - separatorChars);
    let text = "";
    if (block.type === "text" || block.type === "reasoning") text = asText2(block.text);
    else if (block.type === "tool-result") text = flattenBlocks(block.content, available);
    else if (block.type === "image") text = "[image]";
    else if (block.type === "document") text = "[document]";
    if (!text) continue;
    const visible = sliceChars(text, available);
    if (!visible) break;
    parts.push(visible);
    remaining -= separatorChars + visible.length;
    if (visible.length < text.length) break;
  }
  return parts.join("\n");
};
var parseArgs = (value) => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  if (typeof value !== "string") return void 0;
  try {
    return asRecord2(JSON.parse(value));
  } catch {
    return void 0;
  }
};
var filePathFromBlock = (block) => {
  if (block.type !== "tool-call") return void 0;
  const args = parseArgs(block.arguments);
  if (args === void 0) return void 0;
  for (const key of PATH_KEYS4) {
    if (typeof args[key] === "string" && args[key].trim()) return args[key].replaceAll("\\", "/");
  }
  return void 0;
};
var searchArguments = (args, rendered, toolName) => {
  const mutationTool = isRecallFileMutationTool(toolName);
  if (args === void 0) {
    return mutationTool ? "[file arguments omitted; invalid tool-call JSON]" : rendered;
  }
  const projected = { ...args };
  let redacted = false;
  if (mutationTool) {
    const visibleKeys = new Set(PATH_KEYS4);
    for (const [key, value] of Object.entries(projected)) {
      if (visibleKeys.has(key) && typeof value === "string") continue;
      if (FILE_CONTENT_KEYS.includes(key) || typeof value === "string" || Array.isArray(value) || typeof value === "object") {
        projected[key] = "[file content indexed separately]";
        redacted = true;
      }
    }
  }
  return redacted ? JSON.stringify(projected) : rendered;
};
var displayArguments = (args, rendered, path, seq, toolName, limit = TOOL_ARGS_PREVIEW_CHARS) => {
  const indexed = searchArguments(args, rendered, toolName);
  const redaction = "[file content indexed separately]";
  const visible = path === void 0 ? indexed.replaceAll(redaction, "[file content omitted; no file path]") : indexed.replaceAll(redaction, `[file content omitted; use #${seq}:${path}]`);
  return clipChars(visible, limit);
};
var renderExpandedMessage = (message, seq) => {
  const role = message.role === "assistant" ? "assistant" : "user";
  const lines = [];
  const blocks = message.content ?? [];
  const callLines = /* @__PURE__ */ new Map();
  let reserved = 0;
  blocks.forEach((block, index) => {
    if (block.type !== "tool-call") return;
    const name = typeof block.name === "string" ? block.name : "unknown";
    const args = parseArgs(block.arguments);
    const path = filePathFromBlock(block);
    const argumentText = args === void 0 ? asText2(block.arguments) : JSON.stringify(args);
    const visibleArguments = displayArguments(args, argumentText, path, seq, name, TOOL_ARGS_EXPANDED_CHARS);
    const line = `* ${name}${visibleArguments ? ` ${visibleArguments}` : ""}`;
    callLines.set(index, line);
    reserved += recallUtf8ByteLength(line) + 1;
  });
  let proseBudget = Math.max(0, MAX_RECALL_OUTPUT_BYTES - Math.min(reserved, MAX_RECALL_OUTPUT_BYTES / 2));
  let remainingBytes = MAX_RECALL_OUTPUT_BYTES;
  const pushLine = (line, limit = remainingBytes) => {
    const separatorBytes = lines.length === 0 ? 0 : recallUtf8ByteLength("\n");
    const available = Math.max(0, Math.min(remainingBytes, limit) - separatorBytes);
    const visible = clipRecallUtf8(line, available);
    if (!visible) return false;
    lines.push(visible);
    remainingBytes -= separatorBytes + recallUtf8ByteLength(visible);
    return visible.length === line.length;
  };
  pushLine(`[${role}]`);
  for (const [index, block] of blocks.entries()) {
    if (remainingBytes <= 0) break;
    if (block.type === "text" || block.type === "reasoning") {
      const text = asText2(block.text).trim();
      if (!text) continue;
      const before = remainingBytes;
      const complete = pushLine(text, proseBudget);
      proseBudget = Math.max(0, proseBudget - (before - remainingBytes));
      if (!complete && proseBudget <= 0) continue;
      continue;
    }
    if (block.type === "tool-call") {
      const line = callLines.get(index);
      if (line !== void 0) pushLine(line);
      continue;
    }
    if (block.type === "tool-result") {
      const resultText = flattenBlocks(block.content, remainingBytes) || "(empty)";
      if (!pushLine(`[tool-result${block.isError ? " error" : ""}] ${resultText}`)) break;
      continue;
    }
    if ((block.type === "image" || block.type === "document") && !pushLine(`[${block.type}]`)) break;
  }
  pushLine(`(seq ${seq})`);
  return lines.join("\n");
};
var renderMessage = (message, seq) => {
  const role = message.role === "assistant" ? "assistant" : "user";
  const lines = [`[${role}]`];
  const searchLines = [`[${role}]`];
  const files = [];
  const toolCallIds = [];
  for (const block of message.content ?? []) {
    if (block.type === "text" || block.type === "reasoning") {
      const text2 = asText2(block.text).trim();
      if (text2) {
        lines.push(clipChars(text2, USER_TEXT_PREVIEW_CHARS));
        searchLines.push(clipChars(text2, SEARCH_BLOCK_CHARS));
      }
      continue;
    }
    if (block.type === "tool-call") {
      const name = typeof block.name === "string" ? block.name : "unknown";
      const args = parseArgs(block.arguments);
      const path = filePathFromBlock(block);
      if (path !== void 0) files.push(path);
      if (typeof block.id === "string") toolCallIds.push(block.id);
      const argumentText = args === void 0 ? asText2(block.arguments) : JSON.stringify(args);
      const indexedArguments = searchArguments(args, argumentText, name);
      const visibleArguments = displayArguments(args, argumentText, path, seq, name);
      lines.push(`* ${name}${visibleArguments ? ` ${visibleArguments}` : ""}`);
      searchLines.push(`* ${name}${indexedArguments ? ` ${clipChars(indexedArguments, SEARCH_BLOCK_CHARS)}` : ""}`);
      continue;
    }
    if (block.type === "tool-result") {
      const toolCallId = typeof block.toolCallId === "string" ? block.toolCallId : "";
      if (toolCallId) toolCallIds.push(toolCallId);
      const resultText = flattenBlocks(block.content, SEARCH_BLOCK_CHARS) || "(empty)";
      const resultPrefix = `[tool-result${block.isError ? " error" : ""}] `;
      lines.push(`${resultPrefix}${clipChars(resultText, TOOL_RESULT_PREVIEW_CHARS)}`);
      searchLines.push(`${resultPrefix}${clipChars(resultText, SEARCH_BLOCK_CHARS)}`);
      continue;
    }
    if (block.type === "image" || block.type === "document") {
      lines.push(`[${block.type}]`);
      searchLines.push(`[${block.type}]`);
    }
  }
  lines.push(`(seq ${seq})`);
  searchLines.push(`(seq ${seq})`);
  const text = lines.join("\n");
  const fileOperations = extractRecallFileOperations(message);
  const transcriptText = searchLines.join("\n");
  return {
    text,
    getExpandedText: () => renderExpandedMessage(message, seq),
    files: [.../* @__PURE__ */ new Set([...files, ...fileOperations.map((operation) => operation.path)])],
    fileOperations,
    searchText: `${transcriptText}
${recallFileSearchText(fileOperations)}`.trim(),
    transcriptText,
    toolCallIds: [...new Set(toolCallIds)]
  };
};
function buildRecallEntry(session, event) {
  if (!Number.isSafeInteger(event.seq)) return void 0;
  const message = session.deriveEventMessage(event);
  if (message === null) return void 0;
  const rendered = renderMessage(message, event.seq);
  let expandedText;
  const entry = {
    seq: event.seq,
    id: typeof message.id === "string" ? message.id : `seq-${event.seq}`,
    message,
    text: rendered.text,
    get expandedText() {
      expandedText ??= rendered.getExpandedText();
      return expandedText;
    },
    files: rendered.files,
    fileOperations: rendered.fileOperations,
    searchText: rendered.searchText,
    toolCallIds: rendered.toolCallIds
  };
  Object.defineProperty(entry, "expandedText", { enumerable: false });
  transcriptCorpora.set(entry, rendered.transcriptText);
  return entry;
}
function indexRecallSession(session) {
  const identity = cacheIdentity(session);
  const objectKey = session;
  const previous = session.sessionId === void 0 ? recallIndexCache.get(objectKey) : sessionRecallCaches.get(identity);
  const events = session.events.filter((event) => Number.isSafeInteger(event.seq));
  const latestSeq2 = events.reduce((latest, event) => Math.max(latest, event.seq), -1);
  const currentBySeq = new Map(events.map((event) => [event.seq, event]));
  const canAppend = previous !== void 0 && previous.identity === identity && events.length >= previous.eventBySeq.size && [...previous.eventBySeq.entries()].every(([seq, event]) => currentBySeq.get(seq) === event);
  const buildEntry = (event) => buildRecallEntry(session, event);
  if (canAppend && previous !== void 0) {
    if (events.length === previous.eventBySeq.size) return previous.entries;
    const oldEntries = previous.entries;
    const oldRanking = rankingIndexes.get(oldEntries);
    const appended = [];
    for (const event of events) {
      if (previous.eventBySeq.has(event.seq)) continue;
      const entry = buildEntry(event);
      if (entry !== void 0) {
        previous.entriesBySeq.set(event.seq, entry);
        appended.push(entry);
      }
      previous.eventBySeq.set(event.seq, event);
    }
    previous.entries = [...previous.entriesBySeq.values()].sort((a, b) => a.seq - b.seq);
    previous.latestSeq = latestSeq2;
    if (oldRanking !== void 0) {
      const next = /* @__PURE__ */ new Map();
      for (const [mode, index] of oldRanking) {
        const copy = {
          tokensBySeq: new Map(index.tokensBySeq),
          documentFrequency: new Map(index.documentFrequency),
          tokenCountBySeq: new Map(index.tokenCountBySeq),
          totalTokens: index.totalTokens
        };
        for (const entry of appended) addRankingEntry(copy, entry, mode);
        next.set(mode, copy);
        rankingShapeCache.set(rankingShape(previous.entries, mode), copy);
      }
      rankingIndexes.set(previous.entries, next);
    }
    return previous.entries;
  }
  const entriesBySeq = /* @__PURE__ */ new Map();
  const eventBySeq = /* @__PURE__ */ new Map();
  for (const event of events) {
    const entry = buildEntry(event);
    if (entry !== void 0) entriesBySeq.set(event.seq, entry);
    eventBySeq.set(event.seq, event);
  }
  const cache = {
    identity,
    entriesBySeq,
    eventBySeq,
    entries: [...entriesBySeq.values()].sort((a, b) => a.seq - b.seq),
    latestSeq: latestSeq2
  };
  recallIndexCache.set(objectKey, cache);
  if (session.sessionId !== void 0) {
    sessionRecallCaches.set(identity, cache);
    if (sessionRecallCaches.size > 64) sessionRecallCaches.delete(sessionRecallCaches.keys().next().value);
  }
  return cache.entries;
}
var normalizeQuery = (query) => (query ?? "").trim();
var parseEntryReference = (query) => {
  const match = query.match(/^#(\d+)$/u);
  if (match === null) return void 0;
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : void 0;
};
var termsOf = (query) => recallQueryTerms(query).map((term) => term.toLocaleLowerCase());
var corpusForMode = (entry, mode) => mode === "file" ? recallFileSearchText(entry.fileOperations) : entry.searchText;
function addRankingEntry(index, entry, mode) {
  const tokens = termsOf(corpusForMode(entry, mode));
  index.tokensBySeq.set(entry.seq, tokens);
  index.tokenCountBySeq.set(entry.seq, tokens.length);
  index.totalTokens += tokens.length;
  for (const term of new Set(tokens)) {
    index.documentFrequency.set(term, (index.documentFrequency.get(term) ?? 0) + 1);
  }
}
function rankingIndex(entries, mode) {
  const previous = rankingIndexes.get(entries)?.get(mode) ?? rankingShapeCache.get(rankingShape(entries, mode));
  if (previous !== void 0) return previous;
  const index = {
    tokensBySeq: /* @__PURE__ */ new Map(),
    documentFrequency: /* @__PURE__ */ new Map(),
    tokenCountBySeq: /* @__PURE__ */ new Map(),
    totalTokens: 0
  };
  for (const entry of entries) addRankingEntry(index, entry, mode);
  const modes = rankingIndexes.get(entries) ?? /* @__PURE__ */ new Map();
  modes.set(mode, index);
  rankingIndexes.set(entries, modes);
  rankingShapeCache.set(rankingShape(entries, mode), index);
  if (rankingShapeCache.size > 128) rankingShapeCache.delete(rankingShapeCache.keys().next().value);
  return index;
}
function rankRecallEntries(entries, query, mode = "hybrid") {
  const normalized2 = normalizeQuery(query);
  if (!normalized2) return [...entries];
  const regex = recallRegexFromQuery(normalized2);
  const corpusOf = (entry) => corpusForMode(entry, mode);
  if (regex !== void 0) return entries.filter((entry) => {
    regex.lastIndex = 0;
    return regex.test(corpusOf(entry));
  });
  const terms = [...new Set(termsOf(normalized2))];
  if (terms.length === 0) return [];
  const index = rankingIndex(entries, mode);
  const averageLength = entries.length === 0 ? 1 : index.totalTokens / entries.length;
  const scored = entries.map((entry, entryIndex) => {
    const corpus = corpusOf(entry);
    const tokens = index.tokensBySeq.get(entry.seq) ?? [];
    const counts = /* @__PURE__ */ new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const score = terms.reduce((total, term) => {
      const frequency = counts.get(term) ?? 0;
      if (frequency === 0) return total;
      const df = index.documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (entries.length - df + 0.5) / (df + 0.5));
      const lengthNorm = 1 + 0.75 * ((index.tokenCountBySeq.get(entry.seq) ?? tokens.length) / Math.max(1, averageLength) - 1);
      return total + idf * (frequency * 2.2 / (frequency + 1.2 * lengthNorm));
    }, 0) + (corpus.toLocaleLowerCase().includes(normalized2.toLocaleLowerCase()) ? 1 : 0);
    return { entry, score, index: entryIndex };
  });
  return scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.entry);
}
var touchedFilesOf = (entries) => {
  const files = /* @__PURE__ */ new Map();
  for (const entry of entries) for (const operation of entry.fileOperations) {
    const refs = files.get(operation.path) ?? [];
    const existing = refs.find((ref) => ref.seq === entry.seq);
    if (existing === void 0) refs.push({ seq: entry.seq, tools: /* @__PURE__ */ new Set([operation.tool]) });
    else existing.tools.add(operation.tool);
    files.set(operation.path, refs);
  }
  return [...files.entries()].map(([path, refs]) => ({
    path,
    refs: refs.map((ref) => ({ seq: ref.seq, tools: [...ref.tools] }))
  }));
};
var formatTouched = (entries, params) => {
  const files = touchedFilesOf(entries);
  if (files.length === 0) return { text: "No touched files found.", total: 0, page: 1, totalPages: 1, entrySeqs: [] };
  const requestedLimit = params.limit;
  const pageSize = typeof requestedLimit === "number" && Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(MAX_RESULT_ENTRIES, requestedLimit) : PAGE_SIZE;
  const explicitOffset = typeof params.offset === "number" && Number.isSafeInteger(params.offset) && params.offset >= 0 ? params.offset : void 0;
  const requestedPage = params.page;
  const page = explicitOffset === void 0 ? typeof requestedPage === "number" && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1 : Math.floor(explicitOffset / pageSize) + 1;
  const offset = explicitOffset ?? (page - 1) * pageSize;
  const totalPages = Math.max(1, Math.ceil(files.length / pageSize));
  const visible = files.slice(offset, offset + pageSize);
  const lines = visible.map((file) => {
    const refs = file.refs.map((ref) => `#${ref.seq} (${ref.tools.join(", ")})`).join(", ");
    return `- ${file.path} \u2014 ${refs}`;
  });
  const nextPage = offset + pageSize < files.length ? `
--- Use page:${page + 1} limit:${pageSize} or offset:${offset + pageSize} limit:${pageSize} for more files ---` : "";
  const entrySeqs = [...new Set(visible.flatMap((file) => file.refs.map((ref) => ref.seq)))];
  return {
    text: `Page ${page}/${totalPages} (${files.length} total files)

${lines.join("\n") || "No touched files on this page."}${nextPage}`,
    total: files.length,
    page,
    totalPages,
    entrySeqs
  };
};
function recallSession(session, params = {}) {
  const mode = params.mode ?? "hybrid";
  const query = normalizeQuery(params.query);
  if (isOmMemoryId(query)) {
    return { text: OM_RECALL_TODO, entries: [], total: 0, page: 1, totalPages: 1 };
  }
  if (mode !== "touched") {
    const exactSeq = parseEntryReference(query);
    const directDrillDown = parseRecallDrillDown(query);
    if (directDrillDown === void 0 && /^#\d+:/u.test(query)) {
      return {
        text: "Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.",
        entries: [],
        total: 0,
        page: 1,
        totalPages: 1
      };
    }
    const directSeq = exactSeq ?? directDrillDown?.seq;
    if (directSeq !== void 0) {
      if (params.scope !== "all" && session.lineageSeqs !== void 0 && !session.lineageSeqs.includes(directSeq)) {
        return { text: `Cannot expand indices outside the selected scope: ${directSeq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
      }
      const event = session.events.find((candidate) => candidate.seq === directSeq);
      const entry = event === void 0 ? void 0 : buildRecallEntry(session, event);
      if (entry === void 0) {
        return { text: `No source event found for seq ${directSeq}.`, entries: [], total: 0, page: 1, totalPages: 1 };
      }
      return {
        text: exactSeq !== void 0 ? capRecallOutput(`#${entry.seq}
${entry.expandedText}`) : renderRecallFileDrillDown(entry.seq, entry.fileOperations, directDrillDown),
        entries: [entry],
        total: 1,
        page: 1,
        totalPages: 1
      };
    }
  }
  const allEntries = indexRecallSession(session);
  const allowedSeqs = params.scope === "all" || session.lineageSeqs === void 0 ? void 0 : new Set(session.lineageSeqs);
  const scoped = allowedSeqs === void 0 ? allEntries : allEntries.filter((entry) => allowedSeqs.has(entry.seq));
  if (mode === "touched") {
    const touched = formatTouched(scoped, params);
    const entrySeqs = new Set(touched.entrySeqs);
    const entries = scoped.filter((entry) => entrySeqs.has(entry.seq)).slice(0, MAX_RESULT_ENTRIES);
    return {
      text: capRecallOutput(touched.text),
      entries,
      total: touched.total,
      page: touched.page,
      totalPages: touched.totalPages
    };
  }
  const entryReference = parseEntryReference(query);
  if (entryReference !== void 0) {
    const entry = scoped.find((candidate) => candidate.seq === entryReference);
    if (entry === void 0) {
      return { text: `Cannot expand indices outside the selected scope: ${entryReference}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
    }
    return {
      text: capRecallOutput(`#${entry.seq}
${entry.expandedText}`),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1
    };
  }
  const drillDown = parseRecallDrillDown(query);
  if (drillDown === void 0 && /^#\d+:/u.test(query)) {
    return {
      text: "Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.",
      entries: [],
      total: 0,
      page: 1,
      totalPages: 1
    };
  }
  if (drillDown !== void 0) {
    const entry = scoped.find((candidate) => candidate.seq === drillDown.seq);
    if (entry === void 0) {
      return { text: `Cannot expand indices outside the selected scope: ${drillDown.seq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
    }
    return {
      text: renderRecallFileDrillDown(entry.seq, entry.fileOperations, drillDown),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1
    };
  }
  const candidates = mode === "file" ? scoped.filter((entry) => entry.fileOperations.length > 0) : scoped;
  const ranked = query ? rankRecallEntries(candidates, query, mode) : candidates.slice(-DEFAULT_RECENT);
  const uniqueExpansionTargets = [...new Set(params.expand ?? [])];
  const expansionTargets = uniqueExpansionTargets.slice(0, MAX_EXPANSION_ENTRIES);
  const entriesBySeq = new Map(scoped.map((entry) => [entry.seq, entry]));
  const expanded = expansionTargets.flatMap((seq) => {
    const entry = entriesBySeq.get(seq);
    return entry === void 0 ? [] : [entry];
  });
  const merged = [...new Map([...ranked, ...expanded].map((entry) => [entry.seq, entry])).values()];
  const explicitOffset = Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset)) : void 0;
  const explicitLimit = Number.isFinite(params.limit) ? Math.min(MAX_RESULT_ENTRIES, Math.max(1, Math.floor(params.limit))) : void 0;
  const pageSize = explicitLimit ?? PAGE_SIZE;
  const requestedPage = params.page;
  const page = explicitOffset === void 0 ? typeof requestedPage === "number" && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1 : Math.floor(explicitOffset / pageSize) + 1;
  const offset = explicitOffset ?? (page - 1) * pageSize;
  const totalPages = Math.max(1, Math.ceil(merged.length / pageSize));
  const pagedEntries = merged.slice(offset, offset + pageSize);
  const allPageEntries = [...new Map([...expanded, ...pagedEntries].map((entry) => [entry.seq, entry])).values()];
  const pageEntries = allPageEntries.slice(0, MAX_RESULT_ENTRIES);
  const expandedSeqs = new Set(expanded.map((entry) => entry.seq));
  const expansionNotice = uniqueExpansionTargets.length > MAX_EXPANSION_ENTRIES ? `
--- Only the first ${MAX_EXPANSION_ENTRIES} explicit expansions are shown; narrow expand for the rest. ---` : "";
  const resultNotice = allPageEntries.length > MAX_RESULT_ENTRIES ? `
--- ${allPageEntries.length - MAX_RESULT_ENTRIES} page entries omitted by the ${MAX_RESULT_ENTRIES}-entry response bound; use paging or narrower expand. ---` : "";
  const header = query ? `${merged.length} matches${params.scope === "all" ? " (scope: all)" : ""}` : `Recent session entries${params.scope === "all" ? " (scope: all)" : ""}`;
  const nextPage = offset + pageSize < merged.length ? `
--- Use offset:${offset + pageSize} limit:${pageSize} for more results ---` : "";
  const decorated = pageEntries.map((entry) => {
    if (query && entry.fileOperations.length > 0) {
      Object.defineProperty(entry, "fileMatches", {
        configurable: true,
        enumerable: true,
        value: findRecallFileMatches(entry.fileOperations, query),
        writable: false
      });
    }
    return entry;
  });
  const fileNotes = (entry) => {
    if (entry.fileMatches === void 0 || entry.fileMatches.length === 0) return "";
    const visibleMatches = entry.fileMatches.slice(0, MAX_FILE_MATCH_NOTES);
    const omitted = entry.fileMatches.length - visibleMatches.length;
    return `
[file matches]
${visibleMatches.map((match) => `- ${match.path} (${match.tool}, ${match.lineCount} matching lines)${match.snippet === void 0 ? "" : `
  ${match.snippet}`}`).join("\n")}${omitted > 0 ? `
- ... ${omitted} more file matches omitted; narrow the query.` : ""}`;
  };
  const transcriptNotes = (entry) => {
    if (!query || mode === "file" || expandedSeqs.has(entry.seq)) return "";
    const transcript = transcriptCorpora.get(entry);
    const snippets = transcript === void 0 ? [] : recallTranscriptSnippets(transcript, entry.text, query);
    return snippets.length === 0 ? "" : `
[transcript matches; partial excerpts, use #${entry.seq} or expand for full context]
${snippets.join("\n[\u2026]\n")}`;
  };
  const text = capRecallOutput(`${header}

${decorated.map((entry) => `#${entry.seq}
${expandedSeqs.has(entry.seq) ? entry.expandedText : entry.text}${transcriptNotes(entry)}${fileNotes(entry)}`).join("\n\n") || "No matching session entries."}${nextPage}${expansionNotice}${resultNotice}`);
  return { text, entries: decorated, total: merged.length, page, totalPages };
}
var recallParameters = {
  query: { type: "string", description: "Plain keyword search; punctuation does not select regex. Use /pattern/i for regex. Search pages contain partial excerpts: #N or expand restores full context. #N:path drills file content with :full or :offset:limit. 12-char OM ids are TODO." },
  expand: { type: "array", items: { type: "integer" }, description: "Durable seq numbers to expand." },
  page: { type: "integer", description: "1-based result page." },
  offset: { type: "integer", description: "Zero-based result offset." },
  limit: { type: "integer", description: "Maximum results after offset." },
  scope: { type: "string", enum: ["lineage", "all"], description: "Search active lineage or all available session events." },
  mode: { type: "string", enum: ["hybrid", "file", "touched"], description: "Search transcript + file content, file content only, or aggregate touched files." }
};
var recallOutputSpec = {
  type: "object",
  additionalProperties: false,
  properties: {
    text: { type: "string", required: true, description: "Rendered recall response (UTF-8, size-capped)." }
  }
};
var recallQueryFromUnknown = (value) => {
  const record = asRecord2(value);
  if (record === void 0) return {};
  const positiveInteger = (candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : void 0;
  const nonNegativeInteger = (candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : void 0;
  const expand = Array.isArray(record.expand) ? record.expand.slice(0, MAX_EXPANSION_ENTRIES + 1).filter((candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0) : void 0;
  const page = positiveInteger(record.page);
  const offset = nonNegativeInteger(record.offset);
  const limit = positiveInteger(record.limit);
  const scope = record.scope === "lineage" || record.scope === "all" ? record.scope : void 0;
  const mode = record.mode === "hybrid" || record.mode === "file" || record.mode === "touched" ? record.mode : void 0;
  return {
    ...typeof record.query === "string" ? { query: record.query } : {},
    ...expand === void 0 ? {} : { expand },
    ...page === void 0 ? {} : { page },
    ...offset === void 0 ? {} : { offset },
    ...limit === void 0 ? {} : { limit },
    ...scope === void 0 ? {} : { scope },
    ...mode === void 0 ? {} : { mode }
  };
};
function createRecallTool(getSession) {
  return {
    name: "recall",
    description: "Search durable session history and recover compacted context, file operations, and earlier tool results.",
    parameters: recallParameters,
    output: {
      schema: recallOutputSpec,
      render: (_args, value) => {
        const rendered = asRecord2(value)?.text;
        return [{ type: "text", text: typeof rendered === "string" ? rendered : String(value) }];
      }
    },
    async execute(args, exec) {
      const session = getSession(exec);
      if (session === void 0) return { text: "No session is available for recall." };
      const result = recallSession(session, recallQueryFromUnknown(args));
      return { text: result.text };
    }
  };
}
function adaptRecallSession(session) {
  if (typeof session !== "object" || session === null) return void 0;
  const candidate = session;
  if (candidate.snapshotEvents === void 0 && !Array.isArray(candidate.events)) return void 0;
  return {
    events: readSessionEvents(candidate),
    deriveEventMessage: (event) => deriveSessionMessage(candidate, event),
    ...typeof candidate.id === "string" ? { sessionId: candidate.id } : {}
  };
}

// src/recall-tool.ts
import { defineTool } from "@deepseek-ai/dsh-tools";
function registerRecallTool(registry, getSession) {
  return registry.register(defineTool(createRecallTool(getSession)));
}

// src/recall-command.ts
var COMMAND_FLAGS = /(?:^|\s)(page:\d+|scope:(?:all|lineage)|mode:(?:hybrid|file|touched)|offset:\d+|limit:\d+)(?=\s|$)/giu;
function parseRecallCommandInput(rawInput) {
  const raw = rawInput.trim();
  const flags = [...raw.matchAll(COMMAND_FLAGS)].map((match) => match[1].toLocaleLowerCase());
  const query = raw.replace(COMMAND_FLAGS, " ").replace(/\s{2,}/gu, " ").trim();
  const find = (prefix) => flags.find((flag) => flag.startsWith(`${prefix}:`))?.slice(prefix.length + 1);
  const pageRaw = find("page");
  const offsetRaw = find("offset");
  const limitRaw = find("limit");
  const positiveInteger = (value) => {
    if (value === void 0) return void 0;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : void 0;
  };
  const nonNegativeInteger = (value) => {
    if (value === void 0) return void 0;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : void 0;
  };
  const page = positiveInteger(pageRaw);
  const offset = nonNegativeInteger(offsetRaw);
  const limit = positiveInteger(limitRaw);
  const scopeRaw = find("scope");
  const modeRaw = find("mode");
  return {
    ...query.length > 0 ? { query } : {},
    ...page === void 0 ? {} : { page },
    ...offset === void 0 ? {} : { offset },
    ...limit === void 0 ? {} : { limit },
    ...scopeRaw === "all" || scopeRaw === "lineage" ? { scope: scopeRaw } : {},
    ...modeRaw === "hybrid" || modeRaw === "file" || modeRaw === "touched" ? { mode: modeRaw } : {}
  };
}
var hasRecallSession = (value) => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value;
  return Array.isArray(candidate.events) && typeof candidate.deriveEventMessage === "function";
};
var RECALL_COMMAND_NAME = "blackhole-recall";
function createRecallCommand() {
  return {
    name: RECALL_COMMAND_NAME,
    description: "\u68C0\u7D22\u4F1A\u8BDD\u5386\u53F2\uFF0C\u56DE\u8BFB\u88AB\u538B\u7F29\u7684\u4E0A\u4E0B\u6587\u4E0E\u66F4\u65E9\u7684\u6587\u4EF6\u64CD\u4F5C\u3002",
    input: { hint: "<query> [page:N] [offset:N] [limit:N] [scope:all] [mode:file|touched]" },
    handler: async (invocation) => {
      const session = invocation.agent?.session;
      if (!hasRecallSession(session)) {
        return { kind: "error", text: "\u5F53\u524D\u6CA1\u6709\u53EF\u7528\u4E8E\u56DE\u8BFB\u7684\u4F1A\u8BDD\u3002" };
      }
      const params = parseRecallCommandInput(invocation.rawInput);
      if (isOmMemoryId(params.query)) return { kind: "success", text: OM_RECALL_TODO };
      return { kind: "success", text: recallSession(session, params).text };
    }
  };
}
function registerRecallCommand(registry) {
  return registry.register(createRecallCommand());
}

// src/routes.ts
var ROUTE_PREFIX = "/blackhole-mode";
var MAX_BODY_BYTES = 4096;
var FALLBACK_MODES3 = ["instant", "instant-then-llm", "llm"];
function readModeState(controller) {
  return {
    format: controller.getFormat(),
    formatDefault: controller.getFormatDefault(),
    fallbackMode: controller.getFallbackMode(),
    fallbackModeDefault: controller.getFallbackModeDefault(),
    remoteEnabled: controller.isRemoteEnabled(),
    remoteEnabledDefault: controller.isRemoteEnabledDefault(),
    sessionFormats: controller.listSessionFormats(),
    endpoints: controller.describeEndpoints()
  };
}
var sendJson = (response, status, body) => {
  const payload = `${JSON.stringify(body)}
`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload)
  });
  response.end(payload);
};
var readBody = async (request) => {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
};
var parseJsonObject = (text) => {
  if (text.trim().length === 0) return {};
  const parsed = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("request body must be a JSON object");
  }
  return parsed;
};
function createModeRoutes(controller, preview) {
  const state = () => readModeState(controller);
  return [
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/state`,
      handler: async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { ok: false, error: "use GET" });
          return;
        }
        sendJson(response, 200, { ok: true, state: state() });
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/preview`,
      handler: async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { ok: false, error: "use GET" });
          return;
        }
        try {
          sendJson(response, 200, { ok: true, preview: preview() });
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message });
        }
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/format`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let body;
        try {
          body = parseJsonObject(await readBody(request));
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        const raw = body.format;
        const format = raw === null || raw === void 0 ? void 0 : typeof raw === "string" && CHECKPOINT_FORMATS.includes(raw) ? raw : "invalid";
        if (format === "invalid") {
          sendJson(response, 400, {
            ok: false,
            error: `format must be one of ${CHECKPOINT_FORMATS.join(" / ")} or null`
          });
          return;
        }
        const session = body.session;
        if (session !== void 0 && (typeof session !== "string" || session.length === 0 || session.length > 200)) {
          sendJson(response, 400, { ok: false, error: "session must be a non-empty string" });
          return;
        }
        try {
          controller.setFormat(format, session);
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        sendJson(response, 200, { ok: true, state: state() });
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/chain`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let body;
        try {
          body = parseJsonObject(await readBody(request));
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        const raw = body.fallbackMode ?? body.mode;
        if (raw === null || raw === void 0) {
          controller.setFallbackMode(controller.getFallbackModeDefault());
          sendJson(response, 200, { ok: true, state: state() });
          return;
        }
        if (typeof raw !== "string" || !FALLBACK_MODES3.includes(raw)) {
          sendJson(response, 400, {
            ok: false,
            error: `fallbackMode must be one of ${FALLBACK_MODES3.join(" / ")} or null`
          });
          return;
        }
        try {
          controller.setFallbackMode(raw);
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        sendJson(response, 200, { ok: true, state: state() });
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/remote`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let body;
        try {
          body = parseJsonObject(await readBody(request));
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        const enabled = body.enabled;
        if (typeof enabled !== "boolean") {
          sendJson(response, 400, { ok: false, error: "enabled must be a boolean" });
          return;
        }
        controller.setRemoteEnabled(enabled);
        sendJson(response, 200, { ok: true, state: state() });
      }
    }
  ];
}
function registerModeRoutes(webServer, controller, preview) {
  const disposers = createModeRoutes(controller, preview).map((route) => webServer.register(route));
  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
      }
    }
  };
}
export {
  BLACKHOLE_RECALL_NOTE,
  BudgetSelectionError,
  CompactionResponsesConfigSchema,
  DEFAULT_ARG_TOOLS,
  DEFAULT_INDEX_OPTIONS,
  DEFAULT_INSTANT_OPTIONS,
  DEFAULT_LEDGER_OPTIONS,
  DEFAULT_NOISE_PATTERNS,
  DEFAULT_TOOL_KEY_FIELDS,
  HybridCompactionConfigSchema,
  INDEX_HARD_FAIL,
  MODE_COMMAND_NAME,
  OM_RECALL_TODO,
  PATH_KEYS,
  PREVIEW_SAMPLE,
  RECALL_COMMAND_NAME,
  ROUTE_PREFIX,
  RUNTIME_MODE_FILE,
  RemoteCompactionStateStore,
  ResponsesCompactionEngine,
  RoutingCompactionEngine,
  adaptRecallSession,
  autoIndexOptions,
  buildCompactionRequestBody,
  buildRemoteCompactionDetails,
  buildReplacementHistory,
  callResponsesCompactionV2,
  clearRuntimeModeOverride,
  collapseSkillText,
  collectAtoms,
  collectIndexRequirements,
  collectRequirementStates,
  collectRequirements,
  collectTimeline,
  compileBlackholeSummary,
  compileInstantRegion,
  compileNoisePatterns,
  compressBash,
  countTokens,
  createModeCommand,
  createModeRoutes,
  createRecallCommand,
  createRecallTool,
  RoutingCompactionEngine as default,
  deriveSessionMessage,
  dshMessageToResponseItems,
  dshMessagesToResponseItems,
  estimateEntryTokens,
  estimateMessagesTokens,
  extractRecallFileOperations,
  filterBlackholeNoise,
  findRecallFileMatches,
  firstLineOf,
  foldRequirements,
  indexRecallSession,
  isOmMemoryId,
  isRealPath,
  joinInstantEntries,
  loadRuntimeModeOverride,
  mapCompactionUsage,
  normalizeBlackholeMessages,
  parseCheckpointState,
  parseCompactionV2Events,
  parseLedger,
  parseModeCommandInput,
  parseRecallCommandInput,
  parseRecallDrillDown,
  parseRemoteCompactionDetails,
  parseRequirementText,
  parseSseData,
  parseToolArguments,
  pickToolKeyArg,
  previousCheckpointSummary,
  projectToolResultText,
  rankRecallEntries,
  readModeState,
  readSessionEvents,
  recallFileSearchText,
  recallSession,
  reconstructRemoteCompactionHistory,
  registerModeCommand,
  registerModeRoutes,
  registerRecallCommand,
  registerRecallTool,
  remoteCompactionModelKey,
  renderIndexCheckpoint,
  renderLedger,
  renderPreview,
  renderRecallFileDrillDown,
  resolveEndpoints,
  resolveRegionSeqs,
  responsesEndpointUrl,
  runtimeModeFilePath,
  sanitize,
  saveRuntimeModeOverride,
  selectBudget,
  selectTimelineNewestFirst,
  splitRequirementSentences,
  stripNoiseXml,
  stripSelfTalkPrefix,
  tokenize,
  toolSchemasToResponseTools,
  truncateTextTokens,
  truncateTokens
};
//# sourceMappingURL=index.js.map
