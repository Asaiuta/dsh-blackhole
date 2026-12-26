# dsh-blackhole

**English** | [简体中文](README.zh-CN.md)

Official DSH compaction by default, with three local compilers selected manually in Settings. The `recall` tool is available only in local modes.

## Get started

Requires DSH `>=0.2.2-rc.1 <0.4.0` and Node `^22.19 || >=24`.

```bash
# Desktop
dsh plugin --profile desktop add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.5.2/dsh-blackhole-0.5.2.tgz
# Web
dsh plugin --profile web add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.5.2/dsh-blackhole-0.5.2.tgz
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

Source pointers allow omitted details to be retrieved; they do not imply every detail is included in the checkpoint.

## Tune budgets

The official policy schema is reused from the installed DSH package. Local budgets take effect only after choosing a local mode:

```yaml
dsh-blackhole:
  auto: true
  compileMaxTokens: 8192
  checkpointScale: 0.1
  checkpointCap: 65536
  textTokens: 512
  userTextTokens: 1024
  toolCallTokens: 128
```

Desktop/web use the preset compaction group; headless/SDK use the host plane. The bundle retains the rest of the official preset, adding conditional recall and one settings bridge. Preset configuration is replaced as a whole, so verify the baseline after DSH upgrades.

Settings exposes `GET /blackhole-mode/state`, `GET /blackhole-mode/preview`, and `POST /blackhole-mode/mode`. The POST body is exactly `{"mode":"native"}` or one of `blackhole`, `ledger`, `index`. Preview uses the real local renderers and makes no model calls.

## Develop and verify

```bash
pnpm install
pnpm run check
# An installation outside the default search paths:
node scripts/check-preset-baseline.mjs --asar "F:/DSH-NEXT/DSH NEXT/resources/app.asar"
```

The check includes type checking, build, 23 offline regression suites and preset baseline validation. Tests cover official request parity, legacy-state migration, persistence, multiple tool registries, rollback, HTTP validation, budgets, checkpoint carry, recall and Forge integration. Baseline validation reports a skip when no installed DSH is found.

Local modes retain versioned durable Forge receipt metadata across compactions and format switches. Forge edit programs support file drill-down without hiding task or operation identities. Requests remain distinct from committed changes; historical checks require current applicability checks. See [Forge integration](docs/forge-integration.md) for budgets, host/PTC boundaries and offline joint validation.

Historical compiler comparisons and research remain in [tests/equivalence](tests/equivalence) and [experiments](experiments).

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for license and third-party attribution.
