/** Durable, source-addressed observational memory vocabulary. */
export type MemoryRelevance = 'low' | 'medium' | 'high' | 'critical';
export type MemoryStage = 'observer' | 'reflector' | 'dropper';
export interface MemoryEvent {
    readonly seq: number;
    readonly type?: string;
    readonly time?: number;
    readonly ignorable?: boolean;
    readonly sourceEventSeqs?: readonly number[];
    readonly data?: unknown;
}
export interface MemoryConstraintEvidence {
    readonly id: string;
    readonly kind: 'constraint' | 'preference';
    readonly sourceSeq: number;
    readonly text: string;
}
export interface MemorySource {
    readonly seq: number;
    readonly time: number;
    /** Complete deterministic source projection; not an LLM summary. */
    readonly text: string;
    /** Informational only: protection is attached to individual constraint observations. */
    readonly protected: boolean;
    readonly constraints: readonly MemoryConstraintEvidence[];
    readonly revocations: readonly string[];
    readonly revocationPositions?: readonly number[];
    /** Set only for a bounded worker request. Offsets are UTF-16 positions in text. */
    readonly fragment?: {
        readonly offset: number;
        readonly total: number;
    };
}
export interface MemoryObservation {
    /** Reconstructed from user evidence; never accepted on a wire observation. */
    readonly derived?: true;
    readonly id: string;
    readonly content: string;
    readonly time: number;
    readonly relevance: MemoryRelevance;
    readonly sourceEventSeqs: readonly number[];
    readonly constraintIds: readonly string[];
    readonly protected: boolean;
    readonly supersedes: readonly string[];
}
export interface MemoryReflection {
    readonly id: string;
    readonly content: string;
    readonly time: number;
    readonly relevance: MemoryRelevance;
    readonly supportingObservationIds: readonly string[];
    readonly supersedes: readonly string[];
}
export interface MemoryTokenTotals {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
}
export interface MemoryCallTotals extends MemoryTokenTotals {
    calls: number;
}
export interface MemoryWorkerUsage extends Readonly<Partial<MemoryTokenTotals>> {
    readonly stage: MemoryStage;
    readonly provider: string;
    readonly model: string;
}
export interface ObservationBatch {
    readonly version: 2;
    readonly throughSeq: number;
    /** Every fully delivered eligible source between the previous cursor and throughSeq. */
    readonly sourceSeqs: readonly number[];
    readonly observations: readonly MemoryObservation[];
    /** A single overflow source supplies its own literal rules during replay. */
    readonly sourceRules?: 'derive';
    /** Totals for earlier fragments. usage always identifies the final actual call. */
    readonly earlierParts?: Readonly<MemoryCallTotals>;
    readonly usage?: MemoryWorkerUsage;
}
export interface ReflectionBatch {
    readonly version: 2;
    readonly throughSeq: number;
    readonly reflections: readonly MemoryReflection[];
    readonly usage?: MemoryWorkerUsage;
}
export interface DropBatch {
    readonly version: 2;
    readonly observationIds: readonly string[];
    readonly usage?: MemoryWorkerUsage;
}
export interface MemoryLedger {
    readonly committedRecordSeqs: readonly number[];
    readonly observations: ReadonlyMap<string, MemoryObservation>;
    readonly reflections: ReadonlyMap<string, MemoryReflection>;
    readonly activeObservations: readonly MemoryObservation[];
    readonly activeReflections: readonly MemoryReflection[];
    readonly droppedIds: ReadonlySet<string>;
    readonly supersededIds: ReadonlySet<string>;
    readonly observedThroughSeq: number;
    readonly reflectedThroughSeq: number;
    readonly invalidRecords: number;
    readonly collisions: readonly string[];
}
export interface MemoryProjection {
    readonly text: string;
    readonly tokens: number;
    readonly observationIds: readonly string[];
    readonly reflectionIds: readonly string[];
    readonly omittedIds: readonly string[];
    readonly omittedProtectedIds: readonly string[];
}
export interface MemoryModel {
    readonly provider: string;
    readonly model: string;
    readonly maxTokens: number;
}
export interface MemoryModelConfig {
    readonly provider: string;
    readonly model: string;
    readonly maxTokens?: number;
}
export interface MemoryConfig {
    enabled?: boolean;
    model?: MemoryModelConfig | null;
    observerModel?: MemoryModelConfig | null;
    reflectorModel?: MemoryModelConfig | null;
    dropperModel?: MemoryModelConfig | null;
    fallbackModels?: MemoryModelConfig[];
    observeAfterTokens?: number;
    reflectAfterTokens?: number;
    chunkMaxTokens?: number;
    projectionMaxTokens?: number;
    poolMaxTokens?: number;
    timeoutMs?: number;
    retryDelayMs?: number;
    maxBatchesPerRun?: number;
    subagents?: boolean;
}
export interface ResolvedMemoryConfig {
    readonly enabled: boolean;
    readonly models: Readonly<Record<MemoryStage, readonly MemoryModel[]>>;
    readonly observeAfterTokens: number;
    readonly reflectAfterTokens: number;
    readonly chunkMaxTokens: number;
    readonly projectionMaxTokens: number;
    readonly poolMaxTokens: number;
    readonly timeoutMs: number;
    readonly retryDelayMs: number;
    readonly maxBatchesPerRun: number;
    readonly subagents: boolean;
}
