# Index candidate research

This is an explicit offline research entry point. The production router, package exports, default format and host configuration do not enable these candidates. C3/C4/C7 are outside this round.

The frozen protocol is `index-candidates-2026-10-18.v1`. Its five historical sessions are exposed development data. Structural coverage cannot establish task completion, semantic fidelity or production acceptance. No model/API requests are made by these scripts.

| Arm | Change from the frozen index checkpoint |
|---|---|
| C0 | Exact bytes; any replay drift fails |
| C1 | Remove arguments from result-index rows; retain tool/call/result addresses, failure flags, diagnostics and user section |
| C5-C0 | Prepend source-linked task observations to C0 |
| C5-C1 | Prepend the same task observations to C1 |

C2 and C6 are common experimental APIs: `createEvidenceLedger(identity, nodes)` provides `cite`, `resolve`, `payloads`, `related`, and `read(ref, offsetBytes, limitBytes)`. Related events are linked by call ID and block position. Payload pages use UTF-8 byte cursors, including single-line arguments or outputs larger than 50 KB. Each page's payload is capped; its serialized metadata also has a cost and is reported separately. This API is not yet wired into the production `recall` tool.

The isolated C6 layer in `src/evidence-conclusion.ts` adds source-bound claims (`fact`, `diagnostic`, `constraint`, `action`, `outcome`) with explicit `observed`, `reported`, `inferred` or `unknown` status. It rejects cross-snapshot, dangling, future and model-authored evidence for observed claims; role mismatches are warnings where the claim remains provisional. A supported conclusion cannot depend on an unknown claim, and rendering emits an explicit recall marker when its character budget truncates the ledger. The layer is exported only by the experimental candidate runtime. Unit coverage is 4/4, and a read-only check over all three frozen continuation inputs produced supported conclusions with zero audit errors; this is structural evidence, not task-completion or production-acceptance evidence.

References bind session, lineage, address space, snapshot/event hashes, projected field and exact character span. Callers must provide the correct lineage projection. Legacy results need a tool source; assistant-authored result blocks cannot supply tool facts. Fingerprints detect drift; they do not authenticate untrusted logs.

Pi `#seq` addresses are fixture projection indices, not DSH durable seqs. The freeze archives raw JSONL bytes, source lines and event IDs. An independent verifier compares every projected message with raw fields and records each field mapping. Pi argument objects are serialized by the legacy adapter with `JSON.stringify`; reconstructing those strings is not byte-identical recovery of the original JSON representation. The archived raw bytes remain available. Invalid UTF-8 and branched Pi logs fail this protocol; explicit branch selection is future work.

`foldTaskState` rebuilds from one immutable snapshot. It quotes the latest substantive user turn, preserves it across a simple continuation, quotes user rules, and distinguishes assistant plans/blocker claims from observed tool attempts. Rules/revocations remain auditable quotes; this round does not infer semantic revocation targets. The existing baseline user/constraint section remains intact.

Process status requires typed host `exitCode`/`exit_code` metadata. An `exit=0` string in stdout or an assistant's success claim stays unknown. Exit/error metadata has its own source reference. Only recognized simple verification command roots are treated as verification; compound shell commands cannot exempt themselves from mutation tracking. Other shell commands are treated as potential mutations; pending, overlapping or later operations conservatively stale an earlier test, including writes launched before the test. This records a command outcome at a source prefix, not proof that every file or requirement was verified.

State has a 768-token ceiling. The total checkpoint uses the frozen baseline cap formula. Mandatory state that does not fit fails explicitly; baseline rows are never silently removed to accommodate state. Five prefix snapshots per session are rebuilt independently; incremental state carry and its performance are not claimed.

Run from the repository root (choose unused output names; existing evidence is never overwritten):

```powershell
node --test tests/index-candidates.mjs
node experiments/index-candidates/freeze.mjs --out 'D:\AI\云服务器\artifacts\my-new-index-freeze'
node experiments/index-candidates/evaluate.mjs --snapshot 'D:\AI\云服务器\artifacts\my-new-index-freeze' --out 'D:\AI\云服务器\artifacts\my-new-index-run'
node experiments/index-candidates/check.mjs --out 'D:\AI\云服务器\artifacts\my-new-index-validation.json'
```

The runner refuses missing inputs, altered baseline sources/builds, protocol drift, invalid provenance and budget overflow. Outputs include the exact candidate runtime and implementation, checkpoints, state/source ledgers, raw-to-projection mappings, prefix checks, result tables and SHA-256 manifests. Source snapshots are separate from run outputs, allowing corrected candidates to reuse the same frozen inputs under distinct run identities.

The next acceptance gate needs previously unexposed task continuations, a frozen protocol and equal total call/cost limits. It must measure task completion, constraints, repeated failures, supported conclusions and all input costs including actual recall/retransmission. No behavioral improvement is claimed by the offline sweep.
