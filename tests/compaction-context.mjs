/**
 * Give a bare cordis Context the services the official compaction engine reads.
 *
 * 0.2.3's `BasicCompactionEngine` registers its answered-route projection on
 * `ctx.sessionProjections` in the constructor, before anything else runs. A
 * test that constructs `RoutingCompactionEngine` directly never passes through
 * the Loader, so nothing has bound that service for it; without this the
 * constructor throws `cannot get property "sessionProjections" without inject`
 * instead of exercising the engine.
 *
 * The stub answers `register()` with the handle shape the official registry
 * returns — `stateOf`, `readerFor` and `dispose` — collapsed to "no answered
 * route yet". `summarize()` awaits that handle and falls back to the session's
 * routed target, which is what these fakes exercise.
 */
export function withCompactionServices(context) {
  context.provide('sessionProjections', {
    register: () => Promise.resolve({
      stateOf: () => null,
      readerFor: () => () => null,
      dispose: async () => {},
    }),
  })
  return context
}
