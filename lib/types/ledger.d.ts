/**
 * Verbatim atom ledger — a deterministic, zero-LLM checkpoint format.
 *
 * The compiled checkpoint keeps five kinds of machine-verifiable atoms, each
 * verbatim so a later turn can quote them byte-for-byte:
 *
 * - `P` absolute paths (from tool arguments and message text)
 * - `F` hard failure lines (compiler/test/shell signatures)
 * - `C` commands (first 150 chars, whitespace-collapsed)
 * - `U` the user's own instructions, quoted (see `collectRequirements`)
 * - `W` a write timeline (`seq tool path`), ascending, last line = last write
 *
 * Measured on 39 local regions (cl100k, 12-region probe set):
 * paths 95.8% @1200t / 91.3% @600t, failure lines 100% @600t,
 * last-write 85.7%, most-written 75%. The prose-summary baselines score
 * 32.4% / 12.6% / 100% / 50% at 2-5x larger checkpoints.
 *
 * Design notes that are NOT obvious:
 *
 * 1. The budget is **partitioned** (F 35% / P 45% / C 20%) with the remainder
 *    backfilled, never filled in P>F>C order — order-filling starves failure
 *    lines (measured: 81.8% vs 100% at the same 600t).
 * 2. Ledgers **accumulate**. A second compaction would otherwise drop the
 *    paths recorded by the first one; `previous` is parsed back into atoms and
 *    merged (deduped) with the new region's atoms.
 * 3. A ledger deliberately carries **no prose of its own**. It is a different
 *    record type, not a better summary: it cannot answer "why was X chosen", so
 *    the caller must keep the recall surface available for that class of
 *    question. The one quoted block (`U`) is the user's own words, because a
 *    paraphrase of a constraint is not a constraint — "don't call the LLM"
 *    survives only if it is repeated as written.
 *
 * @module dsh-blackhole/ledger
 */
import type { RawMessage } from './instant.ts';
/** Ledger rendering knobs. */
export interface LedgerOptions {
    /** Overall checkpoint cap, including rules and framing. */
    maxTokens?: number;
    /** Token budget for the fact section (P/F/C). Default 600. */
    ledgerBudget: number;
    /** Token budget for the write timeline. Default 400. */
    timelineBudget: number;
    /** Per-atom character cap. Default 150. */
    atomChars: number;
    /**
     * Anchor every atom line to its source seq (`F#432 Error: …`). Default true.
     *
     * The lines carried no address before this, so a reader that wanted to cite
     * "the ledger says EPERM" had nowhere to point and invented `#494` instead —
     * 7 of 10 rejected citations in the blind run were addresses that existed in
     * no arm. Anchoring costs 56 tokens on the probe prefix and moved evidence
     * sufficiency from 29% to 49% with no content change.
     */
    anchors: boolean;
    /**
     * Token budget for the `K` section (the agent's own conclusions). Default 0.
     *
     * P/F/C keep commands, paths and failures; none of them holds "the failure
     * denominator grew from 58 to 76". `K` does, and at 800 tokens it took
     * sufficiency from 49% to 73% when combined with anchors. Off by default
     * because it nearly doubles the checkpoint: that trade must be chosen.
     */
    kBudget: number;
}
/** Resolved ledger options (all fields present). */
export type ResolvedLedgerOptions = Required<Omit<LedgerOptions, 'maxTokens'>> & Pick<LedgerOptions, 'maxTokens'>;
/**
 * Defaults tuned on the 12-region probe set.
 *
 * The probe budgets were measured in cl100k tokens; `countTokens` (this
 * plugin's non-whitespace tokenizer) runs ~1.094x that on the same text, so the
 * defaults are the measured budgets scaled by that factor. Measured on 20
 * regions: 600 cl100k ≈ 656 here, 400 cl100k ≈ 438.
 */
export declare const DEFAULT_LEDGER_OPTIONS: ResolvedLedgerOptions;
/** One timeline row. */
export interface LedgerTimelineEntry {
    seq: number;
    tool: string;
    path: string;
}
/** Select the newest writes first, then restore ascending output order. */
export declare function selectTimelineNewestFirst(entries: readonly LedgerTimelineEntry[], budget: number): {
    selected: LedgerTimelineEntry[];
    omitted: LedgerTimelineEntry[];
    truncatedLatest: boolean;
};
/** Ledger build statistics, logged by the engine. */
export interface LedgerStats {
    paths: number;
    fails: number;
    commands: number;
    /** User instructions quoted verbatim. */
    requirements: number;
    timeline: number;
    tokens: number;
    /** Atoms that did not fit the budget. */
    elided: number;
}
/** A rendered ledger plus its statistics. */
export interface LedgerResult {
    text: string;
    stats: LedgerStats;
}
/**
 * A path worth quoting: absolute, no shell-glob or brace-expansion residue,
 * a plausible ASCII basename of at least six characters. The brace rule
 * matters — `git checkout D:\AI\{a,b}` would otherwise be recorded as a path.
 */
export declare function isRealPath(candidate: string): boolean;
/** One collected atom: how often it appeared, and where it first appeared. */
interface Atom {
    count: number;
    /** `-1` for atoms carried over from a previous checkpoint (seq unknown). */
    seq: number;
}
interface AtomBuckets {
    paths: Map<string, Atom>;
    fails: Map<string, Atom>;
    commands: Map<string, Atom>;
}
/** Collect P/F/C atoms from a region, identical to the benchmark extractor. */
export declare function collectAtoms(nodes: readonly {
    seq?: number;
    message: RawMessage;
}[]): AtomBuckets;
/**
 * The user's own instructions, most recent last. Only optional goals are capped.
 *
 * A ledger has no prose of its own, but a constraint is only a constraint while
 * it is still written down: with an atom-only checkpoint the measured
 * "constraint retention" of this format was **0%** — the paths and errors
 * survived and "answer in Chinese" did not. Quoting is the fix, not
 * summarizing: the sentence is short, and a paraphrase is exactly what loses
 * a prohibition.
 *
 * Which sentences: the first one (that is the task) plus any sentence that
 * reads like a rule, in order. That keeps a constraint stated at the *end* of a
 * long message, without dragging the message's length into the checkpoint.
 *
 * Which messages: `source.kind === 'user'` only. A region also contains the
 * re-injected runtime snapshot, the skill catalog, goal/reminder notices and
 * the previous checkpoint itself — quoting those would put the same paragraphs
 * into every checkpoint forever.
 */
export declare function collectRequirements(nodes: readonly {
    seq?: number;
    message: RawMessage;
}[]): string[];
/** Write timeline, ascending by durable seq (last row = last write). */
export declare function collectTimeline(nodes: readonly {
    seq: number;
    message: RawMessage;
}[]): LedgerTimelineEntry[];
/**
 * Parse a previous checkpoint back into atoms so ledgers accumulate.
 *
 * Anything unrecognised is ignored: a checkpoint written by another backend
 * (prose summary, VCC entries) simply contributes nothing.
 */
export declare function parseLedger(text: string | undefined): {
    paths: string[];
    fails: string[];
    commands: string[];
    requirements: string[];
    timeline: LedgerTimelineEntry[];
};
/**
 * Render a ledger checkpoint.
 *
 * `previous` is the checkpoint this compaction supersedes; its atoms are
 * merged so repeated compactions keep the earlier paths.
 */
export declare function renderLedger(nodes: readonly {
    seq: number;
    message: RawMessage;
}[], options: ResolvedLedgerOptions, previous?: string): LedgerResult;
export {};
