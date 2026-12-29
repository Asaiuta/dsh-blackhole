# dsh-blackhole

**English** | [简体中文](README.zh-CN.md)

Official DSH compaction by default, with three local compilers selected manually in Settings. The `recall` tool is available in local modes or when observational memory is enabled.

> `0.6.0-dev.5` is a prerelease for DSH 0.4.0-rc.1, including the 0.6 observational-memory candidate (disabled by default).

## Get started

Requires DSH `>=0.4.0-rc.1 <0.5.0` and Node `^22.19 || >=24`.

```bash
# Desktop
dsh plugin --profile desktop add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.6.0-dev.5/dsh-blackhole-0.6.0-dev.5.tgz
# Web
dsh plugin --profile web add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.6.0-dev.5/dsh-blackhole-0.6.0-dev.5.tgz
```

Open **Settings → Context compaction**. No YAML changes are required: the initial selection uses the installed DSH `BasicCompactionEngine.summarize()` directly, including its prompt, model policies, tool history and cancellation behavior.

| Mode | Checkpoint source | recall |
|---|---|---|
| Official / native (default) | DSH's official model summarizer | Absent |
| VCC / blackhole | Local goals, constraints, progress and source pointers | Registered |
| Ledger | Local verbatim facts, requirements and write timeline | Registered |
| Index | Local tool-result addresses and diagnostics | Registered |

All three local modes make zero model calls. Selection applies to the next compaction; an in-flight summary keeps its starting mode. A manual selection persists across restarts. Choose **Restore official compaction** to return to native.

Engines using the same state directory share one selection within a host process. Entering local mode registers recall in each tool registry; switching local formats reuses that registration; returning to native unregisters it.

The plugin does not register `/blackhole-mode` or `/blackhole-recall`. DSH's own `/compact` remains available. All mode changes use Settings.

## Round triggers and custom summary models

Settings now includes round and summary controls. Saving creates a persisted host-wide override for the next call without rewriting YAML; restoring preset settings removes it without changing the selected mode. Overrides live in `stateDir/compaction-settings.json`.

`roundInterval` defaults to `0` (disabled). After N completed execution turns, compact before the next turn's first accepted non-empty request. A turn must contain a step and end with `completed` or `max-tokens`; tool steps, rejected/empty/error/aborted turns and synthetic fork closers do not inflate the counter. `retainRounds` defaults to `1` and retains R complete recent turns plus the current turn for this trigger only. Official pressure, model-switch and overflow rules remain intact; `auto: false` disables the new automatic trigger and manual `/compact` is unchanged.

Periods are rebuilt from durable markers and landed checkpoint replacements. Failed summaries do not advance the watermark. Resume preserves it; a fork starts its new-turn period at its inherited cut while old inherited history remains compactable.

A null `summaryModel` inherits each preset's summary target and `modelPolicies`; a custom provider/model/output cap overrides static summary targets in native mode only. Catalogs are suggestions, not a restriction on provider-supported IDs. In-flight summaries keep their starting snapshot. The custom path lazy-loads bundled official helper sources; the default path still calls the installed DSH implementation directly. Known windows receive heuristic message/tools/instruction/output prechecks; missing capacity metadata preserves the call without claiming it was checked. No implicit model fallback or multi-pass summary is added.

Without a runtime override, configure `roundInterval` and `retainRounds` on the effective engine row; Desktop/web use preset engines, not only the host row.

## Single-session observational memory (phase 2)

Optional memory is disabled by default. Independently configured Observer/Reflector/Dropper workers retain source-addressed observations, reflections and tombstones per session/branch. Every compaction mode still produces its normal summary, then adds one stored-confirmed, source-matched bounded projection. Unobserved history is never replaced by a merely non-empty memory pool.

Native mode also registers `recall` when memory is enabled: `om:status`, `om:list`, bare 12-hex IDs / `om:ID` and original `#N` support both provenance directions. Worker models are separate from the phase-one summary selector. Under **Settings → Context compaction → Conversation memory**, choose a memory model, enable conversation memory and save. Long messages are processed in batches. The plugin saves their observations after all batches succeed. Expand per-stage models and up to four ordered explicit fallbacks, or budgets and scheduling. Suggestions do not overwrite manual registered model identifiers. A separate persisted `stateDir/memory-settings.json` override applies immediately to loaded engines; restoring preset OM settings returns to each preset's YAML, which may itself enable memory. Round/summary settings remain independent. Without an override, the effective engine's `memory` configuration still applies. See [OM configuration and contracts](docs/observational-memory.md).

Expand the session memory panel to load the session list. Each record shows its save and context status; expand diagnostics for model usage and raw errors. Closing the panel stops polling. Reading or refreshing never starts a worker. **Run now** coalesces background work. If the request was accepted but the status check failed, retry the read before submitting another run.

OM now uses v2 records without a v1 migration path. The host records concrete user clauses as constraint pins; ordinary facts do not inherit whole-source protection, and critical is priority rather than a lock. Targeted user revocations are ordered by source and clause, including earlier validated same-batch pins.

## Upgrade without editing configuration

- Existing `format`, `fallbackMode`, `fallbackToLlm`, `endpoints` and other routing fields remain loadable but do not select a backend.
- The old `runtime-mode.json`, including session format overrides, is ignored. An upgraded installation starts in native mode until you explicitly choose a local mode in Settings.
- New choices are saved in `stateDir/compaction-mode.json`. The default directory is `$DSH_HOME/plugins/dsh-blackhole/state`, with `DSH_HOME` defaulting to `~/.dsh`. Host YAML is never rewritten.
- Existing custom presets may retain `dsh-blackhole/commands`; that entry is now inert and registers nothing.
- The mounted engine no longer performs remote Responses compaction or publishes `responsesCompactionReplay`. Old remote artifacts are neither deleted nor replayed. Standalone protocol utilities and offline differential tests remain for research.

Upgrading does not rebuild existing checkpoints. DSH retains the original session events; a mode change affects future compactions and tool availability.

## Recall in local mode

```json
{"query":"parser","mode":"hybrid","scope":"lineage","limit":5}
```

Use plain text for keyword search, `/pattern/flags` for explicit regex, `#N` to expand durable event N, `#N:path:full` for file-operation content, and `#N:path:offset:limit` for line pagination. `mode: "touched"` lists Write/Edit paths. Responses are bounded to 50 KB and access only the current session's durable event log.

`#A-B` lists tool results in an inclusive durable range, including shadowed history. Follow a single `#N` for context. `page` starts at 1, `limit` defaults to 5 (max 100), and `offset` takes precedence. The default is lineage; `scope: "all"` still cannot leave the current readable log. Under pressure, VCC favors errors, writes and verification and groups remaining addresses into at most six ranges. A range may include retained results. The additional query syntax changes the fixed tool description once on upgrade.

## Tune budgets

Local summary bodies, including Forge evidence and OM, are limited to `min(checkpointCap, max(compileMaxTokens, floor(sourceTokens * checkpointScale)))`. The default scale changes from 0.1 to 0: the default budget is fixed at 8192, with a 65536 ceiling for explicitly enlarged budgets. Explicit scaling still works. Required rules that cannot fit abort replacement rather than getting clipped.

For local round compaction with OM off, keep the existing base and up to three deltas. Merge on the next round trigger, excess frozen text, a detected revocation or a goal change. `frozenPrefixTokens` bounds previously sealed text, separate from the next body; it defaults to the base budget, and 0 forces full merges. Pressure, overflow and manual compaction retain official range selection. Native keeps the exact replay prefix, adding guidance only after a checkpoint with prior memory. Its raw output remains unchanged. The `compaction metrics` debug log reports estimated surface prefix, tail, checkpoint, before/after context, elapsed time and reported usage. Prefix tokens exclude tool definitions and are not cache hits.

Example configuration for a fixed local ceiling:

```yaml
dsh-blackhole:
  auto: true
  compileMaxTokens: 8192
  checkpointScale: 0
  checkpointCap: 8192
  frozenPrefixTokens: 8192
  textTokens: 512
  userTextTokens: 1024
  toolCallTokens: 128
```

Desktop/web use the preset compaction group; headless/SDK use the host plane. The bundle retains the rest of the official preset, adding conditional recall and one settings bridge. Preset configuration is replaced as a whole, so verify the baseline after DSH upgrades.

Settings exposes `GET /blackhole-mode/state`, `GET /blackhole-mode/preview`, `GET /blackhole-mode/models?provider=...`, `POST /blackhole-mode/mode` and `POST /blackhole-mode/settings`. Mode POST remains exactly `{"mode":"native"}` or another local mode. Settings POST accepts a full object such as `{"roundInterval":4,"retainRounds":1,"summaryModel":{"provider":"summary","model":"small","maxTokens":4096}}`; null `summaryModel` inherits each preset's summary policy, while `{"inherit":true}` restores all inherited settings. Independent `POST /blackhole-mode/memory` accepts the full OM configuration or `{"inherit":true}`. State includes `mode`, `settings`, `settingsInherited`, `memory` and `memoryInherited`. Catalog lookup and preview make no completion calls.

## Develop and verify

```bash
pnpm install
pnpm run check
# An installation outside the default search paths:
node scripts/check-preset-baseline.mjs --asar "<DSH install>/resources/app.asar"
```

The check includes type checking, build, 42 offline regression suites and preset baseline validation. Tests cover official request parity, legacy-state migration, persistence, multiple tool registries, rollback, HTTP validation, budgets, checkpoint carry, recall and Forge integration. Baseline validation reports a skip when no installed DSH is found.

Local modes retain versioned durable Forge receipt metadata across compactions and format switches. Forge edit programs support file drill-down without hiding task or operation identities. Requests remain distinct from committed changes; historical checks require current applicability checks. See [Forge integration](docs/forge-integration.md) for budgets, host/PTC boundaries and offline joint validation.

Historical compiler comparisons and research remain in [tests/equivalence](tests/equivalence) and [experiments](experiments).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for license and third-party attribution.
