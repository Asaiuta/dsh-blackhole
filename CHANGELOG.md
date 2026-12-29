# Changelog

## 0.6.0-dev.5 — DSH 0.4.0-rc.1 adaptation

- Raise the declared range to `>=0.4.0-rc.1 <0.5.0`; dev dependencies move to 0.4.0-rc.1 (`cordis ^4.3.0`, `schemastery ^3.21.0`) and `@deepseek-ai/dsh-scope` is added.
- Accept 0.4's `RequestMessage` summarizer input and its required `inputTokens`; hybrid region lookup resolves only string-id messages; the native summary path estimates id-less request inputs with `estimateContent` + `ROLE_OVERHEAD`.
- Replace the removed `agentCarrier` with `scopeTarget` from `@deepseek-ai/dsh-scope` for observational-memory scope checks.
- Re-align `preset-standard` with the 0.4 official preset: add `progress-updates` and replace the removed `delegation` group / workflow rows with the top-level subagent tools. The baseline check now reads the 0.4 asar layout under `dsh/node_modules/`.
- Update test fixtures for 0.4's fork `parentSource.continuation` materialization, `inputTokens`, `resolveModelInfo`, removed `compactionRetries` and new pressure fields. The complete offline runner contains 42 suites.

## 0.6.0-dev.4 — local candidate, clause protection and memory inspection

- Accept explanatory text beside complete declared memory tool calls without treating that text as evidence. Keep unknown tools, unsupported blocks, truncated streams and incomplete batches rejected atomically.
- Separate missing-tool, unknown-tool, unsupported-block and invalid-JSON diagnostics using fixed names and bounded counts; never expose model text or malformed arguments through parser errors.
- Give each memory stage its exact empty-batch tool example and add production-worker regressions for mixed output and diagnostic privacy.

- Default to 8,192 source tokens before extraction, 32,768 before consolidation and 16,384 for both batch input and pool cleanup. Keep the 2,048-token projection cap and respect saved settings and preset overrides.
- Match revocations against case- and space-sensitive targets, including short switches. Recognize 改 and 修改 as equivalent actions and retire reflections backed by corrected evidence.
- Index revocations by target and rebuild overflow rules from confirmed user events without increasing model-output limits. Keep source references in place of oversized prompt lines.
- Share model catalogs by provider across routes. Load session memory only on expansion, show save and visibility states beside each record, and block repeat submissions after an unconfirmed run.
- Verify concurrent sessions through one storage slot per check.
- Process oversized sources across bounded batches and commit them only after every part completes. Keep retry available while background work is idle.
- Refresh memory status after settings changes, preserve the selected session, and place internal counters and sample output behind disclosure controls.

- Adopt OM v2 records and markers without a v1 migration path. Generate source-addressed user constraint/preference pins in the host; ordinary and critical facts no longer inherit whole-message protection.
- Validate targeted user revocations, including ordered clauses and same-batch constraint pins. Keep ordinary staged supersession and forged/forward constraint references rejected atomically.
- Preserve specific protected support when refining reflections; critical becomes retention priority rather than an absolute lock.
- Confirm complete log prefixes through the active persistence provider. Add read-only, scoped session/record inspection with committed, confirmed and current projected-surface visibility kept distinct.
- Add explicit-session memory browsing, bounded pagination, pending/error/actual model usage, and a coalesced bounded run-now action. Reads never start model work; only busy views poll.
- Extend actual-component and real-store regressions; the runner contains 42 offline suites. This candidate is unpublished, with OM disabled by default.

## 0.6.0-dev.3 — local candidate, OM settings

- Add independent OM controls to Context compaction Settings: enable, shared and per-stage models, ordered explicit fallbacks, output/input/projection budgets and scheduling.
- Reuse model suggestions while retaining manual identifiers, labelled controls, draft preservation, write serialization, timeout and stale-response protection.
- Persist a separate host-wide OM override; restore each preset's YAML without changing round/summary settings or compaction mode.
- Apply OM changes to loaded engines, cancel replaced owners, remove runtime hooks and prevent late imports, writes or projections. Native recall follows enable/disable with rollback on registration or persistence failure.
- Add production-path settings and hot-switch regression coverage. The complete offline runner contains 39 suites; this candidate remains unpublished and OM defaults off.

## 0.6.0-dev.2 — local candidate, phase 2

- Add opt-in single-session observational memory with strict source-addressed observation/reflection/drop records, complete source cursors and immutable historical evidence.
- Use DSH ignorable plugin records; confirm storage with per-session flush and exact same-provider readback. Pending records retry confirmation without repeating model calls.
- Add bounded independent Observer/Reflector/Dropper tool-call workers, explicit model candidates, deadlines, cancellation, lease/generation isolation and agent-scope filtering.
- Version inactive repeated facts so old tombstones do not swallow reassertions; require source-checked user revocations before superseding protected constraints/preferences.
- Append one bounded current memory projection to native and all local summaries; retain original summarization for unobserved history and preserve exact native raw output.
- Implement memory ID/status/list recall and reverse source links, including dropped/superseded records, scope, missing evidence, collisions and output bounds. Native mode registers recall when memory is enabled.
- Add nine production-path suites; the complete offline runner contains 38 suites. This candidate is not published and does not enable paid workers by default.

## Unreleased — phase 1

- Add completed-turn compaction with opt-in `roundInterval` and complete recent-turn retention through `retainRounds`. Keep official pressure, model-switch, overflow and manual behavior.
- Rebuild periods from durable turn markers and landed replacements; preserve resume, isolate fork counters and keep tool-call/result boundaries balanced.
- Add persisted host-wide settings, strict HTTP validation, model suggestions and restoration of per-preset defaults without rewriting YAML.
- Add custom native summary routing through the official helper, immutable snapshots, known-window budget estimates and bounded/cancellable model lookup. Lazy-load the helper to keep its schema dependency out of default startup.
- Add labelled Settings controls, preserved drafts, shared write serialization, timeouts and stale-response protection.
- Add five offline suites for runtime settings, round selection, real engine integration, native model routing and client interactions; keep the original 24 suites.

## 0.5.2

- **The engine constructs on the 0.2.2 host again.** `RoutingCompactionEngine`
  restated `static inject` as `['llm', 'tokenMeter', 'sessions']`, but a subclass
  `static inject` replaces the base list instead of extending it, and 0.2.2's
  `BasicCompactionEngine` registers its answered-route projection on
  `ctx.sessionProjections` in the constructor. The missing service failed the
  host row (`cannot get property "sessionProjections" without inject`), so
  `compaction` never resolved, `blackhole-tools` and `blackhole-http` stayed
  pending, and every `/blackhole-mode/*` request answered 404 while the settings
  page still rendered. `sessionProjections` is now declared alongside the other
  three services, and `tests/smoke-load.mjs` asserts it stays declared.
- **The declared DSH floor rises to `>=0.2.2-rc.1`, and the ceiling opens to `<0.4.0`.**
  The floor matches what the engine injects: 0.2.0-rc.2's `compaction-basic` has
  no `sessionProjections` service, so installing there would leave the host row
  pending instead of failing loudly at install time. The old `<0.3.0` ceiling
  rejected the official 0.3.x line even though 0.3.0-rc.4's `compaction-basic`
  and `compaction` sources are unchanged from 0.2.3-alpha.4; the class only
  needs the host's `sessionData` provider (mounted by `dsh-base` on 0.3) for
  `session-projection` to resolve. `tests/package-engines.mjs` pins the range.
  Verified against 0.3.0-rc.4 devDependencies: typecheck clean, 24/24 offline
  suites pass, with `tests/smoke-load.mjs` composing `dsh-session-data-persisted`
  the way the 0.3 host does.
- **Development dependencies track the host again, and the tests that their API
  changes touch are fixed at the seam.** `@deepseek-ai/*` moved from
  `0.2.0-rc.2` to `0.2.3-alpha.4` (cordis `4.0.4` → `4.2.0-alpha.3`), so the
  offline suites now run against the composition the host actually loads:
  - `tests/compaction-context.mjs` gives every bare `Context` the
    `sessionProjections` registry the official constructor reads, and its stub
    returns the real handle shape (`stateOf`/`readerFor`/`dispose`) instead of a
    bare disposer.
  - `dsh-session-store` replaces `dsh-session` as the `sessions` provider, and
    `smoke-load` composes it under that name.
  - `dsh-tools` 0.2.3 resolves lookups through a root registry;
    `tools-plugin` installs a `NativeToolRegistry`, as the host does.
- **`preset-standard` is re-aligned with `dsh-web-app@0.2.3-alpha.4`.**
  `tool-fs` no longer carries `applyPatch: false` (the official row has no
  config), `skill-filesystem` restates `customSkillDirs`, `tool-subagent-control`
  restates `interrupt: false`, and the rows `tool-cordis` and `tool-document`
  are present again. `scripts/check-preset-baseline.mjs --asar <app.asar>` is
  clean (33 plugin rows, 31 resolvable package references).
- Default to the installed DSH `BasicCompactionEngine.summarize()` implementation,
  including model policies, tool history, cancellation and the official prompt.
- Replace fallback/remote/format controls with four explicit Settings choices:
  native (default), blackhole, ledger and index. Old YAML routing fields and the
  old runtime-mode.json do not opt an upgraded installation into local mode.
- Share the persisted selection across engines in the same host. Recall registers
  when a local mode is selected and unregisters on return to native; changing
  between local formats keeps the existing registration.
- Stop mounting Blackhole commands and remote Responses compaction/replay. The
  old `/commands` package entry is inert so existing custom preset YAML loads.
  DSH's own `/compact` command remains unchanged.
- Add offline native-parity, mode migration, multi-registry lifecycle, persistence
  rollback and HTTP tests to the standard check command.
- Mount the Settings bridge on the host plane instead of inside `preset-standard`.
  A profile that restates the preset as a whole (the documented way to override
  one flag in `config.plugins`) replaces the compaction group wholesale and takes
  the routes with it, so `GET /blackhole-mode/state` answered 404 while the page
  still rendered. The host row is skipped on headless/SDK profiles that have no
  `webServer`, and the process-wide mode controller keeps every preset engine on
  the same selection.

- **The default `blackhole` checkpoint spends its cap on content, not on
  routes.** A 12-round simulation (40 tool calls per round, cap 8,192) of the
  previous renderer: `* result N` rows were **50%** of the checkpoint, one
  `Omitted source` line listing every scattered seq was another **10%** (537
  tokens), selection used only **64%** of the cap, and the user's instruction
  survived from **1 of 12** rounds. Same simulation now: 0 redundant rows, a
  26-token omission line, 94% of the cap used, **12 of 12** instructions kept;
  40 rounds stay bounded with no compaction failure.
  - A standalone `* result M` row is a fallback route. The selector
    (`BudgetCandidate.coveredBy`) drops it when a selected call row already
    carries `-> result M` and pins that row instead; when the row cannot be
    afforded the pointer stays, so reachability is unchanged.
  - Pointers carried from an earlier checkpoint are optional. Re-parsed as
    mandatory they would accumulate one per tool result for the whole session;
    when one yields, its seq lands in the omission ranges. Carried call rows now
    count their `-> result M` seq as a source, so a dropped row cannot leave its
    result without a route (the new test caught exactly that).
  - The omission notice merges the narrowest gaps down to six ranges and carries
    earlier rounds' ranges forward instead of forgetting them.
  - Per-line framing is priced at one token (the estimator's real cost of a
    newline) instead of eight.
- **Re-parsing a checkpoint no longer files history under `[Outstanding
  Context]`.** `---` was skipped without leaving the current section, so every
  carried history row joined the last section — whose final item is mandatory.
  A `---` now opens history, a role header stays attached to the row it
  introduced, and an unknown bracket line (`[Scope change]`) stays in its
  section.
- **User Preferences are a folded requirement state.** `\b(…|必须|不要|…)\b`
  never matches Han text, so Chinese constraints lived only in history and were
  evicted after a few rounds. The section now uses the same
  `collectRequirementStates`/`foldRequirements` as `ledger` and `index`, folds
  carried items with fresh ones (a repeated constraint is recorded once, a later
  `现在可以…` closes an earlier checkpoint's constraint), and pins the newest 24
  active constraints. The first Session Goal item is pinned too. Goal, scope
  change and blocker detection gained Chinese vocabulary.
- **History is ranked by kind as well as recency.** User text and tool errors
  weigh 3, assistant prose 2, tool rows 1, so an old instruction outranks a
  newer `read` row of the same cost.
- **A small region compacted right after a large one is no longer rejected.**
  The instant branch compared the new checkpoint (which carries the previous
  one) against the fresh nodes only; a 12-call region after a 150-call one
  failed `3749 >= 3120` although the real region was 6,529 tokens. Shrinkage is
  now judged against the whole region, as `ledger` and `index` already did.
- `tests/blackhole-carry.mjs` covers the above across nine rounds at a tight cap.
- **English rule words match whole words.** Requirement extraction and the
  checkpoint's constraint pinning matched them as substrings, so `only` fired on
  `commonly`, `never` on `nevertheless`, `must` on `mustache` and `do not` on
  `do nothing` — each turning an ordinary sentence into a pinned constraint in
  `blackhole`, `ledger` and `index` alike. English words now need ASCII letter
  edges (`ruleWordPattern`); Han words stay substrings, since Han text has no
  word edges. Curly `don’t` and the `avoiding` / `preferred` inflections still
  count.

- **The `preset-standard` copy is re-aligned with `dsh-web-app@0.2.2-rc.1`.**
  `@deepseek-ai/dsh-tool-subagent-control` 0.2.2 folds `list_agents` into its
  main entry and drops the `./list-agents` export, so the leftover
  `tool-subagent-list-agents` row threw `ERR_PACKAGE_PATH_NOT_EXPORTED`. The row
  never started, the registry marked the whole preset broken, and the mode
  dropdown — which renders only healthy presets — showed 标准模式加载失败 instead
  of a startup crash. Removed the row and picked up the rest of the 0.2.2
  baseline in the same pass: `tool-fs.applyPatch: false`, `tool-subagent`
  `modelSelection` + `modelDiscovery` (replacing the dropped
  `modelSelectionSettings`), `tool-plugin-manager` disabled via the
  `profileContext` expression, and the missing `tool-plugin-market` row.

- **`pnpm run check:preset` keeps that copy honest.** The new
  `scripts/check-preset-baseline.mjs` reads the installed `app.asar`, extracts
  the shipped `presets/standard.patch.yml`, diffs it against this bundle's
  `preset-standard` row — whitelisting only the compaction swap and the
  `blackhole-*` rows — and verifies every referenced package subpath against the
  package's `exports`. It exits 0 with a skip notice when no installation is
  found, so CI stays green; a stale row now fails a check instead of silently
  breaking the preset at boot. `--preset <row-id>` applies the export check to
  another preset (for example `--patch <profile>/cordis.patch.yml --preset
  preset-custom-persona`).

## 0.5.0 — 2026-10-19

- **The `preset-standard` copy no longer carries `toolFilter`.** The bundle patch
  restates that preset's whole `config.plugins` list (patches replace config
  wholesale), so it also froze the `toolFilter.deny: [schedule_*]` rows that the
  `0.2.1-alpha.2` baseline had on `tool-subagent` / `tool-subagent-fork`. Current
  `@deepseek-ai/dsh-tool-subagent` (0.2.1-rc.2) rejects `persona` and `toolFilter`
  in `apply()` with `Object.hasOwn`, which made the whole preset invalid
  (`agent-preset/invalid`) and broke new-session creation as soon as `standard`
  became the selected default. Re-aligned against `dsh-web-app@0.2.1-rc.2`
  `presets/standard.patch.yml`; restricting a child's tool surface is now an
  Agent Preset choice (`agentPreset`), not a filter row.

- **Recall queries are explicit and evidence-bearing.** Only `/pattern/flags`
  enables regex; ordinary model names, paths and prose use keyword search.
  Bare regex callers must add delimiters (`hook|inject` → `/hook|inject/`).
  Ranked transcript results append up to three bounded verbatim hit excerpts
  when the head preview lacks query terms, with explicit full-context guidance.
  Excerpts reuse the cached redacted transcript, never raw Write/Edit bodies.
  Mixed Write/Edit schemas now redact unknown payload keys even alongside a
  standard body key; malformed object-valued paths are redacted too. Literal
  substring hits, including Chinese phrases inside a longer token, get excerpts.
  Exact expansion, lineage filtering and the 50 KB response cap are unchanged.

- **Local checkpoint carry is source-preserving.** Index checkpoints retain rooted
  paths, result/call addresses, diagnostics, rules, revocations and omission notices
  across rounds. `R: <root>` declarations use explicit `R:file` references; shell
  labels stay literal. Pool sizing includes carried state and the engine enforces
  the overall checkpoint cap. Ledger carry preserves original P/F/C/K anchors and
  excludes the superseded checkpoint from fresh extraction.
- **Active rules survive whole.** Index and ledger count/character limits apply
  to optional goals. Active constraints/preferences and revocation tombstones
  retain their kind and source seq; an insufficient mandatory budget fails
  explicitly. Ledger's global cap sheds optional records with a recall notice.
- **Index is available in settings and the rendered preview.** Local format
  shortcuts also clear superseded remote replay state. Recall cache validation
  uses a seq map, unchanged logs reuse their index, and ranking reuses its lookup.
  Defaults remain blackhole, ledgerBudget 656 and kBudget 0.

- **A user message that fits the entry cap is quoted whole.** Sentence picking
  kept `别在整手机了好吗？` and dropped `直接电脑上操作` — the instruction was in
  sentence two, so `U` recorded a question nobody asked. The rule is now: if
  nothing would be lost, keep the sentence selection (so
  `帮我把这个函数改快一点。先别改测试，也不要动公共接口。` still renders as two
  joined sentences); if the message fits `WHOLE_MESSAGE_CHARS` and the selection
  *would* drop a sentence with content, quote the whole message instead.
  5-session user-turn coverage 31/37 → **35/37** for +36 tokens. Revocations
  still take the long path: `collectRequirements` filters that kind out, so
  folding one into a whole-message goal would have dropped it.
- **`user turns` is measured separator-insensitively.** The census marker is the
  first 40 characters of a user message and the `U` section joins quoted
  sentences with ` / `, so a contiguous `includes` reported an instruction as
  lost when it was quoted verbatim one separator away — a yardstick that
  systematically rewarded formats copying whole messages over formats quoting
  their sentences. `ledger` moves 5/37 → 6/37; every other implementation is
  unaffected.
- **Addressability is counted from row lines, not from any `#N`.** The unanchored
  `/#(\d+)/` also matches the `F #12 …` diagnostic lines, so a result whose row
  was elided counted as addressable whenever it had a diagnostic: fixed pools
  reported **721/1,304 when only 677 rows were written**, and the pool growth
  looked like it bought 583 addresses instead of **627**. `INDEX_ROW_REFS`
  anchors to `^#12 `; `pi-brief` keeps the unanchored pattern because its
  addresses are mid-line (`(#3, #5)`).
- **An enumerated requirement now survives, not just the question above it.**
  `parseRequirementText` kept the first sentence (the goal) plus sentences
  containing a rule word, so `这些都修复了吗？1. build_dsp_chain 从未把 chain 采样率
  下发给各 stage。…48/96kHz 下 IR/FIR 卷积完全无声` recorded only
  `这些都修复了吗？` — five sentences of payload dropped by a question with no
  content. A **numbered** sentence is a requirement by construction (the user
  enumerated it, so it defines "done"); those are appended **after** the rule
  sentences, so when the 160-character cap bites a prohibition is what survives
  rather than item 3. Bullets are excluded on purpose: `• Ran Get-ChildItem …` is
  how a transcript renders a tool call, and a message carrying an injected
  context block pushed those in as if the user had listed them.
- **The aggregate prints `n/a`, not `0/0`, for a format with no address space.**
  `dcp` emits no `#seq` at all, while `ledger` has an address space it fills with
  calls (0 of 1,304 results reachable). Printed in one column as `0/0` and
  `0/1,304`, two different facts looked like one number, and `dcp` disappeared
  behind a plausible zero.
- **A format with no address space can no longer be a "winner".** The
  per-session winner requires every diagnosis plus every result addressable;
  `pointed === total` is trivially true when both are 0, so a hypothetical format
  that dropped every result would have qualified. Now `total > 0` as well.
- **A row says which call produced it: `#seq tool@call arg`.** `recall #92`
  returns the output, and the command that produced it lives only on the
  assistant message — so a checkpoint without the call seq lets the model read
  every result back and still not know what was run. The readback sweep found
  **225 of 1,456** addresses in that state, which is also why the row format
  changed rather than the readback alone.
- **The index pools are sized to the region (`autoIndexOptions`).** The fixed
  2048/768/256 values were calibrated on a 152-result session and do not hold on
  a larger one: a 314-result TypeScript session elided **91** rows and kept
  **21 of 54** failure lines — the format's one promise, broken. Pools are
  ceilings, not allocations, so raising them renders a byte-identical body
  wherever the region already fit; the cost is only paid where rows would
  otherwise be lost. 0 elided now on all six measured regions.
  `requirementCount` grows with the region too (8 → up to 32; a 30-turn fixture
  went 8/30 → 30/30).
- **Diagnostics are counted per `(seq, line)` pair, not per distinct line.**
  `failsOf` de-duplicates within one result, but the renderer prints one `F` line
  per (result, line) — so the same text printed by two results costs twice. The
  budget estimator counted it once and starved one line on a real region.
- **`renderExpandedMessage` reserves the tool-call lines before filling prose.**
  Blocks were rendered in order against one byte budget, so a long thinking block
  consumed it and the `* bash <command>` line after it never appeared: 225 of
  1,456 addresses resolved to a readback that no longer said what was run. The
  call lines are the operational half, so they get their bytes first and the
  prose takes the remainder.
- **Drilling into an address (`#N`) renders 2,000 characters of arguments, not
  the preview's 300.** 222 of 1,004 command lines came back truncated: the
  argument identified the call in preview but not in the readback that exists to
  identify it.
- **`R <prefix>` only accepts real paths.** A command containing a slash was
  eligible to elect the root, which produced `R ADB="D:/AI/…` — a shell
  assignment as the "root" of the index, stripped off every row that started
  with it.
- **A row's argument comes from the raw command, and blank arguments fall
  through.** `shortCommand(compressBash(cmd, 120))` folded lines into `a; b; c`
  and cut at 120 characters, so a two-token slice could be an unterminated
  fragment like `APK="/data/app/~~…` that appears nowhere in what was run. A
  blank key argument (`path: ""` means the working directory) used to render an
  empty row and hide a later field — `fffind` sends `{path: "", pattern: …}` and
  lost its pattern. List-shaped arguments (`ask_user_question` →
  `questions: [{header, …}]`) now yield their label instead of a bare tool name.
  14 of 1,456 rows were argument-less; 6 remain, and they are all correct: a
  `ls` of the working directory, an empty `bash {}`, and four `edit` calls that
  arrived without a `path` (flagged `!`, with the failure line saying so).
- **Two new harnesses, because one session is not evidence.**
  `tests/eval-sessions.mjs` re-runs the matrix on five independent sessions
  across four situations (TypeScript type-break, Rust build break, `cargo test`
  triage, multi-file refactor, pip install failure); `tests/recall-verify.mjs`
  puts **every** address back through the real `recallSession` — resolves, same
  message object, body present, `F` lines verbatim, `@call` resolves, `@call`
  closes over the `toolCallId`, command readable, and three negative controls.
  Result: `index` is the only format that is fully addressable, fully diagnosed
  and fully flagged in **5 of 5** regions, and 1,456/1,456 addresses return the
  right thing (diagnostics 288/288, call readback 1,456/1,456, negative controls
  refused in all six regions). Pages: `artifacts/zero-llm-sessions.html`,
  `artifacts/zero-llm-recall.html`.
- **New checkpoint format `format: index` — addresses instead of prose.** A
  `blackhole` checkpoint spends its budget on compressed prose and resolves
  results through `(seq N)` mentions inside that prose; a `ledger` checkpoint
  spends it on verbatim facts and can address only **15 of 152** results,
  because its `W` rows point at calls. The index format buys neither: one
  `#seq tool@call arg` row per tool result (**152/152**), a verbatim `F` section
  where each failure line carries the seq of the result that printed it, and a
  verbatim `U` section for the user's own sentences. Measured on the 285-node
  real session, all three sections including the 18 failed calls' diagnoses:

  | | tokens | addressable results | failed calls with a diagnosis | hard-failure lines |
  |---|---|---|---|---|
  | `instant` (prose) | 13,639 | 152/152 (inside prose) | 7/18 | 1/14 |
  | `ledger` iso | 6,525 | **15/152** | 13/18 | 14/14 |
  | `index` | **3,907** | 152/152 | **18/18** | 14/14 |

  Every written address was resolved through the real `recallSession`
  (152/152 typed, 152/152 drilled down to `expandedText`, `#999999` refused), so
  the table is not an assertion about resolvability — `tests/index-format.mjs` §6
  and `tests/recall-verify.mjs` run the lookups.
  `diagnosticsBudget` is 768 because 768 is where the calibration region stops
  growing: 30 lines with nothing lost, while 512 silently drops four failed
  calls. Both pools are ceilings, not allocations — a 24,318-token allowance
  renders byte-identically.
- **The index format keeps app-level failures, not just regex-shaped ones.**
  The neutral `HARD_FAIL` regex knows exit codes, `ENOENT` and `TSxxxx`; it does
  not know `Could not find the exact text in <path>`, whose whole diagnosis is
  its top line. Five of the 18 failed calls in the real session are that shape,
  so an `isError` result with no matching line now contributes its first line
  instead of vanishing (`tests/index-format.mjs` §8).
- **The comparison matrix gained a `diag` column, because `err1` was measuring
  the wrong thing.** `err1` counts the literal first line of each `isError`
  result, and on the real session those first lines are `/**`,
  `# @deepseek-ai/...`, `OK: compiler unit (...)` and
  `node:internal/modules/run_main:107` — a design can keep all of them and
  still lose the TypeScript errors they were printing. `diag` asks the question
  that matters: does a failed call's own diagnosis survive. `tests/eval-formats.mjs`
  now prints all three error columns side by side for nine implementations over
  three fixtures, and renders the same numbers to
  `artifacts/zero-llm-matrix.html`.

## 0.4.1

- **Two extraction defects in the verbatim ledger, both of which the format
  depends on being absent.** `HARD_FAIL` anchored with `^(?:Error:|…)`, and a
  regex anchor binds only the first alternative, so `TypeError:`,
  `ReferenceError:` and `LlmError:` were invisible — a real region's most
  useful fact was a `TypeError: Cannot mix BigInt…` and its checkpoint recorded
  `fails: 0`. The same collector dropped every failure line over 200
  characters, which deleted the 324-character missing-API-key failure. Both are
  fixed and covered by `tests/ledger-requirements.mjs`. The fix also makes the
  published retention numbers honest rather than better: the failure
  denominator on five real 97k–175k regions goes from 58 to **76**, so
  ledger@1968 reads 95.9% paths / 65.8% fails instead of 98.3% / 82.8% (README
  and the real-session report now say so).
- **The ledger quotes the user's own instructions (`U`), because a ledger has no
  prose and measured 0% constraint retention.** The paths survived; "only call
  the free model" did not. The first sentence of each user message plus any
  rule-shaped sentence is quoted verbatim — a paraphrase is exactly what loses
  a prohibition — capped at three entries of 160 characters, ordered oldest
  first so the last line is the one in force, and carried across compactions
  like the other atoms. The section has its own 192-token budget **outside**
  `F/P/C`: at the default 656 paths are already the binding constraint, so
  funding constraints out of `ledgerBudget` would trade one for the other.
  Only `source.kind === 'user'` is quoted, so the re-injected runtime snapshot,
  skill catalog and previous checkpoint never enter it.
  Measured with `deepseek-v4.1-flash-coding` on two real windows (9 calls,
  sequential, jittered, abort-on-429): constraint retention **0/4 → 3/4**,
  temporal-state accuracy **0/5 → 2/5**, exact-fact 3/4 unchanged, decision
  consistency still 0/4. The limit is recorded in the same place as the gain:
  the model still answered an English question in English on a record that
  contained `U 用中文回答我`, so this buys recall of a constraint, not compliance.
- **The `U` section's own promises were not enforced, and a prohibition was
  being thrown away.** Two defects in the first cut of the stateful collector:
  `允许` was a revocation marker everywhere, so `只允许调用 free 模型` was classified
  as a revocation and silently dropped from the checkpoint — the section's whole
  purpose inverted, on the one sentence a constraint test cares about; and the
  three-entry cap lived in a helper nothing called, so the section was bounded
  only by its 192-token budget. Both fixed, plus the carried-line numbering,
  which was inverted: a *newer* `U` line from the previous checkpoint was
  numbered smaller than an older one, so it sorted as the oldest and was the
  first to be dropped. `tests/ledger-requirements.mjs`
  now covers the cap, the carry order and `只允许`; a new
  `tests/ledger-timeline-newest.mjs` covers the `W` tail.
- **The instant entrance returned an empty checkpoint for every region.** The
  emptiness guard checked the *prose*, but `briefEntries` carries the whole
  fresh region as history, so `fresh` was legitimately empty and the guard
  fired every time — `hybrid` then threw `instant compiler produced no content
  for the shadowed region`, which is how `tests/hybrid-smoke.mjs` and
  `tests/mode-command.mjs` were failing. The guard now looks at the parsed AST.
  Four more test files land with this: `blackhole-multiround.mjs` (five
  compactions, no duplicated section, byte-stable),
  `budget-single-pass.mjs` (one selector for instant/structured/hybrid at
  8192), `tool-result-reachability.mjs` (four shapes, every result seq
  addressable) and `recall-incremental.mjs` (100 searches, one index build).
  `eval-quality.mjs` now asserts `blind = 0` instead of printing it.
- **Clipped atoms now say so.** `F` / `C` lines were cut with `slice`, which
  silently shortened them; they go through `clip` and end in `…`, so a
  half-quoted shell line no longer reads like a complete one.
- **`RawSource.form` is typed.** Real sessions carry it
  (`runtime-context` + `form: 'snapshot'`, `skill-catalog` + `catalog`), and
  the instruction collector needs it to tell injected context from the user's
  own words.

## 0.4.1 — 2026-10-17

- **The settings page now shows what each format produces instead of describing
  it.** `GET /blackhole-mode/preview` (`src/preview.ts`) runs **both real
  renderers** — `compileInstantRegion` + `compileBlackholeSummary`, and
  `renderLedger` — over a fixed 14-message incident triage (a failing build with
  26 `[emit]` lines around one `Error:`, a 30-line access log, a file read, a
  green test run, two writes, an `ENOSPC`), with the live configuration, and
  returns both checkpoints plus their measured token counts: **1,879 → 552
  (3.4×)** for the compiled format, **1,879 → 162 (11.6×)** for the ledger. The
  page draws the two panes side by side with the ratio and marks the active
  format. Not a mock: a hand-written sample drifts, and the page would keep
  advertising a format the engine no longer emits.
- **The page copy was rewritten twice in one day, in opposite directions.** It
  first carried 400 characters of justification above a two-option switch
  ("measured 95.8% path retention…"), which is unreadable; the correction then
  went too far and left bare `blackhole | ledger` labels, which is unchoosable.
  The rule now: **one line of "what this does / what you will see", no
  rationale, no measured numbers**. `检查点格式` is `压缩方式`; the options are
  named after the algorithms (`VCC 编译摘要` / `逐字原子台账`), the chain after
  its outcome (`仅本地` / `本地优先` / `仅模型`). Enforced mechanically in
  `smoke-client-half-blackhole.cjs`: no run of CJK copy longer than a hint
  (measured 29 chars) once `<pre>` content is excluded.
- **The page now uses the shell's card frame and theme tokens** (18px padding,
  `--radius-2xl` frame, `--dsw-alias-border-l2` hairline on
  `--dsw-alias-bg-layer-1`), matching `dsh-custom-header`, so two plugin pages
  in the same Settings panel line up. Note on the token namespaces, which is
  easy to get wrong: the semantic colours are `--dsw-alias-*`, but the scalars
  are **unprefixed** (`--radius-md`, `--font-mono`) — `--dsw-radius-*` and
  `--dsw-font-mono` exist nowhere in the shipped CSS, and a `var()` on them
  silently resolves to `initial` (radius 0) rather than failing loudly.
  `bg-layer-3/4` and `border-l4` are missing too, so the badge and scrollbar
  thumb are mixed from label colours with `color-mix`, after a plain fallback.
- **`LedgerStats.elided` no longer double-counts.** The partitioned fill runs a
  reservation pass and then a backfill pass over the same atoms, so a counter
  reported every dropped atom twice — a real 100k-token region logged 43 elided
  against 42 atoms in the region. It is a `Set` now.
- **`tests/preview-dump.mjs`** prints the demo as the host renders it, so the
  sample's compression ratio can be sanity-checked without a host — the first
  sample was 403 source tokens against a 433-token checkpoint, i.e. it showed
  the compiled format *growing*. `tests/routes.mjs` covers the new route (GET
  only, payload passthrough, renderer crash → 500 envelope) and
  `tests/smoke-load.mjs` asserts the demo is served by the **live** engine
  (compiled side keeps `(seq N)`, ledger side keeps `F ` lines, and the
  checkpoint is smaller than the source).
- **`artifacts/real-session-test.mjs` measures both formats against five real
  97k–175k-token regions from an actual session log, offline** (network stubs
  installed before the plugin loads; zero attempts). It also runs the community
  `@aiwaydsdsh-dcp` package's `summarizeDeterministically` over the same regions
  for a third opinion. What it found, and what the docs now say:

  | arm | token (5 regions) | paths | failure lines | commands |
  |---|---|---|---|---|
  | VCC compile | 35,133 | 68.5% | 15.5% | 11.3% |
  | ledger @656 (default) | 4,617 | **49.0%** | **53.4%** | 7.0% |
  | ledger @1968 | 9,859 | 98.3% | 82.8% | 10.6% |
  | dcp (its defaults) | 4,119 | 25.3% | 20.7% | 0.0% |
  | dcp (`maxItems: 60`) | 5,867 | 50.6% | 20.7% | 0.0% |

  The documented 95.8% / 100% retention figures hold only for the 1–3k-token
  probe set they were calibrated on; at 100k the default budget keeps half the
  paths. Both READMEs now say so next to the table. Two measurement bugs the
  harness now guards against: a `dcpText(tokens)` that dropped its `overrides`
  argument (the "one knob turned" arm was a byte-identical copy of the default
  and measured nothing), and scoring dcp's failures against a ledger that never
  writes dcp's `tool: ` prefix (an artefact reading 0%, not a fidelity result).

## 0.4.0 — 2026-10-17

- **Second checkpoint format: a verbatim atom ledger** (`src/ledger.ts`, opt-in
  via `format: ledger` / `/blackhole-mode format ledger`). Where the compiled
  checkpoint keeps prose plus `(seq N)` read-back pointers and loses literal
  paths, the ledger keeps four kinds of machine-verifiable atoms byte-for-byte —
  `P` absolute paths, `F` hard failure lines, `C` commands, and a `W seq tool
  path` write timeline — and no prose at all. Measured on 39 local regions
  (12-region probe set, then widened to all 20 with writes): paths 95.8% @1200t
  / 91.3% @600t, failure lines 100%, last-write and most-written 70% each at
  60.5× compression (325 tokens), against 32.4% / 12.6% for the prose baselines
  at 2–5× larger checkpoints. It makes **zero model calls**: the format
  short-circuits the remote gate and the fallback chain, so it is a format, not
  a backend.
- **The ledger budget is partitioned** (`F 35% / P 45% / C 20%`, remainder
  backfilled). Filling in priority order starves failure lines — 81.8% vs 100%
  retention at the same 600-token budget — so the reservation is load-bearing,
  not a tuning knob. Ledgers also **accumulate**: `parseLedger(previous)` feeds
  the superseded checkpoint's atoms back in, or a second compaction would drop
  the paths the first one recorded.
- **`format` is an orthogonal axis on the runtime seam**
  (`src/config.ts` / `src/hybrid.ts` / `src/mode-command.ts`): global default
  plus per-session override, persisted in the same `runtime-mode.json` and
  re-applied on start. `/blackhole-mode format [blackhole|ledger|default]
  [session]`; `status` now reports the format and any session overrides.
  Defaults are calibrated to this plugin's tokenizer, which runs 1.094× cl100k:
  `ledgerBudget 656` / `ledgerTimelineBudget 438`.
- **Settings page (`lib/client.js`) and its host bridge
  (`src/routes.ts` + `src/http-plugin.ts`)**: a Settings section plus the plugin
  manager's row page, showing the live format / chain / remote gate and
  switching the global values. The page is not config: it edits runtime state,
  so it deliberately does **not** use `configForms` (no volatile schema, no save
  step). It calls four routes registered on the host `webServer` by a new
  `blackhole-http` unit (preset group only — the host-plane engine has no UI
  consumer, and mounting both would register every route twice) —
  `GET /blackhole-mode/state`, `POST /blackhole-mode/{format,chain,remote}`. A
  host without `webServer` never applies the unit.
  **Copy rule, learned the hard way**: the page renders labels, values, controls
  and errors — no rationale, no measured numbers, no "why this setting exists"
  paragraphs. The first draft opened with 400 characters of justification above
  a two-option switch (measured hit rates included), which is developer
  commentary wearing a settings page's clothes. Default values are shown by the
  badge + reset button instead of a sentence; the empty override list says `无`.
  `artifacts/smoke-client-half-blackhole.cjs` now asserts this mechanically:
  the longest run of CJK text on the page must stay under 30 characters.
- **`BlackholeModeController.describeSessionFormats(): string` →
  `listSessionFormats(): Record<string, CheckpointFormat>`**: the command formats
  the map for humans, the page renders it as rows; one source of truth instead
  of a string parsed back into a map.
- **Tests**: `tests/routes.mjs` drives the four handlers over a real socket
  (method gates, JSON envelope, size cap, per-session writes, rejected values
  changing nothing, teardown-safe disposal); `tests/mode-command.mjs` grows the
  format axis (parse forms, per-session override winning for exactly one id,
  the refuse-without-session branch, a second-compaction accumulation case) and
  an engine-level case proving `format: ledger` returns `provider: 'ledger'`
  with zero network hits and no persisted remote history — plus a *restart*
  case (a fresh engine over the same state dir comes up in the override).
- **`tests/smoke-load.mjs` now composes `blackhole-http`** through the real
  loader: it proves the `inject = ['webServer', 'compaction']` names resolve, the
  four exact routes register against a live service, a route reads the *live*
  controller (not a copy), and plugin teardown releases every route disposer.
  It also pins `stateDir` to its scratch tree and asserts the real
  `~/.dsh/plugins/dsh-blackhole/state` stays untouched — this test drives
  runtime switches, and those persist.
- **Dropped the duplicate `effectiveFormat`** from the state payload: it was a
  second name for `format`, and two names for one value is how a UI ends up
  reporting a value nobody set.

## 0.3.0 — 2026-10-11

- **Checkpoint-wide last-wins merge of repeated tool rows** (`mergeRepeatedToolRows`
  in `src/instant.ts`, third deliberate divergence from upstream — see
  `tests/equivalence/BRIEF-DIFF.md`): repeated one-liners (same rendered base)
  now collapse to their LAST occurrence across the WHOLE checkpoint, not just
  when adjacent — 26 of 33 repeated rows on the real profile were
  cross-segment, so adjacency caught almost nothing.  The merged row keeps
  EVERY member call seq; result pointers survive for the last member and any
  member whose result failed (an error is the reason the work continued —
  de-pointering it would hide that), and segment headers left headless by
  dropped rows are mechanically re-attached to the next surviving entry.  The
  merge runs BEFORE the per-message cap so only distinct rows count against
  it.  Real-session effect: tool mass 6,255 → 5,746 tokens, checkpoint
  11,811 → 11,302 (ratio 0.048 → 0.046), entries 225 → 204, and — with the
  eval's pointer-visibility metric upgraded to three tiers (pointed /
  superseded-duplicate-reachable-via-call-row / blind) — **0 blind tool
  results** (was 4).  Pinned by a new cross-segment merge case in
  `tests/instant-blackhole-align.mjs`.
- **Dual-window truncation for assistant text** (`truncateTextTokens` in
  `src/instant.ts`, second deliberate divergence from upstream — see
  `tests/equivalence/BRIEF-DIFF.md`): an assistant text over its 512-token
  block budget now keeps its head ⅔ AND tail ⅓, eliding the middle behind a
  `...(elided from seq N)...` marker, instead of head-only
  `...(truncated from seq N)`. Coding-agent conclusions sit at the END of
  assistant messages, and the real-session profile measured 6/55 blocks over
  budget with ~6.5K tokenizer tokens of tails systematically cut (worse for
  CJK: the tokenizer counts each character, so 512 tokens is half a page of
  Chinese). The tail window's density cap trims from its HEAD so the block's
  final tokens always survive. User text and tool one-liners stay head-only
  (no measured tail loss on user text; a one-liner's identity is its head).
  Reasoning blocks (when `includeReasoning`) get the same dual-window. The
  eval pins tail survival (`plan TAIL survives dual-window truncation`
  entity) and the real-session entity extraction mirrors the new transform.
- **Per-message tool cap with a navigable omission note** (`src/instant.ts`,
  deliberately diverges from upstream V8 — see
  `tests/equivalence/BRIEF-DIFF.md`): upstream pi-blackhole applies the
  8-tool-row cap per `[assistant]` section, but tool results never break a
  section, so a real agentic chain (one user turn, then dozens of calls) is
  ONE section and the cap chopped 37/152 call rows (24%) on the profiled
  real session — every dropped row's results pointer-invisible — while no
  single assistant message there exceeded 4 calls. The cap now counts rows
  per assistant message (a run of entries sharing one source seq) and the
  omission note carries that seq (`* (K earlier tool-call entries omitted:
  seq N)`), so dropped calls stay `#N`-navigable. Real-session effect:
  unreferenced tool results 42 → 5 (28% → 3%), `elidedToolRows` 37 → 0, at
  checkpoint 10,259 → 11,813 tokens (ratio 0.042 → 0.048). Pinned in
  `tests/instant-blackhole-align.mjs` (format + a cross-message no-fire
  case); all suites and both equivalence differentials pass.
- **Checkpoint-quality eval baseline** (`tests/eval-quality.mjs` +
  `tests/eval-fixtures.mjs`): measures the instant compiler where the
  regression suites only pin exact output. Two fixture sessions (a realistic
  coding turn exercising every compiler branch; a 30-turn session compiled
  under a tight cap) are run through the real `compileInstantRegion` and
  scored on four axes — token compression ratio, entity survival split into
  `verbatim` (string present) vs `pointed` (event seq navigable via `#N`
  recall), pointer integrity (every emitted `(seq N)` / `-> result M` /
  elision span resolves into the region, result refs land on tool-role
  messages), and compile determinism. Floor thresholds fail the eval on
  regression; findings (tool-result seqs no pointer references) are printed
  as the quantified worklist for future selection work. Baseline:
  coding-session ratio 0.213 with 7/7 verbatim + 6/6 pointed; capped
  long-session ratio 0.091 with newest entities intact. A third fixture,
  `real-session`, loads an actual recorded pi transcript (same
  `~/.pi/agent/sessions` source and proven pi→DSH projection as the
  equivalence harnesses; `DSH_EVAL_SESSION` pins a specific file, skip when
  none is present) — 285 real messages / 247K shadow tokens compile to
  ratio 0.042 with all tail entities intact.  Entity extraction mirrors the
  compiler's own transform chain (sanitize → self-talk strip → token
  truncation; `compressBash`/`clipArg` for call args) because whitespace-
  word windows misjudge CJK text (per-character tokenization).  Known gaps
  the eval surfaces: adjacent-merge rows keep call seqs but drop their
  `-> result` pointers, and cap-dropped call rows leave their results
  pointer-invisible (53/60 capped fixture, 42 on the real session).
  Companion `tests/eval-profile.mjs` profiles the real session's composition
  (shadow/checkpoint split, truncation losses, redundancy, pointer
  visibility) as the evidence base for selection-work priorities.  Companion `tests/eval-compare.mjs` runs the same real session through the
  vendored upstream pi-blackhole compiler and this package under one
  yardstick (size, entity recall by class, refs, loss counters).
- **UI 语言适配**：`/blackhole-mode` 与 `/blackhole-recall` 的人类可见文案
  （命令描述、状态页、切换确认、错误提示、OM 占位提示）改为简体中文，与
  桌面端界面语言一致。命令语法 token（`instant` / `llm` / `remote` …）与
  输入 hint 保持原样；模型可见的字符串（recall 工具描述、检查点内的
  `BLACKHOLE_RECALL_NOTE`、编译器输出格式）保持英文不变。
- **Recall tool rebuilt on the official `defineTool()` wrapper** (`dsh-blackhole/tools`,
  new `src/tools-plugin.ts`, `inject = ['tools']`): the probe-based attach the
  engine used for the recall tool had the same host-plane blindness as the
  commands path inside the preset group. The tool definition now goes through
  the official wrapper — author-DSL parameters compiled to enforced JSON
  Schema (`minimum`/`maximum`/`maxItems` are not in the DSL whitelist, so
  numeric bounds stay in the runtime clamps), argument validation before
  execute, and the structured `output.render` the desktop UI consumes. The
  session adapter moved to `recall.ts` (`adaptRecallSession`), shared by the
  plugin and the engine's host-plane fallback. New dependency
  `@deepseek-ai/dsh-tools@0.2.0-rc.2` (dev) and a `tests/tools-plugin.mjs`
  suite covering the wrapper, validation, execution, and render.
- **Command registration rebuilt on the official plugin pattern** (fixes the
  `/blackhole-mode` silence on the desktop preset): the engine's probe-
  and-observe registration (`get('commands')` + `internal/service` events)
  structurally cannot work inside the preset's isolated compaction group —
  the strict `get()` returns undefined while the commands fiber starts, and
  service events emitted on the host plane never reach group-scoped
  listeners. Commands now live in a dedicated inject-gated plugin
  (`dsh-blackhole/commands`, new `src/commands-plugin.ts`, dual-entry build),
  mounted inside the bundle patch's compaction group exactly like the
  official `dsh-command-compact`; the engine exposes the mode controller as
  a public seam (`ctx.compaction.modeController`). Definition shapes were
  verified against the real runtime (`name` regex, `input.hint`,
  `{ kind, text }` results) and smoke-load now exercises the plugin through
  the loader lifecycle.
- **DSH 0.2.0-rc.2 vocabulary alignment** (fixes a class of latent runtime
  crashes, not just type errors): the rc.2 message model promotes tool results
  to first-class tool-role messages, registers the `compact-checkpoint` source
  kind via module augmentation, replaces `document` blocks with `file`, and
  deprecates synchronous event reads (`session.events` → `snapshotEvents()`).
  The compiler, summary merger, Responses converter, and recall adapter were
  still written against the older vocabulary — in a real harness every
  compaction crashed at `resolveRegionSeqs()` (no `session.events`), tool
  results silently vanished from checkpoints, and prior checkpoints were
  never recognized. New `src/session-access.ts` normalizes both access shapes
  behind one seam; every consumer now handles rc.2 shapes natively while
  keeping the legacy forms as fallbacks (tests pin both).
- **smoke-load composition fixed**: the rc.2 token meter declares
  `static inject = ['sessionProjections']`, so the composition was missing
  `@deepseek-ai/dsh-session-projection` and the whole inject chain hung —
  `ctx.compaction` never resolved. The command-registration assertions were
  also stale (single-command era): they now verify both
  `/blackhole-recall` and `/blackhole-mode` mount/dispose symmetrically
  through the late-bound service lifecycle.
- **Type hygiene**: tsconfig `paths` pins `@deepseek-ai/cosmokit` to a
  nameable location (TS2742 declaration portability under pnpm), and it is
  now a devDependency. `tsc --noEmit` is back to zero errors.
- **Runtime mode switching** (`/blackhole-mode`): an optional command,
  registered alongside `/blackhole-recall` through the late-bound
  `dsh-commands` service, that shows or flips the routing engine's runtime
  state without a restart — the fallback chain (`instant` /
  `instant-then-llm` / `llm`) and the remote Responses gate (`remote on|off`).
  Switches are **sticky**: they persist into `runtime-mode.json` in the plugin
  state dir and are re-applied over the config defaults on every DSH start;
  `/blackhole-mode reset` (or deleting the file) returns to the config
  defaults, which remain the durable source of truth. Disabling remote (or
  landing any local checkpoint) still removes the session's persisted
  replacement history, preserving the checkpoint-supersedes-remote invariant.
  New module `src/mode-command.ts` (controller seam + parser + override-file
  persistence), engine state (`fallbackMode` / remote gate) made runtime-
  mutable, and `tests/mode-command.mjs` covering parsing, override-file
  round-trips (corrupt/foreign files ignored), sticky-across-restart
  semantics, and the engine-level remote-gate behavior.
- **Recall parity work**: added a durable-session recall index that searches
  transcript text, raw regexes, and bounded Write/Edit file content; supports
  `#N`, `#N:path`, `#N:file`, full/offset paging, ambiguity reporting,
  `mode:file`, paged content-bearing `mode:touched`, lineage/all scopes, and
  explicit expansion without exposing complete file bodies in ordinary pages.
  All rendered responses are UTF-8 capped at 50 KB, result/expansion counts
  are bounded, full entry text is materialized lazily, and unsafe regular
  expressions fall back to token search.
- Added optional `/blackhole-recall` registration through the late-bound
  `dsh-commands` service, alongside the existing late-bound `dsh-tools`
  registration. Both registrations honor Cordis service isolation, dispose
  with service removal or plugin teardown, and keep their host packages
  optional.
- **OM remains TODO by design**: exact 12-character lowercase OM IDs return an
  explicit message; observation/reflection ledger lookup and VCC↔OM reverse
  recall are not implemented yet.

## 0.2.0 (2026-08-15)

- **Content-loss audit on a real session** (`tests/equivalence/FIDELITY.md`):
  entity-level fidelity (assistant-text entities 41% kept, tool-result 5% but
  re-runnable via kept args, error first-lines 18/18 kept) plus a 5-question
  LLM A/B (full window vs brief, deepseek-v4-flash-free): answers sourced in
  assistant text/error lines stay exact after compaction; thinking-sourced
  answers are refused (no hallucination); tool-result details degrade to
  partial inference, never fabrication.
- **Real-session content equivalence** (`tests/equivalence/differential-real-session.mjs`):
  end-to-end differential against pi-blackhole's compileBrief on a live pi
  session transcript (287 messages incl. 152 real tool calls): 24/26
  normalized lines byte-identical, remaining 2 lines differ only in
  truncation-point offset (200-word vs token-budget cut). Two real gaps
  found and fixed in the process: (1) non-whitelisted tools like `ls`/
  `fffind` lost their path/pattern argument — extraction now follows
  pi-blackhole for EVERY tool (empty `toolArgTools` = extract-all default,
  non-empty list opts back into whitelist-only); (2) truncated assistant
  text kept line breaks where blackhole flattens to one dense line — the
  truncated path now flattens whitespace too.

- **Dual-pipeline routing**: the default export is now `RoutingCompactionEngine`
  — routes inside the single `summarize()` hook:
  - OpenAI (or any provider with a matching `endpoints` entry) → remote
    Responses compaction v2 with persisted replacement history;
  - remote failure → local deterministic VCC-style compiler by default
    (`fallbackMode: "instant"`), or the native LLM summarizer (`"llm"`),
    or compiler-then-LLM (`"instant-then-llm"`);
  - no endpoint match → local compiler straight away.
- New dependency-free compiler module `src/instant.ts`: VCC
  conversation-compiler principle ported to DSH (rules adapted from the
  MIT-licensed `dsh-compaction-instant`), zero model calls, only original
  tokens — one-line tool calls with `(seq N -> result M)` pointers, tool
  results never occupy entries, reasoning elided by default, noise XML
  stripped, `...(truncated from seq N)` markers, token-cap elision with
  explicit `[N entries elided: seqs a-b]` notes.
- Real durable seq resolution: flattened region messages are matched to the
  session event log by message id, so every `(seq N)` pointer stays valid
  for a recall tool mounted next to this engine.
- New compiler config knobs: `compileMaxTokens`, `checkpointScale`,
  `checkpointCap`, `textTokens`, `userTextTokens`, `toolCallTokens`,
  `includeReasoning`, `stripNoiseXml`, `noisePatterns`, `toolKeyFields`,
  `toolArgTools`, `hideTools`.
- `fallbackMode` replaces `fallbackToLlm` (legacy boolean still maps:
  `false` → `instant`, `true` → default).
- Existing `ResponsesCompactionEngine` remains exported unchanged.
- New test suite `tests/hybrid-smoke.mjs` (compiler unit + routing matrix).
- Blackhole/VCC structured checkpoint sections (`Session Goal`, files,
  commits, outstanding context, preferences), previous-checkpoint merge, and
  a durable `recall` footer are now emitted by the local branch.
- Added a dsh-tools-compatible recall registry seam with active-lineage,
  file/touched-file, regex, drill-down, and offset/limit search. Registration
  follows Cordis service arrival/removal, so dsh-tools stays optional.
- Versioned Responses v2 details now enforce provider/model ownership; later
  remote compactions replay the prior opaque window, while fallback or route
  changes invalidate it. Normal conversation-turn injection remains an
  adapter-owned bridge via `RemoteCompactionStateStore.prepareInput()` (with
  nullable `replayHistory()` retained for adapters that need to branch).
- Adapter contract now pinned by tests: `prepareInput()`/`replayHistory()`
  fail closed on foreign provider/model, legacy (unversioned) artifacts, and
  endpoint mismatches; fallback compactions invalidate stored state.
- Added the first CONTENT-level differential against the real pi-blackhole
  brief compiler (vendored `49ab560`, `differential-brief.mjs`): protocol
  equivalence was already proven, but checkpoint-text equivalence is NOT —
  see `tests/equivalence/BRIEF-DIFF.md` for the divergence ledger (tool-error
  bodies, capitalized Read/Edit/Write args, bash compression, skill
  collapse, tool-line merging, per-turn tool cap, self-talk stripping).
- **Brief rules aligned with pi-blackhole (49ab560)**: failed tool results
  now keep `[tool_error] name (seq N)` + first line (`toolErrorChars`, 150),
  bash one-liners are semantically compressed (`bashCap`, 120), capitalized
  `Read`/`Edit`/`Write` plus a generic path-key fallback keep the target
  path, `<skill name="X">…</skill>` blocks collapse to `[skill: X]`
  (`collapseSkills`), assistant self-talk fillers are stripped
  (`stripSelfTalk`), identical tool one-liners merge into `… xN`
  (`mergeToolLines`), at most `toolsPerTurn` (8) tool rows survive per
  assistant turn with a `* (N earlier tool-call entries omitted)` note,
  image labels keep the mime type, and untruncated text whitespace is
  flattened (VCC brief style). Setting the new knobs to `0`/`false`
  reproduces the pre-alignment compiler. Content differential now shows
  11/12 vectors equivalent; the only remaining divergence is the explicit
  noise-only elision note (intentional). New pinned regression suite
  `tests/instant-blackhole-align.mjs`.

## 0.1.0 (2026-08-15)

- Initial release: Responses-assisted compaction backend for DSH.
- `ResponsesCompactionEngine extends BasicCompactionEngine` — inherits the
  official pressure/retention/replay machinery and token-meter pricing,
  overrides the single `summarize()` hook.
- Responses compaction v2 (`compaction_trigger`) against configurable
  endpoints (direct OpenAI / compatible gateways / Codex backend).
- Readable checkpoint text extracted from the compaction response; opaque
  replacement history persisted per session under
  `$DSH_HOME/plugins/dsh-blackhole/state`.
- Graceful fallback to the inherited native LLM summarizer on any failure
  (configurable via `fallbackToLlm`).
- Bundle patch: disables the official `compaction-basic` row, re-enables
  `command-compact`, inserts the engine — exactly one `compaction` service.
- Port of algal/pi-openai-server-compaction (MIT); attribution in LICENSE.
