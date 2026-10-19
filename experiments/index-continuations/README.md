# Real user continuation decision pilot

Research only. This separate protocol uses DeepSeek's official `deepseek-flash` API with a 2.8 CNY local ceiling, below the user's 3 CNY authorization. It never changes the production router, exports, defaults or provider configuration. A key is accepted only in memory or `DSH_EVAL_KEY`; request files contain no authorization headers. No connectivity prompts, health checks, synthetic questions or automatic retries are sent upstream.

Before the first paid request, `prepare.mjs` selects three previously unused historical Pi sessions by a declared mechanical rule, freezes exact prefix bytes and the actual next user message, audits field provenance and snapshots the implementation and official price page. Each of C0, C1, C5-C0 and C5-C1 receives the identical user turn and the same read-only tools and limits. Previous five-session development inputs are excluded by the date rule. Broader prior exposure of local transcripts is unknown; these are held out from this experiment, not certified unseen training data.

Only prefix history enters the ledger. Future tool outcomes and assistant responses are not supplied. Known credential patterns and images reject a source. Each cell permits four model requests, 1200 output tokens per request, four recalls and 8192 recalled UTF-8 bytes. Recall is address based; no query retrieval is added. All arms receive C2/C6 access, so their standalone benefit cannot be inferred from this matrix.

Every outgoing request reserves a conservative upper bound using UTF-8 request bytes plus 4096 framing tokens and the published peak cache-miss/output rates. Actual cache hit/miss and output usage replace the reservation after usage validation. Known over-reservation charges are recorded in full before halting. Global and equal cell ceilings are enforced. Unknown HTTP/transport outcomes retain their full reservation and halt, with no automatic retry. Fees are reported as off-peak/peak bounds from documented CNY rates; they are not account invoices. Other concurrent account spending is outside this local cap. `--prior-run` verifies a prior completed run's artifacts and carries its expenditure into the same cumulative 2.8 CNY ceiling; duplicate, nested or unresolved prior accounting is rejected.

Version 1 is retained, including its five raw DSML-only outputs and the distinction between text returned and a usable answer. Version 2 removes tool schemas when recall is exhausted or on the last round, adds one uniform final-answer reminder, and classifies internal tool markup as invalid. All four arms are rerun with the same tasks; no candidate is retuned. The rerun is exposed-data confirmation of a runner fix, not fresh independent acceptance. It also preserves failed response bodies, or an omission record with the original hash if the credential guard rejects the body.

Run locally without a key first:

```powershell
node --test tests/index-continuations.mjs
node experiments/index-continuations/prepare.mjs --out 'D:\AI\云服务器\artifacts\new-continuation-freeze'
```

Then, with the authorized key supplied through process memory/environment:

```powershell
node experiments/index-continuations/run.mjs --snapshot 'D:\AI\云服务器\artifacts\new-continuation-freeze' --out 'D:\AI\云服务器\artifacts\new-continuation-run'
```

Outputs retain full requests, permitted response bodies, exact usage, paging trajectories, hashes and all cells including failures. The review uses the five predeclared 0–2 rubric dimensions with candidate names hidden. A valid citation address alone does not prove that its claim is supported. This pilot evaluates the next decision/answer with historical recall; it does not execute code changes or measure full task completion. Mechanical selection produced three maintenance requests (one server configuration follow-up and two disk cleanups), not a broad coding-task sample. A three-task result cannot justify production promotion or replace independent continuation acceptance in a replayable filesystem environment.
