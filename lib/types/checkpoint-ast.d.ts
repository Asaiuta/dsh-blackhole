/** Parse, merge, and budget structured blackhole checkpoints without Markdown concatenation. */
import type { BudgetCandidateKind } from './budget.ts';
export declare const SUMMARY_SECTION_TITLES: readonly ["Session Goal", "Files And Changes", "Commits", "Outstanding Context", "User Preferences", "Revocations"];
export type SummarySectionName = typeof SUMMARY_SECTION_TITLES[number];
export interface SummaryItem {
    readonly id: string;
    readonly text: string;
    readonly sourceSeqs: readonly number[];
    readonly priority: number;
    readonly cost: number;
    readonly kind?: BudgetCandidateKind;
    readonly mandatory?: boolean;
    /** Relative value per unit of recency for history rows (user/error > prose > tool row). */
    readonly weight?: number;
}
export type SeqRange = readonly [number, number];
export interface SummaryAst {
    readonly version: 1;
    readonly sections: Readonly<Record<SummarySectionName, readonly SummaryItem[]>>;
    readonly history: readonly SummaryItem[];
    /** Source ranges an earlier checkpoint already reported as omitted. */
    readonly omitted?: readonly SeqRange[];
}
/** A footer is a delimited paragraph, not a sentinel ending the entire stream. */
export declare const stripFooter: (text: string) => string;
/** Parse old and current checkpoint text into known sections plus searchable history. */
export declare function parseSummaryAst(text: string): SummaryAst;
export declare function summaryHistoryFromEntries(entries: readonly {
    readonly seq: number;
    readonly text: string;
    readonly kind: string;
}[], mandatorySeqs?: readonly number[], userSeqs?: readonly number[]): SummaryItem[];
/** Replace one section's items, e.g. with a folded requirement state. */
export declare function withSectionItems(ast: SummaryAst, section: SummarySectionName, texts: readonly string[]): SummaryAst;
/** Merge by stable item identity; retain later updates and append new evidence. */
export declare function mergeSummaryAst(previous: SummaryAst, fresh: SummaryAst): SummaryAst;
/** Bound event detail when a durable task lifecycle can reconstruct active state. */
export declare function boundSummaryHistory(ast: SummaryAst, maxTokens: number): SummaryAst;
/**
 * Union seqs and ranges, then merge the narrowest gaps until at most
 * {@link MAX_OMISSION_RANGES} remain. The notice may then also span retained
 * rows; it is a pointer into the log, not an inventory, and listing every
 * scattered seq cost 500+ tokens on a 12-round session.
 */
export declare function compactOmissionRanges(seqs: readonly number[], carried?: readonly SeqRange[]): SeqRange[];
/** Select and render a checkpoint in one pass; no post-render truncation. */
export declare function renderSummaryAst(ast: SummaryAst, limit: number, footer: string): string;
