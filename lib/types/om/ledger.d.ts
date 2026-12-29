import { revocationCheck } from './sources.ts';
import type { MemoryEvent, MemoryLedger, MemoryObservation, MemorySource } from './types.ts';
export declare const OM_OBSERVATIONS = "plugin:dsh-blackhole/om/v2/observations";
export declare const OM_REFLECTIONS = "plugin:dsh-blackhole/om/v2/reflections";
export declare const OM_DROPS = "plugin:dsh-blackhole/om/v2/drops";
export declare function memoryId(kind: 'observation' | 'reflection', content: string, version?: string): string;
export declare function isMemoryId(value: unknown): value is string;
export declare function inlineMemoryContent(value: unknown): value is string;
/** Keep wire records bounded. The event log already holds the authoritative text. */
export declare function needsRuleReplay(source: MemorySource, activePinCount: number): boolean;
/** Host records exact user clauses even when the model returns no facts. */
export declare function automaticObservations(sources: readonly MemorySource[], activePins: Iterable<MemoryObservation>, check: ReturnType<typeof revocationCheck> | undefined, derive?: boolean): MemoryObservation[];
export declare function isProtectedObservation(value: MemoryObservation): boolean;
/** Replay only validated, ignorable plugin records; every batch commits atomically. */
export declare function foldMemoryLedger(events: readonly MemoryEvent[]): MemoryLedger;
/** Per-session replay only. This proves no storage facts: callers still supply the exact confirmed cut. */
export declare class MemoryLedgerFold {
    #private;
    /** Select (afterSeq, throughSeq] without scanning or copying the already-covered history. */
    sources(events: readonly MemoryEvent[], afterSeq?: number, throughSeq?: number): MemorySource[];
    fold(events: readonly MemoryEvent[]): MemoryLedger;
    /** Validate against the supplied prefix without committing or retaining the proposal. */
    accepts(events: readonly MemoryEvent[], proposed: MemoryEvent): boolean;
}
