/** Official DSH compaction by default; three local compilers are explicit opt-ins. */
import { Context, Service } from '@deepseek-ai/cordis';
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import type { RequestMessage } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { CompactionResult } from '@deepseek-ai/dsh-compaction';
import type { SessionSeq } from '@deepseek-ai/dsh-session';
import type { HybridCompactionConfig } from './config.ts';
import type { SummarizationInput, SummaryResult } from './engine-shared.ts';
import type { ModePreview } from './preview.ts';
import type { SessionEventLike, SessionEventSource } from './session-access.ts';
import type { BlackholeModeController, CompactionSettings } from './runtime-mode.ts';
import type { MemorySettings } from './om/settings.ts';
import type { ResolvedMemoryConfig } from './om/types.ts';
import type { MemoryRunReceipt, MemorySessionsResponse, MemoryView } from './om/view-types.ts';
/** Resolve compiler pointers against the durable log, never transient array offsets. */
export declare function resolveRegionSeqs(session: SessionEventSource, messages: readonly RequestMessage[], events?: readonly SessionEventLike[]): number[];
/** Keeps DSH's policy, transaction, replay and overflow machinery unchanged. */
export declare class RoutingCompactionEngine extends BasicCompactionEngine {
    static inject: string[];
    static Config: import("@deepseek-ai/schemastery").default<any, any, "plain">;
    readonly modeController: BlackholeModeController;
    readonly defaultSettings: CompactionSettings;
    readonly defaultMemorySettings: MemorySettings;
    private currentMemoryConfig;
    private memoryRuntime;
    private activeMemoryRuntime;
    private memoryInspector;
    private memoryGeneration;
    private memoryReady;
    private memoryDisposed;
    protected readonly options: HybridCompactionConfig;
    private nativeSummary;
    private readonly ledgerOptions;
    private readonly indexOptions;
    private readonly compiler;
    private readonly compileMaxTokens;
    private readonly checkpointScale;
    private readonly checkpointCap;
    constructor(ctx: Context, config?: HybridCompactionConfig);
    /** Runtime overrides are shared; inherited defaults remain local to each preset. */
    getSettings(): CompactionSettings;
    private registerRoundCompaction;
    get memoryConfig(): ResolvedMemoryConfig;
    get memoryEnabled(): boolean;
    protected [Service.init](): Promise<void>;
    private applyMemorySettings;
    private stopMemoryRuntime;
    private getMemoryRuntime;
    private getMemoryInspector;
    listMemorySessions(signal: AbortSignal): Promise<MemorySessionsResponse>;
    readMemoryView(session: string, offset: number, limit: number, signal: AbortSignal): Promise<MemoryView>;
    requestMemoryRun(session: string, signal: AbortSignal): Promise<MemoryRunReceipt>;
    /** Measure the landed replacement; equal messages do not prove a provider cache hit. */
    compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<CompactionResult>;
    protected summarize(input: SummarizationInput, agent: Agent, signal?: AbortSignal): Promise<SummaryResult>;
    private projectionScope;
    private projectMemory;
    private summarizeNative;
    /** Resolve provenance once. Reserve evidence and validate shrinkage across the entire local body. */
    private compileLocal;
    private localCheckpointCap;
    renderPreview(): ModePreview;
}
