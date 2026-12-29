// src/om/limits.ts
var MEMORY_NUMBER_LIMITS = {
  observeAfterTokens: { min: 1, max: 1e6, initial: 8192 },
  reflectAfterTokens: { min: 1, max: 1e6, initial: 32768 },
  chunkMaxTokens: { min: 256, max: 131072, initial: 16384 },
  projectionMaxTokens: { min: 128, max: 65536, initial: 2048 },
  poolMaxTokens: { min: 256, max: 1e6, initial: 16384 },
  timeoutMs: { min: 100, max: 12e4, initial: 3e4 },
  retryDelayMs: { min: 0, max: 36e5, initial: 3e4 },
  maxBatchesPerRun: { min: 1, max: 8, initial: 2 }
};
var MEMORY_MODEL_OUTPUT = { min: 1, max: 65536, initial: 2048 };
var MEMORY_MAX_FALLBACKS = 4;
var MEMORY_NUMBER_KEYS = Object.keys(MEMORY_NUMBER_LIMITS);
var MEMORY_NUMBER_DEFAULTS = Object.fromEntries(
  MEMORY_NUMBER_KEYS.map((key) => [key, MEMORY_NUMBER_LIMITS[key].initial])
);

// src/om/config.ts
import z from "@deepseek-ai/schemastery";
var numberSchema = ({ min, max }) => z.number().step(1).min(min).max(max);
var modelSchema = z.object({ provider: z.string().required(), model: z.string().required(), maxTokens: numberSchema(MEMORY_MODEL_OUTPUT) });
var optionalModelSchema = z.union([z.const(null), modelSchema]).default(null);
var memoryObjectSchema = z.object({
  enabled: z.boolean(),
  model: optionalModelSchema,
  observerModel: optionalModelSchema,
  reflectorModel: optionalModelSchema,
  dropperModel: optionalModelSchema,
  fallbackModels: z.array(modelSchema),
  observeAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.observeAfterTokens),
  reflectAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.reflectAfterTokens),
  chunkMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.chunkMaxTokens),
  projectionMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.projectionMaxTokens),
  poolMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.poolMaxTokens),
  timeoutMs: numberSchema(MEMORY_NUMBER_LIMITS.timeoutMs),
  retryDelayMs: numberSchema(MEMORY_NUMBER_LIMITS.retryDelayMs),
  maxBatchesPerRun: numberSchema(MEMORY_NUMBER_LIMITS.maxBatchesPerRun),
  subagents: z.boolean()
});
var MemoryConfigSchema = z.union([z.const(null), memoryObjectSchema]).default(null);
function resolveMemoryConfig(config = {}) {
  if (config === null) config = {};
  if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error("memory must be an object");
  const allowed = new Set(Object.keys(memoryObjectSchema.dict));
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`unknown memory setting: ${key}`);
  const integer = (name2, value, fallback, min, max) => {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`memory.${name2} must be an integer between ${min} and ${max}`);
    return result;
  };
  const setting = (key) => {
    const { initial, min, max } = MEMORY_NUMBER_LIMITS[key];
    return integer(key, config[key], initial, min, max);
  };
  const boolean = (name2, value, fallback) => {
    if (value !== void 0 && typeof value !== "boolean") throw new Error(`memory.${name2} must be a boolean`);
    return value ?? fallback;
  };
  const route = (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some((key) => !["provider", "model", "maxTokens"].includes(key))) throw new Error("memory model must contain only provider, model and maxTokens");
    if (typeof value.provider !== "string" || !value.provider.trim() || value.provider.trim().length > 256 || typeof value.model !== "string" || !value.model.trim() || value.model.trim().length > 256) throw new Error("memory model provider and model must be non-empty identifiers of at most 256 characters");
    return Object.freeze({ provider: value.provider.trim(), model: value.model.trim(), maxTokens: integer("model.maxTokens", value.maxTokens, MEMORY_MODEL_OUTPUT.initial, MEMORY_MODEL_OUTPUT.min, MEMORY_MODEL_OUTPUT.max) });
  };
  if (config.fallbackModels !== void 0 && (!Array.isArray(config.fallbackModels) || config.fallbackModels.length > MEMORY_MAX_FALLBACKS)) throw new Error("memory.fallbackModels must contain at most four models");
  const shared = config.model == null ? [] : [route(config.model)];
  const fallbacks = (config.fallbackModels ?? []).map(route);
  const models = Object.fromEntries(["observer", "reflector", "dropper"].map((stage) => {
    const primary = config[`${stage}Model`];
    const candidates = [...primary == null ? [] : [route(primary)], ...shared, ...fallbacks];
    const seen = /* @__PURE__ */ new Set();
    const unique = candidates.filter((model) => {
      const key = `${model.provider}\0${model.model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [stage, Object.freeze(unique)];
  }));
  const enabled = boolean("enabled", config.enabled, false);
  if (enabled && models.observer.length === 0) throw new Error("enabled memory requires an explicit model or observerModel");
  return Object.freeze({
    enabled,
    models: Object.freeze(models),
    observeAfterTokens: setting("observeAfterTokens"),
    reflectAfterTokens: setting("reflectAfterTokens"),
    chunkMaxTokens: setting("chunkMaxTokens"),
    projectionMaxTokens: setting("projectionMaxTokens"),
    poolMaxTokens: setting("poolMaxTokens"),
    timeoutMs: setting("timeoutMs"),
    retryDelayMs: setting("retryDelayMs"),
    maxBatchesPerRun: setting("maxBatchesPerRun"),
    subagents: boolean("subagents", config.subagents, false)
  });
}

// src/om/settings.ts
var defaults = {
  enabled: false,
  model: null,
  observerModel: null,
  reflectorModel: null,
  dropperModel: null,
  fallbackModels: [],
  subagents: false,
  ...MEMORY_NUMBER_DEFAULTS
};
var keys = Object.keys(defaults);
var modelKeys = ["model", "observerModel", "reflectorModel", "dropperModel"];
function normalizeMemorySettings(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("memory settings must be a JSON object");
  const raw = value;
  if (Object.keys(raw).length !== keys.length || keys.some((key) => !Object.hasOwn(raw, key)) || Object.keys(raw).some((key) => !keys.includes(key))) throw new Error(`memory settings must contain only ${keys.join(", ")}`);
  for (const key of keys) {
    if (modelKeys.includes(key) || key === "fallbackModels") continue;
    const expected = key === "enabled" || key === "subagents" ? "boolean" : "number";
    if (typeof raw[key] !== expected) throw new Error(`memory.${key} must be a ${expected}`);
  }
  const model = (input) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("memory model must be a provider/model/maxTokens object");
    const route = input;
    if (!Object.hasOwn(route, "provider") || !Object.hasOwn(route, "model") || Object.keys(route).some((key) => !["provider", "model", "maxTokens"].includes(key)) || Object.hasOwn(route, "maxTokens") && typeof route.maxTokens !== "number") {
      throw new Error("memory model must contain only provider, model and optional maxTokens");
    }
    const resolved = resolveMemoryConfig({ model: route });
    return resolved.models.observer[0];
  };
  const routes = Object.fromEntries(modelKeys.map((key) => [key, raw[key] === null ? null : model(raw[key])]));
  if (!Array.isArray(raw.fallbackModels) || raw.fallbackModels.length > MEMORY_MAX_FALLBACKS) throw new Error("memory.fallbackModels must contain at most four models");
  const fallbackModels = Object.freeze(raw.fallbackModels.map(model));
  const result = { ...raw, ...routes, fallbackModels };
  resolveMemorySettings(result);
  return Object.freeze(result);
}
var DEFAULT_MEMORY_SETTINGS = normalizeMemorySettings(defaults);
function resolveMemorySettings(settings) {
  return resolveMemoryConfig({ ...settings, fallbackModels: [...settings.fallbackModels] });
}

// src/runtime-mode.ts
var COMPACTION_MODES = ["native", "blackhole", "ledger", "index"];
var DEFAULT_COMPACTION_SETTINGS = Object.freeze({
  roundInterval: 0,
  retainRounds: 1,
  summaryModel: null
});
function normalizeCompactionSettings(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("settings must be a JSON object");
  }
  const settings = value;
  if (Object.keys(settings).length !== 3 || Object.keys(settings).some((key) => !["roundInterval", "retainRounds", "summaryModel"].includes(key))) {
    throw new Error("settings must contain only roundInterval, retainRounds and summaryModel");
  }
  const integer = (name2, input, minimum, maximum) => {
    if (typeof input !== "number" || !Number.isSafeInteger(input) || input < minimum || input > maximum) {
      throw new Error(`${name2} must be an integer between ${minimum} and ${maximum}`);
    }
    return input;
  };
  const roundInterval = integer("roundInterval", settings.roundInterval, 0, 1e4);
  const retainRounds = integer("retainRounds", settings.retainRounds, 0, 1e4);
  let summaryModel = null;
  if (settings.summaryModel !== null) {
    const raw = settings.summaryModel;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("summaryModel must be null or a provider/model/maxTokens object");
    }
    const route = raw;
    if (Object.keys(route).length !== 3 || Object.keys(route).some((key) => !["provider", "model", "maxTokens"].includes(key))) {
      throw new Error("summaryModel must contain only provider, model and maxTokens");
    }
    const identifier = (name2, input) => {
      if (typeof input !== "string" || !input.trim() || input.trim().length > 256) {
        throw new Error(`${name2} must be a non-empty identifier of at most 256 characters`);
      }
      return input.trim();
    };
    summaryModel = Object.freeze({
      provider: identifier("summaryModel.provider", route.provider),
      model: identifier("summaryModel.model", route.model),
      maxTokens: integer("summaryModel.maxTokens", route.maxTokens, 1, 1e6)
    });
  }
  return Object.freeze({ roundInterval, retainRounds, summaryModel });
}
function isCompactionMode(value) {
  return typeof value === "string" && COMPACTION_MODES.includes(value);
}
var registryKey = Symbol.for("dsh-blackhole.compaction-mode.v3");
var processState = globalThis;
var stores = processState[registryKey] ??= /* @__PURE__ */ new Map();

// src/routes.ts
var ROUTE_PREFIX = "/blackhole-mode";
var MAX_BODY_BYTES = 4096;
function readModeState(controller, defaults2 = DEFAULT_COMPACTION_SETTINGS, memoryDefaults = DEFAULT_MEMORY_SETTINGS) {
  const settings = controller.getSettings();
  const memory = controller.getMemorySettings();
  return {
    mode: controller.getMode(),
    settings: settings ?? defaults2,
    settingsInherited: settings === null,
    memory: memory ?? memoryDefaults,
    memoryInherited: memory === null
  };
}
var sendJson = (response, status, body) => {
  if (response.destroyed) return;
  const payload = `${JSON.stringify(body)}
`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload)
  });
  response.end(payload);
};
async function readBody(request, maximum = MAX_BODY_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > maximum) throw new Error(`request body exceeds ${maximum} bytes`);
    chunks.push(buffer);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("request body must be a JSON object");
  return value;
}
async function validateMemoryModels(work) {
  let timer;
  try {
    await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("memory model validation timed out after 10 seconds")), 1e4);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
function createModeRoutes(controller, preview, options = {}) {
  const state = () => readModeState(controller, options.defaults?.(), options.memoryDefaults?.());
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
      path: `${ROUTE_PREFIX}/mode`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let body;
        try {
          body = await readBody(request);
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        if (!isCompactionMode(body.mode) || Object.keys(body).some((key) => key !== "mode")) {
          sendJson(response, 400, { ok: false, error: "body must contain only mode: native | blackhole | ledger | index" });
          return;
        }
        try {
          controller.setMode(body.mode);
          sendJson(response, 200, { ok: true, state: state() });
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message });
        }
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/settings`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let settings;
        try {
          const body = await readBody(request);
          settings = body.inherit === true && Object.keys(body).length === 1 ? null : normalizeCompactionSettings(body);
          if (settings?.summaryModel !== null && settings?.summaryModel !== void 0) {
            await options.validateSummaryModel?.(settings.summaryModel);
          }
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        try {
          controller.setSettings(settings);
          sendJson(response, 200, { ok: true, state: state() });
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message });
        }
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/memory`,
      handler: async (request, response) => {
        if (request.method !== "POST") {
          sendJson(response, 405, { ok: false, error: "use POST" });
          return;
        }
        let settings;
        try {
          const body = await readBody(request, 16384);
          settings = body.inherit === true && Object.keys(body).length === 1 ? null : normalizeMemorySettings(body);
          if (settings?.enabled === true && options.validateMemoryModel !== void 0) {
            const seen = /* @__PURE__ */ new Set();
            const models = [];
            for (const model of [
              settings.model,
              settings.observerModel,
              settings.reflectorModel,
              settings.dropperModel,
              ...settings.fallbackModels
            ]) {
              if (model === null) continue;
              const key = `${model.provider}\0${model.model}\0${model.maxTokens}`;
              if (seen.has(key)) continue;
              seen.add(key);
              models.push(model);
            }
            await validateMemoryModels(Promise.all(models.map((model) => options.validateMemoryModel(model))));
          }
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        try {
          if (response.destroyed === true) return;
          controller.setMemorySettings(settings);
          sendJson(response, 200, { ok: true, state: state() });
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message });
        }
      }
    },
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/models`,
      handler: async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { ok: false, error: "use GET" });
          return;
        }
        const provider = new URL(request.url ?? "/", "http://localhost").searchParams.get("provider")?.trim();
        if (provider !== void 0 && (!provider || provider.length > 256)) {
          sendJson(response, 400, { ok: false, error: "provider must be a non-empty identifier of at most 256 characters" });
          return;
        }
        try {
          const catalog = await options.listModels?.(provider) ?? { providers: [], models: [] };
          sendJson(response, 200, { ok: true, ...catalog });
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
        }
      }
    },
    ...createMemoryRoutes(options)
  ];
}
function createMemoryRoutes(options) {
  if (options.memoryDashboard === void 0) return [];
  const dashboard = options.memoryDashboard;
  const failure = (response, error) => {
    const value = error;
    const status = typeof value?.status === "number" && value.status >= 400 && value.status <= 599 ? value.status : 503;
    sendJson(response, status, {
      ok: false,
      error: typeof value?.message === "string" ? value.message.slice(0, 512) : "memory dashboard is unavailable",
      ...typeof value?.code === "string" ? { code: value.code } : {}
    });
  };
  const observeRequest = (request, response) => {
    const controller = new AbortController();
    const cancel = () => {
      if (!response.writableEnded) controller.abort(new Error("memory HTTP request was cancelled"));
    };
    request.on("aborted", cancel);
    response.on("close", cancel);
    if (request.aborted || response.destroyed) cancel();
    return { signal: controller.signal, dispose: () => {
      request.off("aborted", cancel);
      response.off("close", cancel);
    } };
  };
  const sessionId = (value) => {
    if (typeof value !== "string" || !value.trim() || value.length > 256) throw new Error("session must be an identifier of at most 256 characters");
    return value.trim();
  };
  return [
    { kind: "exact", path: `${ROUTE_PREFIX}/memory/sessions`, handler: async (request, response) => {
      if (request.method !== "GET") {
        sendJson(response, 405, { ok: false, error: "use GET" });
        return;
      }
      const observed = observeRequest(request, response);
      try {
        sendJson(response, 200, await dashboard.sessions(observed.signal));
      } catch (error) {
        failure(response, error);
      } finally {
        observed.dispose();
      }
    } },
    { kind: "exact", path: `${ROUTE_PREFIX}/memory/view`, handler: async (request, response) => {
      if (request.method !== "GET") {
        sendJson(response, 405, { ok: false, error: "use GET" });
        return;
      }
      let session, offset, limit;
      try {
        const query = new URL(request.url ?? "/", "http://localhost").searchParams;
        if ([...query.keys()].some((key) => !["session", "offset", "limit"].includes(key))) throw new Error("unknown memory view query parameter");
        session = sessionId(query.get("session"));
        const integer = (key, fallback) => {
          const raw = query.get(key);
          if (raw === null) return fallback;
          if (!/^\d{1,10}$/u.test(raw)) throw new Error(`${key} must be a non-negative integer`);
          const value = Number(raw);
          if (!Number.isSafeInteger(value)) throw new Error(`${key} must be a safe integer`);
          return value;
        };
        offset = integer("offset", 0);
        limit = Math.max(1, Math.min(20, integer("limit", 10)));
      } catch (error) {
        sendJson(response, 400, { ok: false, error: error.message });
        return;
      }
      const observed = observeRequest(request, response);
      try {
        sendJson(response, 200, { ok: true, view: await dashboard.view(session, offset, limit, observed.signal) });
      } catch (error) {
        failure(response, error);
      } finally {
        observed.dispose();
      }
    } },
    { kind: "exact", path: `${ROUTE_PREFIX}/memory/run`, handler: async (request, response) => {
      if (request.method !== "POST") {
        sendJson(response, 405, { ok: false, error: "use POST" });
        return;
      }
      const observed = observeRequest(request, response);
      try {
        let session;
        try {
          const body = await readBody(request);
          if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "session")) throw new Error("body must contain only session");
          session = sessionId(body.session);
        } catch (error) {
          sendJson(response, 400, { ok: false, error: error.message });
          return;
        }
        observed.signal.throwIfAborted();
        const accepted = await dashboard.run(session, observed.signal);
        observed.signal.throwIfAborted();
        sendJson(response, 202, { ok: true, accepted });
      } catch (error) {
        failure(response, error);
      } finally {
        observed.dispose();
      }
    } }
  ];
}
function registerModeRoutes(webServer, controller, preview, options = {}) {
  const disposers = [];
  try {
    for (const route of createModeRoutes(controller, preview, { ...options, memoryDashboard: void 0 })) disposers.push(webServer.register(route));
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose();
    throw error;
  }
  const dashboardDisposers = [];
  try {
    for (const route of createMemoryRoutes(options)) dashboardDisposers.push(webServer.register(route));
    disposers.push(...dashboardDisposers);
  } catch (error) {
    for (const dispose of dashboardDisposers.reverse()) dispose();
    try {
      options.onMemoryDashboardError?.(error);
    } catch {
    }
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}

// src/http-plugin.ts
var name = "blackhole-http";
var inject = ["webServer", "compaction", "llm"];
function apply(ctx) {
  const host = ctx;
  const engine = host.compaction;
  const validateModel = async (model) => {
    if (!host.llm.listProviders().some((provider) => provider.id === model.provider)) throw new Error(`unregistered model provider: ${model.provider}`);
    const info = await withDeadline(host.llm.resolveModelInfo(model.provider, model.model, AbortSignal.timeout(1e4)));
    if (info.context !== void 0 && model.maxTokens >= info.context.contextWindow) {
      throw new Error(`model output budget ${model.maxTokens} must be below ${model.provider}/${model.model} context window ${info.context.contextWindow}`);
    }
  };
  host.effect(function* () {
    yield registerModeRoutes(host.webServer, engine.modeController, () => engine.renderPreview(), {
      defaults: () => engine.defaultSettings,
      memoryDefaults: () => engine.defaultMemorySettings,
      listModels: async (provider) => {
        const providers = host.llm.listProviders().map(({ id, name: name2 }) => ({ id, name: name2 }));
        const models = provider === void 0 ? [] : await withDeadline(host.llm.listModels(provider));
        return { providers, models: models.map(({ provider: provider2, id, name: name2 }) => ({ provider: provider2, id, name: name2 })) };
      },
      validateSummaryModel: validateModel,
      validateMemoryModel: validateModel,
      onMemoryDashboardError: (error) => ctx.logger.warn(`memory dashboard routes unavailable: ${error instanceof Error ? error.message : String(error)}`),
      memoryDashboard: {
        sessions: (signal) => engine.listMemorySessions(signal),
        view: (session, offset, limit, signal) => engine.readMemoryView(session, offset, limit, signal),
        run: (session, signal) => engine.requestMemoryRun(session, signal)
      }
    });
  }, "dsh-blackhole mode routes");
}
async function withDeadline(work) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("model lookup timed out after 10 seconds")), 1e4);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=http-plugin.js.map
