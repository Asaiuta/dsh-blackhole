import type { MemoryConstraintEvidence, MemoryEvent, MemoryObservation, MemorySource } from './types.ts';
export declare function collectMemorySources(events: readonly MemoryEvent[]): MemorySource[];
/** The fold owns the call-name index across ordered append slices. */
export declare function collectOrderedSources(events: readonly MemoryEvent[], toolNames: Map<string, string>): MemorySource[];
/** Index real evidence once, even when a message revokes several different rules. */
export declare function revocationCheck(sources: readonly MemorySource[]): {
    constraints: Map<string, MemoryConstraintEvidence>;
    permits: (previous: MemoryObservation, next: MemoryObservation) => boolean;
    revokedPins: (pins: readonly MemoryObservation[], seq: number) => Map<string, string[]>;
    add: (source: MemorySource) => void;
};
export declare function canSupersedeProtected(previous: MemoryObservation, next: MemoryObservation, events: readonly MemoryEvent[]): boolean;
/** Follow replacement provenance instead of comparing non-monotonic surface seqs. */
export declare function regionProvenance(events: readonly MemoryEvent[], regionSeqs: readonly number[]): ReadonlySet<number>;
export declare function memorySourcesForRegion(events: readonly MemoryEvent[], regionSeqs: readonly number[]): ReadonlySet<number>;
