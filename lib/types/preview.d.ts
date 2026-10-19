/**
 * The settings page's "result demo": one fixed sample conversation, rendered by
 * **the real renderers**, so the page can show what each compression mode
 * actually produces instead of describing it.
 *
 * Why the sample lives in the host half rather than in the browser bundle:
 *
 * 1. The two panes must come from `compileInstantRegion` + `compileBlackholeSummary`
 *    and `renderLedger` — the same functions that run on a real compaction. A
 *    hand-written sample in the bundle would be a mock, and mocks drift: the page
 *    would keep advertising a format the engine no longer emits.
 * 2. The numbers next to each pane (`2,140 → 612`) are measured on the sample
 *    with the engine's own tokenizer (`countTokens`), not estimated.
 *
 * The sample is a ten-minute incident triage: tool output dominates, because
 * that is what makes a checkpoint worth writing — the ledger and the compiler
 * both exist to throw away log noise and keep the few facts that matter. A
 * sample made of chat text would compress to roughly nothing and the demo would
 * show the checkpoint *growing* (its framing headers alone are ~70 tokens).
 *
 * @module dsh-blackhole/preview
 */
import type { CompilerNode, InstantCompileOptions } from './instant.ts';
import type { ResolvedLedgerOptions } from './ledger.ts';
import type { IndexFormatOptions } from './index-format.ts';
/**
 * A realistic region: a request, a decision, a failing build with noise around
 * the failure, a file read, a green test run, a grep, two writes, a disk error
 * and a wrap-up.
 *
 * Every element exists to make one difference visible: the build log carries
 * thirty innocuous `[emit]` lines around one `Error:`, the test log carries
 * eleven passing cases around none, and the decision sentence exists only so the
 * compiled side can keep it (as `(seq 13)` on its own line) and the ledger can
 * drop it entirely.
 */
export declare const PREVIEW_SAMPLE: readonly CompilerNode[];
/** One rendered side of the demo. */
export interface PreviewSide {
    /** Token count of the rendered checkpoint, by the engine's own tokenizer. */
    tokens: number;
    /** The rendered checkpoint, verbatim — the page scrolls it, never trims it. */
    text: string;
    /** Line count, so the page can size the pane before the text arrives. */
    totalLines: number;
}
/** All three formats plus the source size they compress. */
export interface ModePreview {
    source: {
        tokens: number;
        messages: number;
    };
    sides: {
        blackhole: PreviewSide;
        ledger: PreviewSide;
        index: PreviewSide;
    };
}
/** Knobs the engine supplies so the demo matches the live configuration. */
export interface ModePreviewOptions {
    /** Compiler options in effect (the same object `instantSummarize` uses). */
    instant: InstantCompileOptions;
    /** Ledger budgets in effect. */
    ledger: ResolvedLedgerOptions;
    index?: Partial<IndexFormatOptions>;
    /** Compiled-side checkpoint cap, computed from the sample's own size. */
    capFor: (sourceTokens: number) => number;
}
/**
 * Render all formats over {@link PREVIEW_SAMPLE} with the live configuration.
 *
 * Pure: no session, no storage, no network. Same input always gives the same
 * output, which is what lets the page fetch it once per view.
 */
export declare function renderPreview(options: ModePreviewOptions): ModePreview;
