import type { RawMessage } from './instant.ts';
/**
 * Hard-failure line judge.
 *
 * Same intent as `HARD_FAIL` in ledger.ts, with two corrections measured on a
 * real transcript: that one is case-insensitive and opens with `[A-Za-z]*Error:`,
 * so it matches `isError: msg.isError,` — source code read by a Read call is
 * scored as a failure line. Capitalising the error class and anchoring each
 * alternative removes that class of false positive while keeping every real
 * diagnostic (TypeError / SyntaxError / `error TS2339` / `Command exited with
 * code N` / ENOENT / `No such file or directory`).
 */
export declare const INDEX_HARD_FAIL: RegExp;
export interface IndexFormatOptions {
    /** Overall checkpoint cap, including headers and omission notices. */
    maxTokens?: number;
    /** Token cap for the index rows themselves. */
    indexBudget?: number;
    /** Token cap for the verbatim diagnostic lines. */
    diagnosticsBudget?: number;
    /** Token cap for the quoted user instructions. */
    requirementBudget?: number;
    /** Maximum optional goals; active constraints/preferences are never count-clipped. */
    requirementCount?: number;
    /** Character cap for one collected failure line. */
    failChars?: number;
    /** Character cap for an optional goal. Active rules are kept whole. */
    requirementChars?: number;
}
export interface ResolvedIndexOptions {
    indexBudget: number;
    diagnosticsBudget: number;
    requirementBudget: number;
    requirementCount: number;
    failChars: number;
    requirementChars: number;
}
/**
 * Defaults are the measured shape of a 285-node session: 152 rows fit in 2,042
 * tokens, the diagnostics in 700, the instructions in 129. Round numbers leave
 * headroom for a larger region without inviting a checkpoint that outgrows the
 * region it replaces.
 *
 * `diagnosticsBudget` is 768 because 768 is where the calibration region stops
 * growing: it renders 30 failure lines / 2,858 tokens and loses nothing, while
 * 512 renders 21 lines and silently drops four of the eighteen failed calls'
 * diagnoses. The pool is a ceiling, not an allocation — past the ceiling, extra
 * budget changes neither size nor coverage.
 */
export declare const DEFAULT_INDEX_OPTIONS: ResolvedIndexOptions;
export interface IndexFormatStats {
    /** Tool results in the shadowed region (plus carried rows). */
    results: number;
    /** Rows that fit inside `indexBudget`. */
    indexed: number;
    /** Rows dropped by the index budget. */
    elided: number;
    /** Verbatim diagnostic lines emitted. */
    diagnostics: number;
    /** Quoted user instructions emitted. */
    requirements: number;
    /** Token cost of the rendered checkpoint. */
    tokens: number;
}
export interface IndexFormatResult {
    text: string;
    stats: IndexFormatStats;
}
/**
 * Budgets sized to the region, never to a fixed guess.
 *
 * The shipped numbers (2048 / 768 / 256) are calibrated on a 152-result region.
 * A 314-result TypeScript session overflows them: the fixed pool elides 91
 * results and keeps 21 of 54 failure lines, which breaks the format's whole
 * promise. The pools are ceilings rather than allocations, so raising them
 * costs nothing where the content is smaller — a 243k-token region still
 * renders 2,858 tokens with a 24,318-token allowance, byte-identically. Sizing
 * them from the content is therefore free; eliding results is not.
 *
 * Each pool uses the rendered line costs of carried and fresh state together.
 * Active rules are kept whole; only optional goals have count/character caps.
 * The overall checkpoint cap still bounds all pools and omission notices.
 */
export declare const autoIndexOptions: (nodes: readonly {
    seq: number;
    message: RawMessage;
}[], previous?: string, options?: Partial<IndexFormatOptions>) => Pick<ResolvedIndexOptions, "indexBudget" | "diagnosticsBudget" | "requirementBudget" | "requirementCount">;
/**
 * The user's own instructions, newest last.
 *
 * The ledger caps this at three messages; measured, nine instructions cost 129
 * tokens and lift retention from 1/6 to 6/6, so the cap here is a budget rather
 * than a count. Only `source.kind === 'user'` contributes: the region also holds
 * re-injected runtime snapshots, skill catalogs and the previous checkpoint, and
 * quoting those would repeat the same paragraphs forever.
 */
export declare const collectIndexRequirements: (nodes: readonly {
    seq?: number;
    message: RawMessage;
}[], count: number, chars: number) => string[];
/** One selection pass covers section limits, the overall cap, and omission notices. */
export declare function renderIndexCheckpoint(nodes: readonly {
    seq: number;
    message: RawMessage;
}[], options?: Partial<IndexFormatOptions>, previous?: string): IndexFormatResult;
