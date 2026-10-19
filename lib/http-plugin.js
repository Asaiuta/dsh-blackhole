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

// src/routes.ts
var ROUTE_PREFIX = "/blackhole-mode";
var MAX_BODY_BYTES = 4096;
var FALLBACK_MODES = ["instant", "instant-then-llm", "llm"];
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
        if (typeof raw !== "string" || !FALLBACK_MODES.includes(raw)) {
          sendJson(response, 400, {
            ok: false,
            error: `fallbackMode must be one of ${FALLBACK_MODES.join(" / ")} or null`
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

// src/http-plugin.ts
var name = "blackhole-http";
var inject = ["webServer", "compaction"];
function apply(ctx) {
  const host = ctx;
  const engine = host.compaction;
  host.effect(function* () {
    yield registerModeRoutes(host.webServer, engine.modeController, () => engine.renderPreview());
  }, "dsh-blackhole mode routes");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=http-plugin.js.map
