/** Parse, merge, and budget structured blackhole checkpoints without Markdown concatenation. */
import type { BudgetCandidateKind } from './budget.ts';
export declare const SUMMARY_SECTION_TITLES: readonly ["Session Goal", "Files And Changes", "Commits", "Outstanding Context", "User Preferences"];
export type SummarySectionName = typeof SUMMARY_SECTION_TITLES[number];
export interface SummaryItem {
    readonly id: string;
    readonly text: string;
    readonly sourceSeqs: readonly number[];
    readonly priority: number;
    readonly cost: number;
    readonly kind?: BudgetCandidateKind;
    readonly mandatory?: boolean;
}
export interface SummaryAst {
    readonly version: 1;
    readonly sections: Readonly<Record<SummarySectionName, readonly SummaryItem[]>>;
    readonly history: readonly SummaryItem[];
}
/** Parse old and current checkpoint text into known sections plus searchable history. */
export declare function parseSummaryAst(text: string): SummaryAst;
export declare function summaryHistoryFromEntries(entries: readonly {
    readonly seq: number;
    readonly text: string;
    readonly kind: string;
}[], mandatorySeqs?: readonly number[]): SummaryItem[];
/** Merge by stable item identity; retain later updates and append new evidence. */
export declare function mergeSummaryAst(previous: SummaryAst, fresh: SummaryAst): SummaryAst;
/** Select and render a checkpoint in one pass; no post-render truncation. */
export declare function renderSummaryAst(ast: SummaryAst, limit: number, footer: string): string;
