window.__ModuleLoader__.load({
	id: "dsh-blackhole",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  BlackholeSettingsPage: () => BlackholeSettingsPage,
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);
var import_react4 = require("react");
var import_dsh_client_ui_primitives2 = require("@deepseek-ai/dsh-client-ui-primitives");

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

// src/client/settings-form.ts
function settingsDraft(state) {
  const summary = state.settings.summaryModel;
  return {
    roundInterval: String(state.settings.roundInterval),
    retainRounds: String(state.settings.retainRounds),
    summaryMode: summary === null ? "inherit" : "custom",
    provider: summary?.provider ?? "",
    model: summary?.model ?? "",
    maxTokens: summary === null ? "" : String(summary.maxTokens)
  };
}
function integer(text, label, min, max) {
  const value = Number(text);
  if (text.trim() === "" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}\u5FC5\u987B\u662F ${min}\u2013${max} \u7684\u6574\u6570`);
  }
  return value;
}
function draftSettings(draft) {
  const roundInterval = integer(draft.roundInterval, "\u538B\u7F29\u95F4\u9694", 0, 1e4);
  const retainRounds = integer(draft.retainRounds, "\u4FDD\u7559\u8F6E\u6570", 0, 1e4);
  if (draft.summaryMode === "inherit") return { roundInterval, retainRounds, summaryModel: null };
  const provider = draft.provider.trim();
  const model = draft.model.trim();
  if (!provider || provider.length > 256) throw new Error("\u63D0\u4F9B\u65B9\u6807\u8BC6\u987B\u4E3A 1\u2013256 \u4E2A\u5B57\u7B26");
  if (!model || model.length > 256) throw new Error("\u6A21\u578B ID \u987B\u4E3A 1\u2013256 \u4E2A\u5B57\u7B26");
  const maxTokens = integer(draft.maxTokens, "\u6458\u8981\u8F93\u51FA\u4E0A\u9650", 1, 1e6);
  return { roundInterval, retainRounds, summaryModel: { provider, model, maxTokens } };
}
var memoryNumberLabels = {
  observeAfterTokens: "\u63D0\u53D6\u95F4\u9694\uFF08tokens\uFF09",
  reflectAfterTokens: "\u6574\u7406\u95F4\u9694\uFF08tokens\uFF09",
  chunkMaxTokens: "\u6BCF\u6279\u8F93\u5165\u4E0A\u9650\uFF08tokens\uFF09",
  projectionMaxTokens: "\u4E0A\u4E0B\u6587\u4E2D\u7684\u8BB0\u5FC6\u4E0A\u9650\uFF08tokens\uFF09",
  poolMaxTokens: "\u6E05\u7406\u9608\u503C\uFF08tokens\uFF09",
  timeoutMs: "\u6BCF\u9636\u6BB5\u8D85\u65F6\uFF08\u6BEB\u79D2\uFF09",
  retryDelayMs: "\u91CD\u8BD5\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09",
  maxBatchesPerRun: "\u5355\u6B21\u63D0\u53D6\u6279\u6570\u4E0A\u9650"
};
var MEMORY_NUMBERS = MEMORY_NUMBER_KEYS.map((key) => ({ key, label: memoryNumberLabels[key], ...MEMORY_NUMBER_LIMITS[key] }));
function memoryModelDraft(route) {
  return { use: route !== null, provider: route?.provider ?? "", model: route?.model ?? "", maxTokens: String(route?.maxTokens ?? MEMORY_MODEL_OUTPUT.initial) };
}
function memorySettingsDraft(settings) {
  return {
    enabled: settings.enabled,
    subagents: settings.subagents,
    models: {
      model: memoryModelDraft(settings.model),
      observerModel: memoryModelDraft(settings.observerModel),
      reflectorModel: memoryModelDraft(settings.reflectorModel),
      dropperModel: memoryModelDraft(settings.dropperModel)
    },
    fallbackModels: settings.fallbackModels.map(memoryModelDraft),
    numbers: Object.fromEntries(MEMORY_NUMBERS.map(({ key }) => [key, String(settings[key])]))
  };
}
function draftMemorySettings(draft) {
  const model = (route, label) => {
    if (!route.use) return null;
    const provider = route.provider.trim(), id = route.model.trim();
    if (!provider || provider.length > 256) throw new Error(`${label}\u7684\u63D0\u4F9B\u65B9\u6807\u8BC6\u987B\u4E3A 1\u2013256 \u4E2A\u5B57\u7B26`);
    if (!id || id.length > 256) throw new Error(`${label}\u7684\u6A21\u578B ID \u987B\u4E3A 1\u2013256 \u4E2A\u5B57\u7B26`);
    return { provider, model: id, maxTokens: integer(route.maxTokens, `${label}\u8F93\u51FA\u4E0A\u9650`, MEMORY_MODEL_OUTPUT.min, MEMORY_MODEL_OUTPUT.max) };
  };
  const shared = model(draft.models.model, "\u8BB0\u5FC6\u6A21\u578B");
  const observer = model(draft.models.observerModel, "\u63D0\u53D6\u8BB0\u5FC6\u6A21\u578B");
  const reflector = model(draft.models.reflectorModel, "\u6574\u7406\u8BB0\u5FC6\u6A21\u578B");
  const dropper = model(draft.models.dropperModel, "\u6E05\u7406\u8BB0\u5FC6\u6A21\u578B");
  const fallbackModels = draft.fallbackModels.map((route, index) => model({ ...route, use: true }, `\u5907\u7528\u6A21\u578B ${index + 1}`));
  if (fallbackModels.length > MEMORY_MAX_FALLBACKS) throw new Error("\u6700\u591A\u914D\u7F6E 4 \u4E2A\u5907\u7528\u6A21\u578B");
  if (draft.enabled && shared === null && observer === null && fallbackModels.length === 0) {
    throw new Error("\u8BF7\u5148\u9009\u62E9\u8BB0\u5FC6\u6A21\u578B\uFF0C\u6216\u5728\u9AD8\u7EA7\u6A21\u578B\u8BBE\u7F6E\u4E2D\u6307\u5B9A\u63D0\u53D6\u6A21\u578B\u6216\u5907\u7528\u6A21\u578B\u3002");
  }
  const numbers = Object.fromEntries(MEMORY_NUMBERS.map(({ key, label, min, max }) => [key, integer(draft.numbers[key], label, min, max)]));
  return {
    enabled: draft.enabled,
    subagents: draft.subagents,
    model: shared,
    observerModel: observer,
    reflectorModel: reflector,
    dropperModel: dropper,
    fallbackModels,
    ...numbers
  };
}

// src/client/use-model-catalog.ts
var import_react = require("react");

// src/client/api.ts
var RUN_REASONS = {
  disabled: "\u8BF7\u5148\u542F\u7528\u5BF9\u8BDD\u8BB0\u5FC6",
  "no-model": "\u8BF7\u5148\u914D\u7F6E\u8BB0\u5FC6\u63D0\u53D6\u6A21\u578B",
  disposed: "\u4F1A\u8BDD\u5DF2\u5173\u95ED\uFF0C\u8BF7\u5237\u65B0\u5217\u8868",
  foreign: "\u5F53\u524D\u8BBE\u7F6E\u4E0D\u5141\u8BB8\u5904\u7406\u6B64\u4F1A\u8BDD",
  missing: "\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF0C\u8BF7\u5237\u65B0\u5217\u8868",
  unavailable: "\u5BF9\u8BDD\u8BB0\u5FC6\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u8BF7\u68C0\u67E5\u5BBF\u4E3B\u72B6\u6001"
};
var ROUTE_PREFIX = "/blackhole-mode";
var REQUEST_TIMEOUT_MS = 15e3;
var api = (path) => {
  const relative = path.replace(/^\/+/, "");
  if (typeof document === "undefined") return `/${relative}`;
  const route = new URL(relative, document.baseURI);
  return `${route.pathname}${route.search}`;
};
async function request(leaf, init) {
  const controller = new AbortController();
  const signal = init?.signal;
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    const headers = new Headers(init?.headers);
    headers.set("content-type", "application/json");
    const response = await fetch(api(`${ROUTE_PREFIX}/${leaf}`), {
      ...init,
      headers,
      signal: controller.signal,
      cache: "no-store"
    });
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
    }
    const record = payload;
    if (!response.ok || record === null || typeof record !== "object" || record.ok !== true) {
      if (record?.code && Object.hasOwn(RUN_REASONS, record.code)) throw new Error(RUN_REASONS[record.code]);
      if (response.status === 404) throw new Error(leaf.startsWith("memory/") ? "\u8BB0\u5FC6\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u8BF7\u68C0\u67E5\u63D2\u4EF6\u7248\u672C\u5E76\u91CD\u542F DSH\u3002" : "\u65E0\u6CD5\u8FDE\u63A5\u538B\u7F29\u670D\u52A1\uFF0C\u8BF7\u68C0\u67E5\u63D2\u4EF6\u662F\u5426\u5DF2\u542F\u7528\u3002");
      throw new Error(typeof record?.error === "string" ? record.error : `\u65E0\u6CD5\u5B8C\u6210\u8BF7\u6C42\uFF08HTTP ${response.status}\uFF09`);
    }
    return payload;
  } catch (cause) {
    if (timedOut) throw new Error("\u8BF7\u6C42\u8D85\u8FC7 15 \u79D2\uFF0C\u8BF7\u91CD\u8BD5");
    throw cause;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// src/client/use-model-catalog.ts
var CACHE_LIMIT = 16;
var message = (cause) => cause instanceof Error ? cause.message : String(cause);
function useModelCatalog(draft, memory) {
  const [providers, setProviders] = (0, import_react.useState)([]);
  const [providersError, setProvidersError] = (0, import_react.useState)(null);
  const [providersLoading, setProvidersLoading] = (0, import_react.useState)(false);
  const providerRequest = (0, import_react.useRef)(null);
  const loadProviders = (0, import_react.useCallback)(async () => {
    providerRequest.current?.abort();
    const controller = new AbortController();
    providerRequest.current = controller;
    setProvidersLoading(true);
    try {
      const catalog = await request("models", { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(catalog.providers)) throw new Error("\u672A\u6536\u5230\u63D0\u4F9B\u65B9\u5217\u8868\uFF0C\u8BF7\u91CD\u8BD5");
      setProviders(catalog.providers);
      setProvidersError(null);
    } catch (error) {
      if (!controller.signal.aborted) setProvidersError(message(error));
    } finally {
      if (!controller.signal.aborted) setProvidersLoading(false);
    }
  }, []);
  const loaded = draft !== null;
  (0, import_react.useEffect)(() => {
    if (loaded) void loadProviders();
    return () => {
      providerRequest.current?.abort();
    };
  }, [loaded, loadProviders]);
  const requested = /* @__PURE__ */ new Set();
  if (draft?.summaryMode === "custom" && draft.provider.trim()) requested.add(draft.provider.trim());
  if (memory) {
    for (const route of [...Object.values(memory.models), ...memory.fallbackModels]) {
      if (route.use && route.provider.trim()) requested.add(route.provider.trim());
    }
  }
  const key = JSON.stringify([...requested].sort());
  const cache = (0, import_react.useRef)(/* @__PURE__ */ new Map());
  const pending = (0, import_react.useRef)(/* @__PURE__ */ new Map());
  const [catalogs, setCatalogs] = (0, import_react.useState)(/* @__PURE__ */ new Map());
  (0, import_react.useEffect)(() => () => {
    for (const controller of pending.current.values()) controller.abort();
    pending.current.clear();
    cache.current.clear();
  }, []);
  (0, import_react.useEffect)(() => {
    const active = new Set(JSON.parse(key));
    const entries = cache.current;
    for (const [provider, controller] of pending.current) {
      if (active.has(provider)) continue;
      controller.abort();
      pending.current.delete(provider);
    }
    for (const [provider, entry] of entries) {
      if (!active.has(provider) && (entry.loading || entry.error !== null)) entries.delete(provider);
    }
    for (const provider of active) {
      if (entries.has(provider)) continue;
      const controller = new AbortController();
      const { signal } = controller;
      pending.current.set(provider, controller);
      entries.set(provider, { models: [], loading: true, error: null });
      const timer = setTimeout(async () => {
        try {
          const catalog = await request(`models?provider=${encodeURIComponent(provider)}`, { signal });
          if (signal.aborted) return;
          if (!Array.isArray(catalog.models)) throw new Error("\u672A\u6536\u5230\u6A21\u578B\u5217\u8868\uFF0C\u8BF7\u91CD\u8BD5");
          const models = catalog.models.filter((model) => model.provider === provider);
          entries.set(provider, { models, loading: false, error: null });
        } catch (error) {
          if (!signal.aborted) entries.set(provider, { models: [], loading: false, error: message(error) });
        } finally {
          if (!signal.aborted) {
            pending.current.delete(provider);
            setCatalogs(new Map(entries));
          }
        }
      }, 250);
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }
    for (const provider of entries.keys()) {
      if (entries.size <= CACHE_LIMIT) break;
      if (!active.has(provider)) entries.delete(provider);
    }
    setCatalogs(new Map(entries));
  }, [key]);
  return { providers, providersLoading, providersError, loadProviders, catalogs };
}

// src/client/use-settings.ts
var import_react2 = require("react");
async function call(leaf, init) {
  const record = await request(leaf, init);
  if (record.state === void 0) throw new Error("\u672A\u6536\u5230\u538B\u7F29\u8BBE\u7F6E\uFF0C\u8BF7\u91CD\u8BD5");
  return record.state;
}
var post = (leaf, body, signal) => call(leaf, {
  method: "POST",
  body: JSON.stringify(body),
  signal
});
var message2 = (cause) => cause instanceof Error ? cause.message : String(cause);
function useSettings() {
  const [state, setState] = (0, import_react2.useState)(null);
  const [draft, setDraft] = (0, import_react2.useState)(null);
  const [dirty, setDirty] = (0, import_react2.useState)(false);
  const [memoryDraft, setMemoryDraft] = (0, import_react2.useState)(null);
  const [memoryDirty, setMemoryDirty] = (0, import_react2.useState)(false);
  const [memorySaveError, setMemorySaveError] = (0, import_react2.useState)(null);
  const [memoryNotice, setMemoryNotice] = (0, import_react2.useState)(null);
  const [preview, setPreview] = (0, import_react2.useState)(null);
  const [previewError, setPreviewError] = (0, import_react2.useState)(null);
  const [stateError, setStateError] = (0, import_react2.useState)(null);
  const [saveError, setSaveError] = (0, import_react2.useState)(null);
  const [notice, setNotice] = (0, import_react2.useState)(null);
  const [loading, setLoading] = (0, import_react2.useState)(true);
  const [writing, setWriting] = (0, import_react2.useState)(false);
  const active = (0, import_react2.useRef)(false);
  const writeLock = (0, import_react2.useRef)(false);
  const dirtyRef = (0, import_react2.useRef)(false);
  const draftRevision = (0, import_react2.useRef)(0);
  const memoryDirtyRef = (0, import_react2.useRef)(false);
  const memoryDraftRevision = (0, import_react2.useRef)(0);
  const stateSequence = (0, import_react2.useRef)(0);
  const controllers = (0, import_react2.useRef)(/* @__PURE__ */ new Set());
  const stateController = (0, import_react2.useRef)(null);
  const busy = loading || writing;
  const newController = (0, import_react2.useCallback)(() => {
    const controller = new AbortController();
    controllers.current.add(controller);
    return controller;
  }, []);
  const acceptState = (0, import_react2.useCallback)((next, replaceDraft = false, replaceMemoryDraft = false) => {
    setState(next);
    if (replaceDraft || !dirtyRef.current) {
      setDraft(settingsDraft(next));
      dirtyRef.current = false;
      setDirty(false);
    }
    if (next.memory !== void 0 && (replaceMemoryDraft || !memoryDirtyRef.current)) {
      setMemoryDraft(memorySettingsDraft(next.memory));
      memoryDirtyRef.current = false;
      setMemoryDirty(false);
    }
  }, []);
  const load = (0, import_react2.useCallback)(async () => {
    if (!active.current || writeLock.current) return;
    stateController.current?.abort();
    const controller = newController();
    stateController.current = controller;
    const sequence = ++stateSequence.current;
    setLoading(true);
    try {
      const next = await call("state", { signal: controller.signal });
      if (!active.current || controller.signal.aborted || sequence !== stateSequence.current) return;
      acceptState(next);
      setStateError(null);
    } catch (cause) {
      if (active.current && !controller.signal.aborted && sequence === stateSequence.current) {
        setStateError(message2(cause));
      }
    } finally {
      controllers.current.delete(controller);
      if (active.current && sequence === stateSequence.current) setLoading(false);
    }
  }, [acceptState, newController]);
  (0, import_react2.useEffect)(() => {
    active.current = true;
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener("focus", refresh);
    return () => {
      active.current = false;
      ++stateSequence.current;
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
      window.removeEventListener("focus", refresh);
    };
  }, [load]);
  const loaded = state !== null;
  (0, import_react2.useEffect)(() => {
    if (!loaded) return;
    const controller = newController();
    void request("preview", { signal: controller.signal }).then((record) => {
      if (!active.current || controller.signal.aborted) return;
      if (record.preview === void 0) throw new Error("\u672A\u6536\u5230\u538B\u7F29\u793A\u4F8B\uFF0C\u8BF7\u91CD\u8BD5");
      setPreview(record.preview);
      setPreviewError(null);
    }).catch((cause) => {
      if (active.current && !controller.signal.aborted) setPreviewError(message2(cause));
    }).finally(() => {
      controllers.current.delete(controller);
    });
    return () => {
      controller.abort();
    };
  }, [loaded, newController]);
  const editMemory = (update) => {
    memoryDirtyRef.current = true;
    ++memoryDraftRevision.current;
    setMemoryDirty(true);
    setMemoryNotice(null);
    setMemoryDraft((previous) => previous === null ? null : update(previous));
  };
  const editDraft = (key, value) => {
    dirtyRef.current = true;
    ++draftRevision.current;
    setDirty(true);
    setNotice(null);
    setDraft((previous) => previous === null ? null : { ...previous, [key]: value });
  };
  const write = (0, import_react2.useCallback)(async (leaf, body) => {
    if (!active.current || writeLock.current) return;
    writeLock.current = true;
    stateController.current?.abort();
    ++stateSequence.current;
    setLoading(false);
    setWriting(true);
    if (leaf === "memory") {
      setMemorySaveError(null);
      setMemoryNotice(null);
    } else {
      setSaveError(null);
      setNotice(null);
    }
    const revision = draftRevision.current;
    const memoryRevision = memoryDraftRevision.current;
    const controller = newController();
    try {
      const next = await post(leaf, body, controller.signal);
      if (!active.current || controller.signal.aborted) return;
      acceptState(
        next,
        leaf === "settings" && revision === draftRevision.current,
        leaf === "memory" && memoryRevision === memoryDraftRevision.current
      );
      setStateError(null);
      if (leaf === "settings") {
        setNotice(next.settingsInherited ? "\u5DF2\u6062\u590D\u9884\u8BBE\u3002" : "\u5DF2\u4FDD\u5B58\uFF0C\u4E0B\u6B21\u538B\u7F29\u751F\u6548\u3002");
      } else if (leaf === "memory") {
        setMemoryNotice(next.memoryInherited ? "\u5DF2\u6062\u590D\u9884\u8BBE\u3002" : "\u8BB0\u5FC6\u8BBE\u7F6E\u5DF2\u4FDD\u5B58\u3002");
      }
    } catch (cause) {
      if (active.current && !controller.signal.aborted) {
        if (leaf === "memory") setMemorySaveError(message2(cause));
        else setSaveError(message2(cause));
      }
    } finally {
      controllers.current.delete(controller);
      writeLock.current = false;
      if (active.current) setWriting(false);
    }
  }, [acceptState, newController]);
  const save = (event) => {
    event.preventDefault();
    if (draft === null || writeLock.current) return;
    try {
      void write("settings", draftSettings(draft));
    } catch (cause) {
      setSaveError(message2(cause));
    }
  };
  const saveMemory = (event) => {
    event.preventDefault();
    if (memoryDraft === null || writeLock.current) return;
    try {
      void write("memory", draftMemorySettings(memoryDraft));
    } catch (cause) {
      setMemorySaveError(message2(cause));
    }
  };
  return {
    state,
    stateError,
    busy,
    writing,
    preview,
    previewError,
    load,
    write,
    draft,
    dirty,
    editDraft,
    save,
    saveError,
    notice,
    memoryDraft,
    memoryDirty,
    editMemory,
    saveMemory,
    memorySaveError,
    memoryNotice
  };
}

// src/client/styles.ts
var STYLE_ID = "dsh-blackhole-settings";
var CSS = `
.dsh-bh{
	display:flex;flex-direction:column;gap:28px;
	padding:8px 0;
	container-type:inline-size;
	font-size:13px;line-height:1.55;
	color:var(--dsw-alias-label-primary);
}

/* \u2500\u2500 heading \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-head{margin:2px 0 2px}
.dsh-bh-title{margin:0;font-size:18px;font-weight:500;line-height:28px;color:var(--dsw-alias-label-primary)}
.dsh-bh-desc{margin:6px 0 0;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary);max-width:56ch}

/* \u2500\u2500 cards \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-card{padding:16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.dsh-bh-card > .dsh-bh-field:first-child{padding-top:0}
.dsh-bh-card > .dsh-bh-field:last-child{padding-bottom:0}
.dsh-bh-cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 4px}
.dsh-bh-cardTitle{margin:0;font-size:13px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.dsh-bh-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.dsh-bh-fieldHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-bh-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-bh-mode{max-width:100%}

/* \u2500\u2500 settings form \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-settingsFields{display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;padding:0;border:0}
.dsh-bh-fieldGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 16px;min-width:0}
.dsh-bh-fieldGrid > .dsh-bh-field{min-width:0}
.dsh-bh-inputLayout{box-sizing:border-box;width:100%;min-width:0}
.dsh-bh-number{max-width:220px}
.dsh-bh-sessionMenu{width:100%;min-width:0}
.dsh-bh-sessionTrigger{width:100%;justify-content:space-between;text-align:left}
.dsh-bh-modelFields{min-width:0}
.dsh-bh-memoryDetails{min-width:0;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryDetails > summary{width:fit-content;font-size:13px;font-weight:500;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryPanel > summary,.dsh-bh-preview > summary{cursor:pointer}
.dsh-bh-preview[open] > summary{margin-bottom:8px}
.dsh-bh-memoryPanel > summary:focus-visible,.dsh-bh-preview > summary:focus-visible,.dsh-bh-memoryDetails > summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:4px}
.dsh-bh-memoryRoute{min-width:0}
.dsh-bh-memoryRoute .dsh-bh-hint{overflow-wrap:anywhere}
.dsh-bh-memoryRoute + .dsh-bh-memoryRoute{padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryRouteTitle{margin:0;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryFallback{display:flex;flex-direction:column;gap:4px;min-width:0;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.dsh-bh-inlineAction{align-self:flex-start;text-align:left}
.dsh-bh-saveMessage{margin-top:8px;overflow-wrap:anywhere}
.dsh-bh-srOnly{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}

/* \u2500\u2500 badges, reset buttons, values \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-mono{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-bh-dim{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-list{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.dsh-bh-item{display:flex;align-items:center;gap:10px;flex-wrap:wrap}

/* \u2500\u2500 demo \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-panes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:12px}
.dsh-bh-pane{display:flex;flex-direction:column;gap:8px;min-width:0}
.dsh-bh-paneHead{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dsh-bh-paneName{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-bh-paneMeta{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dsh-bh-paneMeta b{font-weight:600;color:var(--dsw-alias-brand-primary)}
.dsh-bh-pre{
	margin:0;
	padding:12px;
	border-radius:var(--radius-lg,8px);
	background:var(--dsw-alias-bg-layer-2);
	max-height:300px;
	overflow:auto;
	font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
	font-size:11.5px;
	line-height:1.6;
	white-space:pre-wrap;
	word-break:break-word;
	color:var(--dsw-alias-label-secondary);
	tab-size:2;
}
.dsh-bh-pre::-webkit-scrollbar{width:8px;height:8px}
.dsh-bh-pre::-webkit-scrollbar-thumb{border-radius:999px;background:color-mix(in oklab,var(--dsw-alias-label-tertiary) 30%,transparent)}

/* \u2500\u2500 error \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-error{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border-radius:var(--radius-lg,8px);border:1px solid var(--dsw-alias-state-error-primary)}
.dsh-bh-msg{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary)}

/* \u2500\u2500 explicit-session memory inspection \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-memoryPanel{--bh-memory-space-tight:4px;--bh-memory-space-inline:8px;--bh-memory-space-field:12px;--bh-memory-space-section:16px;min-width:0;overflow-wrap:anywhere}
.dsh-bh-memoryPanel > .dsh-bh-field{padding-bottom:var(--bh-memory-space-inline)}
.dsh-bh-memoryPanel > .dsh-bh-hint{max-width:75ch}
.dsh-bh-memoryActions{margin-top:var(--bh-memory-space-inline);margin-bottom:var(--bh-memory-space-tight)}
.dsh-bh-memoryFeedback{display:flex;flex-direction:column;gap:var(--bh-memory-space-tight);margin-top:var(--bh-memory-space-inline)}
.dsh-bh-memoryFeedback:empty{display:none}
.dsh-bh-memoryPanel > .dsh-bh-error{margin-top:var(--bh-memory-space-inline)}
.dsh-bh-memorySnapshot{display:flex;flex-direction:column;gap:var(--bh-memory-space-section);min-width:0;margin-top:var(--bh-memory-space-section)}
.dsh-bh-memorySection{display:flex;flex-direction:column;gap:var(--bh-memory-space-inline);min-width:0;padding-top:var(--bh-memory-space-section);border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memorySectionTitle{margin:0;font-size:13px;font-weight:600;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-memorySection > .dsh-bh-cardHead{margin:0}
.dsh-bh-memoryFacts{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:var(--bh-memory-space-tight) var(--bh-memory-space-field);min-width:0;margin:0;font-size:12px;line-height:1.55}
.dsh-bh-memoryFacts dt{min-width:0;color:var(--dsw-alias-label-secondary)}
.dsh-bh-memoryFacts dd{min-width:0;margin:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dsh-bh-memoryFacts dd.dsh-bh-msg{color:var(--dsw-alias-state-error-primary)}
.dsh-bh-memoryUsage{gap:var(--bh-memory-space-field)}
.dsh-bh-memoryUsage li{display:flex;flex-direction:column;gap:var(--bh-memory-space-tight);min-width:0;font-size:12px}
.dsh-bh-memoryUsage strong{font-weight:500}
.dsh-bh-memoryRecords{display:flex;flex-direction:column;gap:var(--bh-memory-space-field);min-width:0;margin:0;padding:0;list-style:none}
.dsh-bh-memoryRecord{display:flex;flex-direction:column;gap:var(--bh-memory-space-inline);min-width:0;padding-top:var(--bh-memory-space-field);border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryRecord:first-child{padding-top:0;border-top:0}
.dsh-bh-memoryRecordHead{display:flex;align-items:baseline;gap:var(--bh-memory-space-inline);flex-wrap:wrap;min-width:0;font-size:12px}
.dsh-bh-memoryRecordHead strong{font-weight:600}
.dsh-bh-memoryRecordHead .dsh-bh-mono{min-width:0;overflow-wrap:anywhere}
.dsh-bh-memoryContent{min-width:0;max-width:75ch;max-height:18rem;overflow:auto;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryRecordFacts{font-size:11.5px}
.dsh-bh-memoryAnchors{min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-bh-memoryAnchors > summary{width:fit-content;cursor:pointer;line-height:1.5}
.dsh-bh-memoryAnchors > summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:4px}
.dsh-bh-memoryAnchors[open] > summary{margin-bottom:var(--bh-memory-space-inline)}
.dsh-bh-memoryPagination{margin-top:var(--bh-memory-space-tight);justify-content:space-between}
.dsh-bh-memoryPagination > .dsh-bh-hint{min-width:0;flex:1;text-align:center}

/* \u2500\u2500 narrow containers: the preview panes stack \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
@container (max-width:960px){
	.dsh-bh-card{padding:14px;border-radius:var(--radius-xl,14px)}
	.dsh-bh-title{font-size:18px}
	.dsh-bh-panes{grid-template-columns:1fr;gap:12px}
	.dsh-bh-pre{max-height:220px}
}
@container (max-width:480px){
	.dsh-bh-memoryFacts{grid-template-columns:1fr;gap:var(--bh-memory-space-tight)}
	.dsh-bh-memoryFacts dd{padding-bottom:var(--bh-memory-space-tight)}
	.dsh-bh-memoryPagination > .dsh-bh-hint{order:3;flex-basis:100%;text-align:left}
	.dsh-bh-fieldGrid{grid-template-columns:1fr;gap:0}
	.dsh-bh-number{max-width:none}
	.dsh-bh-actions > button{flex:1;min-width:0}
	.dsh-bh-mode{width:100%;grid-auto-columns:minmax(0,1fr)}
	.dsh-bh-mode [role="tab"]{padding:4px 6px;min-height:28px;height:auto;white-space:normal;line-height:1.35}
}
`;
function mountStyles() {
  if (typeof document === "undefined") return () => {
  };
  if (document.getElementById(STYLE_ID) !== null) return () => {
  };
  const element = document.createElement("style");
  element.id = STYLE_ID;
  element.textContent = CSS;
  document.head.appendChild(element);
  return () => {
    element.remove();
  };
}

// src/client/memory-panel.tsx
var import_react3 = require("react");
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");

// src/client/memory-diagnostics.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var STAGES = { observer: "\u63D0\u53D6", reflector: "\u6574\u7406", dropper: "\u6E05\u7406" };
var formatNumber = (value) => value === null ? "\u672A\u77E5" : value === -1 ? "\u6682\u65E0" : value.toLocaleString("en-US");
var anchors = (values) => values.length === 0 ? "\u65E0" : values.join(", ");
function renderMemoryDiagnostics(view, ids) {
  const confirmed = view.confirmation.state === "known";
  const visible = view.visibility.state === "known";
  const projectionKnown = view.projection.state === "known";
  const { usage } = view;
  const live = usage.live;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("details", { className: "dsh-bh-memoryDetails", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("summary", { children: "\u8BCA\u65AD\u4FE1\u606F" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-bh-memorySection", "aria-labelledby": `${ids}-memory-watermarks`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { id: `${ids}-memory-watermarks`, className: "dsh-bh-memorySectionTitle", children: "\u8BB0\u5FC6\u72B6\u6001" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-bh-memoryFacts", children: [
        view.runtime.error && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u6700\u8FD1\u8FD0\u884C\u9519\u8BEF" }),
        view.runtime.error && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { className: "dsh-bh-msg", children: view.runtime.error }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u4F1A\u8BDD\u7248\u672C" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(view.runtime.generation) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5F85\u786E\u8BA4\u4FDD\u5B58\u7684\u8BB0\u5F55\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: view.runtime.pendingRecordSeq === null ? "\u65E0" : formatNumber(view.runtime.pendingRecordSeq) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u8BFB\u53D6\u65F6 / \u5F53\u524D\u4E8B\u4EF6\u6570" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(view.snapshotSeq),
          " / ",
          formatNumber(view.session.seq)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u6700\u65B0\u8BB0\u5FC6\u8BB0\u5F55\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(view.watermarks.committedLogSeq) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u63D0\u53D6\u81F3\u6D88\u606F\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(view.watermarks.observedThroughSeq) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u6574\u7406\u81F3\u6D88\u606F\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(view.watermarks.reflectedThroughSeq) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u4FDD\u5B58\u81F3\u4E8B\u4EF6\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: confirmed ? formatNumber(view.confirmation.logSeq) : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u4FDD\u5B58\u7684\u63D0\u53D6 / \u6574\u7406\u8FDB\u5EA6" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: confirmed ? `${formatNumber(view.confirmation.observedThroughSeq)} / ${formatNumber(view.confirmation.reflectedThroughSeq)}` : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5F53\u524D\u4E0A\u4E0B\u6587\u53EF\u89C1" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: visible ? `${formatNumber(view.visibility.visibleRecords)} \u6761\u8BB0\u5F55` : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u4E0A\u4E0B\u6587\u7248\u672C" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: visible ? formatNumber(view.visibility.surfaceGeneration) : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5F53\u524D\u68C0\u67E5\u70B9\u5E8F\u53F7" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: visible ? anchors(view.visibility.checkpointSeqs) : "\u672A\u77E5" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u8BB0\u5F55\u8FDB\u5165\u4E0A\u4E0B\u6587\u540E\uFF0C\u65E0\u6CD5\u786E\u8BA4\u6A21\u578B\u662F\u5426\u5DF2\u8BFB\u53D6\u3002" }),
      view.confirmation.reason ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-bh-hint", children: [
        "\u5B58\u50A8\u786E\u8BA4\uFF1A",
        view.confirmation.reason
      ] }) : null,
      view.visibility.reason ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-bh-hint", children: [
        "\u4E0A\u4E0B\u6587\u72B6\u6001\uFF1A",
        view.visibility.reason
      ] }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-bh-memorySection", "aria-labelledby": `${ids}-memory-counts`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { id: `${ids}-memory-counts`, className: "dsh-bh-memorySectionTitle", children: "\u8BB0\u5F55\u7EDF\u8BA1" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-bh-memoryFacts", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u63D0\u53D6\u8BB0\u5F55 / \u751F\u6548\u4E2D" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(view.counts.observations),
          " / ",
          formatNumber(view.counts.activeObservations)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u6574\u7406\u8BB0\u5F55 / \u751F\u6548\u4E2D" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(view.counts.reflections),
          " / ",
          formatNumber(view.counts.activeReflections)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u6DD8\u6C70 / \u5DF2\u66FF\u4EE3" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(view.counts.dropped),
          " / ",
          formatNumber(view.counts.superseded)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u53D7\u4FDD\u62A4\u8BB0\u5F55" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(view.counts.protected) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u65E0\u6548\u8BB0\u5F55 / ID \u51B2\u7A81" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(view.counts.invalidRecords),
          " / ",
          formatNumber(view.counts.collisions)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u56E0\u957F\u5EA6\u9650\u5236\u7701\u7565\u7684\u8BB0\u5FC6" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: projectionKnown ? formatNumber(view.projection.omittedRecords) : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u7701\u7565\u7684\u53D7\u4FDD\u62A4\u8BB0\u5F55" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: projectionKnown ? formatNumber(view.projection.omittedProtectedRecords) : "\u672A\u77E5" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u4E0A\u4E0B\u6587\u5F02\u5E38\u5F15\u7528" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: projectionKnown ? formatNumber(view.projection.driftRecords) : "\u672A\u77E5" })
      ] }),
      view.projection.reason ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "dsh-bh-hint", children: [
        "\u4E0A\u4E0B\u6587\u9884\u7B97\uFF1A",
        view.projection.reason
      ] }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-bh-memorySection", "aria-labelledby": `${ids}-memory-usage`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h4", { id: `${ids}-memory-usage`, className: "dsh-bh-memorySectionTitle", children: "\u6210\u529F\u8C03\u7528" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-bh-memoryFacts", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u5DF2\u843D\u8D26\u8C03\u7528" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dd", { children: formatNumber(usage.successfulBatches) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u7D2F\u8BA1\u8F93\u5165 / \u8F93\u51FA" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(usage.inputTokens),
          " / ",
          formatNumber(usage.outputTokens),
          " tokens"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u7D2F\u8BA1\u7F13\u5B58\u8BFB\u53D6 / \u5199\u5165" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
          formatNumber(usage.cacheReadTokens ?? null),
          " / ",
          formatNumber(usage.cacheWriteTokens ?? null),
          " tokens"
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u8F93\u5165\u4E0D\u542B\u7F13\u5B58\u8BFB\u5199\u3002\u5404\u9879\u53EA\u7D2F\u8BA1\u6A21\u578B\u5DF2\u62A5\u544A\u7684\u7528\u91CF\u3002" }),
      live && live.calls > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dl", { className: "dsh-bh-memoryFacts", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u672C\u6B21\u4F1A\u8BDD\u52A0\u8F7D\u540E\u7684\u7528\u91CF\u62A5\u544A" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
            formatNumber(live.calls),
            " \u6B21"
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u8FD0\u884C\u8F93\u5165 / \u8F93\u51FA" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
            formatNumber(live.inputTokens),
            " / ",
            formatNumber(live.outputTokens),
            " tokens"
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("dt", { children: "\u8FD0\u884C\u7F13\u5B58\u8BFB\u53D6 / \u5199\u5165" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("dd", { children: [
            formatNumber(live.cacheReadTokens ?? null),
            " / ",
            formatNumber(live.cacheWriteTokens ?? null),
            " tokens"
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u8FD0\u884C\u7EDF\u8BA1\u5305\u62EC\u5DF2\u843D\u8D26\u8C03\u7528\u3001\u5931\u8D25\u5C1D\u8BD5\u548C\u7A7A\u6E05\u7406\u7ED3\u679C\uFF0C\u4E0E\u7D2F\u8BA1\u503C\u6709\u91CD\u53E0\uFF0C\u8BF7\u52FF\u76F8\u52A0\u3002" })
      ] }) : null,
      usage.last.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("ul", { className: "dsh-bh-list dsh-bh-memoryUsage", children: usage.last.map((call2) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("li", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: STAGES[call2.stage] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
          call2.provider,
          " / ",
          call2.model
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-bh-hint", children: [
          "\u8F93\u5165 ",
          formatNumber(call2.inputTokens),
          " \xB7 \u8F93\u51FA ",
          formatNumber(call2.outputTokens),
          " tokens \xB7 \u8BB0\u5F55\u5E8F\u53F7 ",
          formatNumber(call2.logSeq)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-bh-hint", children: [
          "\u7F13\u5B58\u8BFB\u53D6 ",
          formatNumber(call2.cacheReadTokens ?? null),
          " \xB7 \u5199\u5165 ",
          formatNumber(call2.cacheWriteTokens ?? null),
          " tokens"
        ] })
      ] }, call2.stage)) }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u6682\u65E0\u6210\u529F\u8C03\u7528\u3002" })
    ] })
  ] });
}

// src/client/memory-panel.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
var PAGE_LIMIT = 10;
var POLL_INTERVAL_MS = 1500;
var RELEVANCE = { low: "\u4F4E", medium: "\u4E2D", high: "\u9AD8", critical: "\u5173\u952E" };
var RECEIPTS = {
  queued: "\u5DF2\u52A0\u5165\u961F\u5217\u3002",
  merged: "\u5DF2\u5408\u5E76\u5230\u5F53\u524D\u4EFB\u52A1\u3002",
  unknown: "\u8BF7\u6C42\u5DF2\u63D0\u4EA4\uFF0C\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u8FD0\u884C\u72B6\u6001\u3002"
};
var STATUS = { active: "\u6709\u6548", dropped: "\u5DF2\u6DD8\u6C70", superseded: "\u5DF2\u66FF\u4EE3" };
var truth = (value) => value === "unknown" ? "\u672A\u77E5" : value ? "\u662F" : "\u5426";
var errorMessage = (cause) => cause instanceof Error ? cause.message : String(cause);
function runtimeMessage(error, retryPending) {
  if (/^memory stream (finished with max-tokens|exceeds output budget)\b/i.test(error)) {
    return "\u8F93\u51FA\u8FBE\u5230\u4E0A\u9650\uFF0C\u6279\u6B21\u672A\u4FDD\u5B58\u3002\u8BF7\u63D0\u9AD8\u8F93\u51FA\u4E0A\u9650\u6216\u51CF\u5C0F\u6BCF\u6279\u8F93\u5165\u3002";
  }
  if (/^memory output did not call the declared tool\b/i.test(error)) {
    return "\u6A21\u578B\u672A\u8C03\u7528\u8BB0\u5FC6\u5DE5\u5177\uFF0C\u8BF7\u68C0\u67E5\u6A21\u578B\u6216\u7F51\u5173\u7684\u5DE5\u5177\u8C03\u7528\u3002";
  }
  if (/^memory output contains an (unknown tool|unsupported block)\b/i.test(error)) {
    return "\u6A21\u578B\u8FD4\u56DE\u4E0D\u652F\u6301\u7684\u5DE5\u5177\u6216\u5185\u5BB9\u3002";
  }
  if (/^memory tool (arguments are invalid JSON|batch must explicitly declare complete:true)\b/i.test(error)) {
    return "\u6A21\u578B\u8FD4\u56DE\u4E0D\u5B8C\u6574\u6216\u683C\u5F0F\u4E0D\u5408\u6CD5\uFF0C\u6279\u6B21\u672A\u4FDD\u5B58\u3002";
  }
  if (/timed out|timeout/i.test(error)) return retryPending ? "\u5904\u7406\u8D85\u65F6\u3002" : "\u5904\u7406\u8D85\u65F6\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
  if (/checkpoint|persist/i.test(error)) return "\u6682\u65F6\u65E0\u6CD5\u786E\u8BA4\u4FDD\u5B58\u7ED3\u679C\uFF0C\u8BF7\u91CD\u8BD5\u3002";
  if (/context budget exceeded/i.test(error)) return "\u6A21\u578B\u4E0A\u4E0B\u6587\u4E0D\u8DB3\uFF0C\u8BF7\u51CF\u5C0F\u6BCF\u6279\u8F93\u5165\u4E0A\u9650\u6216\u6539\u7528\u66F4\u5927\u7A97\u53E3\u7684\u6A21\u578B\u3002";
  if (/oversized source constraint|complete (constraint|observation) (batch )?limit/i.test(error)) return "\u5355\u6761\u6D88\u606F\u7684\u8BB0\u5FC6\u8D85\u51FA\u4E0A\u9650\uFF0C\u8BF7\u67E5\u770B\u8BCA\u65AD\u4FE1\u606F\u3002";
  return "\u4E0A\u6B21\u5904\u7406\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u6216\u67E5\u770B\u8BCA\u65AD\u4FE1\u606F\u3002";
}
function MemoryPanel({ settingsKey, expanded = true } = {}) {
  const [sessions, setSessions] = (0, import_react3.useState)([]);
  const [sessionsTruncated, setSessionsTruncated] = (0, import_react3.useState)(false);
  const [sessionsLoading, setSessionsLoading] = (0, import_react3.useState)(true);
  const [sessionsError, setSessionsError] = (0, import_react3.useState)(null);
  const [session, setSession] = (0, import_react3.useState)("");
  const [sessionMenuOpen, setSessionMenuOpen] = (0, import_react3.useState)(false);
  const [offsets, setOffsets] = (0, import_react3.useState)([0]);
  const [view, setView] = (0, import_react3.useState)(null);
  const [viewLoading, setViewLoading] = (0, import_react3.useState)(false);
  const [viewError, setViewError] = (0, import_react3.useState)(null);
  const [runSession, setRunSession] = (0, import_react3.useState)(null);
  const [runError, setRunError] = (0, import_react3.useState)(null);
  const [receipt, setReceipt] = (0, import_react3.useState)(null);
  const ids = (0, import_react3.useId)();
  const mounted = (0, import_react3.useRef)(false);
  const navigation = (0, import_react3.useRef)({ session: "", offset: 0, generation: 0, offsets: [0] });
  const currentView = (0, import_react3.useRef)(null);
  const sessionsSequence = (0, import_react3.useRef)(0);
  const viewSequence = (0, import_react3.useRef)(0);
  const sessionsController = (0, import_react3.useRef)(null);
  const viewController = (0, import_react3.useRef)(null);
  const controllers = (0, import_react3.useRef)(/* @__PURE__ */ new Set());
  const pollTimer = (0, import_react3.useRef)(null);
  const writeLock = (0, import_react3.useRef)(false);
  const loadSessions = (0, import_react3.useCallback)(async () => {
    if (!mounted.current) return;
    sessionsController.current?.abort();
    const controller = new AbortController();
    const sequence = ++sessionsSequence.current;
    sessionsController.current = controller;
    controllers.current.add(controller);
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const result = await request("memory/sessions", { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted || sequence !== sessionsSequence.current) return;
      setSessions(result.sessions);
      setSessionsTruncated(result.truncated);
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted && sequence === sessionsSequence.current) {
        setSessionsError(errorMessage(cause));
      }
    } finally {
      controllers.current.delete(controller);
      if (sessionsController.current === controller) sessionsController.current = null;
      if (mounted.current && sequence === sessionsSequence.current) setSessionsLoading(false);
    }
  }, []);
  const loadView = (0, import_react3.useCallback)(async (selected, offset, mode) => {
    if (!mounted.current || selected !== navigation.current.session || offset !== navigation.current.offset) return;
    if (mode === "poll" && viewController.current !== null) return;
    if (pollTimer.current !== null) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
    viewController.current?.abort();
    const controller = new AbortController();
    const sequence = ++viewSequence.current;
    const generation = navigation.current.generation;
    viewController.current = controller;
    controllers.current.add(controller);
    setViewLoading(true);
    setViewError(null);
    const isCurrent = () => mounted.current && !controller.signal.aborted && sequence === viewSequence.current && selected === navigation.current.session && offset === navigation.current.offset && generation === navigation.current.generation;
    try {
      const result = await request(
        `memory/view?session=${encodeURIComponent(selected)}&offset=${offset}&limit=${PAGE_LIMIT}`,
        { signal: controller.signal }
      );
      if (!isCurrent()) return;
      if (result.view.session.id !== selected || result.view.offset !== offset) {
        throw new Error("\u8FD4\u56DE\u7684\u8BB0\u5FC6\u4E0E\u5F53\u524D\u4F1A\u8BDD\u6216\u9875\u7801\u4E0D\u7B26\uFF0C\u8BF7\u5237\u65B0\u72B6\u6001\u3002");
      }
      currentView.current = result.view;
      setView(result.view);
      setReceipt(null);
    } catch (cause) {
      if (isCurrent()) {
        setViewError(errorMessage(cause));
        setReceipt((previous) => previous === null ? null : "unknown");
      }
    } finally {
      controllers.current.delete(controller);
      if (viewController.current === controller) viewController.current = null;
      if (mounted.current && sequence === viewSequence.current && generation === navigation.current.generation) {
        setViewLoading(false);
      }
    }
  }, []);
  (0, import_react3.useEffect)(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sessionsSequence.current++;
      viewSequence.current++;
      if (pollTimer.current !== null) clearTimeout(pollTimer.current);
      pollTimer.current = null;
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
      sessionsController.current = null;
      viewController.current = null;
    };
  }, []);
  (0, import_react3.useEffect)(() => {
    if (!expanded || !view || view.session.id !== session || view.offset !== navigation.current.offset || viewLoading || viewError !== null) return;
    const active = view.runtime.running || view.runtime.queued || view.session.running || view.session.queued;
    if (!active && view.runtime.retryInMs === void 0) return;
    const sequence = viewSequence.current;
    const generation = navigation.current.generation;
    const offset = view.offset;
    const timer = setTimeout(() => {
      if (pollTimer.current === timer) pollTimer.current = null;
      if (!mounted.current || sequence !== viewSequence.current || generation !== navigation.current.generation || session !== navigation.current.session || offset !== navigation.current.offset) return;
      void loadView(session, offset, "poll");
    }, active ? POLL_INTERVAL_MS : Math.max(POLL_INTERVAL_MS, view.runtime.retryInMs ?? 0));
    pollTimer.current = timer;
    return () => {
      clearTimeout(timer);
      if (pollTimer.current === timer) pollTimer.current = null;
    };
  }, [expanded, view, session, viewLoading, viewError, loadView]);
  (0, import_react3.useEffect)(() => {
    if (!expanded) return;
    const selected = navigation.current;
    currentView.current = null;
    setView(null);
    setReceipt(null);
    setRunError(null);
    void loadSessions();
    if (selected.session) void loadView(selected.session, selected.offset, "manual");
    return () => {
      navigation.current.generation++;
      sessionsController.current?.abort();
      viewController.current?.abort();
      if (pollTimer.current !== null) clearTimeout(pollTimer.current);
      pollTimer.current = null;
    };
  }, [expanded, settingsKey, loadSessions, loadView]);
  const chooseSession = (selected) => {
    if (!mounted.current || selected === navigation.current.session) return;
    viewController.current?.abort();
    viewController.current = null;
    viewSequence.current++;
    if (pollTimer.current !== null) clearTimeout(pollTimer.current);
    pollTimer.current = null;
    navigation.current = { session: selected, offset: 0, generation: navigation.current.generation + 1, offsets: [0] };
    currentView.current = null;
    setSession(selected);
    setOffsets([0]);
    setView(null);
    setViewError(null);
    setRunError(null);
    setReceipt(null);
    setViewLoading(false);
    if (selected) void loadView(selected, 0, "manual");
  };
  const changePage = (direction) => {
    const selected = navigation.current.session;
    if (!mounted.current || !selected) return;
    let history = navigation.current.offsets;
    if (direction === "previous") {
      if (history.length < 2) return;
      history = history.slice(0, -1);
    } else {
      const snapshot = currentView.current;
      if (!snapshot || snapshot.session.id !== selected || snapshot.offset !== navigation.current.offset || !snapshot.hasMore || snapshot.records.length === 0) return;
      history = [...history, snapshot.offset + snapshot.records.length];
    }
    const offset = history[history.length - 1];
    navigation.current = { ...navigation.current, offset, offsets: history };
    setOffsets(history);
    void loadView(selected, offset, "manual");
  };
  const runNow = async () => {
    const selected = navigation.current.session;
    const snapshot = currentView.current;
    if (!mounted.current || writeLock.current || viewError !== null || receipt !== null || viewController.current !== null || !snapshot || snapshot.session.id !== selected || snapshot.offset !== navigation.current.offset || !snapshot.session.canRun || snapshot.session.running || snapshot.session.queued || snapshot.runtime.running || snapshot.runtime.queued) return;
    writeLock.current = true;
    const generation = navigation.current.generation;
    const controller = new AbortController();
    controllers.current.add(controller);
    setRunSession(selected);
    setRunError(null);
    setReceipt(null);
    const isCurrent = () => mounted.current && !controller.signal.aborted && selected === navigation.current.session && generation === navigation.current.generation;
    try {
      const result = await request("memory/run", {
        method: "POST",
        body: JSON.stringify({ session: selected }),
        signal: controller.signal
      });
      if (!isCurrent()) return;
      if (result.accepted.session !== selected || result.accepted.action !== "run-now" || result.accepted.state !== "queued" && result.accepted.state !== "merged") {
        throw new Error("\u8FD0\u884C\u56DE\u6267\u4E0D\u5339\u914D\uFF0C\u8BF7\u5237\u65B0\u72B6\u6001\u3002");
      }
      currentView.current = null;
      setReceipt(result.accepted.state);
      void loadView(selected, navigation.current.offset, "manual");
    } catch (cause) {
      if (isCurrent()) setRunError(errorMessage(cause));
    } finally {
      controllers.current.delete(controller);
      writeLock.current = false;
      if (mounted.current) setRunSession(null);
    }
  };
  if (!expanded) return null;
  const selectedIsListed = sessions.some((candidate) => candidate.id === session);
  const sessionItems = [
    { id: "", label: "\u9009\u62E9\u4F1A\u8BDD" },
    ...session && !selectedIsListed ? [{ id: session, label: `${session}\uFF08\u672A\u5728\u5217\u8868\u4E2D\uFF09` }] : [],
    ...sessions.map((candidate) => ({ id: candidate.id, label: `${candidate.id} \xB7 ${candidate.origin}` }))
  ];
  const sessionLabel = sessionItems.find((item) => item.id === session)?.label ?? "\u9009\u62E9\u4F1A\u8BDD";
  const displayedView = view?.session.id === session ? view : null;
  const pageIsCurrent = displayedView !== null && displayedView.offset === navigation.current.offset;
  const canRun = displayedView !== null && pageIsCurrent && displayedView.session.canRun && !displayedView.session.running && !displayedView.session.queued && !displayedView.runtime.running && !displayedView.runtime.queued && runSession === null && !viewLoading && viewError === null && receipt === null;
  const runReason = displayedView?.session.runReason;
  const busy = displayedView?.runtime.running || displayedView?.session.running;
  const queued = displayedView?.runtime.queued || displayedView?.session.queued;
  const retryPending = displayedView?.runtime.retryInMs !== void 0;
  const status = receipt ? viewError ? "\u5F85\u786E\u8BA4" : "\u6B63\u5728\u786E\u8BA4" : busy ? "\u8FD0\u884C\u4E2D" : queued ? "\u7B49\u5F85\u8FD0\u884C" : retryPending ? "\u7B49\u5F85\u81EA\u52A8\u91CD\u8BD5" : "\u7A7A\u95F2";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-fieldHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("label", { className: "dsh-bh-label", htmlFor: `${ids}-memory-session`, children: "\u4F1A\u8BDD" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Button, { variant: "ghost", size: "sm", onClick: () => {
          void loadSessions();
        }, children: sessionsLoading ? "\u5237\u65B0\u5217\u8868\u2026" : "\u5237\u65B0\u5217\u8868" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
        import_dsh_client_ui_primitives.Menu,
        {
          open: sessionMenuOpen,
          items: sessionItems,
          selectedId: session,
          className: "dsh-bh-sessionMenu",
          portal: true,
          minWidthFromAnchor: true,
          maxVisibleRows: 8,
          autoFocus: true,
          onClose: () => setSessionMenuOpen(false),
          onSelect: (id) => {
            setSessionMenuOpen(false);
            chooseSession(id);
          },
          anchor: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
            import_dsh_client_ui_primitives.Button,
            {
              id: `${ids}-memory-session`,
              variant: "outline",
              size: "md",
              className: "dsh-bh-sessionTrigger",
              "aria-label": `\u4F1A\u8BDD\uFF1A${sessionLabel}`,
              "aria-haspopup": "menu",
              "aria-expanded": sessionMenuOpen,
              "aria-describedby": `${ids}-memory-session-hint`,
              onClick: () => setSessionMenuOpen(!sessionMenuOpen),
              children: [
                sessionLabel,
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.IconChevronDownOutlineRegular, { size: 16 })
              ]
            }
          )
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { id: `${ids}-memory-session-hint`, className: "dsh-bh-hint", children: [
        "\u4EC5\u5217\u51FA\u53EF\u8BBF\u95EE\u7684\u5DF2\u52A0\u8F7D\u4F1A\u8BDD\u3002",
        sessionsTruncated ? " \u6700\u591A\u663E\u793A 50 \u4E2A\u4F1A\u8BDD\u3002" : ""
      ] })
    ] }),
    sessionsError !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-error", role: "alert", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { className: "dsh-bh-msg", children: [
        "\u4F1A\u8BDD\u5217\u8868\u8BFB\u53D6\u5931\u8D25\uFF1A",
        sessionsError
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Button, { variant: "outline", size: "sm", onClick: () => {
        void loadSessions();
      }, children: "\u91CD\u8BD5\u5217\u8868" })
    ] }) : null,
    !sessionsLoading && sessions.length === 0 && !session && sessionsError === null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: "\u6682\u65E0\u53EF\u67E5\u770B\u7684\u4F1A\u8BDD\u3002\u65B0\u5EFA\u4F1A\u8BDD\u540E\u5237\u65B0\u5217\u8868\u3002" }) : null,
    session ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-actions dsh-bh-memoryActions", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Button, { variant: "ghost", size: "sm", onClick: () => {
          void loadView(navigation.current.session, navigation.current.offset, "manual");
        }, children: "\u5237\u65B0\u72B6\u6001" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_dsh_client_ui_primitives.Button,
          {
            variant: "primary",
            size: "sm",
            disabled: !canRun,
            "aria-describedby": `${ids}-memory-run-hint`,
            onClick: () => {
              void runNow();
            },
            children: runSession === session ? "\u6B63\u5728\u63D0\u4EA4\u2026" : "\u7ACB\u5373\u8FD0\u884C"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { id: `${ids}-memory-run-hint`, className: "dsh-bh-hint", children: [
        "\u67E5\u770B\u8BB0\u5FC6\u4E0D\u6536\u8D39\u3002\u7ACB\u5373\u8FD0\u884C\u53EF\u80FD\u4EA7\u751F\u6A21\u578B\u8D39\u7528\u3002",
        runReason ? ` ${RUN_REASONS[runReason]}\u3002` : "",
        runSession !== null && runSession !== session ? " \u6B63\u5728\u63D0\u4EA4\u5176\u4ED6\u4F1A\u8BDD\u7684\u8BF7\u6C42\u3002" : ""
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-memoryFeedback", role: "status", "aria-live": "polite", children: [
        viewLoading ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: "\u6B63\u5728\u8BFB\u53D6\u8BB0\u5FC6\u2026" }) : null,
        receipt !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: RECEIPTS[receipt] }) : null
      ] }),
      viewError !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-error", role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { className: "dsh-bh-msg", children: [
          "\u8BB0\u5FC6\u8BFB\u53D6\u5931\u8D25\uFF1A",
          viewError,
          displayedView ? "\uFF1B\u4ECD\u663E\u793A\u4E0A\u6B21\u7ED3\u679C\u3002" : ""
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Button, { variant: "outline", size: "sm", onClick: () => {
          void loadView(navigation.current.session, navigation.current.offset, "manual");
        }, children: "\u91CD\u8BD5\u8BFB\u53D6" })
      ] }) : null,
      runError !== null ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-error", role: "alert", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("p", { className: "dsh-bh-msg", children: [
          "\u8FD0\u884C\u8BF7\u6C42\u5931\u8D25\uFF1A",
          runError
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          import_dsh_client_ui_primitives.Button,
          {
            variant: "outline",
            size: "sm",
            disabled: !canRun,
            "aria-describedby": `${ids}-memory-run-hint`,
            onClick: () => {
              void runNow();
            },
            children: "\u91CD\u8BD5\u8FD0\u884C"
          }
        )
      ] }) : null
    ] }) : null,
    displayedView ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-memorySnapshot", "aria-busy": viewLoading, children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { className: "dsh-bh-memorySection", "aria-labelledby": `${ids}-memory-runtime`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h4", { id: `${ids}-memory-runtime`, className: "dsh-bh-memorySectionTitle", children: "\u8FD0\u884C\u72B6\u6001" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("dl", { className: "dsh-bh-memoryFacts", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u5BF9\u8BDD\u8BB0\u5FC6" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: displayedView.enabled ? "\u5DF2\u542F\u7528" : "\u672A\u542F\u7528" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u8FD0\u884C\u72B6\u6001" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("dd", { children: [
            status,
            !receipt && busy && queued ? "\uFF1B\u53E6\u6709\u8BF7\u6C42\u6392\u961F" : ""
          ] }),
          displayedView.runtime.error && !receipt && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u6700\u8FD1\u8FD0\u884C\u9519\u8BEF" }),
          displayedView.runtime.error && !receipt && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { className: "dsh-bh-msg", children: runtimeMessage(displayedView.runtime.error, retryPending) }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u5F85\u5904\u7406\u6D88\u606F" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("dd", { children: [
            formatNumber(displayedView.tail.sourceCount),
            " \u6761 \xB7 ",
            formatNumber(displayedView.tail.tokens),
            " tokens"
          ] })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("section", { className: "dsh-bh-memorySection", "aria-labelledby": `${ids}-memory-records`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-cardHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h4", { id: `${ids}-memory-records`, className: "dsh-bh-memorySectionTitle", children: "\u8BB0\u5FC6\u8BB0\u5F55" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-bh-hint", children: displayedView.records.length > 0 ? `\u8BB0\u5F55 ${displayedView.offset + 1}\u2013${displayedView.offset + displayedView.records.length} / ${displayedView.total}` : `\u5171 ${displayedView.total} \u6761` })
        ] }),
        displayedView.records.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: displayedView.total === 0 ? displayedView.enabled ? "\u8FD8\u6CA1\u6709\u8BB0\u5FC6\u3002\u7EE7\u7EED\u5BF9\u8BDD\u540E\u4F1A\u81EA\u52A8\u63D0\u53D6\u3002" : "\u542F\u7528\u5BF9\u8BDD\u8BB0\u5FC6\u540E\u7EE7\u7EED\u5BF9\u8BDD\uFF0C\u5373\u53EF\u5728\u8FD9\u91CC\u67E5\u770B\u3002" : "\u672C\u9875\u6682\u65E0\u8BB0\u5F55\u3002\u5237\u65B0\u72B6\u6001\u6216\u8FD4\u56DE\u4E0A\u4E00\u9875\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("ol", { className: "dsh-bh-memoryRecords", children: displayedView.records.map((record, index) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("li", { className: "dsh-bh-memoryRecord", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-memoryContent", children: record.content }),
          record.contentTruncated ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: "\u5185\u5BB9\u8FC7\u957F\uFF0C\u5DF2\u622A\u65AD\u3002" }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "dsh-bh-memoryRecordHead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: record.kind === "observation" ? "\u63D0\u53D6\u8BB0\u5F55" : "\u6574\u7406\u8BB0\u5F55" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "dsh-bh-dim", children: [
              STATUS[record.status],
              record.protected ? " \xB7 \u53D7\u4FDD\u62A4" : ""
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-bh-dim", children: record.confirmed === true ? "\u5DF2\u4FDD\u5B58" : "\u4FDD\u5B58\u672A\u786E\u8BA4" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-bh-dim", children: record.visible === "unknown" ? "\u4E0A\u4E0B\u6587\u72B6\u6001\u672A\u77E5" : record.visible ? "\u5DF2\u52A0\u5165\u4E0A\u4E0B\u6587" : "\u672A\u52A0\u5165\u4E0A\u4E0B\u6587" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("details", { className: "dsh-bh-memoryAnchors", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("summary", { children: "\u6765\u6E90\u4E0E\u8BE6\u60C5" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("dl", { className: "dsh-bh-memoryFacts dsh-bh-memoryRecordFacts", children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u5DF2\u5199\u5165\u4F1A\u8BDD" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: truth(record.committed) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u8BB0\u5FC6 ID" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "dsh-bh-mono", children: record.id }) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u91CD\u8981\u7A0B\u5EA6" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: RELEVANCE[record.relevance] }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u5DF2\u786E\u8BA4\u4FDD\u5B58" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: truth(record.confirmed) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u5DF2\u52A0\u5165\u4E0A\u4E0B\u6587" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: truth(record.visible) }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u6765\u6E90\u5E8F\u53F7" }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: anchors(record.sourceSeqs) }),
              record.supportIDs.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dt", { children: "\u76F8\u5173\u8BB0\u5FC6 ID" }),
              record.supportIDs.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("dd", { children: anchors(record.supportIDs) })
            ] }),
            record.anchorsTruncated ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: "\u4EC5\u663E\u793A\u90E8\u5206\u6765\u6E90\u548C\u76F8\u5173\u8BB0\u5FC6\u3002" }) : null
          ] })
        ] }, `${record.kind}:${record.id}:${displayedView.offset + index}`)) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("nav", { className: "dsh-bh-actions dsh-bh-memoryPagination", "aria-label": "\u8BB0\u5FC6\u8BB0\u5F55\u5206\u9875", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_dsh_client_ui_primitives.Button, { variant: "ghost", size: "sm", disabled: offsets.length < 2, onClick: () => changePage("previous"), children: "\u4E0A\u4E00\u9875" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "dsh-bh-hint", children: [
            "\u7B2C ",
            offsets.length,
            " \u9875",
            !pageIsCurrent ? "\uFF08\u4ECD\u663E\u793A\u4E0A\u6B21\u7ED3\u679C\uFF09" : ""
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
            import_dsh_client_ui_primitives.Button,
            {
              variant: "ghost",
              size: "sm",
              disabled: receipt !== null || !pageIsCurrent || !displayedView.hasMore || displayedView.records.length === 0,
              onClick: () => changePage("next"),
              children: "\u4E0B\u4E00\u9875"
            }
          )
        ] }),
        displayedView.hasMore && displayedView.records.length < displayedView.limit ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "dsh-bh-hint", children: "\u5185\u5BB9\u8F83\u591A\uFF0C\u4F59\u4E0B\u8BB0\u5F55\u89C1\u4E0B\u4E00\u9875\u3002" }) : null
      ] }),
      renderMemoryDiagnostics(displayedView, ids)
    ] }) : null
  ] });
}

// src/client/index.tsx
var import_jsx_runtime3 = require("react/jsx-runtime");
var SECTION_ID = "dsh-blackhole";
var SECTION_ORDER = 55;
var ROW_KEYS = ["dsh-blackhole#dsh-blackhole", "dsh-blackhole#compaction-basic"];
var MODE_LABELS = {
  native: "\u5B98\u65B9\u538B\u7F29",
  blackhole: "\u672C\u5730\u6458\u8981",
  ledger: "\u9010\u5B57\u8BB0\u5F55",
  index: "\u5DE5\u5177\u7D22\u5F15"
};
var MODE_HINTS = {
  native: "\u7528\u6A21\u578B\u603B\u7ED3\u65E9\u671F\u5BF9\u8BDD\uFF0C\u53EF\u80FD\u4EA7\u751F\u8D39\u7528\u3002",
  blackhole: "\u4FDD\u7559\u76EE\u6807\u3001\u8981\u6C42\u548C\u8FDB\u5C55\uFF0C\u4E0D\u8C03\u7528\u6A21\u578B\u3002",
  ledger: "\u9010\u5B57\u4FDD\u7559\u91CD\u8981\u4E8B\u5B9E\u548C\u8981\u6C42\uFF0C\u4E0D\u8C03\u7528\u6A21\u578B\u3002",
  index: "\u4FDD\u7559\u5DE5\u5177\u7ED3\u679C\u7D22\u5F15\u548C\u62A5\u9519\u4FE1\u606F\uFF0C\u4E0D\u8C03\u7528\u6A21\u578B\u3002"
};
var MODE_OPTIONS = Object.keys(MODE_LABELS).map((value) => ({ value, label: MODE_LABELS[value] }));
var formatTokens = (tokens) => tokens.toLocaleString("en-US");
function SideMeta({ source, side }) {
  const ratio = side.tokens > 0 ? source / side.tokens : 0;
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { className: "dsh-bh-paneMeta", children: [
    formatTokens(source),
    " \u2192 ",
    formatTokens(side.tokens),
    " tokens \xB7 \u538B\u7F29 ",
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("b", { children: [
      ratio.toFixed(1),
      "\xD7"
    ] }),
    " \xB7 ",
    side.totalLines,
    " \u884C"
  ] });
}
function Pane({ name, source, side, active }) {
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-pane", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-paneHead", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-paneName", children: name }),
      active ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_dsh_client_ui_primitives2.Tag, { tone: "neutral", children: "\u5F53\u524D" }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(SideMeta, { source, side }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("pre", { className: "dsh-bh-pre", children: side.text })
  ] });
}
function BlackholeSettingsPage() {
  const ids = (0, import_react4.useId)();
  const [memoryOpen, setMemoryOpen] = (0, import_react4.useState)(false);
  const {
    state,
    stateError,
    busy,
    writing,
    preview,
    previewError,
    load,
    write,
    draft,
    dirty,
    editDraft,
    save,
    saveError,
    notice,
    memoryDraft,
    memoryDirty,
    editMemory,
    saveMemory,
    memorySaveError,
    memoryNotice
  } = useSettings();
  const { providers, providersLoading, providersError, loadProviders, catalogs } = useModelCatalog(draft, memoryDraft);
  const modelFields = (id, route, catalog, update, summary = false) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-fieldGrid", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dsh-bh-label", htmlFor: `${id}-provider`, children: "\u63D0\u4F9B\u65B9" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        import_dsh_client_ui_primitives2.Input,
        {
          id: `${id}-provider`,
          className: "dsh-bh-inputLayout",
          type: "text",
          list: `${id}-providers`,
          required: true,
          maxLength: 256,
          value: route.provider,
          autoComplete: "off",
          spellCheck: false,
          "aria-describedby": `${id}-provider-hint`,
          onChange: (event) => {
            update("provider", event.target.value);
          }
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("datalist", { id: `${id}-providers`, children: providers.map((provider) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: provider.id, children: provider.name }, provider.id)) }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${id}-provider-hint`, className: providersLoading || providersError ? "dsh-bh-hint" : "dsh-bh-srOnly", children: providersLoading ? "\u52A0\u8F7D\u63D0\u4F9B\u65B9\u2026" : providersError === null ? "\u9009\u62E9\u6216\u8F93\u5165\u63D0\u4F9B\u65B9\u6807\u8BC6\u3002" : `\u52A0\u8F7D\u5931\u8D25\uFF0C\u53EF\u624B\u52A8\u586B\u5199\uFF1A${providersError}` }),
      providersError && /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        import_dsh_client_ui_primitives2.Button,
        {
          type: "button",
          variant: "ghost",
          size: "sm",
          className: "dsh-bh-inlineAction",
          disabled: providersLoading,
          onClick: () => {
            void loadProviders();
          },
          children: "\u91CD\u65B0\u52A0\u8F7D\u63D0\u4F9B\u65B9"
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dsh-bh-label", htmlFor: `${id}-model`, children: "\u6A21\u578B ID" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        import_dsh_client_ui_primitives2.Input,
        {
          id: `${id}-model`,
          className: "dsh-bh-inputLayout",
          type: "text",
          list: `${id}-models`,
          required: true,
          maxLength: 256,
          value: route.model,
          autoComplete: "off",
          spellCheck: false,
          "aria-describedby": `${id}-catalog-hint`,
          onChange: (event) => {
            update("model", event.target.value);
          }
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("datalist", { id: `${id}-models`, children: (catalog?.models ?? []).map((model) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: model.id, children: model.name }, model.id)) }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${id}-catalog-hint`, className: catalog?.loading || catalog?.error ? "dsh-bh-hint" : "dsh-bh-srOnly", role: "status", children: catalog?.loading ? "\u52A0\u8F7D\u6A21\u578B\u2026" : catalog?.error ? `\u52A0\u8F7D\u5931\u8D25\uFF0C\u53EF\u624B\u52A8\u586B\u5199\uFF1A${catalog.error}` : "\u9009\u62E9\u6216\u8F93\u5165\u6A21\u578B ID\u3002" })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("label", { className: "dsh-bh-label", htmlFor: `${id}-max-tokens`, children: [
        summary ? "\u6458\u8981\u8F93\u51FA\u4E0A\u9650" : "\u5355\u6B21\u8F93\u51FA\u4E0A\u9650",
        "\uFF08tokens\uFF09"
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        import_dsh_client_ui_primitives2.Input,
        {
          id: `${id}-max-tokens`,
          className: "dsh-bh-inputLayout dsh-bh-number",
          type: "number",
          min: "1",
          max: summary ? 1e6 : MEMORY_MODEL_OUTPUT.max,
          step: "1",
          required: true,
          value: route.maxTokens,
          "aria-describedby": `${id}-budget-hint`,
          onChange: (event) => {
            update("maxTokens", event.target.value);
          }
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${id}-budget-hint`, className: "dsh-bh-srOnly", children: "\u9650\u5236\u5355\u6B21\u8F93\u51FA\u957F\u5EA6\uFF0C\u4E0D\u9650\u5236\u603B\u8D39\u7528\u3002" })
    ] })
  ] });
  const memoryRouteFields = (key, label, route, update, optional = true) => {
    const id = `${ids}-memory-${key}`;
    const catalog = catalogs.get(route.provider.trim());
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-memoryRoute", role: "group", "aria-label": label, children: [
      optional ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-bh-field", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { id: `${id}-use`, className: "dsh-bh-fieldHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-label", children: label }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          import_dsh_client_ui_primitives2.Switch,
          {
            label: key === "model" ? "\u6307\u5B9A\u8BB0\u5FC6\u6A21\u578B" : `\u4E3A${label}\u6307\u5B9A\u6A21\u578B`,
            checked: route.use,
            disabled: writing,
            describedBy: key === "model" ? `${id}-route-hint` : `${ids}-memory-models-hint`,
            onChange: (use) => {
              update({ use });
            }
          }
        )
      ] }) }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h4", { className: "dsh-bh-memoryRouteTitle", children: label }),
      key === "model" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${id}-route-hint`, className: "dsh-bh-hint", children: "\u9009\u62E9\u652F\u6301\u5DE5\u5177\u8C03\u7528\u7684\u6A21\u578B\u3002" }) : null,
      route.use || !optional ? modelFields(id, route, catalog, (field, value) => update({ [field]: value })) : null
    ] }, key);
  };
  const errorBox = stateError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-error", role: "alert", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-msg", children: stateError }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_dsh_client_ui_primitives2.Button, { type: "button", variant: "ghost", size: "sm", onClick: () => {
      void load();
    }, disabled: busy, children: "\u91CD\u8BD5" })
  ] });
  const head = /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { className: "dsh-bh-head", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h2", { className: "dsh-bh-title", children: "\u4E0A\u4E0B\u6587\u538B\u7F29" }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-desc", children: "\u538B\u7F29\u65E9\u671F\u5BF9\u8BDD\uFF0C\u4E3A\u65B0\u6D88\u606F\u817E\u51FA\u7A7A\u95F4\u3002" })
  ] });
  if (state === null || draft === null) {
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh", children: [
      head,
      stateError === null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-dim", role: "status", children: "\u8BFB\u53D6\u4E2D\u2026" }) : errorBox
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh", children: [
    head,
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("section", { className: "dsh-bh-card", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-fieldHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-label", children: "\u538B\u7F29\u65B9\u5F0F" }),
        state.mode === "native" ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(import_dsh_client_ui_primitives2.Tag, { tone: "quiet", children: "\u9ED8\u8BA4" }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          import_dsh_client_ui_primitives2.Button,
          {
            type: "button",
            variant: "ghost",
            size: "sm",
            disabled: busy,
            onClick: () => {
              void write("mode", { mode: "native" });
            },
            children: "\u6062\u590D\u5B98\u65B9\u538B\u7F29"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-hint", children: "\u5207\u6362\u540E\u81EA\u52A8\u4FDD\u5B58\uFF0C\u6240\u6709\u9884\u8BBE\u4E0B\u6B21\u538B\u7F29\u65F6\u91C7\u7528\u3002" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-bh-controls", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        import_dsh_client_ui_primitives2.SegmentedControl,
        {
          id: "dsh-bh-mode",
          className: "dsh-bh-mode",
          label: "\u538B\u7F29\u65B9\u5F0F",
          value: state.mode,
          options: MODE_OPTIONS,
          disabled: busy,
          onChange: (mode) => {
            void write("mode", { mode });
          }
        }
      ) }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { id: `dsh-bh-mode-${state.mode}-panel`, role: "tabpanel", "aria-labelledby": `dsh-bh-mode-${state.mode}`, children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-hint", role: "status", children: MODE_HINTS[state.mode] }) })
    ] }) }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-bh-card", "aria-labelledby": `${ids}-settings-title`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-cardHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { id: `${ids}-settings-title`, className: "dsh-bh-cardTitle", children: "\u538B\u7F29\u8BBE\u7F6E" }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-dim", role: "status", children: dirty ? "\u672A\u4FDD\u5B58" : state.settingsInherited ? "\u8DDF\u968F\u9884\u8BBE" : "\u5DF2\u4FDD\u5B58" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-settings-hint`, className: "dsh-bh-hint", children: state.settingsInherited ? "\u4FDD\u5B58\u540E\u5E94\u7528\u5230\u6240\u6709\u9884\u8BBE\u3002" : "\u5DF2\u8986\u76D6\u6240\u6709\u9884\u8BBE\u3002" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("form", { onSubmit: save, noValidate: true, "aria-describedby": `${ids}-settings-hint`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("fieldset", { className: "dsh-bh-settingsFields", disabled: writing, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("legend", { className: "dsh-bh-srOnly", children: "\u538B\u7F29\u8BBE\u7F6E" }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-fieldGrid", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dsh-bh-label", htmlFor: `${ids}-interval`, children: "\u538B\u7F29\u95F4\u9694\uFF08\u8F6E\uFF09" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Input,
                {
                  id: `${ids}-interval`,
                  className: "dsh-bh-inputLayout",
                  type: "number",
                  min: "0",
                  max: "10000",
                  step: "1",
                  required: true,
                  value: draft.roundInterval,
                  "aria-describedby": `${ids}-round-hint`,
                  onChange: (event) => {
                    editDraft("roundInterval", event.target.value);
                  }
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dsh-bh-label", htmlFor: `${ids}-retain`, children: "\u4FDD\u7559\u6700\u8FD1\u5BF9\u8BDD\uFF08\u8F6E\uFF09" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Input,
                {
                  id: `${ids}-retain`,
                  className: "dsh-bh-inputLayout",
                  type: "number",
                  min: "0",
                  max: "10000",
                  step: "1",
                  required: true,
                  value: draft.retainRounds,
                  "aria-describedby": `${ids}-retain-hint`,
                  onChange: (event) => {
                    editDraft("retainRounds", event.target.value);
                  }
                }
              )
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-round-hint`, className: "dsh-bh-hint", children: "\u6BCF\u6B21\u5B8C\u6574\u56DE\u590D\u7B97\u4E00\u8F6E\u3002\u586B 0 \u5173\u95ED\u5B9A\u671F\u538B\u7F29\u3002" }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-retain-hint`, className: "dsh-bh-hint", children: "\u5B9A\u671F\u538B\u7F29\u4F1A\u4FDD\u7559\u5F53\u524D\u8F6E\u53CA\u6700\u8FD1\u51E0\u8F6E\u3002" }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { id: `${ids}-summary-mode`, className: "dsh-bh-fieldHead", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-label", children: "\u6307\u5B9A\u6458\u8981\u6A21\u578B" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Switch,
                {
                  label: "\u6307\u5B9A\u6458\u8981\u6A21\u578B",
                  checked: draft.summaryMode === "custom",
                  disabled: writing,
                  describedBy: `${ids}-model-hint`,
                  onChange: (custom) => {
                    editDraft("summaryMode", custom ? "custom" : "inherit");
                  }
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-model-hint`, className: "dsh-bh-hint", children: "\u4EC5\u7528\u4E8E\u5B98\u65B9\u538B\u7F29\u3002\u5173\u95ED\u540E\u4F7F\u7528\u9884\u8BBE\u7684\u6A21\u578B\u3002" })
          ] }),
          draft.summaryMode === "custom" ? modelFields(
            ids,
            draft,
            catalogs.get(draft.provider.trim()),
            editDraft,
            true
          ) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "submit",
              variant: "primary",
              size: "sm",
              disabled: busy || !dirty,
              children: writing ? "\u5904\u7406\u4E2D\u2026" : "\u4FDD\u5B58\u538B\u7F29\u8BBE\u7F6E"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: busy || !dirty && state.settingsInherited,
              "aria-label": "\u6062\u590D\u538B\u7F29\u9884\u8BBE",
              onClick: () => {
                void write("settings", { inherit: true });
              },
              children: "\u6062\u590D\u9884\u8BBE\u503C"
            }
          )
        ] }),
        saveError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-msg dsh-bh-saveMessage", role: "alert", children: saveError }),
        notice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-dim dsh-bh-saveMessage", role: "status", children: notice })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("section", { className: "dsh-bh-card", "aria-labelledby": `${ids}-memory-title`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-cardHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h3", { id: `${ids}-memory-title`, className: "dsh-bh-cardTitle", children: "\u5BF9\u8BDD\u8BB0\u5FC6" }),
        memoryDraft === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-dim", role: "status", children: memoryDirty ? "\u672A\u4FDD\u5B58" : state.memoryInherited ? "\u8DDF\u968F\u9884\u8BBE" : "\u5DF2\u4FDD\u5B58" })
      ] }),
      memoryDraft === null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-msg", role: "alert", children: "\u8BB0\u5FC6\u8BBE\u7F6E\u4E0D\u53EF\u7528\uFF0C\u8BF7\u66F4\u65B0 dsh-blackhole \u540E\u91CD\u542F DSH\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("form", { onSubmit: saveMemory, noValidate: true, "aria-describedby": `${ids}-memory-hint`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("p", { id: `${ids}-memory-hint`, className: "dsh-bh-hint", children: [
          "\u81EA\u52A8\u8BB0\u5F55\u91CD\u8981\u4FE1\u606F\uFF0C\u4F9B\u672C\u4F1A\u8BDD\u540E\u7EED\u4F7F\u7528\u3002",
          state.memoryInherited && "\u4FDD\u5B58\u540E\u5BF9\u6240\u6709\u9884\u8BBE\u751F\u6548\u3002"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("fieldset", { className: "dsh-bh-settingsFields", disabled: writing, children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("legend", { className: "dsh-bh-srOnly", children: "\u5BF9\u8BDD\u8BB0\u5FC6\u8BBE\u7F6E" }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { id: `${ids}-memory-enabled`, className: "dsh-bh-fieldHead", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-label", children: "\u542F\u7528\u5BF9\u8BDD\u8BB0\u5FC6" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Switch,
                {
                  label: "\u542F\u7528\u5BF9\u8BDD\u8BB0\u5FC6",
                  checked: memoryDraft.enabled,
                  disabled: writing,
                  describedBy: `${ids}-memory-enable-hint`,
                  onChange: (enabled) => {
                    editMemory((previous) => ({ ...previous, enabled }));
                  }
                }
              )
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-memory-enable-hint`, className: "dsh-bh-hint", children: "\u542F\u7528\u540E\u53EF\u80FD\u4EA7\u751F\u989D\u5916\u6A21\u578B\u8D39\u7528\uFF0C\u5173\u95ED\u540E\u4ECD\u53EF\u67E5\u770B\u5DF2\u6709\u8BB0\u5FC6\u3002" })
          ] }),
          memoryRouteFields("model", "\u6307\u5B9A\u8BB0\u5FC6\u6A21\u578B", memoryDraft.models.model, (next) => {
            editMemory((previous) => ({ ...previous, models: { ...previous.models, model: { ...previous.models.model, ...next } } }));
          }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("details", { className: "dsh-bh-memoryDetails", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("summary", { children: "\u9AD8\u7EA7\u6A21\u578B\u8BBE\u7F6E" }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-memory-models-hint`, className: "dsh-bh-hint", children: "\u5404\u9636\u6BB5\u4F18\u5148\u4F7F\u7528\u6307\u5B9A\u6A21\u578B\uFF0C\u5931\u8D25\u540E\u4F9D\u6B21\u5C1D\u8BD5\u8BB0\u5FC6\u6A21\u578B\u548C\u5907\u7528\u6A21\u578B\u3002" }),
            ["observerModel", "reflectorModel", "dropperModel"].map((key) => memoryRouteFields(
              key,
              { observerModel: "\u63D0\u53D6\u8BB0\u5FC6", reflectorModel: "\u6574\u7406\u8BB0\u5FC6", dropperModel: "\u6E05\u7406\u65E7\u8BB0\u5FC6" }[key],
              memoryDraft.models[key],
              (next) => {
                editMemory((previous) => ({ ...previous, models: { ...previous.models, [key]: { ...previous.models[key], ...next } } }));
              }
            )),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("h4", { className: "dsh-bh-memoryRouteTitle", children: "\u5907\u7528\u6A21\u578B" }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-hint", children: "\u6700\u591A 4 \u4E2A\uFF0C\u6309\u987A\u5E8F\u5C1D\u8BD5\u3002" })
            ] }),
            memoryDraft.fallbackModels.map((route, index) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-memoryFallback", children: [
              memoryRouteFields(`fallback-${index}`, `\u5907\u7528\u6A21\u578B ${index + 1}`, route, (next) => {
                editMemory((previous) => ({ ...previous, fallbackModels: previous.fallbackModels.map((current, position) => position === index ? { ...current, ...next } : current) }));
              }, false),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Button,
                {
                  type: "button",
                  variant: "ghost",
                  size: "sm",
                  className: "dsh-bh-inlineAction",
                  "aria-label": `\u79FB\u9664\u5907\u7528\u6A21\u578B ${index + 1}`,
                  onClick: () => {
                    editMemory((previous) => ({ ...previous, fallbackModels: previous.fallbackModels.filter((_, position) => position !== index) }));
                  },
                  children: "\u79FB\u9664"
                }
              )
            ] }, index)),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
              import_dsh_client_ui_primitives2.Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                disabled: writing || memoryDraft.fallbackModels.length >= MEMORY_MAX_FALLBACKS,
                onClick: () => {
                  editMemory((previous) => previous.fallbackModels.length >= MEMORY_MAX_FALLBACKS ? previous : {
                    ...previous,
                    fallbackModels: [...previous.fallbackModels, { ...memoryModelDraft(null), use: true }]
                  });
                },
                children: "\u6DFB\u52A0\u5907\u7528\u6A21\u578B"
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("details", { className: "dsh-bh-memoryDetails", children: [
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("summary", { children: "\u9AD8\u7EA7\u5904\u7406\u8BBE\u7F6E" }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "dsh-bh-fieldGrid", children: MEMORY_NUMBERS.map(({ key, label, min, max }) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("label", { className: "dsh-bh-label", htmlFor: `${ids}-memory-${key}`, children: label }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                import_dsh_client_ui_primitives2.Input,
                {
                  id: `${ids}-memory-${key}`,
                  className: "dsh-bh-inputLayout",
                  type: "number",
                  min,
                  max,
                  step: "1",
                  required: true,
                  value: memoryDraft.numbers[key],
                  "aria-describedby": `${ids}-memory-schedule-hint`,
                  onChange: (event) => {
                    editMemory((previous) => ({ ...previous, numbers: { ...previous.numbers, [key]: event.target.value } }));
                  }
                }
              )
            ] }, key)) }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-memory-schedule-hint`, className: "dsh-bh-hint", children: "\u957F\u6D88\u606F\u4F1A\u5206\u6279\u63D0\u53D6\u3002\u91CD\u8BD5\u95F4\u9694\u5927\u4E8E 0 \u65F6\uFF0C\u540E\u53F0\u9996\u6B21\u8D85\u65F6\u540E\u81EA\u52A8\u91CD\u8BD5\u4E00\u6B21\uFF0C\u53EF\u80FD\u4EA7\u751F\u6A21\u578B\u8D39\u7528\u3002\u518D\u6B21\u5931\u8D25\u540E\u7B49\u5F85\u65B0\u7684\u4F1A\u8BDD\u6D3B\u52A8\u3002" }),
            /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-field", children: [
              /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { id: `${ids}-memory-subagents`, className: "dsh-bh-fieldHead", children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "dsh-bh-label", children: "\u8BB0\u5F55\u5B50\u4EE3\u7406\u5BF9\u8BDD" }),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  import_dsh_client_ui_primitives2.Switch,
                  {
                    label: "\u8BB0\u5F55\u5B50\u4EE3\u7406\u5BF9\u8BDD",
                    checked: memoryDraft.subagents,
                    disabled: writing,
                    describedBy: `${ids}-memory-subagents-hint`,
                    onChange: (subagents) => {
                      editMemory((previous) => ({ ...previous, subagents }));
                    }
                  }
                )
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { id: `${ids}-memory-subagents-hint`, className: "dsh-bh-hint", children: "\u4E0D\u5F71\u54CD\u666E\u901A\u5206\u652F\u4F1A\u8BDD\u3002" })
            ] })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "submit",
              variant: "primary",
              size: "sm",
              disabled: busy || !memoryDirty,
              children: writing ? "\u5904\u7406\u4E2D\u2026" : "\u4FDD\u5B58\u8BB0\u5FC6\u8BBE\u7F6E"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            import_dsh_client_ui_primitives2.Button,
            {
              type: "button",
              variant: "outline",
              size: "sm",
              disabled: busy || !memoryDirty && state.memoryInherited,
              "aria-label": "\u6062\u590D\u8BB0\u5FC6\u9884\u8BBE",
              onClick: () => {
                void write("memory", { inherit: true });
              },
              children: "\u6062\u590D\u9884\u8BBE\u503C"
            }
          )
        ] }),
        memorySaveError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-msg dsh-bh-saveMessage", role: "alert", children: memorySaveError }),
        memoryNotice === null ? null : /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-dim dsh-bh-saveMessage", role: "status", children: memoryNotice })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("details", { className: "dsh-bh-card dsh-bh-memoryPanel", onToggle: (event) => setMemoryOpen(event.currentTarget.open), children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("summary", { className: "dsh-bh-cardTitle", children: "\u67E5\u770B\u4F1A\u8BDD\u8BB0\u5FC6" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(MemoryPanel, { expanded: memoryOpen, settingsKey: JSON.stringify([state.memoryInherited, state.memory]) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("details", { className: "dsh-bh-card dsh-bh-preview", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("summary", { className: "dsh-bh-cardTitle", children: "\u672C\u5730\u538B\u7F29\u6548\u679C\u5BF9\u6BD4" }),
      preview && /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("p", { className: "dsh-bh-hint", children: [
        "\u793A\u4F8B\u5BF9\u8BDD\u5171 ",
        preview.source.messages,
        " \u6761\u6D88\u606F\uFF0C",
        formatTokens(preview.source.tokens),
        " tokens\u3002"
      ] }),
      preview === null ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { className: "dsh-bh-dim", children: previewError === null ? "\u8BFB\u53D6\u4E2D\u2026" : `\u65E0\u6CD5\u52A0\u8F7D\u793A\u4F8B\uFF1A${previewError}` }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "dsh-bh-panes", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          Pane,
          {
            name: MODE_LABELS.blackhole,
            source: preview.source.tokens,
            side: preview.sides.blackhole,
            active: state.mode === "blackhole"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          Pane,
          {
            name: MODE_LABELS.ledger,
            source: preview.source.tokens,
            side: preview.sides.ledger,
            active: state.mode === "ledger"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
          Pane,
          {
            name: MODE_LABELS.index,
            source: preview.source.tokens,
            side: preview.sides.index,
            active: state.mode === "index"
          }
        )
      ] })
    ] }),
    errorBox
  ] });
}
var inject = ["slots"];
function apply(ctx) {
  const host = ctx;
  host.effect(() => mountStyles(), "dsh-blackhole: settings styles");
  host.effect(() => host.slots.inject("settings.section", () => host.slots.register({
    name: "settings.section",
    id: SECTION_ID,
    order: SECTION_ORDER,
    label: () => "\u4E0A\u4E0B\u6587\u538B\u7F29",
    inject: () => ({})
  }, BlackholeSettingsPage)), "dsh-blackhole: settings section");
  for (const key of ROW_KEYS) {
    host.effect(() => host.slots.inject("plugins.row.config", () => host.slots.register({
      name: "plugins.row.config",
      key,
      inject: () => ({})
    }, BlackholeSettingsPage)), `dsh-blackhole: row page ${key}`);
  }
}
		return module.exports;
	}
});
//# sourceMappingURL=client.js.map
