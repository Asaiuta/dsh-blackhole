// src/runtime-mode.ts
var COMPACTION_MODES = ["native", "blackhole", "ledger", "index"];
function isCompactionMode(value) {
  return typeof value === "string" && COMPACTION_MODES.includes(value);
}
var registryKey = Symbol.for("dsh-blackhole.compaction-mode.v1");
var processState = globalThis;
var stores = processState[registryKey] ??= /* @__PURE__ */ new Map();

// src/routes.ts
var ROUTE_PREFIX = "/blackhole-mode";
var MAX_BODY_BYTES = 4096;
function readModeState(controller) {
  return { mode: controller.getMode() };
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
async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    chunks.push(buffer);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("request body must be a JSON object");
  return value;
}
function createModeRoutes(controller, preview) {
  return [
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/state`,
      handler: async (request, response) => {
        if (request.method !== "GET") {
          sendJson(response, 405, { ok: false, error: "use GET" });
          return;
        }
        sendJson(response, 200, { ok: true, state: readModeState(controller) });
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
          sendJson(response, 200, { ok: true, state: readModeState(controller) });
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message });
        }
      }
    }
  ];
}
function registerModeRoutes(webServer, controller, preview) {
  const disposers = [];
  try {
    for (const route of createModeRoutes(controller, preview)) disposers.push(webServer.register(route));
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose();
    throw error;
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose();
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
