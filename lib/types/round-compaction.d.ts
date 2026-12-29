import type { Session, SessionSeq } from '@deepseek-ai/dsh-session';
export interface RoundCompactionOptions {
    /** Newly completed turns between checkpoint replacements; zero disables the policy. */
    roundInterval: number;
    /** Recent completed turns kept verbatim, in addition to the current turn. Default 1. */
    retainRounds?: number;
    /** Leave consecutive landed checkpoints untouched up to this token budget. */
    frozenPrefixTokens?: number;
}
export interface RoundCompactionRange {
    /** Inclusive surface positions expressed as their event seqs, not a numeric seq interval. */
    start: SessionSeq;
    end: SessionSeq;
}
/**
 * Select one safe old prefix when enough real turns have completed.
 *
 * Call only after first-step admission has accepted non-empty input. The current
 * turn must be open without an entered step. No model calls, log writes, cached
 * counters, or transaction handling occur here; compactRegion owns the mutation.
 * A landed checkpoint replacement resets the interval even if its later close
 * failed. A summary without its replacement never resets it.
 */
export declare function selectRoundCompactionRange(session: Session, options: RoundCompactionOptions, signal?: AbortSignal): Promise<RoundCompactionRange | null>;
