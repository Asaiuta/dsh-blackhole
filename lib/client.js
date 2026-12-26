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
var import_react = require("react");
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");

// src/client/styles.ts
var STYLE_ID = "dsh-blackhole-settings";
var CSS = `
.dsh-bh{
	display:flex;flex-direction:column;gap:14px;
	padding:2px 2px 20px;
	container-type:inline-size;
	font-size:13px;line-height:1.55;
	color:var(--dsw-alias-label-primary);
}

/* \u2500\u2500 heading \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-head{margin:2px 0 2px}
.dsh-bh-overline{font-size:10.5px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--dsw-alias-brand-primary);opacity:.9}
.dsh-bh-title{margin:4px 0 0;font-size:20px;font-weight:700;line-height:1.3;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}
.dsh-bh-desc{margin:6px 0 0;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary);max-width:56ch}

/* \u2500\u2500 cards \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-card{padding:18px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--radius-2xl,16px);background:var(--dsw-alias-bg-layer-1)}
.dsh-bh-card > .dsh-bh-field:first-child{padding-top:0}
.dsh-bh-card > .dsh-bh-field:last-child{padding-bottom:0}
.dsh-bh-cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 4px}
.dsh-bh-cardTitle{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-bh-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.dsh-bh-fieldHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-bh-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-bh-mode{max-width:100%}

/* \u2500\u2500 badges, reset buttons, values \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
.dsh-bh-badge{padding:1px 6px;border-radius:var(--radius-md,6px);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);background:color-mix(in oklab,var(--dsw-alias-label-secondary) 14%,transparent)}
.dsh-bh-reset{border:0;background:none;padding:0;font:inherit;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-bh-reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.dsh-bh-reset:disabled{cursor:default}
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

/* \u2500\u2500 narrow containers: the preview panes stack \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */
@container (max-width:960px){
	.dsh-bh-card{padding:14px;border-radius:var(--radius-xl,14px)}
	.dsh-bh-title{font-size:18px}
	.dsh-bh-panes{grid-template-columns:1fr;gap:12px}
	.dsh-bh-pre{max-height:220px}
}
@container (max-width:480px){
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

// src/client/index.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var SECTION_ID = "dsh-blackhole";
var SECTION_ORDER = 55;
var ROW_KEYS = ["dsh-blackhole#dsh-blackhole", "dsh-blackhole#compaction-basic"];
var ROUTE_PREFIX = "/blackhole-mode";
var MODE_LABELS = {
  native: "\u5B98\u65B9\u538B\u7F29",
  blackhole: "VCC \u6458\u8981",
  ledger: "\u9010\u5B57\u53F0\u8D26",
  index: "\u7ED3\u679C\u7D22\u5F15"
};
var MODE_HINTS = {
  native: "\u7531 DSH \u5B98\u65B9\u673A\u5236\u8C03\u7528\u6A21\u578B\u751F\u6210\u6458\u8981\uFF0C\u9075\u5FAA\u5F53\u524D\u6A21\u578B\u4E0E\u538B\u7F29\u7B56\u7565\u3002",
  blackhole: "\u672C\u5730\u4FDD\u7559\u76EE\u6807\u3001\u7EA6\u675F\u548C\u8FDB\u5C55\uFF0C\u9644\u539F\u6587\u56DE\u8BFB\u5730\u5740\uFF1B\u4E0D\u8C03\u7528\u6A21\u578B\u3002",
  ledger: "\u672C\u5730\u4FDD\u7559\u9010\u5B57\u4E8B\u5B9E\u3001\u8981\u6C42\u548C\u8FD1\u671F\u65F6\u95F4\u7EBF\uFF1B\u4E0D\u8C03\u7528\u6A21\u578B\u3002",
  index: "\u672C\u5730\u4FDD\u7559\u5DE5\u5177\u7ED3\u679C\u5730\u5740\u4E0E\u8BCA\u65AD\uFF0C\u7EC6\u8282\u901A\u8FC7 recall \u56DE\u8BFB\uFF1B\u4E0D\u8C03\u7528\u6A21\u578B\u3002"
};
var MODE_OPTIONS = Object.keys(MODE_LABELS).map((value) => ({ value, label: MODE_LABELS[value] }));
var api = (path) => {
  const relative = path.replace(/^\/+/, "");
  if (typeof document === "undefined") return `/${relative}`;
  return new URL(relative, document.baseURI).pathname;
};
async function call(leaf, init) {
  const response = await fetch(api(`${ROUTE_PREFIX}/${leaf}`), {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers ?? {} }
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${response.status}`);
  }
  const record = payload;
  if (!response.ok || record.ok !== true || record.state === void 0) {
    if (response.status === 404) {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B /blackhole-mode\uFF08404\uFF09\u2014\u2014 \u9700\u91CD\u542F\u5BBF\u4E3B\u4EE5\u52A0\u8F7D blackhole-http");
    }
    throw new Error(record.error ?? `HTTP ${response.status}`);
  }
  return record.state;
}
var post = (leaf, body) => call(leaf, {
  method: "POST",
  body: JSON.stringify(body)
});
async function loadPreview() {
  const response = await fetch(api(`${ROUTE_PREFIX}/preview`), { headers: { "content-type": "application/json" } });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${response.status}`);
  }
  const record = payload;
  if (!response.ok || record.ok !== true || record.preview === void 0) {
    throw new Error(record.error ?? `HTTP ${response.status}`);
  }
  return record.preview;
}
var formatTokens = (tokens) => tokens.toLocaleString("en-US");
function SideMeta({ source, side }) {
  const ratio = side.tokens > 0 ? source / side.tokens : 0;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-bh-paneMeta", children: [
    formatTokens(source),
    " \u2192 ",
    formatTokens(side.tokens),
    " tokens \xB7 \u538B\u7F29 ",
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("b", { children: [
      ratio.toFixed(1),
      "\xD7"
    ] }),
    " \xB7 ",
    side.totalLines,
    " \u884C"
  ] });
}
function Pane({ name, source, side, active }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-pane", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-paneHead", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-bh-paneName", children: name }),
      active ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-bh-badge", children: "\u5F53\u524D" }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(SideMeta, { source, side }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("pre", { className: "dsh-bh-pre", children: side.text })
  ] });
}
function BlackholeSettingsPage() {
  const [state, setState] = (0, import_react.useState)(null);
  const [preview, setPreview] = (0, import_react.useState)(null);
  const [previewError, setPreviewError] = (0, import_react.useState)(null);
  const [error, setError] = (0, import_react.useState)(null);
  const [busy, setBusy] = (0, import_react.useState)(false);
  const load = (0, import_react.useCallback)(async () => {
    setBusy(true);
    try {
      setState(await call("state"));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
      return;
    }
    setBusy(false);
    try {
      setPreview(await loadPreview());
      setPreviewError(null);
    } catch (cause) {
      setPreviewError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  (0, import_react.useEffect)(() => {
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
    };
  }, [load]);
  const write = (0, import_react.useCallback)(async (leaf, body) => {
    setBusy(true);
    try {
      setState(await post(leaf, body));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, []);
  const errorBox = error === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-error", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-msg", children: error }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "dsh-bh-reset", onClick: () => {
      void load();
    }, disabled: busy, children: "\u91CD\u8BD5" })
  ] });
  const head = /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "dsh-bh-head", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-bh-overline", children: "Compaction" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { className: "dsh-bh-title", children: "\u4E0A\u4E0B\u6587\u538B\u7F29" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-desc", children: "\u4E0A\u4E0B\u6587\u8D85\u957F\u65F6\uFF0C\u9001\u8FDB\u6A21\u578B\u7684\u662F\u8FD9\u4EFD\u6458\u8981\u3002\u9ED8\u8BA4\u4F7F\u7528\u5B98\u65B9\u538B\u7F29\uFF0C\u624B\u52A8\u9009\u62E9\u672C\u5730\u6A21\u5F0F\u540E\u4ECE\u4E0B\u4E00\u6B21\u538B\u7F29\u751F\u6548\u3002" })
  ] });
  if (state === null) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh", children: [
      head,
      error === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-dim", children: "\u8BFB\u53D6\u4E2D\u2026" }) : errorBox
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh", children: [
    head,
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("section", { className: "dsh-bh-card", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-field", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-fieldHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-bh-label", children: "\u538B\u7F29\u65B9\u5F0F" }),
        state.mode === "native" ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "dsh-bh-badge", children: "\u9ED8\u8BA4" }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "dsh-bh-reset",
            disabled: busy,
            onClick: () => {
              void write("mode", { mode: "native" });
            },
            children: "\u6062\u590D\u5B98\u65B9\u538B\u7F29"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u9009\u62E9\u5E94\u7528\u4E8E\u672C\u5BBF\u4E3B\u7684\u6240\u6709\u9884\u8BBE\uFF0C\u5E76\u5728\u91CD\u542F\u540E\u4FDD\u7559\u3002" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "dsh-bh-controls", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        import_dsh_client_ui_primitives.SegmentedControl,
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
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { id: `dsh-bh-mode-${state.mode}-panel`, role: "tabpanel", "aria-labelledby": `dsh-bh-mode-${state.mode}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: MODE_HINTS[state.mode] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", role: "status", children: state.mode === "native" ? "recall \u5DE5\u5177\u672A\u542F\u7528\u3002" : "recall \u5DE5\u5177\u5DF2\u542F\u7528\uFF0C\u53EF\u56DE\u8BFB\u539F\u59CB\u4F1A\u8BDD\uFF1B\u5207\u56DE\u5B98\u65B9\u538B\u7F29\u65F6\u5173\u95ED\u3002" })
      ] })
    ] }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "dsh-bh-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-cardHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { className: "dsh-bh-cardTitle", children: "\u7ED3\u679C\u6F14\u793A" }),
        preview === null ? null : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "dsh-bh-paneMeta", children: [
          "\u540C\u4E00\u6BB5\u6392\u969C\u8BB0\u5F55\uFF1A",
          preview.source.messages,
          " \u6761\u6D88\u606F / ",
          formatTokens(preview.source.tokens),
          " tokens"
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-hint", children: "\u4E09\u79CD\u672C\u5730\u6A21\u5F0F\u5BF9\u540C\u4E00\u6BB5\u5BF9\u8BDD\u7684\u8F93\u51FA\uFF1B\u6F14\u793A\u4E0D\u4F1A\u8C03\u7528\u6A21\u578B\u3002" }),
      preview === null ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "dsh-bh-dim", children: previewError === null ? "\u8BFB\u53D6\u4E2D\u2026" : `\u6F14\u793A\u4E0D\u53EF\u7528\uFF1A${previewError}` }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "dsh-bh-panes", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          Pane,
          {
            name: MODE_LABELS.blackhole,
            source: preview.source.tokens,
            side: preview.sides.blackhole,
            active: state.mode === "blackhole"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          Pane,
          {
            name: MODE_LABELS.ledger,
            source: preview.source.tokens,
            side: preview.sides.ledger,
            active: state.mode === "ledger"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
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
